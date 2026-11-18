# ruff: noqa: F811 -- shared parameterized SQL/storage fixtures.
"""Rebuild real publications after deleting every original preparation input.

SQLite/local/fake-S3 is credential-free; the reused SQL fixture also supports the
separately opted-in PostgreSQL gate. Converter output alone is controlled below;
these tests do not qualify a real proprietary-book converter or remote provider.
"""

import asyncio
from collections import Counter
from dataclasses import replace
import hashlib
import os
import shutil
import threading
import time

import psutil
import pytest
import pytest_asyncio
from sqlalchemy import select

from app.config import settings
from app.models.content.audiobook_transcript_orm import AudiobookTranscriptSelection
from app.models.content.content_orm import SourceItemUnit
from app.models.core.managed_storage_orm import ManagedObjectPublication
from app.services.content.core.content_payloads import (
    get_source_item_content,
    source_unit_content_options,
)
from app.services.content.core.content_publications import resolve_content_resource
from app.services.content.index import managed_rebuild_preparation as rebuild
from app.services.content.reading.epub_import_publication import publish_epub_candidate
from app.services.content_providers.epub.artifact_codec import canonical_json_bytes
from app.services.core import process_isolation
from app.services.core.managed_storage import StorageError, fingerprint
from tests.integration import test_audiobook_managed_import as audio_import
from tests.integration import test_comic_managed_import as comic_import
from tests.integration import test_epub_managed_import as epub_import
from tests.integration import test_pdf_managed_import as pdf_import
from tests.integration.test_audiobook_managed_import import (
    publications as audio_publications,  # noqa: F401
)
from tests.helpers.content_publications import (
    publications as base_publications,  # noqa: F401
)
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.test_epub_import_builder import image_book

pytestmark = pytest.mark.integration
_OPERATION = "rebuild:" + "a" * 32
_CONVERTED_ORIGINAL = b"synthetic already-accepted proprietary book bytes"


@pytest_asyncio.fixture(loop_scope="function")
async def publications(audio_publications):
    files, _, _, _ = audio_publications
    # Same shared disk default as the App, including transcript normalization.
    files.workspaces.budget.total_bytes = 4 * 1024**3
    yield audio_publications
    _assert_drained(files)


def _assert_drained(files):
    assert files.workspaces.budget.used_bytes == 0
    assert not files.workspaces._owned
    assert not files._readers
    assert files.work._admitted == files.work._resources == 0
    assert files.read_cache.used_bytes == 0


async def _state(sessions, item_id):
    async with sessions() as db:
        item = await get_source_item_content(db, item_id)
        units = list(
            await db.scalars(
                select(SourceItemUnit)
                .where(SourceItemUnit.source_item_id == item_id)
                .order_by(SourceItemUnit.unit_index)
                .options(source_unit_content_options())
            )
        )
        return (
            (
                item.id,
                item.item_id,
                item.checksum,
                item.status,
                item.active_epub_artifact_key,
                dict(item.detail_json),
            ),
            tuple(
                (unit.id, unit.source_id, unit.unit_index, dict(unit.detail_json))
                for unit in units
            ),
        )


async def _seed(publications, tmp_path, kind):
    files, sessions, ids, _ = publications
    inputs = tmp_path / "preparation-inputs"
    inputs.mkdir()
    if kind in {"epub", "converted"}:
        original, _, identity, output = await epub_import.prepare_input(
            publications, inputs
        )
        scope = epub_import.publication_scope(publications, original, identity, output)
        if kind == "converted":
            accepted = inputs / "original.mobi"
            accepted.write_bytes(_CONVERTED_ORIGINAL)
            scope = publish_epub_candidate(
                files,
                sessions,
                operation_key="conversion",
                original_path=accepted,
                original_identity=fingerprint(accepted),
                original_media_type="application/x-mobipocket-ebook",
                render_path=original,
                output_dir=output,
            )
        activator = epub_import.activate
    elif kind == "pdf":
        original, output, summary = await pdf_import.candidate_input(
            publications, inputs
        )
        scope = pdf_import.publish_scope(publications, original, output, summary)
        activator = pdf_import.activate
    elif kind.startswith("comic"):
        shape = kind.removeprefix("comic-") if kind != "comic" else "zip"
        original, output, summary, _ = await comic_import.candidate_input(
            publications, inputs, shape
        )
        scope = comic_import.publish_scope(publications, original, output, summary)
        activator = comic_import.activate
    else:
        shape = (
            "m4b-subtitle"
            if kind == "m4b-subtitle"
            else "retained-empty"
            if kind == "audiobook-empty"
            else "folder"
        )
        work, summary = await audio_import.candidate_input(publications, inputs, shape)
        scope = audio_import.publish_scope(publications, work, summary)
        activator = audio_import.activate
    async with scope as candidate:
        publication_id = await activator(sessions, ids[1], candidate)
        spec = candidate.spec
        manifest = getattr(candidate, "manifest", None)
        epub_key = candidate.index.source_item_id if spec.kind == "epub" else None
        filename = (
            candidate.index.filename
            if spec.kind == "epub"
            else manifest.metadata.filename
            if spec.kind in {"pdf", "comic"}
            else "accepted-directory"
        )
        title = (
            candidate.index.title
            if spec.kind == "epub"
            else manifest.metadata.title
            if spec.kind in {"pdf", "comic"}
            else manifest.title
        )
    async with sessions() as db:
        item = await get_source_item_content(db, ids[1])
        if kind == "converted":
            item.checksum = "sha256:" + fingerprint(accepted).sha256
            item.detail_json = {
                **item.detail_json,
                "source_format": "mobi",
                "managed_converter_version": rebuild.conversion.LOCAL_BOOK_MATERIALIZATION_VERSION,
            }
            await db.commit()
        roles = {
            "epub": {"source", "render_input"},
            "pdf": {"source"},
            "comic": {"source"},
            "audiobook": {"source", "audio", "subtitle", "cover", "resource_manifest"},
        }[spec.kind]
        reads = tuple(
            [
                await resolve_content_resource(
                    db, user_id="alice", item_id=item.id, resource_key=resource.key
                )
                for resource in spec.resources
                if resource.role in roles
            ]
        )
        source = rebuild.ManagedRebuildInput(
            item_id=item.id,
            item_key=item.item_id,
            kind=spec.kind,
            source_format=item.detail_json.get("source_format"),
            filename=filename,
            epub_item_key=epub_key,
            title=title or item.title,
            converter_version=item.detail_json.get("managed_converter_version"),
            resources=reads,
        )
        if spec.kind == "audiobook":
            unit = await db.scalar(
                select(SourceItemUnit)
                .where(
                    SourceItemUnit.source_item_id == item.id,
                    SourceItemUnit.unit_index == 0,
                )
                .options(source_unit_content_options())
            )
            publication = unit.detail_json["imported_transcript_publication_id"]
            assert publication
            db.add(
                AudiobookTranscriptSelection(
                    user_id="alice",
                    book_id=item.item_id,
                    track_id=unit.detail_json["track_id"],
                    source_revision=spec.revision,
                    publication_id=publication,
                    language="und",
                )
            )
            await db.commit()
    expected = {
        read.resource.key: await comic_import.read_resource(files, read)
        for read in reads
    }
    shutil.rmtree(inputs)
    assert not inputs.exists()
    return source, spec, publication_id, activator, expected, manifest


def _trace_byte_work(files, sessions, monkeypatch):
    reads = []
    pool = sessions.kw["bind"].pool
    for name in ("open_read", "publish", "verify"):
        original = getattr(files.storage, name)

        def checked(*args, _name=name, _original=original, **kwargs):
            assert pool.checkedout() == 0
            if _name == "open_read":
                reads.append((args[0].sha256, args[0].size_bytes))
            return _original(*args, **kwargs)

        monkeypatch.setattr(files.storage, name, checked)
    native = rebuild.run_in_fresh_process

    async def checked_native(*args, **kwargs):
        assert pool.checkedout() == 0
        assert kwargs["workspace"].root.is_dir()
        return await native(*args, **kwargs)

    monkeypatch.setattr(rebuild, "run_in_fresh_process", checked_native)
    return reads


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "kind",
    [
        "epub",
        "pdf",
        "comic",
        "comic-prepared",
        "comic-rar",
        "audiobook",
        "audiobook-empty",
        "m4b-subtitle",
    ],
)
async def test_receipt_only_rebuild_activates_stable_items_units_and_bytes(
    publications, tmp_path, monkeypatch, kind
):
    files, sessions, ids, _ = publications
    source, spec, old_publication, activate, expected, manifest = await _seed(
        publications, tmp_path, kind
    )
    before = await _state(sessions, ids[1])
    reads = _trace_byte_work(files, sessions, monkeypatch)
    if source.kind == "audiobook":

        def forbidden(*args, **kwargs):
            pytest.fail("rebuild must not revalidate, naturally sort or reprobe audio")

        monkeypatch.setattr(audio_import, "validate_audiobook_package", forbidden)
        from app.services.content.upload import audiobook_validation

        monkeypatch.setattr(audiobook_validation, "_inspect_audio", forbidden)
    async with rebuild.prepare_managed_rebuild(
        files, sessions, operation_key=_OPERATION, source=source, config=settings
    ) as candidate:
        assert await _state(sessions, ids[1]) == before
        assert files.workspaces.budget.used_bytes > 0
        assert files.read_cache.used_bytes > 0
        assert candidate.spec.units == spec.units
        if source.kind == "epub":
            assert candidate.index.source_item_id == source.epub_item_key
            assert candidate.index.filename == source.filename
            assert all(
                "_migration_sentence_texts" not in entry
                for entry in candidate.index.entries
            )
        if source.kind == "audiobook":
            assert candidate.manifest.fingerprint == manifest.fingerprint
            assert candidate.manifest.components == manifest.components
            assert candidate.manifest.tracks == manifest.tracks
        previous = spec.revision if source.kind == "epub" else spec.build_fingerprint
        await activate(
            sessions, ids[1], candidate, previous=previous, operation=_OPERATION
        )
    assert Counter(reads) == Counter(
        {
            (read.object_sha256, read.object_size): 1
            for read in source.resources
            if read.object_size  # Verified zero-byte originals need no provider body.
        }
    )
    _assert_drained(files)
    after = await _state(sessions, ids[1])
    assert after[0][:3] == before[0][:3]
    assert [unit[:3] for unit in after[1]] == [unit[:3] for unit in before[1]]
    async with sessions() as db:
        snapshots = [
            await resolve_content_resource(
                db, user_id="alice", item_id=ids[1], resource_key=key
            )
            for key in expected
        ]
        selections = list(await db.scalars(select(AudiobookTranscriptSelection)))
        if source.kind == "audiobook":
            assert len(selections) == 1
            assert (
                selections[0].publication_id
                == before[1][0][3]["imported_transcript_publication_id"]
            )
            assert after[1] == before[1]
        else:
            assert not selections
        assert set(await db.scalars(select(ManagedObjectPublication.state))) == {
            "released"
        }
    for read in snapshots:
        assert (
            await comic_import.read_resource(files, read) == expected[read.resource.key]
        )
    _assert_drained(files)


@pytest.mark.asyncio
@pytest.mark.parametrize("migration", [False, True])
async def test_parser_only_converted_book_uses_retained_render_not_original(
    publications, tmp_path, monkeypatch, migration
):
    files, sessions, _, _ = publications
    source, spec, _, _, expected, _ = await _seed(publications, tmp_path, "converted")
    source = replace(source, include_migration_texts=migration)
    reads = _trace_byte_work(files, sessions, monkeypatch)
    async with rebuild.prepare_managed_rebuild(
        files, sessions, operation_key=_OPERATION, source=source, config=settings
    ) as candidate:
        assert candidate.spec.units == spec.units
        assert candidate.index.filename == source.filename
        assert all(
            ("_migration_sentence_texts" in entry) == migration
            for entry in candidate.index.entries
        )
        old = {read.resource.key: read for read in source.resources}
        new = {resource.key: resource for resource in candidate.spec.resources}
        assert new["source"].object_id == old["source"].resource.object_id
        assert new["render"].object_id == old["render"].resource.object_id
        assert expected["source"] == _CONVERTED_ORIGINAL
        assert (
            candidate.index.render_sha256
            == hashlib.sha256(expected["render"]).hexdigest()
        )
    assert len(reads) == 2
    _assert_drained(files)


def _controlled_converter(original, render, **kwargs):
    assert original.read_bytes() == _CONVERTED_ORIGINAL
    image_book(render)
    with render.open("ab") as output:
        output.write(b"new controlled converter build")


def _controlled_converter_worker(build):
    # Fresh process, real EPUB parser and publication. Only converter output is
    # synthetic, not proof of Calibre/proprietary-book format qualification.
    rebuild._convert = _controlled_converter
    return build()


@pytest.mark.asyncio
async def test_converter_change_retains_original_and_does_not_download_old_render(
    publications, tmp_path, monkeypatch
):
    files, sessions, _, _ = publications
    source, _, _, _, _, _ = await _seed(publications, tmp_path, "converted")
    source = replace(source, converter_version=0, include_migration_texts=True)
    reads = _trace_byte_work(files, sessions, monkeypatch)
    native = rebuild.run_in_fresh_process

    async def convert(build, **kwargs):
        assert build.keywords["convert"] is True
        return await native(_controlled_converter_worker, build, **kwargs)

    monkeypatch.setattr(rebuild, "run_in_fresh_process", convert)
    async with rebuild.prepare_managed_rebuild(
        files, sessions, operation_key=_OPERATION, source=source, config=settings
    ) as candidate:
        old = {read.resource.key: read.resource.object_id for read in source.resources}
        new = {
            resource.key: resource.object_id for resource in candidate.spec.resources
        }
        assert new["source"] == old["source"]
        assert new["render"] != old["render"]
        assert candidate.index.source_item_id == source.epub_item_key
        assert all(
            "_migration_sentence_texts" in entry for entry in candidate.index.entries
        )
    assert reads == [
        (hashlib.sha256(_CONVERTED_ORIGINAL).hexdigest(), len(_CONVERTED_ORIGINAL))
    ]
    _assert_drained(files)


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["disk", "memory", "receipt", "activation"])
async def test_refusal_or_failed_activation_leaves_existing_publication_untouched(
    publications, tmp_path, monkeypatch, failure
):
    files, sessions, ids, _ = publications
    source, _, old_publication, _, _, _ = await _seed(publications, tmp_path, "pdf")
    before = await _state(sessions, ids[1])
    reads = _trace_byte_work(files, sessions, monkeypatch)
    if failure == "disk":
        files.workspaces.budget.total_bytes = 1024
    elif failure == "memory":
        native = rebuild.run_in_fresh_process

        async def refuse_after_build(*args, **kwargs):
            summary = await native(*args, **kwargs)
            files.read_cache._total = 1
            return summary

        monkeypatch.setattr(rebuild, "run_in_fresh_process", refuse_after_build)
    elif failure == "receipt":
        source = replace(
            source, resources=(replace(source.resources[0], object_sha256="0" * 64),)
        )
    with pytest.raises((StorageError, RuntimeError)):
        async with rebuild.prepare_managed_rebuild(
            files, sessions, operation_key=_OPERATION, source=source, config=settings
        ):
            assert failure == "activation"
            raise RuntimeError("parent refuses fenced activation")
    assert await _state(sessions, ids[1]) == before
    async with sessions() as db:
        assert (
            await resolve_content_resource(
                db, user_id="alice", item_id=ids[1], resource_key="document"
            )
        ).publication_id == old_publication
        assert not set(await db.scalars(select(ManagedObjectPublication.state))) & {
            "ready",
            "pending",
        }
    assert len(reads) == (0 if failure == "disk" else 1)
    _assert_drained(files)


@pytest.mark.asyncio
async def test_audio_component_receipts_must_match_strict_retained_directory(
    publications, tmp_path, monkeypatch
):
    files, sessions, ids, _ = publications
    source, _, _, _, _, _ = await _seed(publications, tmp_path, "audiobook")
    before = await _state(sessions, ids[1])
    media = next(
        read.resource.object_id
        for read in source.resources
        if read.resource.role == "audio"
    )
    source = replace(
        source,
        resources=tuple(
            replace(read, object_sha256="0" * 64)
            if read.resource.object_id == media
            else read
            for read in source.resources
        ),
    )
    reads = _trace_byte_work(files, sessions, monkeypatch)
    with pytest.raises(StorageError, match="storage.integrity_failed"):
        async with rebuild.prepare_managed_rebuild(
            files, sessions, operation_key=_OPERATION, source=source, config=settings
        ):
            pytest.fail("unbound component accepted")
    assert len(reads) == 1  # Directory only, no guessed/probed replacement audio.
    assert await _state(sessions, ids[1]) == before
    _assert_drained(files)


def _changed_pdf_directory(output, summary):
    manifest = rebuild.pdf.load_pdf_import_candidate(output, summary)
    manifest = manifest.model_copy(update={"build_fingerprint": "b" * 64})
    encoded = canonical_json_bytes(manifest.model_dump(mode="json"))
    (output / rebuild.pdf.PDF_MANIFEST_NAME).write_bytes(encoded)
    return replace(
        summary,
        manifest_sha256=hashlib.sha256(encoded).hexdigest(),
        manifest_size=len(encoded),
    )


def _change_pdf_build(files, monkeypatch):
    native = rebuild.run_in_fresh_process

    async def changed(build, **kwargs):
        summary = await native(build, **kwargs)
        return await files.work.run(_changed_pdf_directory, build.args[1], summary)

    monkeypatch.setattr(rebuild, "run_in_fresh_process", changed)


@pytest.mark.asyncio
@pytest.mark.parametrize("phase", ["read", "publish", "cleanup"])
async def test_repeated_cancellation_drains_real_storage_ownership(
    publications, tmp_path, monkeypatch, phase
):
    files, sessions, ids, _ = publications
    source, _, _, _, _, _ = await _seed(publications, tmp_path, "pdf")
    before = await _state(sessions, ids[1])
    _trace_byte_work(files, sessions, monkeypatch)
    entered, release = threading.Event(), threading.Event()
    if phase == "publish":
        _change_pdf_build(files, monkeypatch)
    owner = files.workspaces if phase == "cleanup" else files.storage
    method = {"read": "open_read", "publish": "publish", "cleanup": "_delete"}[phase]
    original = getattr(owner, method)
    owned_paths = []

    def blocked(*args, **kwargs):
        assert sessions.kw["bind"].pool.checkedout() == 0
        owned_paths.extend(files.workspaces._owned)
        assert owned_paths and all(path.exists() for path in owned_paths)
        entered.set()
        assert release.wait(20)
        return original(*args, **kwargs)

    monkeypatch.setattr(owner, method, blocked)

    async def prepare():
        async with rebuild.prepare_managed_rebuild(
            files, sessions, operation_key=_OPERATION, source=source, config=settings
        ):
            pass

    task = asyncio.create_task(prepare())
    try:
        assert await asyncio.to_thread(entered.wait, 30)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert files.workspaces.budget.used_bytes > 0
        assert all(path.exists() for path in owned_paths)
        assert await _state(sessions, ids[1]) == before
    finally:
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert all(not path.exists() for path in owned_paths)
    assert await _state(sessions, ids[1]) == before
    _assert_drained(files)


def _paused_native(marker):
    pid = os.getpid()
    pending_marker = marker.with_name(f"{marker.name}.{pid}.tmp")
    pending_marker.write_text(str(pid), encoding="ascii")
    pending_marker.replace(marker)
    time.sleep(60)


@pytest.mark.asyncio
async def test_native_tree_and_workspace_survive_cancel_until_physical_drain(
    publications, tmp_path, monkeypatch
):
    files, sessions, ids, _ = publications
    source, _, _, _, _, _ = await _seed(publications, tmp_path, "pdf")
    before = await _state(sessions, ids[1])
    entered, release = threading.Event(), threading.Event()
    marker = tmp_path / "native-started"
    native = rebuild.run_in_fresh_process
    cleanup = process_isolation._cleanup_bounded_process

    async def paused(build, **kwargs):
        assert sessions.kw["bind"].pool.checkedout() == 0
        return await native(_paused_native, marker, **kwargs)

    def blocked_cleanup(*args):
        entered.set()
        assert release.wait(20)
        return cleanup(*args)

    monkeypatch.setattr(rebuild, "run_in_fresh_process", paused)
    monkeypatch.setattr(process_isolation, "_cleanup_bounded_process", blocked_cleanup)

    async def prepare():
        async with rebuild.prepare_managed_rebuild(
            files, sessions, operation_key=_OPERATION, source=source, config=settings
        ):
            pytest.fail("paused native work returned")

    task = asyncio.create_task(prepare())
    try:
        async with asyncio.timeout(30):
            while not marker.exists():
                await asyncio.sleep(0.02)
        pid = int(marker.read_text(encoding="ascii"))
        task.cancel()
        assert await asyncio.to_thread(entered.wait, 10)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done() and psutil.pid_exists(pid)
        assert files.workspaces.budget.used_bytes > 0
        assert all(path.exists() for path in files.workspaces._owned)
        assert await _state(sessions, ids[1]) == before
    finally:
        release.set()
        if not task.done():
            task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert not psutil.pid_exists(pid)
    _assert_drained(files)


@pytest.mark.asyncio
async def test_failed_new_receipt_has_one_provider_attempt_and_preserves_old(
    publications, tmp_path, monkeypatch
):
    files, sessions, ids, _ = publications
    source, _, _, _, _, _ = await _seed(publications, tmp_path, "pdf")
    before = await _state(sessions, ids[1])
    _trace_byte_work(files, sessions, monkeypatch)
    _change_pdf_build(files, monkeypatch)
    calls = 0

    def fail(*args, **kwargs):
        nonlocal calls
        assert sessions.kw["bind"].pool.checkedout() == 0
        calls += 1
        raise StorageError("storage.provider_unavailable")

    monkeypatch.setattr(files.storage, "publish", fail)
    with pytest.raises(StorageError):
        async with rebuild.prepare_managed_rebuild(
            files, sessions, operation_key=_OPERATION, source=source, config=settings
        ):
            pytest.fail("failed publication yielded")
    assert calls == 1
    assert await _state(sessions, ids[1]) == before
    _assert_drained(files)
