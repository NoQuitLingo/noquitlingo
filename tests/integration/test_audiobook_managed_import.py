# ruff: noqa: F811 -- shared parameterized database/storage fixtures.
"""Accepted-package publication with exact originals and stable logical tracks."""

from dataclasses import replace
from datetime import timedelta
import hashlib
import shutil
from types import SimpleNamespace

from httpx import ASGITransport, AsyncClient

import pytest
import pytest_asyncio
from sqlalchemy import func, select

from app.core.datetime_utils import utc_now
from app.db.pragmas import begin_sqlite_write
from app.models.content.audiobook_orm import AudiobookPreparedTranscript
from app.models.content.audiobook_transcript_orm import (
    AudiobookTranscriptDocument,
    AudiobookTranscriptSelection,
    AudiobookTranscriptStagingPart,
)
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import ContentPublication
from app.models.content.library_entry_orm import LibraryEntry
from app.models.core.managed_storage_orm import ManagedObject
from app.services.content.audiobook import audiobook_import as importer
from app.services.content.audiobook.audiobook_identity import build_audiobook_source_id
from app.services.content.core.content_payloads import (
    get_source_item_content,
    source_unit_content_options,
)
from app.services.content.core.content_publications import (
    ContentPublicationError,
    activate_content_publication,
    prepare_content_publication,
    resolve_content_resource,
    withdraw_content_entry,
)
from app.services.content.index.managed_build_policy import current_managed_build_policy
from app.services.core.managed_storage import StorageError
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_workspace import StorageWorkspaces
from app.services.content.upload.audiobook_validation import (
    AudiobookPackageFile,
    validate_audiobook_package,
)
from tests.helpers.content_publications import (
    publications as base_publications,  # noqa: F401
)
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.test_audiobook_import import retained_empty_candidate, validate_input
from tests.test_audiobook_import_media import generated_audio

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def publications(base_publications, tmp_path):
    files, sessions, _, _ = base_publications
    async with sessions.kw["bind"].begin() as connection:
        for model in (
            AudiobookTranscriptDocument,
            AudiobookPreparedTranscript,
            AudiobookTranscriptSelection,
            AudiobookTranscriptStagingPart,
        ):
            await connection.run_sync(model.__table__.create)
    scratch = tmp_path / "transcript-work"
    scratch.mkdir()
    budget = DiskBudget(scratch, total_bytes=512 * 1024**2, min_free_bytes=0)
    files.workspaces = StorageWorkspaces(scratch / "preparation", budget, files.work)
    yield base_publications
    assert budget.used_bytes == 0


async def candidate_input(publications, tmp_path, kind="folder"):
    files, sessions, ids, _ = publications
    if kind in {"m4b", "m4b-subtitle"}:
        source = await files.work.run(generated_audio, tmp_path, "m4b")
        inputs = [AudiobookPackageFile(source.name, str(source), source.stat().st_size)]
        if kind == "m4b-subtitle":
            sidecar = source.with_suffix(".srt")
            sidecar.write_bytes(
                b"1\n00:00:00,000 --> 00:00:00,750\nOne recording transcript.\n"
            )
            inputs.append(
                AudiobookPackageFile(sidecar.name, str(sidecar), sidecar.stat().st_size)
            )
        work = tmp_path / "work"
        work.mkdir()
        result = await files.work.run(
            validate_audiobook_package,
            inputs,
            input_kind="folder" if kind == "m4b-subtitle" else "file",
            original_name="Chapters",
            work_dir=str(work),
            max_bytes=32 * 1024 * 1024,
        )
        assert result.ok
        package = result.package
    else:
        work, package, _ = await files.work.run(
            validate_input, tmp_path, "folder" if kind == "retained-empty" else kind
        )
    async with sessions() as db:
        item = await db.get(SourceItem, ids[1])
        book_id = item.item_id
    summary = await files.work.run(
        importer.build_audiobook_import_candidate,
        work,
        book_id=book_id,
        package=package,
    )
    if kind == "retained-empty":
        summary = await files.work.run(retained_empty_candidate, work, summary)
    async with sessions() as db:
        source = ContentSource(
            source_id="builtin:audiobook:local",
            source_type="audiobook",
            title="Books",
            status="active",
        )
        db.add(source)
        await db.flush()
        item = await db.get(SourceItem, ids[1])
        item.source_db_id = source.id
        item.item_type = "audiobook_book"
        item.status = "processing"
        item.checksum = summary.fingerprint
        item.detail_json = {}
        await db.commit()
    return work, summary


def publish_scope(publications, work, summary, operation="audio-intake"):
    files, sessions, _, _ = publications
    return importer.publish_audiobook_candidate(
        files, sessions, operation_key=operation, work_dir=work, summary=summary
    )


async def activate(
    sessions,
    item_id,
    candidate,
    *,
    previous=None,
    user="alice",
    operation="audio-intake",
    fail=False,
):
    async with sessions() as db:
        if db.get_bind().dialect.name == "sqlite":
            await begin_sqlite_write(db)
        await importer.activate_managed_audiobook_index(
            db,
            item_id=item_id,
            candidate=candidate,
            expected_index_fingerprint=previous,
        )
        publication_id = await prepare_content_publication(
            db, item_id=item_id, operation_key=operation, spec=candidate.spec
        )
        await activate_content_publication(
            db, item_id=item_id, publication_id=publication_id, user_id=user
        )
        item = await get_source_item_content(db, item_id)
        assert (
            item.detail_json["managed_build_policy"]
            == current_managed_build_policy("audiobook").fingerprint
        )
        if fail:
            raise RuntimeError("injected activation failure")
        await db.commit()
    return publication_id


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["file", "folder", "zip", "m4b", "m4b-subtitle"])
async def test_original_audio_subtitles_cover_and_metadata_survive_temporary_input_removal(
    publications, tmp_path, monkeypatch, kind
):
    files, sessions, ids, provider = publications
    work, summary = await candidate_input(publications, tmp_path, kind)
    manifest = importer.load_audiobook_import_candidate(work, summary)
    expected = {
        component.key: (work / component.key).read_bytes()
        for component in manifest.components
    }
    publish = files.storage.publish

    def check(*args, **kwargs):
        assert sessions.kw["bind"].pool.checkedout() == 0
        return publish(*args, **kwargs)

    monkeypatch.setattr(files.storage, "publish", check)
    async with publish_scope(publications, work, summary) as candidate:
        publication_id = await activate(sessions, ids[1], candidate)
        spec = candidate.spec
    puts = len([call for call in provider.calls if call[0] == "put"])
    async with publish_scope(publications, work, summary) as repeated:
        assert (
            await activate(
                sessions, ids[1], repeated, previous=spec.build_fingerprint, user="bob"
            )
            == publication_id
        )
    assert len([call for call in provider.calls if call[0] == "put"]) == puts
    shutil.rmtree(work)
    if (tmp_path / "inputs").exists():
        shutil.rmtree(tmp_path / "inputs")
    (tmp_path / "package.zip").unlink(missing_ok=True)
    (tmp_path / "fixture.m4b").unlink(missing_ok=True)
    (tmp_path / "fixture.srt").unlink(missing_ok=True)
    if kind in {"m4b", "m4b-subtitle"}:
        assert len(spec.units) == 2
        assert len({unit.resource_key for unit in spec.units}) == 1
        assert len(expected) == (2 if kind == "m4b-subtitle" else 1)
    async with sessions() as db:
        units = list(
            await db.scalars(
                select(SourceItemUnit)
                .where(SourceItemUnit.source_item_id == ids[1])
                .order_by(SourceItemUnit.unit_index)
                .options(source_unit_content_options())
            )
        )
        assert [unit.source_id for unit in units] == [
            unit.source_id for unit in spec.units
        ]
        assert all(
            unit.detail_json["package_fingerprint"] == summary.fingerprint
            for unit in units
        )
        assert (
            await db.scalar(select(func.count()).select_from(ManagedObject))
            == len(expected) + 1
        )
        imported_ids = []
        for unit, track in zip(units, manifest.tracks, strict=True):
            assert unit.detail_json["normalized_transcript_version"] == 1
            publication = unit.detail_json["imported_transcript_publication_id"]
            if track.subtitle_path is None:
                assert publication is None
                continue
            imported_ids.append(publication)
            transcript = await db.get(AudiobookPreparedTranscript, publication)
            assert (
                transcript.book_id,
                transcript.track_id,
                transcript.source_revision,
                transcript.language,
            ) == (
                manifest.book_id,
                unit.detail_json["track_id"],
                summary.fingerprint,
                "und",
            )
            document = await db.get(AudiobookTranscriptDocument, transcript.document_id)
            assert transcript.storage_key is None
            assert transcript.transcript_revision == document.id
            assert document.segment_count == transcript.segment_count == 1
            assert (
                "One recording transcript."
                if kind == "m4b-subtitle"
                else "An imported sentence."
            ) in document.content_json
        assert len(imported_ids) == (
            2 if kind == "m4b-subtitle" else 1 if kind in {"folder", "zip"} else 0
        )
        assert await db.scalar(
            select(func.count()).select_from(AudiobookTranscriptDocument)
        ) == bool(imported_ids)
        assert await db.scalar(
            select(func.count()).select_from(AudiobookPreparedTranscript)
        ) == len(imported_ids)
        assert (
            await db.scalar(
                select(func.count()).select_from(AudiobookTranscriptSelection)
            )
            == 0
        )
        assert (
            await db.scalar(
                select(func.count()).select_from(AudiobookTranscriptStagingPart)
            )
            == 0
        )
        with pytest.raises(ContentPublicationError):
            await resolve_content_resource(
                db, user_id="other", item_id=ids[1], source_id=spec.units[0].source_id
            )
    for key, data in expected.items():
        async with sessions() as db:
            resource = await resolve_content_resource(
                db, user_id="alice", item_id=ids[1], resource_key=key
            )
        assert resource.revision == summary.fingerprint
        assert resource.object_size == len(data)
        assert (
            await files.read_range(
                resource.resource.object_id, start=1, end=min(60, len(data) - 1)
            )
            == data[1:61]
        )
        async with files.stream(resource.resource.object_id) as stream:
            body = bytearray()
            while chunk := await stream.read():
                body.extend(chunk)
        assert body == data
    async with sessions() as db:
        await withdraw_content_entry(db, item_id=ids[1], user_id="alice")
        await db.commit()
    assert await files.collect(now=utc_now() + timedelta(days=31)) == 0
    async with sessions() as db:
        await resolve_content_resource(
            db, user_id="bob", item_id=ids[1], source_id=spec.units[0].source_id
        )
        with pytest.raises(ContentPublicationError):
            await resolve_content_resource(
                db, user_id="alice", item_id=ids[1], source_id=spec.units[0].source_id
            )
        await withdraw_content_entry(db, item_id=ids[1], user_id="bob")
        await db.commit()
    assert await files.collect(now=utc_now() + timedelta(days=29)) == 0
    assert await files.collect(now=utc_now() + timedelta(days=31)) == len(expected) + 1
    async with sessions() as db:
        assert await db.scalar(
            select(func.count())
            .select_from(SourceItemUnit)
            .where(SourceItemUnit.source_item_id == ids[1])
        ) == len(manifest.tracks)


@pytest.mark.asyncio
async def test_retained_empty_original_is_published_as_present_not_missing(
    publications, tmp_path, monkeypatch
):
    from app.models.content.content_upload_orm import ContentUploadAsset
    from tests.integration.test_managed_audiobook_bundle import client_app, route
    from tests.integration.test_managed_audiobook_routes import AUTH, guard_reads

    files, sessions, ids, provider = publications
    work, summary = await candidate_input(publications, tmp_path, "retained-empty")
    async with publish_scope(publications, work, summary) as candidate:
        await activate(sessions, ids[1], candidate)
    async with sessions() as db:
        original = await resolve_content_resource(
            db,
            user_id="alice",
            item_id=ids[1],
            resource_key="source-subtitles/000001.srt",
        )
        assert original.object_size == 0
        assert original.object_sha256 == hashlib.sha256(b"").hexdigest()
        document = await db.scalar(select(AudiobookTranscriptDocument))
        assert document.content_json == '{"format_version":1,"segments":[]}'
        assert document.segment_count == 0
        revision = document.id
        assert (
            await db.scalar(
                select(func.count()).select_from(AudiobookTranscriptSelection)
            )
            == 0
        )
    async with files.stream(original.resource.object_id) as stream:
        assert await stream.read() == b""
    shutil.rmtree(work)
    shutil.rmtree(tmp_path / "inputs")
    runtime = SimpleNamespace(
        files=files,
        sessions=sessions,
        engine=sessions.kw["bind"],
        provider=provider,
        module=None,
    )
    async with runtime.engine.begin() as connection:
        await connection.run_sync(ContentUploadAsset.__table__.create)
    app = await client_app(runtime)
    opens = guard_reads(runtime, monkeypatch)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        for unified in (True, False):
            result = await client.get(
                route(summary.book_id, unified=unified), headers=AUTH
            )
            assert result.status_code == 200, result.text
            assert result.json()["blocks"] == []
            assert result.json()["full_text"] == ""
            assert result.json()["metadata"]["subtitle_revision"] == revision
        missing = await client.get(route(summary.book_id, track=1), headers=AUTH)
        assert missing.status_code == 200, missing.text
        assert missing.json()["metadata"]["subtitle_revision"] == "missing"
    assert opens and all(
        receipt.content_type == "application/json" for receipt, _ in opens
    )
    async with sessions() as db:
        assert (
            await db.scalar(
                select(func.count()).select_from(AudiobookTranscriptSelection)
            )
            == 1
        )
    assert (
        sessions.kw["bind"].pool.checkedout() == files.workspaces.budget.used_bytes == 0
    )


@pytest.mark.asyncio
async def test_index_and_library_entry_rollback_with_failed_activation(
    publications, tmp_path
):
    _, sessions, ids, _ = publications
    work, summary = await candidate_input(publications, tmp_path)
    with pytest.raises(RuntimeError, match="injected"):
        async with publish_scope(publications, work, summary) as candidate:
            await activate(sessions, ids[1], candidate, fail=True)
    async with sessions() as db:
        assert (await db.get(SourceItem, ids[1])).status == "processing"
        assert (
            await db.scalar(select(func.count()).select_from(ContentPublication)) == 0
        )
        assert await db.scalar(select(func.count()).select_from(LibraryEntry)) == 0
        assert set(await db.scalars(select(ManagedObject.state))) == {"retired"}
        # Complete immutable text may remain after failed activation, but no
        # contextual publication/default/choice or entry becomes visible.
        assert (
            await db.scalar(
                select(func.count()).select_from(AudiobookTranscriptDocument)
            )
            == 1
        )
        assert (
            await db.scalar(
                select(func.count()).select_from(AudiobookPreparedTranscript)
            )
            == 0
        )
        assert (
            await db.scalar(
                select(func.count()).select_from(AudiobookTranscriptSelection)
            )
            == 0
        )
        assert (
            await db.scalar(
                select(func.count()).select_from(AudiobookTranscriptStagingPart)
            )
            == 0
        )


@pytest.mark.asyncio
async def test_missing_normalized_original_cannot_activate_an_incomplete_book(
    publications, tmp_path
):
    _, sessions, ids, _ = publications
    work, summary = await candidate_input(publications, tmp_path)
    async with publish_scope(publications, work, summary) as candidate:
        with pytest.raises(
            ContentPublicationError, match="content.incomplete_publication"
        ):
            await activate(sessions, ids[1], replace(candidate, transcripts=()))
    async with sessions() as db:
        assert (await db.get(SourceItem, ids[1])).status == "processing"
        assert (
            await db.scalar(select(func.count()).select_from(ContentPublication)) == 0
        )
        assert await db.scalar(select(func.count()).select_from(LibraryEntry)) == 0
        assert (
            await db.scalar(
                select(func.count()).select_from(AudiobookPreparedTranscript)
            )
            == 0
        )


@pytest.mark.asyncio
async def test_normalization_failure_retires_prepared_objects_without_activation(
    publications, tmp_path, monkeypatch
):
    _, sessions, ids, _ = publications
    work, summary = await candidate_input(publications, tmp_path)

    async def fail(*args, **kwargs):
        assert sessions.kw["bind"].pool.checkedout() == 0
        raise OSError("injected normalization failure")

    monkeypatch.setattr(importer, "publish_imported_transcript", fail)
    with pytest.raises(OSError, match="injected normalization failure"):
        async with publish_scope(publications, work, summary):
            pytest.fail("an incomplete normalized candidate became available")
    async with sessions() as db:
        assert (await db.get(SourceItem, ids[1])).status == "processing"
        assert set(await db.scalars(select(ManagedObject.state))) == {"retired"}
        assert (
            await db.scalar(select(func.count()).select_from(ContentPublication)) == 0
        )
        assert await db.scalar(select(func.count()).select_from(LibraryEntry)) == 0
        assert (
            await db.scalar(
                select(func.count()).select_from(AudiobookTranscriptDocument)
            )
            == 0
        )


@pytest.mark.asyncio
async def test_changed_component_and_clip_identity_cannot_replace_current_book(
    publications, tmp_path
):
    _, sessions, ids, _ = publications
    work, summary = await candidate_input(publications, tmp_path)
    async with publish_scope(publications, work, summary) as candidate:
        publication_id = await activate(sessions, ids[1], candidate)
        changed = replace(
            candidate,
            manifest=candidate.manifest.model_copy(
                update={
                    "tracks": (
                        candidate.manifest.tracks[0].model_copy(
                            update={"end_time": 0.05}
                        ),
                        *candidate.manifest.tracks[1:],
                    )
                }
            ),
        )
        with pytest.raises(
            ContentPublicationError, match="content.unit_identity_changed"
        ):
            await activate(
                sessions,
                ids[1],
                changed,
                previous=candidate.spec.build_fingerprint,
                operation="changed-clips",
            )
        with pytest.raises(ContentPublicationError, match="content.revision_changed"):
            await activate(
                sessions, ids[1], candidate, previous=None, operation="stale-build"
            )
    with (work / "media/000001.wav").open("ab") as stream:
        stream.write(b"changed after validation")
    with pytest.raises(StorageError, match="storage.source_changed"):
        async with publish_scope(
            publications, work, summary, operation="changed-input"
        ):
            pytest.fail("changed bytes were accepted")
    async with sessions() as db:
        resource = await resolve_content_resource(
            db,
            user_id="alice",
            item_id=ids[1],
            source_id=build_audiobook_source_id(summary.book_id, 0),
        )
        assert resource.publication_id == publication_id


@pytest.mark.asyncio
async def test_stale_package_or_unit_index_fails_closed(publications, tmp_path):
    _, sessions, ids, _ = publications
    work, summary = await candidate_input(publications, tmp_path)
    async with publish_scope(publications, work, summary) as candidate:
        await activate(sessions, ids[1], candidate)
    async with sessions() as db:
        item = await db.get(SourceItem, ids[1])
        item.checksum = "f" * 64
        await db.commit()
        with pytest.raises(ContentPublicationError):
            await resolve_content_resource(
                db, user_id="alice", item_id=ids[1], resource_key="media/000001.wav"
            )
        item.checksum = summary.fingerprint
        unit = await db.scalar(
            select(SourceItemUnit)
            .where(
                SourceItemUnit.source_item_id == ids[1], SourceItemUnit.unit_index == 0
            )
            .options(source_unit_content_options())
        )
        unit.detail_json = {**unit.detail_json, "package_fingerprint": "f" * 64}
        await db.commit()
        with pytest.raises(ContentPublicationError):
            await resolve_content_resource(
                db, user_id="alice", item_id=ids[1], source_id=unit.source_id
            )
