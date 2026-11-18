from __future__ import annotations

import pytest
from sqlalchemy import select

from app.models.content.content_upload_orm import ContentUploadAsset
from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.upload import module as content_upload_module
from app.services.content.upload.validation import (
    UploadValidationResult,
    ValidatedUpload,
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


def _validated_epub() -> UploadValidationResult:
    return UploadValidationResult(
        document=ValidatedUpload(
            format="epub",
            media_type="application/epub+zip",
            title="Managed Upload",
        )
    )


def _validated_mobi() -> UploadValidationResult:
    return UploadValidationResult(
        document=ValidatedUpload(
            format="mobi",
            media_type="application/x-mobipocket-ebook",
            title="Managed MOBI Upload",
        )
    )


async def _create_indexed_item(
    runtime,
    *,
    fail_after_commit: bool = False,
    format_name: str = "epub",
):
    async with runtime.session_factory() as db:
        asset = await db.scalar(select(ContentUploadAsset))
        assert asset is not None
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
            item_id="managed-upload-book",
            title="Managed Upload",
            item_type="book",
            size_bytes=asset.size_bytes,
            checksum=f"sha256:{asset.sha256}",
            active_epub_artifact_key="artifact-key",
            status="processing",
            capabilities_json={"reading": "native"},
            detail_json={
                "index_status": "indexed",
                "source_format": format_name,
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
                source_id="epub:managed-upload-book:0",
                source_type="epub",
                unit_index=0,
                title="Chapter 1",
                progress_unit="sentence",
                progress_total=1,
                status="active",
            )
        )
        await db.commit()
    if fail_after_commit:
        raise RuntimeError("synthetic index failure")
    return {"status": "completed"}


@pytest.mark.asyncio
async def test_processing_item_becomes_active_only_after_ready_invariants(runtime):
    statuses_seen_by_index = []

    async def validate(_path, _filename):
        return _validated_epub()

    async def index():
        result = await _create_indexed_item(runtime)
        async with runtime.session_factory() as db:
            item = await db.scalar(select(SourceItem))
            statuses_seen_by_index.append(item.status)
        return result

    module = runtime.module(
        validation_runner=validate,
        index_runner=index,
        schedule_background=False,
    )
    accepted = await module.accept(
        user_id="owner",
        upload=memory_upload("book.epub", b"fixture-epub"),
    )

    await module._process_asset(accepted.asset_id)
    result = await module.get(user_id="owner", upload_id=accepted.upload_id)

    assert statuses_seen_by_index == ["processing"]
    assert result.status == "ready"
    async with runtime.session_factory() as db:
        item = await db.scalar(select(SourceItem))
        asset = await db.get(ContentUploadAsset, accepted.asset_id)
    assert item.status == "active"
    assert asset.source_item_id == item.id
    assert asset.processing_started_at is None


@pytest.mark.asyncio
async def test_converted_mobi_requires_and_activates_epub_artifact(
    runtime,
    monkeypatch,
):
    monkeypatch.setattr(
        content_upload_module,
        "is_ebook_converter_available",
        lambda _configured: True,
    )

    async def validate(_path, _filename):
        return _validated_mobi()

    async def index():
        return await _create_indexed_item(runtime, format_name="mobi")

    module = runtime.module(
        validation_runner=validate,
        index_runner=index,
        schedule_background=False,
    )
    accepted = await module.accept(
        user_id="owner",
        upload=memory_upload("book.mobi", b"fixture-mobi"),
    )

    await module._process_asset(accepted.asset_id)
    result = await module.get(user_id="owner", upload_id=accepted.upload_id)

    assert result.status == "ready"
    assert result.format == "mobi"
    assert list(runtime.store.managed_root.rglob("content.mobi"))


@pytest.mark.asyncio
async def test_index_failure_hides_source_item_and_removes_publication(runtime):
    async def validate(_path, _filename):
        return _validated_epub()

    async def index():
        return await _create_indexed_item(runtime, fail_after_commit=True)

    module = runtime.module(
        validation_runner=validate,
        index_runner=index,
        schedule_background=False,
    )
    accepted = await module.accept(
        user_id="owner",
        upload=memory_upload("book.epub", b"fixture-epub"),
    )

    await module._process_asset(accepted.asset_id)
    result = await module.get(user_id="owner", upload_id=accepted.upload_id)

    assert result.status == "failed"
    assert result.error is not None
    assert result.error.code == "content_upload.index_failed"
    assert list(runtime.store.managed_root.rglob("content.epub")) == []
    async with runtime.session_factory() as db:
        item = await db.scalar(select(SourceItem))
        asset = await db.get(ContentUploadAsset, accepted.asset_id)
    assert item.status == "failed"
    assert asset.source_item_id == item.id
