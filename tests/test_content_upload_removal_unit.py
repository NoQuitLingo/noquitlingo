from __future__ import annotations

import asyncio
import threading

import pytest
from sqlalchemy import func, select

from app.models.content.content_upload_orm import (
    ContentUploadAsset,
    ContentUploadClaim,
)
from app.models.orm import ContentProgress, ContentSource, SourceItem, SourceItemUnit
from app.services.content.upload.module import ContentUploadModuleError
from app.services.content.upload.validation import (
    UploadValidationResult,
    ValidatedUpload,
    build_metadata_opf,
)
from tests.helpers.content_upload_fixtures import (
    create_content_upload_runtime,
    memory_upload,
)


@pytest.fixture
async def runtime(tmp_path):
    created = await create_content_upload_runtime(tmp_path)
    try:
        yield created
    finally:
        await created.close()


async def _seed_ready_upload(runtime):
    module = runtime.module(schedule_background=False)
    accepted = await module.accept(
        user_id="owner",
        upload=memory_upload("book.epub", b"removable-epub"),
    )
    async with runtime.session_factory() as db:
        asset = await db.get(ContentUploadAsset, accepted.asset_id)
        sha256 = asset.sha256
    published = runtime.store.publish(
        runtime.store.staged_path(accepted.asset_id),
        asset_id=accepted.asset_id,
        sha256=sha256,
        format_name="epub",
        metadata_opf=build_metadata_opf(title="Removable Book", sha256=sha256),
    )
    async with runtime.session_factory() as db:
        asset = await db.get(ContentUploadAsset, accepted.asset_id)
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
            item_id="removable-book",
            title="Removable Book",
            item_type="book",
            size_bytes=asset.size_bytes,
            checksum=f"sha256:{asset.sha256}",
            active_epub_artifact_key="artifact-key",
            status="active",
            capabilities_json={"reading": "native"},
            detail_json={
                "index_status": "indexed",
                "source_format": "epub",
                "ingest_origin": "user_upload",
                "upload_asset_sha256": asset.sha256,
                "library_rel_path": published.storage_rel_path,
            },
            resources_json={},
        )
        db.add(item)
        await db.flush()
        unit = SourceItemUnit(
            source_item_id=item.id,
            source_id="epub:removable-book:0",
            source_type="epub",
            unit_index=0,
            title="Chapter 1",
            progress_unit="sentence",
            progress_total=5,
            status="active",
        )
        db.add(unit)
        db.add(
            ContentUploadClaim(
                asset_id=asset.id,
                user_id="second-owner",
                original_filename="second.epub",
            )
        )
        db.add(
            ContentProgress(
                user_id="owner",
                source_type="epub",
                source_id=unit.source_id,
                anchor_kind="sentence",
                anchor_index=2,
            )
        )
        asset.status = "ready"
        asset.storage_rel_path = published.storage_rel_path
        asset.public_title = item.title
        asset.source_item_id = item.id
        await db.commit()
        return accepted, item.id, unit.id, published.file_path


async def _wait_for_asset_status(runtime, asset_id: str, status: str) -> None:
    for _ in range(200):
        async with runtime.session_factory() as db:
            current = await db.scalar(
                select(ContentUploadAsset.status).where(
                    ContentUploadAsset.id == asset_id
                )
            )
        if current == status:
            return
        await asyncio.sleep(0.01)
    raise AssertionError(f"asset did not reach {status}")


@pytest.mark.asyncio
async def test_removal_tombstones_hash_and_retains_claims_and_learning_rows(runtime):
    accepted, item_id, unit_id, file_path = await _seed_ready_upload(runtime)
    index_calls = 0

    async def index():
        nonlocal index_calls
        index_calls += 1
        return {"status": "completed"}

    module = runtime.module(index_runner=index, schedule_background=True)

    result = await module.remove_asset(asset_id=accepted.asset_id)

    assert result.status == "removed"
    assert result.retained_claims == 2
    assert result.learning_data_retained is True
    assert index_calls == 1
    assert not file_path.exists()
    async with runtime.session_factory() as db:
        asset = await db.get(ContentUploadAsset, accepted.asset_id)
        item = await db.get(SourceItem, item_id)
        unit = await db.get(SourceItemUnit, unit_id)
        claim_count = await db.scalar(
            select(func.count(ContentUploadClaim.id)).where(
                ContentUploadClaim.asset_id == accepted.asset_id
            )
        )
        progress_count = await db.scalar(select(func.count(ContentProgress.id)))
    assert asset.status == "removed"
    assert asset.storage_rel_path is None
    assert item.status == "inactive"
    assert unit is not None
    assert claim_count == 2
    assert progress_count == 1

    repeated = await module.remove_asset(asset_id=accepted.asset_id)
    assert repeated.status == "removed"
    assert repeated.retained_claims == 2
    assert index_calls == 1

    with pytest.raises(ContentUploadModuleError) as removed_error:
        await module.accept(
            user_id="third-owner",
            upload=memory_upload("same.epub", b"removable-epub"),
        )
    assert removed_error.value.code == "content_upload.removed_by_admin"
    assert list(runtime.store.managed_root.rglob("content.epub")) == []


@pytest.mark.asyncio
async def test_removal_waits_for_cancelled_publication_and_prevents_resurrection(
    runtime,
    monkeypatch,
):
    publication_started = asyncio.Event()
    release_publication = threading.Event()
    loop = asyncio.get_running_loop()
    original_publish = runtime.store.publish

    def blocked_publish(*args, **kwargs):
        loop.call_soon_threadsafe(publication_started.set)
        assert release_publication.wait(timeout=2)
        return original_publish(*args, **kwargs)

    monkeypatch.setattr(runtime.store, "publish", blocked_publish)

    async def validate(_path, _filename):
        return UploadValidationResult(
            document=ValidatedUpload(
                format="epub",
                media_type="application/epub+zip",
                title="Concurrent Removal",
            )
        )

    async def index():
        return {"status": "completed"}

    module = runtime.module(
        validation_runner=validate,
        index_runner=index,
        schedule_background=True,
    )
    accepted = await module.accept(
        user_id="owner",
        upload=memory_upload("book.epub", b"concurrent-removal"),
    )
    await asyncio.wait_for(publication_started.wait(), timeout=1)

    removal = asyncio.create_task(module.remove_asset(asset_id=accepted.asset_id))
    await asyncio.sleep(0.05)
    assert not removal.done()
    release_publication.set()
    result = await asyncio.wait_for(removal, timeout=2)

    assert result.status == "removed"
    assert list(runtime.store.managed_root.rglob("content.epub")) == []
    async with runtime.session_factory() as db:
        asset = await db.get(ContentUploadAsset, accepted.asset_id)
    assert asset.status == "removed"
    await module.shutdown()


@pytest.mark.asyncio
async def test_interrupted_removal_is_completed_by_recovery(runtime):
    accepted, item_id, _unit_id, file_path = await _seed_ready_upload(runtime)
    first_module = runtime.module(schedule_background=False)
    retained = await first_module._begin_removal(accepted.asset_id)
    assert retained == 2

    async def index():
        return {"status": "completed"}

    recovered = runtime.module(index_runner=index, schedule_background=True)
    scheduled = await recovered.resume_pending()
    await _wait_for_asset_status(runtime, accepted.asset_id, "removed")

    assert scheduled == 1
    assert not file_path.exists()
    async with runtime.session_factory() as db:
        item = await db.get(SourceItem, item_id)
    assert item.status == "inactive"
    await recovered.shutdown()


@pytest.mark.asyncio
async def test_failed_removal_stays_hidden_and_can_resume(runtime):
    accepted, item_id, _unit_id, file_path = await _seed_ready_upload(runtime)

    async def fail_index():
        raise RuntimeError("synthetic index failure")

    failing = runtime.module(index_runner=fail_index, schedule_background=True)
    with pytest.raises(ContentUploadModuleError) as failure:
        await failing.remove_asset(asset_id=accepted.asset_id)
    assert failure.value.code == "content_upload.index_failed"
    assert not file_path.exists()
    async with runtime.session_factory() as db:
        asset = await db.get(ContentUploadAsset, accepted.asset_id)
        item = await db.get(SourceItem, item_id)
    assert asset.status == "removing"
    assert item.status == "inactive"

    async def succeed_index():
        return {"status": "completed"}

    recovered = runtime.module(index_runner=succeed_index, schedule_background=True)
    assert await recovered.resume_pending() == 1
    await _wait_for_asset_status(runtime, accepted.asset_id, "removed")
    await recovered.shutdown()
