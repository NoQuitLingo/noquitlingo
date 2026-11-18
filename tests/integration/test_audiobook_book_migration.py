# ruff: noqa: F811 -- shared parameterized SQL/storage fixture owners
"""Reviewed offline Audiobook relocation, not fresh intake or codec qualification.

The WAV is genuine PCM made with stdlib wave. The opaque OGG fixture qualifies
retained byte delivery only, not decoding/native playback. SQL and reviewed maps
are authored here, independently of candidate output. No live providers are used.
"""

from contextlib import asynccontextmanager, contextmanager
from copy import deepcopy
from datetime import datetime, timezone
import hashlib
from io import BytesIO
import json
from types import SimpleNamespace
import wave

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import func, select, update

from app.api.routers.content_interfaces import audiobook, content_player
from app.config import settings
from app.core.db import get_db
from app.db.pragmas import begin_sqlite_write
from app.models.auth.user_orm import User
from app.models.content.audiobook_orm import (
    AudiobookPreparedTranscript,
    AudiobookTranscriptionJob,
)
from app.models.content.audiobook_transcript_orm import (
    AudiobookTranscriptDocument,
    AudiobookTranscriptSelection,
    AudiobookTranscriptStagingPart,
)
from app.models.content.audiobook_transcript_schemas import AudiobookTranscriptSegment
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import (
    ContentPublication,
    ContentPublicationResource,
    ContentPublicationUnit,
)
from app.models.content.content_upload_orm import ContentUploadAsset
from app.models.content.library_entry_orm import LibraryEntry
from app.models.learning.learning_orm import ContentProgressCursor
from app.services.content.audiobook import audiobook_import as importer
from app.services.content.audiobook.audiobook_access import get_local_audiobook_tracks
from app.services.content.audiobook.audiobook_identity import (
    build_audiobook_source_id,
    build_local_audiobook_track_id,
)
from app.services.content.audiobook.delivery_manifest import RetainedAudiobookManifest
from app.services.content.audiobook.managed_audiobook_bundle import (
    resolve_audiobook_bundle,
)
from app.services.content.audiobook.managed_audiobook_read import (
    resolve_audiobook_media,
)
from app.services.content.audiobook.normalized_transcripts import (
    persist_transcript_document,
)
from app.services.content.audiobook.transcript_document import (
    prepare_transcript_document,
)
from app.services.content.core import book_migration as migration_module
from app.services.content.core.book_migration import (
    BookMigration,
    BookMigrationError,
    BookMigrationManifest,
)
from app.services.content.core.book_migration_journal import BookMigrationJournal
from app.services.content.core.content_publications import (
    activate_content_publication,
    prepare_content_publication,
    resolve_content_resource,
)
from app.services.content.index import managed_rebuild_preparation as rebuild
from app.services.content_providers.audiobook_provider import AudiobookProvider
from app.services.core.managed_storage import fingerprint
from tests.integration.test_audiobook_managed_import import publications  # noqa: F401
from tests.helpers.content_publications import (
    publications as base_publications,  # noqa: F401
)
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_audiobook_bundle import route
from tests.integration.test_managed_audiobook_routes import assert_private, product_app

pytestmark = pytest.mark.integration

SOURCE_REVISION = "a" * 64
DEFAULT_REVISION = "d" * 64
PRIVATE_REVISION = "b" * 64
OLD_REVISION = "c" * 64
OLD_INDEX = "e" * 64
INSTANT = datetime(2019, 2, 3, 4, 5, 6, tzinfo=timezone.utc)
LATER = datetime(2020, 3, 4, 5, 6, 7, tzinfo=timezone.utc)
ORIGINAL = "source-subtitles/000000.srt"
GENERATED = "generated-subtitles/000000.srt"
AUTH = {"x-user": "1"}
TITLES = ["Tenth recording, opening", "Retained zero clip", "Second recording, last"]
EMPTY_DOCUMENT = '{"format_version":1,"segments":[]}'
PRIVATE_TEXT = "Bob explicitly selected this recording-absolute sentence."


def _sha(body):
    return hashlib.sha256(body).hexdigest()


def _wav():
    output = BytesIO()
    with wave.open(output, "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(8000)
        audio.writeframes(b"\x10\x00\xf0\xff" * 16000)
    return output.getvalue()


def _inputs(root, book, revision):
    root.mkdir()
    bodies = {
        "media/000000.wav": _wav(),
        "media/000001.ogg": b"OggS retained opaque recording; byte delivery only\x00\xff",
        ORIGINAL: b"1\r\n00:00:00,250 --> 00:00:01,000\r\nSupplied original, not the effective default.\r\n",
        GENERATED: b"",
        "source-metadata/metadata.json": b'{"title":"Never rederive the indexed title"}\n',
    }
    components = []
    for key, kind, name, media_type, duration, codec in (
        ("media/000000.wav", "audio", "10.wav", "audio/wav", 4.0, "pcm_s16le"),
        ("media/000001.ogg", "audio", "2.ogg", "audio/ogg", 8.0, "vorbis.observed-v1"),
        (ORIGINAL, "subtitle", "10.srt", "application/x-subrip", None, None),
        (
            GENERATED,
            "generated_subtitle",
            "derived/10.srt",
            "application/x-subrip",
            None,
            None,
        ),
        (
            "source-metadata/metadata.json",
            "metadata",
            "metadata.json",
            "application/json",
            None,
            None,
        ),
    ):
        relative = f"{book}/{name}"
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(bodies[key])
        components.append(
            {
                "key": key,
                "kind": kind,
                "path": relative,
                "sha256": _sha(bodies[key]),
                "size_bytes": len(bodies[key]),
                "media_type": media_type,
                "duration": duration,
                "codec": codec,
                "embedded": False,
            }
        )
    tracks = [
        {
            "index": index,
            "title": title,
            "media_path": "media/000000.wav",
            "subtitle_path": GENERATED,
            "original_subtitle_path": ORIGINAL,
            "start_time": start,
            "end_time": end,
            "audio_file": "10.wav",
            "subtitle_file": "10.srt",
            "subtitle_revision": DEFAULT_REVISION,
            "subtitle_language": "en-US",
            "subtitle_status": "completed",
        }
        for index, title, start, end in (
            (0, "Tenth recording, opening", 0.0, 1.5),
            (1, "Retained zero clip", 1.5, 1.5),
        )
    ]
    tracks.append(
        {
            "index": 2,
            "title": "Second recording, last",
            "media_path": "media/000001.ogg",
            "subtitle_path": None,
            "original_subtitle_path": None,
            "start_time": 0.0,
            "end_time": None,
            "audio_file": "2.ogg",
            "subtitle_file": None,
            "subtitle_revision": None,
            "subtitle_language": "und",
            "subtitle_status": None,
        }
    )
    raw = {
        "version": 1,
        "book_id": book,
        "source_revision": revision,
        "title": "Retained shelf title",
        "author": "Reviewed author",
        "narrator": "Reviewed narrator",
        "description": "Reviewed description",
        "cover_path": None,
        "components": components,
        "tracks": tracks,
    }
    path = root / "reviewed.json"
    path.write_text(json.dumps(raw), encoding="utf-8")
    return path, raw, bodies


@pytest_asyncio.fixture(loop_scope="function")
async def audiobook_book(publications, tmp_path, request):
    files, sessions, ids, provider = publications
    revision = getattr(request, "param", SOURCE_REVISION)
    files.workspaces.budget.total_bytes = 4 * 1024**3
    async with sessions.kw["bind"].begin() as connection:
        for model in (
            User,
            ContentUploadAsset,
            ContentProgressCursor,
            AudiobookTranscriptionJob,
        ):
            await connection.run_sync(model.__table__.create)
    prepared = prepare_transcript_document(
        [AudiobookTranscriptSegment(start_time=0.25, end_time=3.75, text=PRIVATE_TEXT)]
    )
    async with sessions() as db:
        db.add(
            User(
                id=1,
                email="audiobook-relocation@example.test",
                hashed_password="synthetic",
            )
        )
        source = ContentSource(
            source_id="builtin:audiobook:local",
            source_type="audiobook",
            title="Retained source title",
            status="active",
            detail_json={"operator_control": [1, True]},
            created_at=INSTANT,
            updated_at=INSTANT,
        )
        db.add(source)
        await db.flush()
        item = await db.get(SourceItem, ids[1])
        book = item.item_id
        item.source_db_id = source.id
        item.item_type = "audiobook_book"
        item.title = "Retained shelf title"
        item.checksum = revision
        item.size_bytes = None
        item.created_at = item.updated_at = INSTANT
        item.resources_json = {"retained_resource_control": "not a new projection"}
        item.capabilities_json = {"has_audio": True, "retained_flag": False}
        item.detail_json = {
            "book_id": book,
            "index_status": "indexed",
            "index_fingerprint": OLD_INDEX,
            "track_count": 3,
            "has_subtitles": True,
            "author": "Reviewed author",
            "narrator": "Reviewed narrator",
            "description": "Reviewed description",
            "operator_control": [0, False, None],
        }
        # Independent old SQL: totals/capabilities deliberately differ from what
        # fresh indexing would calculate. Relocation may not re-project them.
        for index, title, start, end, subtitles, total in (
            (0, "Tenth recording, opening", 0, 1.5, True, 73),
            (1, "Retained zero clip", 1.5, 1.5, True, 0),
            (2, "Second recording, last", 0, None, False, 97),
        ):
            db.add(
                SourceItemUnit(
                    source_item_id=item.id,
                    source_id=build_audiobook_source_id(book, index),
                    source_type="audiobook",
                    unit_index=index,
                    title=title,
                    progress_unit="time",
                    progress_total=total,
                    capabilities_json={"has_audio": True, "retained_unit_flag": False},
                    detail_json={
                        "book_id": book,
                        "track_id": build_local_audiobook_track_id(book, index),
                        "track_index": index,
                        "display_order": index,
                        "title": title,
                        "start_time": start,
                        "end_time": end,
                        "has_subtitles": subtitles,
                        "availability": "available",
                        "retained_unit_control": [index, False],
                    },
                    status="active",
                    created_at=INSTANT,
                    updated_at=INSTANT,
                )
            )
        for user, status in (
            ("alice", "active"),
            ("bob", "active"),
            ("withdrawn", "removed"),
        ):
            db.add(
                LibraryEntry(
                    user_id=user,
                    source_item_id=item.id,
                    status=status,
                    created_at=INSTANT,
                    updated_at=INSTANT,
                    removed_at=INSTANT if status == "removed" else None,
                )
            )
        for user, position in (("1", 0.75), ("alice", 1.25), ("bob", 2.25)):
            db.add(
                ContentProgressCursor(
                    user_id=user,
                    source_type="audiobook",
                    content_id=book,
                    track_index=1,
                    position_seconds=position,
                    duration_seconds=37.0,
                    last_mode="timeline",
                    locator={"retained": [1, position]},
                    is_finished=False,
                    created_at=INSTANT,
                    updated_at=INSTANT,
                    last_activity_at=INSTANT,
                )
            )
        document = await persist_transcript_document(db, prepared)
        for identity, source_revision, language, public_revision, path, document_id in (
            (
                "private-current",
                SOURCE_REVISION,
                "en-US",
                PRIVATE_REVISION,
                None,
                document.id,
            ),
            (
                "unselected-current",
                SOURCE_REVISION,
                "en-US",
                "f" * 64,
                "unreviewed/private.srt",
                None,
            ),
            (
                "selected-history",
                OLD_REVISION,
                "ja-JP",
                "1" * 64,
                "history/first.srt",
                None,
            ),
            (
                "alternate-history",
                OLD_REVISION,
                "ja-JP",
                "2" * 64,
                "history/second.srt",
                None,
            ),
        ):
            db.add(
                AudiobookPreparedTranscript(
                    id=identity,
                    book_id=book,
                    track_id=build_local_audiobook_track_id(book, 0),
                    source_revision=source_revision,
                    transcript_revision=public_revision,
                    language=language,
                    storage_key=path,
                    document_id=document_id,
                    segment_count=1 if document_id else 0,
                    created_at=INSTANT,
                    updated_at=INSTANT,
                )
            )
        await db.flush()
        db.add_all(
            [
                AudiobookTranscriptSelection(
                    user_id=user,
                    book_id=book,
                    track_id=build_local_audiobook_track_id(book, 0),
                    source_revision=source_revision,
                    publication_id=publication,
                    language=language,
                    created_at=INSTANT,
                    updated_at=INSTANT,
                )
                for user, source_revision, publication, language in (
                    ("bob", SOURCE_REVISION, "private-current", "en-US"),
                    ("alice", OLD_REVISION, "selected-history", "ja-JP"),
                )
            ]
        )
        await db.commit()
    root = tmp_path / "retained"
    map_path, raw, bodies = _inputs(root, book, revision)
    manifest = BookMigrationManifest.model_validate(
        {
            "version": 1,
            "owner_id": 1,
            "items": [
                {"kind": "audiobook", "item_id": ids[1], "audio_map": "reviewed.json"}
            ],
        }
    )
    case = SimpleNamespace(
        files=files,
        sessions=sessions,
        engine=sessions.kw["bind"],
        provider=provider,
        module=None,
        item_id=ids[1],
        book=book,
        root=root,
        map_path=map_path,
        raw=raw,
        bodies=bodies,
        manifest=manifest,
    )
    try:
        yield case
    finally:
        assert files.workspaces.budget.used_bytes == 0
        assert not files.workspaces._owned
        assert not files._readers
        assert files.read_cache._users == files.read_cache._fills == 0
        assert files.read_cache.used_bytes == files.read_cache._retained
        assert case.engine.pool.checkedout() == 0


async def _snapshot(case):
    """All old SQL fields, not a whitelist hiding timestamp/control rewrites."""
    result = {}
    async with case.sessions() as db:
        for key, model in (
            ("sources", ContentSource),
            ("items", SourceItem),
            ("units", SourceItemUnit),
            ("entries", LibraryEntry),
            ("transcripts", AudiobookPreparedTranscript),
            ("selections", AudiobookTranscriptSelection),
            ("cursors", ContentProgressCursor),
        ):
            table = model.__table__
            rows = await db.execute(select(table).order_by(*table.primary_key.columns))
            result[key] = [deepcopy(dict(row)) for row in rows.mappings()]
    return result


def _item(snapshot, case):
    return next(row for row in snapshot["items"] if row["id"] == case.item_id)


def _units(snapshot, case):
    return sorted(
        (row for row in snapshot["units"] if row["source_item_id"] == case.item_id),
        key=lambda row: row["unit_index"],
    )


def _source_receipts(case):
    return {
        name: fingerprint(case.root / name)
        for name in ("reviewed.json", *(c["path"] for c in case.raw["components"]))
    }


def _forbid(*args, **kwargs):
    raise AssertionError("unexpected provider, discovery, or native preparation")


def _trace_storage(case, monkeypatch):
    calls = []
    for name in ("publish", "open_read", "verify"):
        original = getattr(case.files.storage, name)

        def checked(*args, _name=name, _original=original, **kwargs):
            assert case.engine.pool.checkedout() == 0
            calls.append(_name)
            return _original(*args, **kwargs)

        monkeypatch.setattr(case.files.storage, name, checked)
    return calls


def _reviewed_worker(build, *args):
    """Run the real retained builder in its native worker, forbidding fresh intake."""
    from app.services.content.audiobook import audiobook_relocation
    from app.services.content.upload import audiobook_validation

    with pytest.MonkeyPatch.context() as patch:
        for name in (
            "_collect_entries",
            "_natural_path_key",
            "_inspect_audio",
            "_validated_chapters",
            "validate_audiobook_package",
            "_copy",
        ):
            patch.setattr(audiobook_validation, name, _forbid)
        for name in (
            "_find_all_tracks",
            "_extract_chapters",
            "get_tracks",
            "list_audiobooks",
        ):
            patch.setattr(AudiobookProvider, name, _forbid)
        for name in ("copy", "copyfile", "copy2"):
            patch.setattr(audiobook_relocation.shutil, name, _forbid)
        return build(*args)


async def _review(case, tmp_path):
    owner = BookMigration(case.files, case.sessions)
    path = tmp_path / "journal"
    with BookMigrationJournal(path, create=True) as journal:
        report = await owner.inventory(case.root, case.manifest, journal)
        state = journal.read()
    assert report["items"] == 1
    assert report["completed"] == report["failed"] == 0
    return owner, path, report["fingerprint"], state


async def _run(owner, path, expected, *, rollback=False):
    with BookMigrationJournal(path) as journal:
        return await owner.run(
            journal,
            expected_fingerprint=expected,
            acknowledge_offline=True,
            rollback=rollback,
        )


def _app(case):
    app = product_app(case)
    app.include_router(content_player.router)

    async def db():
        async with case.sessions() as session:
            yield session

    app.dependency_overrides[get_db] = db
    return app


@contextmanager
def _without_sources(case):
    moved = case.root.with_name("retained-unavailable")
    case.root.rename(moved)
    try:
        yield
    finally:
        moved.rename(case.root)


async def _read_bytes(case, resource):
    async with case.files.stream(resource.resource.object_id) as stream:
        body = bytearray()
        while chunk := await stream.read():
            body.extend(chunk)
    return bytes(body)


async def _legacy_default(case, *, owner_entry=False):
    """Only track 0 has an old default; track 1 requires a run-owned new row."""
    async with case.sessions() as db:
        db.add(
            AudiobookPreparedTranscript(
                id="legacy-default",
                book_id=case.book,
                track_id=build_local_audiobook_track_id(case.book, 0),
                source_revision=SOURCE_REVISION,
                language="en-US",
                transcript_revision=DEFAULT_REVISION,
                storage_key=f"{case.book}/derived/10.srt",
                document_id=None,
                segment_count=0,
                created_at=INSTANT,
                updated_at=INSTANT,
            )
        )
        await db.flush()
        db.add(
            AudiobookTranscriptSelection(
                user_id="alice",
                book_id=case.book,
                track_id=build_local_audiobook_track_id(case.book, 0),
                source_revision=SOURCE_REVISION,
                publication_id="legacy-default",
                language="en-US",
                created_at=INSTANT,
                updated_at=INSTANT,
            )
        )
        if owner_entry:
            db.add(
                LibraryEntry(
                    user_id="1",
                    source_item_id=case.item_id,
                    status="active",
                    created_at=INSTANT,
                    updated_at=INSTANT,
                )
            )
        await db.commit()


async def _assert_active_controls(case, before, reviewed):
    after = await _snapshot(case)
    old_item, new_item = _item(before, case), _item(after, case)
    revision = new_item["checksum"]
    assert isinstance(revision, str) and len(revision) == 64 and int(revision, 16) >= 0
    if old_item["checksum"] is not None:
        assert revision == SOURCE_REVISION
    item_control = new_item["detail_json"]
    assert set(item_control) - set(old_item["detail_json"]) == {
        "storage_mode",
        "managed_build_policy",
    }
    assert item_control["storage_mode"] == "managed"
    assert len(item_control["managed_build_policy"]) == 64
    expected = deepcopy(before)
    expected_item = _item(expected, case)
    expected_item["checksum"] = revision
    expected_item["catalog_metadata_json"]["storage_mode"] = "managed"
    expected_item["detail_json"].update(
        storage_mode="managed",
        managed_build_policy=item_control["managed_build_policy"],
    )
    # Check every old field; only these explicit byte/default controls may appear.
    additions = {
        "package_fingerprint",
        "media_sha256",
        "media_size_bytes",
        "media_duration",
        "normalized_transcript_version",
        "imported_transcript_publication_id",
        "imported_transcript_status",
    }
    defaults = []
    for old_unit, new_unit in zip(
        _units(expected, case), _units(after, case), strict=True
    ):
        detail = new_unit["detail_json"]
        assert set(detail) - set(old_unit["detail_json"]) == additions
        media = "media/000000.wav" if new_unit["unit_index"] < 2 else "media/000001.ogg"
        assert detail["package_fingerprint"] == revision
        assert detail["media_sha256"] == _sha(case.bodies[media])
        assert detail["media_size_bytes"] == len(case.bodies[media])
        assert detail["media_duration"] == (4.0 if new_unit["unit_index"] < 2 else 8.0)
        assert detail["normalized_transcript_version"] == 1
        assert detail["imported_transcript_status"] == (
            "completed" if new_unit["unit_index"] < 2 else None
        )
        publication = detail["imported_transcript_publication_id"]
        assert (publication is not None) == (new_unit["unit_index"] < 2)
        if publication is not None:
            defaults.append(publication)
        old_unit["detail_json"].update({key: detail[key] for key in additions})
    assert len(set(defaults)) == 2
    old_transcripts = {row["id"]: row for row in expected["transcripts"]}
    instant = datetime.fromisoformat(reviewed["instant"])
    async with case.sessions() as db:
        empty = await db.get(AudiobookTranscriptDocument, _sha(EMPTY_DOCUMENT.encode()))
        assert empty.content_json == EMPTY_DOCUMENT and empty.segment_count == 0
        for index, publication in enumerate(defaults):
            current = next(
                row for row in after["transcripts"] if row["id"] == publication
            )
            assert (
                current["book_id"],
                current["track_id"],
                current["source_revision"],
                current["language"],
                current["transcript_revision"],
                current["segment_count"],
                current["document_id"],
            ) == (
                case.book,
                build_local_audiobook_track_id(case.book, index),
                revision,
                "en-US",
                DEFAULT_REVISION,
                0,
                empty.id,
            )
            assert current["transcript_revision"] != empty.id
            if publication in old_transcripts:
                assert publication == "legacy-default"
                old_transcripts[publication]["document_id"] = empty.id
            else:
                assert current["storage_key"] is None
                assert current["created_at"] == current["updated_at"] == instant
                expected["transcripts"].append(current)
        assert (
            await db.scalar(
                select(func.count()).select_from(AudiobookTranscriptStagingPart)
            )
            == 0
        )
    expected["transcripts"].sort(key=lambda row: row["id"])
    if not any(
        row["user_id"] == "1" and row["source_item_id"] == case.item_id
        for row in before["entries"]
    ):
        expected["entries"].append(
            {
                "user_id": "1",
                "source_item_id": case.item_id,
                "status": "active",
                "created_at": instant,
                "updated_at": instant,
                "removed_at": None,
            }
        )
        expected["entries"].sort(
            key=lambda row: (row["user_id"], row["source_item_id"])
        )
    assert after == expected
    return after


async def _assert_no_maps(case):
    async with case.sessions() as db:
        for model in (
            ContentPublication,
            ContentPublicationResource,
            ContentPublicationUnit,
        ):
            assert await db.scalar(select(func.count()).select_from(model)) == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "audiobook_book",
    [None, SOURCE_REVISION],
    indirect=True,
    ids=["operator-edition", "exact-old-revision"],
)
async def test_reviewed_apply_preserves_bytes_order_empty_default_and_sql_without_sources(
    audiobook_book, tmp_path, monkeypatch
):
    case = audiobook_book
    before, originals = await _snapshot(case), _source_receipts(case)
    with monkeypatch.context() as patch:
        patch.setattr(case.files.storage, "publish", _forbid)
        patch.setattr(migration_module, "run_in_fresh_process", _forbid)
        owner, path, expected, reviewed = await _review(case, tmp_path)
    assert await _snapshot(case) == before
    assert not case.provider.calls
    assert "location" not in json.dumps(owner.report(reviewed))
    calls = _trace_storage(case, monkeypatch)
    native = migration_module.run_in_fresh_process

    async def checked_worker(build, *args, **kwargs):
        assert case.engine.pool.checkedout() == 0
        return await native(_reviewed_worker, build, *args, **kwargs)

    monkeypatch.setattr(migration_module, "run_in_fresh_process", checked_worker)
    report = await _run(owner, path, expected)
    assert report["complete"] and report["completed"] == 1
    assert report["retained_inactive"] == 0
    after = await _assert_active_controls(case, before, reviewed)
    assert _source_receipts(case) == originals
    assert "publish" in calls
    async with case.sessions() as db:
        publication = await db.scalar(select(ContentPublication))
        assert publication.state == "active" and publication.kind == "audiobook"
        reads = {
            key: await resolve_content_resource(
                db, user_id="1", item_id=case.item_id, resource_key=key
            )
            for key in (*case.bodies, "source/media/000000.wav", "resources")
        }
        assert (
            reads["media/000000.wav"].resource.object_id
            == reads["source/media/000000.wav"].resource.object_id
        )
        mappings = list(
            await db.scalars(
                select(ContentPublicationUnit).order_by(
                    ContentPublicationUnit.unit_index
                )
            )
        )
        assert [row.resource_key for row in mappings] == [
            "media/000000.wav",
            "media/000000.wav",
            "media/000001.ogg",
        ]
    with _without_sources(case):
        for key, body in case.bodies.items():
            assert reads[key].object_sha256 == _sha(body)
            assert reads[key].object_size == len(body)
            assert await _read_bytes(case, reads[key]) == body
        directory = RetainedAudiobookManifest.model_validate_json(
            await _read_bytes(case, reads["resources"])
        )
        assert directory.format_version == 2 and directory.physical_audio_count == 2
        assert [track.audio_file for track in directory.tracks] == [
            "10.wav",
            "10.wav",
            "2.ogg",
        ]
        assert [(track.start_time, track.end_time) for track in directory.tracks] == [
            (0.0, 1.5),
            (1.5, 1.5),
            (0.0, None),
        ]
        assert directory.tracks[0].original_subtitle_path == ORIGINAL
        assert directory.tracks[0].subtitle_path == GENERATED
        assert directory.tracks[2].subtitle_path is None
        with monkeypatch.context() as patch:
            patch.setattr(audiobook, "get_audiobook_provider", _forbid)
            patch.setattr(AudiobookProvider, "fetch", _forbid)
            async with AsyncClient(
                transport=ASGITransport(app=_app(case)), base_url="http://test"
            ) as client:
                root = f"/api/content/audiobook/{case.book}"
                for track, key, mime in (
                    (0, "media/000000.wav", "audio/wav"),
                    (1, "media/000000.wav", "audio/wav"),
                    (2, "media/000001.ogg", "audio/ogg"),
                ):
                    full = await client.get(f"{root}/audio?track={track}", headers=AUTH)
                    assert full.status_code == 200, full.text
                    assert full.content == case.bodies[key]
                    assert full.headers["content-type"] == mime
                    assert_private(full)
                    partial = await client.get(
                        f"{root}/audio?track={track}",
                        headers={**AUTH, "Range": "bytes=2-14"},
                    )
                    assert partial.status_code == 206, partial.text
                    assert partial.content == case.bodies[key][2:15]
                    assert (
                        partial.headers["content-range"]
                        == f"bytes 2-14/{len(case.bodies[key])}"
                    )
                for track, revision in (
                    (0, DEFAULT_REVISION),
                    (1, DEFAULT_REVISION),
                    (2, "missing"),
                ):
                    status = await client.get(
                        f"{root}/transcription?track={track}", headers=AUTH
                    )
                    assert status.status_code == 200, status.text
                    assert status.json() == {"subtitle_revision": revision, "job": None}
                # Status and metadata must not initialize private choices.
                assert (await _snapshot(case))["selections"] == before["selections"]
                async with case.sessions() as db:
                    tracks = await get_local_audiobook_tracks(
                        db,
                        user_id="1",
                        book_id=case.book,
                        include_transcription_status=True,
                    )
                assert [t["transcript_status"] for t in tracks] == [
                    "completed",
                    "completed",
                    "none",
                ]
                for track in range(3):
                    for unified in (True, False):
                        response = await client.get(
                            route(case.book, unified=unified, track=track), headers=AUTH
                        )
                        assert response.status_code == 200, response.text
                        assert_private(response)
                        payload = response.json()
                        assert (
                            payload["title"]
                            == "Retained shelf title - " + TITLES[track]
                        )
                        assert payload["blocks"] == [] and payload["full_text"] == ""
                        metadata = payload["metadata"]
                        assert metadata["subtitle_revision"] == (
                            DEFAULT_REVISION if track < 2 else "missing"
                        )
                        assert metadata["audio_file"] == (
                            "10.wav" if track < 2 else "2.ogg"
                        )
                        assert metadata["subtitle_file"] == (
                            "10.srt" if track < 2 else None
                        )
                        assert [t["title"] for t in metadata["tracks"]] == TITLES
                        assert metadata["author"] == "Reviewed author"
                        if track == 1:
                            assert payload["audio_url"].endswith("#t=1.5,1.5")
                        if unified:
                            assert metadata["current_position"] == 0.75
                denied = await client.get(
                    f"{root}/audio", headers={"x-user": "withdrawn"}
                )
                assert denied.status_code == 404
    assert _source_receipts(case) == originals
    assert (await _snapshot(case))["cursors"] == before["cursors"]
    # Reads legitimately initialized two choices. Rollback cannot discard them.
    post_read = await _snapshot(case)
    assert len(post_read["selections"]) == len(after["selections"]) + 2
    with pytest.raises(BookMigrationError) as refused:
        await _run(owner, path, expected, rollback=True)
    assert refused.value.code == "book_migration.database_changed"
    assert await _snapshot(case) == post_read


@pytest.mark.asyncio
async def test_existing_legacy_default_keeps_private_choices_and_rollback_restores_legacy_route(
    audiobook_book, tmp_path, monkeypatch
):
    case = audiobook_book
    await _legacy_default(case, owner_entry=True)
    before, originals = await _snapshot(case), _source_receipts(case)
    owner, path, expected, reviewed = await _review(case, tmp_path)
    _trace_storage(case, monkeypatch)
    assert (await _run(owner, path, expected))["complete"]
    await _assert_active_controls(case, before, reviewed)
    with _without_sources(case):
        async with AsyncClient(
            transport=ASGITransport(app=_app(case)), base_url="http://test"
        ) as client:
            for user, revision, text in (
                ("alice", DEFAULT_REVISION, ""),
                ("bob", PRIVATE_REVISION, PRIVATE_TEXT),
            ):
                result = await client.get(route(case.book), headers={"x-user": user})
                assert result.status_code == 200, result.text
                assert result.json()["metadata"]["subtitle_revision"] == revision
                assert result.json()["full_text"] == text
                if user == "bob":
                    assert result.json()["blocks"][0]["start_time"] == 0.25
                    assert result.json()["blocks"][0]["end_time"] == 3.75
    assert (await _snapshot(case))["selections"] == before["selections"]
    assert (await _run(owner, path, expected, rollback=True))["rolled_back"] == 1
    assert await _snapshot(case) == before
    await _assert_no_maps(case)
    assert _source_receipts(case) == originals
    async with case.sessions() as db:
        assert (
            await resolve_audiobook_media(
                db, user_id="alice", book_id=case.book, purpose="audio", track_index=0
            )
            is None
        )
        assert (
            await resolve_audiobook_bundle(
                db, user_id="alice", book_id=case.book, track_index=0
            )
            is None
        )
    legacy = AudiobookProvider()
    legacy.AUDIOBOOK_DIR = case.root
    monkeypatch.setattr(audiobook, "get_audiobook_provider", lambda: legacy)
    async with AsyncClient(
        transport=ASGITransport(app=_app(case)), base_url="http://test"
    ) as client:
        result = await client.get(
            f"/api/content/audiobook/{case.book}/audio?track=0",
            headers={"x-user": "alice"},
        )
        assert result.status_code == 200, result.text
        assert result.content == case.bodies["media/000000.wav"]
        assert_private(result)
    assert (await _run(owner, path, expected, rollback=True))["rolled_back"] == 1
    assert await _snapshot(case) == before


@pytest.mark.asyncio
async def test_inactive_item_units_choices_and_memberships_remain_exact(
    audiobook_book, tmp_path
):
    case = audiobook_book
    async with case.sessions() as db:
        await db.execute(
            update(SourceItem)
            .where(SourceItem.id == case.item_id)
            .values(status="inactive", updated_at=INSTANT)
        )
        await db.execute(
            update(SourceItemUnit)
            .where(SourceItemUnit.source_item_id == case.item_id)
            .values(status="inactive", updated_at=INSTANT)
        )
        await db.commit()
    before, originals = await _snapshot(case), _source_receipts(case)
    owner, path, expected, _ = await _review(case, tmp_path)
    result = await _run(owner, path, expected)
    assert result["complete"] and result["retained_inactive"] == 1
    assert await _snapshot(case) == before
    async with case.sessions() as db:
        publication = await db.scalar(select(ContentPublication))
        assert publication.state == "prepared" and publication.kind == "audiobook"
        assert await db.get(LibraryEntry, ("1", case.item_id)) is None
        assert (
            await db.scalar(select(func.count()).select_from(ContentPublicationUnit))
            == 3
        )
    async with AsyncClient(
        transport=ASGITransport(app=_app(case)), base_url="http://test"
    ) as client:
        for user in ("1", "alice"):
            denied = await client.get(
                f"/api/content/audiobook/{case.book}/audio", headers={"x-user": user}
            )
            assert denied.status_code == 404
    assert (await _run(owner, path, expected, rollback=True))["rolled_back"] == 1
    assert await _snapshot(case) == before
    await _assert_no_maps(case)
    assert _source_receipts(case) == originals


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change,code",
    [
        ("sql", "book_migration.database_changed"),
        ("unit", "book_migration.database_changed"),
        ("source", "book_migration.database_changed"),
        ("entry", "book_migration.database_changed"),
        ("map", "book_migration.source_changed"),
        ("input", "content.source_changed"),
        ("owner", "book_migration.owner_unavailable"),
        ("selected-history", "book_migration.database_changed"),
        ("unselected-history", "book_migration.database_changed"),
    ],
)
async def test_reviewed_sql_map_owner_and_all_transcript_history_are_fenced(
    audiobook_book, tmp_path, monkeypatch, change, code
):
    case = audiobook_book
    owner, path, expected, _ = await _review(case, tmp_path)
    if change == "map":
        with case.map_path.open("ab") as output:
            output.write(b" ")
    elif change == "input":
        with (case.root / case.book / "10.wav").open("ab") as output:
            output.write(b"changed")
    else:
        async with case.sessions() as db:
            if change == "sql":
                await db.execute(
                    update(SourceItem)
                    .where(SourceItem.id == case.item_id)
                    .values(title="Changed after approval")
                )
            elif change == "unit":
                await db.execute(
                    update(SourceItemUnit)
                    .where(
                        SourceItemUnit.source_item_id == case.item_id,
                        SourceItemUnit.unit_index == 1,
                    )
                    .values(progress_total=1)
                )
            elif change == "source":
                await db.execute(
                    update(ContentSource)
                    .where(ContentSource.source_id == "builtin:audiobook:local")
                    .values(title="Changed source control")
                )
            elif change == "entry":
                await db.execute(
                    update(LibraryEntry)
                    .where(
                        LibraryEntry.user_id == "bob",
                        LibraryEntry.source_item_id == case.item_id,
                    )
                    .values(status="removed", removed_at=LATER)
                )
            elif change == "owner":
                await db.execute(
                    update(User).where(User.id == 1).values(is_active=False)
                )
            elif change == "selected-history":
                await db.execute(
                    update(AudiobookTranscriptSelection)
                    .where(
                        AudiobookTranscriptSelection.user_id == "alice",
                        AudiobookTranscriptSelection.source_revision == OLD_REVISION,
                    )
                    .values(publication_id="alternate-history")
                )
            else:
                await db.execute(
                    update(AudiobookPreparedTranscript)
                    .where(AudiobookPreparedTranscript.id == "unselected-current")
                    .values(storage_key="changed/unselected.srt")
                )
            await db.commit()
    changed = await _snapshot(case)
    monkeypatch.setattr(case.files.storage, "publish", _forbid)
    monkeypatch.setattr(migration_module, "run_in_fresh_process", _forbid)
    with pytest.raises((BookMigrationError, importer.AudiobookImportError)) as error:
        await _run(owner, path, expected)
    assert error.value.code == code
    assert await _snapshot(case) == changed
    await _assert_no_maps(case)


@pytest.mark.asyncio
async def test_current_selected_path_only_nondefault_requires_explicit_conversion(
    audiobook_book, tmp_path
):
    case = audiobook_book
    async with case.sessions() as db:
        await db.execute(
            update(AudiobookTranscriptSelection)
            .where(AudiobookTranscriptSelection.user_id == "bob")
            .values(publication_id="unselected-current")
        )
        await db.commit()
    before = await _snapshot(case)
    owner, path, expected, _ = await _review(case, tmp_path)
    with pytest.raises(importer.AudiobookImportError) as error:
        await _run(owner, path, expected)
    assert error.value.code == "content.retained_selection_requires_conversion"
    assert await _snapshot(case) == before
    await _assert_no_maps(case)
    with BookMigrationJournal(path) as journal:
        assert journal.read()["items"][0]["phase"] == "failed"


@pytest.mark.asyncio
async def test_final_activation_readmits_even_a_changed_historical_private_choice(
    audiobook_book, tmp_path, monkeypatch
):
    case = audiobook_book
    owner, path, expected, _ = await _review(case, tmp_path)
    publish = migration_module.publish_audiobook_candidate
    changed = None

    @asynccontextmanager
    async def change_after_bytes(*args, **kwargs):
        nonlocal changed
        async with publish(*args, **kwargs) as candidate:
            assert case.engine.pool.checkedout() == 0
            async with case.sessions() as db:
                await db.execute(
                    update(AudiobookTranscriptSelection)
                    .where(
                        AudiobookTranscriptSelection.user_id == "alice",
                        AudiobookTranscriptSelection.source_revision == OLD_REVISION,
                    )
                    .values(publication_id="alternate-history")
                )
                await db.commit()
            changed = await _snapshot(case)
            yield candidate

    monkeypatch.setattr(
        migration_module, "publish_audiobook_candidate", change_after_bytes
    )
    with pytest.raises(BookMigrationError) as error:
        await _run(owner, path, expected)
    assert error.value.code == "book_migration.database_changed"
    assert changed is not None and await _snapshot(case) == changed
    await _assert_no_maps(case)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "rollback", [False, True], ids=["apply-progress", "rollback-progress"]
)
async def test_committed_sql_recovers_lost_journal_progress_without_repreparation(
    audiobook_book, tmp_path, monkeypatch, rollback
):
    case = audiobook_book
    await _legacy_default(case)
    before = await _snapshot(case)
    owner, path, expected, reviewed = await _review(case, tmp_path)
    if rollback:
        assert (await _run(owner, path, expected))["complete"]
    with BookMigrationJournal(path) as journal:
        write = journal.write
        interrupted = False

        def lose_progress(state):
            nonlocal interrupted
            if not interrupted and state["items"][0]["phase"] == (
                "rolled_back" if rollback else "completed"
            ):
                interrupted = True
                raise OSError("synthetic lost postcommit journal progress")
            return write(state)

        monkeypatch.setattr(journal, "write", lose_progress)
        with pytest.raises(OSError, match="synthetic lost postcommit"):
            await owner.run(
                journal,
                expected_fingerprint=expected,
                acknowledge_offline=True,
                rollback=rollback,
            )
    assert interrupted
    committed = await _snapshot(case)
    if rollback:
        assert committed == before
        await _assert_no_maps(case)
    else:
        await _assert_active_controls(case, before, reviewed)
    monkeypatch.setattr(case.files.storage, "publish", _forbid)
    monkeypatch.setattr(migration_module, "run_in_fresh_process", _forbid)
    monkeypatch.setattr(migration_module, "publish_audiobook_candidate", _forbid)
    result = await _run(owner, path, expected, rollback=rollback)
    assert result["rolled_back" if rollback else "completed"] == 1
    assert await _snapshot(case) == committed
    if not rollback:
        assert (await _run(owner, path, expected, rollback=True))["rolled_back"] == 1
        assert await _snapshot(case) == before
        await _assert_no_maps(case)


@pytest.mark.asyncio
async def test_retained_v2_receipt_only_rebuild_keeps_public_defaults_units_and_private_choices(
    audiobook_book, tmp_path, monkeypatch
):
    case = audiobook_book
    await _legacy_default(case)
    owner, path, expected, _ = await _review(case, tmp_path)
    assert (await _run(owner, path, expected))["complete"]
    before = await _snapshot(case)
    async with case.sessions() as db:
        publication = await db.scalar(select(ContentPublication))
        old_publication = publication.id
        keys = list(
            await db.scalars(
                select(ContentPublicationResource.resource_key).where(
                    ContentPublicationResource.publication_id == publication.id
                )
            )
        )
        resources = tuple(
            [
                await resolve_content_resource(
                    db, user_id="alice", item_id=case.item_id, resource_key=key
                )
                for key in keys
            ]
        )
    source = rebuild.ManagedRebuildInput(
        item_id=case.item_id,
        item_key=case.book,
        kind="audiobook",
        source_format=None,
        filename="reviewed-edition",
        epub_item_key=None,
        title="Retained shelf title",
        converter_version=None,
        resources=resources,
    )
    calls = _trace_storage(case, monkeypatch)
    operation = "rebuild:" + "9" * 32
    with _without_sources(case):
        async with rebuild.prepare_managed_rebuild(
            case.files,
            case.sessions,
            operation_key=operation,
            source=source,
            config=settings,
        ) as candidate:
            assert isinstance(candidate.manifest, RetainedAudiobookManifest)
            assert candidate.manifest.tracks[0].subtitle_revision == DEFAULT_REVISION
            assert candidate.manifest.tracks[0].original_subtitle_path == ORIGINAL
            assert candidate.manifest.tracks[0].subtitle_path == GENERATED
            assert [
                (track.start_time, track.end_time)
                for track in candidate.manifest.tracks
            ] == [(0.0, 1.5), (1.5, 1.5), (0.0, None)]
            assert await _snapshot(case) == before
            async with case.sessions() as db:
                if db.get_bind().dialect.name == "sqlite":
                    await begin_sqlite_write(db)
                await importer.activate_managed_audiobook_index(
                    db,
                    item_id=case.item_id,
                    candidate=candidate,
                    expected_index_fingerprint=OLD_INDEX,
                )
                rebuilt = await prepare_content_publication(
                    db,
                    item_id=case.item_id,
                    operation_key=operation,
                    spec=candidate.spec,
                )
                await activate_content_publication(
                    db, item_id=case.item_id, publication_id=rebuilt, user_id=None
                )
                await db.commit()
        assert rebuilt != old_publication
        after = await _snapshot(case)
        for key in (
            "sources",
            "units",
            "entries",
            "transcripts",
            "selections",
            "cursors",
        ):
            assert after[key] == before[key]
        async with case.sessions() as db:
            assert (await db.get(ContentPublication, rebuilt)).state == "active"
            assert (
                await db.get(ContentPublication, old_publication)
            ).state == "retired"
            default = await db.get(AudiobookPreparedTranscript, "legacy-default")
            assert default.transcript_revision == DEFAULT_REVISION
            assert default.language == "en-US" and default.created_at == INSTANT
        with monkeypatch.context() as patch:
            patch.setattr(audiobook, "get_audiobook_provider", _forbid)
            patch.setattr(AudiobookProvider, "fetch", _forbid)
            async with AsyncClient(
                transport=ASGITransport(app=_app(case)), base_url="http://test"
            ) as client:
                for user, revision, text in (
                    ("alice", DEFAULT_REVISION, ""),
                    ("bob", PRIVATE_REVISION, PRIVATE_TEXT),
                ):
                    result = await client.get(
                        route(case.book), headers={"x-user": user}
                    )
                    assert result.status_code == 200, result.text
                    assert result.json()["full_text"] == text
                    assert result.json()["metadata"]["subtitle_revision"] == revision
                audio = await client.get(
                    f"/api/content/audiobook/{case.book}/audio?track=1",
                    headers={"x-user": "alice", "Range": "bytes=0-43"},
                )
                assert (
                    audio.status_code == 206
                    and audio.content == case.bodies["media/000000.wav"][:44]
                )
    assert "open_read" in calls
    assert (await _snapshot(case))["selections"] == before["selections"]
