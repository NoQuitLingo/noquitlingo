from __future__ import annotations

import asyncio
import os

import pytest

from app.core.datetime_utils import utc_now
from app.models.content.content_upload_orm import ContentUploadAsset
from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.upload.validation import (
    UploadValidationResult,
    build_metadata_opf,
)
from tests.helpers.content_upload_fixtures import (
    create_content_upload_runtime,
    memory_upload,
    wait_for_upload_status,
)


@pytest.fixture
async def runtime(tmp_path):
    created = await create_content_upload_runtime(tmp_path)
    try:
        yield created
    finally:
        await created.close()


async def _accept_without_processing(runtime, payload=b"recoverable-bytes"):
    module = runtime.module(schedule_background=False)
    return await module.accept(
        user_id="owner",
        upload=memory_upload("book.epub", payload),
    )


async def _set_status(runtime, asset_id: str, status: str) -> None:
    async with runtime.session_factory() as db:
        asset = await db.get(ContentUploadAsset, asset_id)
        asset.status = status
        asset.processing_started_at = utc_now()
        await db.commit()


async def _publish_staged(runtime, asset_id: str):
    async with runtime.session_factory() as db:
        asset = await db.get(ContentUploadAsset, asset_id)
        sha256 = asset.sha256
        format_name = asset.format
    published = runtime.store.publish(
        runtime.store.staged_path(asset_id),
        asset_id=asset_id,
        sha256=sha256,
        format_name=format_name,
        metadata_opf=build_metadata_opf(title="Recovered Book", sha256=sha256),
    )
    async with runtime.session_factory() as db:
        asset = await db.get(ContentUploadAsset, asset_id)
        asset.storage_rel_path = published.storage_rel_path
        asset.public_title = "Recovered Book"
        await db.commit()
    return published


async def _seed_indexed_source_item(runtime, asset_id: str) -> SourceItem:
    async with runtime.session_factory() as db:
        asset = await db.get(ContentUploadAsset, asset_id)
        source = ContentSource(
            source_id="builtin:reading:local",
            source_type="reading",
            title="Local Reading Library",
            detail_json={"provider": "builtin_local"},
            status="active",
        )
        db.add(source)
        await db.flush()
        item = SourceItem(
            source_db_id=source.id,
            item_id="recovered-book",
            title="Recovered Book",
            item_type="book",
            size_bytes=asset.size_bytes,
            checksum=f"sha256:{asset.sha256}",
            active_epub_artifact_key="artifact-key",
            status="processing",
            capabilities_json={"reading": "native"},
            detail_json={
                "index_status": "indexed",
                "source_format": "epub",
                "ingest_origin": "user_upload",
                "upload_asset_sha256": asset.sha256,
                "library_rel_path": asset.storage_rel_path,
            },
            resources_json={},
        )
        db.add(item)
        await db.flush()
        db.add(
            SourceItemUnit(
                source_item_id=item.id,
                source_id="epub:recovered-book:0",
                source_type="epub",
                unit_index=0,
                title="Chapter 1",
                progress_unit="sentence",
                progress_total=1,
                status="active",
            )
        )
        await db.commit()
        return item


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["queued", "validating", "publishing"])
async def test_recovery_reschedules_verified_staged_upload(runtime, status):
    accepted = await _accept_without_processing(runtime)
    await _set_status(runtime, accepted.asset_id, status)

    validating = asyncio.Event()
    release_validation = asyncio.Event()
    processing_task = None

    async def reject(_path, _filename):
        nonlocal processing_task
        processing_task = asyncio.current_task()
        assert runtime.engine.pool.checkedout() == 0
        validating.set()
        await release_validation.wait()
        return UploadValidationResult(error_code="content_upload.invalid_epub")

    module = runtime.module(
        validation_runner=reject,
        index_runner=lambda: None,
        schedule_background=True,
    )
    try:
        assert await module.resume_pending() == 1
        async with asyncio.timeout(2):
            await validating.wait()
            # Read while external validation is held, not while a legitimate SQL
            # commit races the fixture's deliberately tiny checkout deadline.
            pending = await module.get(user_id="owner", upload_id=accepted.upload_id)
            assert pending.status == "validating"
            assert runtime.engine.pool.checkedout() == 0
            release_validation.set()
            assert processing_task is not None
            await asyncio.shield(processing_task)
            result = await module.get(user_id="owner", upload_id=accepted.upload_id)

        assert result.status == "failed"
        assert result.error is not None
        assert result.error.code == "content_upload.invalid_epub"
    finally:
        release_validation.set()
        await module.shutdown()


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["queued", "validating", "publishing", "indexing"])
async def test_recovery_fails_missing_bytes_closed(runtime, status):
    accepted = await _accept_without_processing(runtime)
    runtime.store.delete_staged(runtime.store.staged_path(accepted.asset_id))
    await _set_status(runtime, accepted.asset_id, status)
    module = runtime.module(schedule_background=True)

    scheduled = await module.resume_pending()
    result = await module.get(user_id="owner", upload_id=accepted.upload_id)

    assert scheduled == 0
    assert result.status == "failed"
    assert result.error is not None
    assert result.error.code == "content_upload.storage_failed"
    assert result.error.retryable is True


@pytest.mark.asyncio
async def test_recovery_rejects_tampered_published_bytes(runtime):
    accepted = await _accept_without_processing(runtime)
    published = await _publish_staged(runtime, accepted.asset_id)
    original_size = published.file_path.stat().st_size
    published.file_path.write_bytes(b"x" * original_size)
    await _set_status(runtime, accepted.asset_id, "indexing")
    module = runtime.module(schedule_background=True)

    assert await module.resume_pending() == 0
    result = await module.get(user_id="owner", upload_id=accepted.upload_id)

    assert result.status == "failed"
    assert result.error is not None
    assert result.error.code == "content_upload.storage_failed"
    assert result.error.retryable is False
    assert not published.file_path.exists()


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["publishing", "indexing"])
async def test_recovery_completes_already_indexed_publication_without_rebuild(
    runtime,
    status,
):
    accepted = await _accept_without_processing(runtime)
    await _publish_staged(runtime, accepted.asset_id)
    await _set_status(runtime, accepted.asset_id, status)
    item = await _seed_indexed_source_item(runtime, accepted.asset_id)
    index_calls = 0

    async def must_not_index():
        nonlocal index_calls
        index_calls += 1
        raise AssertionError("already indexed upload should reconcile directly")

    module = runtime.module(
        index_runner=must_not_index,
        schedule_background=True,
    )

    scheduled = await module.resume_pending()
    result = await module.get(user_id="owner", upload_id=accepted.upload_id)

    assert scheduled == 0
    assert index_calls == 0
    assert result.status == "ready"
    assert result.item_id == "recovered-book"
    async with runtime.session_factory() as db:
        recovered_item = await db.get(SourceItem, item.id)
        asset = await db.get(ContentUploadAsset, accepted.asset_id)
    assert recovered_item.status == "active"
    assert asset.storage_rel_path is not None
    assert asset.processing_started_at is None


@pytest.mark.asyncio
async def test_one_recovery_failure_does_not_block_unrelated_upload(
    runtime,
    monkeypatch,
):
    first = await _accept_without_processing(runtime, payload=b"first-bytes")
    second = await runtime.module(schedule_background=False).accept(
        user_id="owner",
        upload=memory_upload("second.epub", b"second-bytes"),
    )
    async with runtime.session_factory() as db:
        first_sha256 = (await db.get(ContentUploadAsset, first.asset_id)).sha256

    original_find = runtime.store.find_published

    def fail_first(*, sha256, format_name):
        if sha256 == first_sha256:
            raise OSError("synthetic recovery failure")
        return original_find(sha256=sha256, format_name=format_name)

    monkeypatch.setattr(runtime.store, "find_published", fail_first)

    async def reject(_path, _filename):
        return UploadValidationResult(error_code="content_upload.invalid_epub")

    module = runtime.module(
        validation_runner=reject,
        schedule_background=True,
    )
    scheduled = await module.resume_pending()
    first_result = await module.get(user_id="owner", upload_id=first.upload_id)
    second_result = await wait_for_upload_status(
        module,
        user_id="owner",
        upload_id=second.upload_id,
        expected={"failed"},
    )

    assert scheduled == 1
    assert first_result.status == "failed"
    assert second_result.status == "failed"
    assert not runtime.store.staged_path(first.asset_id).exists()
    await module.shutdown()


@pytest.mark.asyncio
async def test_recovery_protects_and_resumes_fresh_generation_token(runtime):
    import time

    first = await _accept_without_processing(runtime)
    owner = runtime.module(schedule_background=False)
    await owner._mark_failed(
        first.asset_id,
        "content_upload.storage_failed",
        retryable=True,
        processing_id=first.asset_id,
    )
    runtime.store.delete_staged(runtime.store.staged_path(first.asset_id))
    repeated = await owner.accept(
        user_id="owner", upload=memory_upload("book.epub", b"recoverable-bytes")
    )
    async with runtime.session_factory() as db:
        operation = (await db.get(ContentUploadAsset, first.asset_id)).processing_id
    assert repeated.asset_id == first.asset_id and operation != first.asset_id
    staged = runtime.store.staged_path(operation)
    stale = time.time() - 3600
    os.utime(staged, (stale, stale))

    async def reject(path, filename):
        assert path == staged and path.read_bytes() == b"recoverable-bytes"
        return UploadValidationResult(error_code="content_upload.invalid_epub")

    recovered = runtime.module(validation_runner=reject, schedule_background=True)
    try:
        assert await recovered.resume_pending() == 1
        result = await wait_for_upload_status(
            recovered, user_id="owner", upload_id=first.upload_id, expected={"failed"}
        )
        assert result.error.code == "content_upload.invalid_epub"
        assert not staged.exists()
    finally:
        await recovered.shutdown()


@pytest.mark.asyncio
async def test_recovery_cleans_only_stale_unowned_partials(runtime):
    accepted = await _accept_without_processing(runtime)
    orphan = runtime.store.incoming_root / "orphan.part"
    orphan.write_bytes(b"orphan")
    os.utime(orphan, (100, 100))
    owned = runtime.store.staged_path(accepted.asset_id)
    os.utime(owned, (100, 100))
    module = runtime.module(schedule_background=False)

    scheduled = await module.resume_pending()

    assert scheduled == 0
    assert not orphan.exists()
    assert owned.exists()
