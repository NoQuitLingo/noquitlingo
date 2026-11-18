from __future__ import annotations

import asyncio
from io import BytesIO
import threading
from types import SimpleNamespace
from typing import get_type_hints

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.config import settings
from app.core.db import Base
from app.models.content.content_upload_orm import (
    ContentUploadAsset,
    ContentUploadClaim,
)
from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.core.resource_paths import ContentResourcePaths
from app.services.content.upload import module as content_upload_module
from app.services.content.upload.module import (
    ContentUploadAdmission,
    ContentUploadModule,
    ContentUploadModuleError,
)
from app.services.content.upload.store import (
    ContentUploadInsufficientStorageError,
    ContentUploadStore,
    FilesystemContentUploadStore,
)
from app.services.content.upload.validation import (
    UploadValidationResult,
    ValidatedUpload,
)


@pytest.fixture
async def upload_runtime(tmp_path):
    database_path = tmp_path / "uploads.db"
    engine = create_async_engine(f"sqlite+aiosqlite:///{database_path.as_posix()}")
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    session_factory = async_sessionmaker(
        engine,
        expire_on_commit=False,
        autoflush=False,
    )
    store = FilesystemContentUploadStore(
        ContentResourcePaths.from_root(tmp_path / "content")
    )
    config = settings.model_copy(
        update={
            "CONTENT_UPLOADS_ENABLED": True,
            "CONTENT_UPLOAD_MAX_BYTES": 1024 * 1024,
            "CONTENT_UPLOAD_MAX_ACTIVE_PER_USER": 1,
            "CONTENT_UPLOAD_MAX_ACTIVE_GLOBAL": 2,
            "CONTENT_UPLOAD_RATE_LIMIT_PER_HOUR": 10,
            "CONTENT_UPLOAD_MIN_FREE_BYTES": 0,
        }
    )
    try:
        yield session_factory, store, config
    finally:
        await engine.dispose()


def test_module_depends_on_content_upload_store_interface():
    assert get_type_hints(ContentUploadModule.__init__)["store"] is ContentUploadStore


def _upload(filename: str, payload: bytes):
    return SimpleNamespace(filename=filename, file=BytesIO(payload))


def _module(upload_runtime, **overrides) -> ContentUploadModule:
    session_factory, store, config = upload_runtime
    return ContentUploadModule(
        session_factory=session_factory,
        store=store,
        config=config,
        schedule_background=False,
        **overrides,
    )


@pytest.mark.asyncio
async def test_accept_records_claim_only_after_transfer_and_keeps_path_private(
    upload_runtime,
):
    session_factory, store, _config = upload_runtime
    module = _module(upload_runtime)

    result = await module.accept(
        user_id="account-1",
        upload=_upload(r"C:\Users\Alice\Private Book.epub", b"epub bytes"),
    )

    assert result.status == "queued"
    assert result.original_filename == "Private Book.epub"
    assert result.reused is False
    assert store.staged_path(result.asset_id).read_bytes() == b"epub bytes"
    payload = result.model_dump(mode="json")
    assert "storage_rel_path" not in payload
    assert "sha256" not in payload
    assert "account-1" not in str(payload)

    async with session_factory() as db:
        asset = await db.get(ContentUploadAsset, result.asset_id)
        claim = await db.get(ContentUploadClaim, result.upload_id)
    assert asset is not None
    assert claim is not None
    assert claim.user_id == "account-1"
    assert claim.original_filename == "Private Book.epub"


@pytest.mark.asyncio
async def test_feature_flag_format_and_counted_size_fail_before_claim(upload_runtime):
    session_factory, store, config = upload_runtime
    disabled = ContentUploadModule(
        session_factory=session_factory,
        store=store,
        config=config.model_copy(update={"CONTENT_UPLOADS_ENABLED": False}),
        schedule_background=False,
    )
    with pytest.raises(ContentUploadModuleError) as disabled_error:
        await disabled.accept(
            user_id="account-1",
            upload=_upload("book.epub", b"bytes"),
        )
    assert disabled_error.value.code == "content_upload.disabled"

    module = _module(upload_runtime)
    with pytest.raises(ContentUploadModuleError) as unsupported:
        await module.accept(
            user_id="account-1",
            upload=_upload("book.txt", b"bytes"),
        )
    assert unsupported.value.code == "content_upload.unsupported_format"

    too_small = ContentUploadModule(
        session_factory=session_factory,
        store=store,
        config=config.model_copy(update={"CONTENT_UPLOAD_MAX_BYTES": 3}),
        schedule_background=False,
    )
    with pytest.raises(ContentUploadModuleError) as too_large:
        await too_small.accept(
            user_id="account-1",
            upload=_upload("book.pdf", b"four"),
        )
    assert too_large.value.code == "content_upload.too_large"
    assert list(store.incoming_root.iterdir()) == []
    async with session_factory() as db:
        assert await db.scalar(select(func.count(ContentUploadAsset.id))) == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("format_name", "media_type"),
    [
        ("mobi", "application/x-mobipocket-ebook"),
        ("azw", "application/vnd.amazon.ebook"),
        ("azw3", "application/vnd.amazon.ebook"),
    ],
)
async def test_convertible_upload_requires_converter_and_records_media_type(
    upload_runtime,
    monkeypatch,
    format_name,
    media_type,
):
    session_factory, store, _config = upload_runtime
    module = _module(upload_runtime)
    monkeypatch.setattr(
        content_upload_module,
        "is_ebook_converter_available",
        lambda _configured: False,
    )

    with pytest.raises(ContentUploadModuleError) as unavailable:
        await module.accept(
            user_id="account-1",
            upload=_upload(f"book.{format_name}", f"{format_name} bytes".encode()),
        )

    assert unavailable.value.code == "content_upload.converter_unavailable"
    assert unavailable.value.retryable is True
    assert list(store.incoming_root.iterdir()) == []

    monkeypatch.setattr(
        content_upload_module,
        "is_ebook_converter_available",
        lambda _configured: True,
    )
    accepted = await module.accept(
        user_id="account-1",
        upload=_upload(f"book.{format_name}", f"{format_name} bytes".encode()),
    )

    async with session_factory() as db:
        asset = await db.get(ContentUploadAsset, accepted.asset_id)
    assert asset is not None
    assert asset.format == format_name
    assert asset.media_type == media_type


@pytest.mark.asyncio
async def test_duplicate_bytes_share_asset_and_keep_one_claim_per_user(upload_runtime):
    session_factory, store, _config = upload_runtime
    module = _module(upload_runtime)

    first = await module.accept(
        user_id="account-1",
        upload=_upload("first.pdf", b"same-pdf"),
    )
    same_user = await module.accept(
        user_id="account-1",
        upload=_upload("renamed.pdf", b"same-pdf"),
    )
    second_user = await module.accept(
        user_id="account-2",
        upload=_upload("second.pdf", b"same-pdf"),
    )

    assert same_user.asset_id == first.asset_id
    assert same_user.upload_id == first.upload_id
    assert same_user.reused is True
    assert second_user.asset_id == first.asset_id
    assert second_user.upload_id != first.upload_id
    assert second_user.reused is True
    assert list(store.incoming_root.glob("*.part")) == [
        store.staged_path(first.asset_id)
    ]

    async with session_factory() as db:
        assert await db.scalar(select(func.count(ContentUploadAsset.id))) == 1
        assert await db.scalar(select(func.count(ContentUploadClaim.id))) == 2


@pytest.mark.asyncio
async def test_concurrent_duplicate_claims_converge_on_one_asset(upload_runtime):
    session_factory, _store, _config = upload_runtime
    module = _module(upload_runtime)

    first, second = await asyncio.gather(
        module.accept(
            user_id="account-a",
            upload=_upload("a.epub", b"concurrent-content"),
        ),
        module.accept(
            user_id="account-b",
            upload=_upload("b.epub", b"concurrent-content"),
        ),
    )

    assert first.asset_id == second.asset_id
    assert {first.reused, second.reused} == {False, True}
    async with session_factory() as db:
        assert await db.scalar(select(func.count(ContentUploadAsset.id))) == 1
        assert await db.scalar(select(func.count(ContentUploadClaim.id))) == 2


@pytest.mark.asyncio
async def test_validation_failure_is_safe_and_removes_staged_bytes(upload_runtime):
    async def reject(_path, _filename):
        return UploadValidationResult(error_code="content_upload.invalid_epub")

    module = _module(upload_runtime, validation_runner=reject)
    accepted = await module.accept(
        user_id="account-1",
        upload=_upload("broken.epub", b"not-an-epub"),
    )

    await module._process_asset(accepted.asset_id)
    result = await module.get(user_id="account-1", upload_id=accepted.upload_id)

    assert result.status == "failed"
    assert result.error is not None
    assert result.error.code == "content_upload.invalid_epub"
    assert result.error.retryable is False
    assert not module._store.staged_path(accepted.asset_id).exists()


@pytest.mark.asyncio
async def test_publication_rechecks_free_space_and_fails_with_stable_code(
    upload_runtime,
    monkeypatch,
    caplog,
):
    _session_factory, store, _config = upload_runtime

    async def validate(_path, _filename):
        return UploadValidationResult(
            document=ValidatedUpload(
                format="epub",
                media_type="application/epub+zip",
                title="Capacity Check",
            )
        )

    async def unexpected_index():
        raise AssertionError("indexing must not run without publication capacity")

    module = _module(
        upload_runtime,
        validation_runner=validate,
        index_runner=unexpected_index,
    )
    accepted = await module.accept(
        user_id="account-1",
        upload=_upload("book.epub", b"valid-enough-for-fake-validator"),
    )

    def reject_capacity(**_kwargs):
        raise ContentUploadInsufficientStorageError("synthetic private path")

    monkeypatch.setattr(store, "ensure_capacity", reject_capacity)

    await module._process_asset(accepted.asset_id)
    result = await module.get(user_id="account-1", upload_id=accepted.upload_id)

    assert result.status == "failed"
    assert result.error is not None
    assert result.error.code == "content_upload.insufficient_storage"
    assert result.error.retryable is True
    assert not store.staged_path(accepted.asset_id).exists()
    assert list(store.managed_root.rglob("content.epub")) == []
    assert "synthetic private path" not in caplog.text


@pytest.mark.asyncio
async def test_explicit_reupload_retries_failed_asset_with_fresh_staged_bytes(
    upload_runtime,
):
    async def reject(_path, _filename):
        return UploadValidationResult(
            error_code="content_upload.storage_failed",
            retryable=True,
        )

    module = _module(upload_runtime, validation_runner=reject)
    first = await module.accept(
        user_id="account-1",
        upload=_upload("book.pdf", b"retryable-pdf"),
    )
    await module._process_asset(first.asset_id)
    assert (
        await module.get(user_id="account-1", upload_id=first.upload_id)
    ).status == ("failed")

    retry = await module.accept(
        user_id="account-1",
        upload=_upload("renamed.pdf", b"retryable-pdf"),
    )

    assert retry.asset_id == first.asset_id
    assert retry.upload_id == first.upload_id
    assert retry.reused is True
    assert retry.status == "queued"
    session_factory, store, _ = upload_runtime
    async with session_factory() as db:
        operation = (await db.get(ContentUploadAsset, first.asset_id)).processing_id
    assert operation and operation != first.asset_id
    assert not store.staged_path(first.asset_id).exists()
    assert store.staged_path(operation).read_bytes() == b"retryable-pdf"

    # Late callbacks from the failed generation cannot claim, fail or remove the
    # newly received generation. No replace-in-place path adoption is involved.
    await module._process_asset(first.asset_id, processing_id=first.asset_id)
    await module._mark_failed(
        first.asset_id,
        "content_upload.storage_failed",
        retryable=True,
        processing_id=first.asset_id,
    )
    await module._discard_failed_publication(
        first.asset_id,
        None,
        processing_id=first.asset_id,
    )
    assert not await module._prepare_recovered_publication(
        first.asset_id, SimpleNamespace(), processing_id=first.asset_id
    )
    assert (
        await module.get(user_id="account-1", upload_id=first.upload_id)
    ).status == "queued"
    assert store.staged_path(operation).read_bytes() == b"retryable-pdf"
    await module._process_asset(first.asset_id, processing_id=operation)
    assert (
        await module.get(user_id="account-1", upload_id=first.upload_id)
    ).status == "failed"
    assert not store.staged_path(operation).exists()


@pytest.mark.asyncio
async def test_successful_processing_requires_exact_indexed_item(
    upload_runtime,
    monkeypatch,
):
    session_factory, store, _config = upload_runtime
    events = []
    invalidation_observations = []

    async def invalidate_content(user_id):
        async with session_factory() as db:
            visible_status = await db.scalar(select(ContentUploadAsset.status))
        invalidation_observations.append((user_id, visible_status))

    monkeypatch.setattr(
        content_upload_module,
        "log_event",
        lambda _logger, event, **kwargs: events.append((event, kwargs)),
    )
    monkeypatch.setattr(
        content_upload_module,
        "invalidate_content",
        invalidate_content,
        raising=False,
    )

    async def validate(_path, _filename):
        return UploadValidationResult(
            document=ValidatedUpload(
                format="epub",
                media_type="application/epub+zip",
                title="Public Book Title",
            )
        )

    async def index():
        async with session_factory() as db:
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
                item_id="managed-book",
                title="Public Book Title",
                item_type="book",
                size_bytes=asset.size_bytes,
                checksum=f"sha256:{asset.sha256}",
                active_epub_artifact_key="artifact-key",
                status="active",
                capabilities_json={"reading": "native"},
                detail_json={
                    "index_status": "indexed",
                    "source_format": "epub",
                    "library_rel_path": asset.storage_rel_path,
                },
                resources_json={},
            )
            db.add(item)
            await db.flush()
            db.add(
                SourceItemUnit(
                    source_item_id=item.id,
                    source_id="epub:managed-book:0",
                    source_type="epub",
                    unit_index=0,
                    title="Chapter 1",
                    progress_unit="sentence",
                    progress_total=1,
                    status="active",
                )
            )
            await db.commit()
        return {"status": "completed"}

    module = ContentUploadModule(
        session_factory=session_factory,
        store=store,
        config=_config,
        validation_runner=validate,
        index_runner=index,
        schedule_background=False,
    )
    accepted = await module.accept(
        user_id="account-1",
        upload=_upload("book.epub", b"valid-enough-for-fake-validator"),
    )
    publication_capacity_checks = []
    monkeypatch.setattr(
        store,
        "ensure_capacity",
        lambda **kwargs: publication_capacity_checks.append(kwargs),
    )

    await module._process_asset(accepted.asset_id)
    result = await module.get(user_id="account-1", upload_id=accepted.upload_id)

    assert result.status == "ready"
    assert result.title == "Public Book Title"
    assert result.item_id == "managed-book"
    assert result.source_item_id is not None
    # Readiness and private inclusion commit atomically; live membership cache
    # keys prevent the previous shelf projection from surviving that commit.
    assert invalidation_observations == [("account-1", "ready")]
    assert not store.staged_path(accepted.asset_id).exists()
    assert len(list(store.managed_root.rglob("content.epub"))) == 1
    assert publication_capacity_checks == [
        {
            "required_bytes": 0,
            "min_free_bytes": _config.CONTENT_UPLOAD_MIN_FREE_BYTES,
        }
    ]
    assert [event for event, _fields in events] == [
        "content.upload.accepted",
        "content.upload.validation_completed",
        "content.upload.index_completed",
    ]
    serialized_events = str(events)
    assert "account-1" not in serialized_events
    assert "book.epub" not in serialized_events
    assert "Public Book Title" not in serialized_events


@pytest.mark.asyncio
async def test_status_ownership_admin_access_and_cursor_history(upload_runtime):
    module = _module(upload_runtime)
    accepted = [
        await module.accept(
            user_id="owner",
            upload=_upload(f"book-{index}.epub", f"bytes-{index}".encode()),
        )
        for index in range(3)
    ]

    with pytest.raises(ContentUploadModuleError) as denied:
        await module.get(user_id="other", upload_id=accepted[0].upload_id)
    assert denied.value.code == "content_upload.not_found"

    admin_view = await module.get(
        user_id="admin",
        upload_id=accepted[0].upload_id,
        allow_any_claim=True,
    )
    assert admin_view.upload_id == accepted[0].upload_id

    first_page = await module.list_for_user(user_id="owner", limit=2)
    assert len(first_page.items) == 2
    assert first_page.next_cursor is not None
    second_page = await module.list_for_user(
        user_id="owner",
        limit=2,
        cursor=first_page.next_cursor,
    )
    assert len(second_page.items) == 1
    assert {item.upload_id for item in [*first_page.items, *second_page.items]} == {
        item.upload_id for item in accepted
    }
    assert (await module.list_for_user(user_id="other")).items == []

    with pytest.raises(ContentUploadModuleError) as invalid_cursor:
        await module.list_for_user(user_id="owner", cursor="not-base64!")
    assert invalid_cursor.value.code == "content_upload.invalid_cursor"


@pytest.mark.asyncio
async def test_admission_rejects_busy_and_rate_limited_users():
    busy_admission = ContentUploadAdmission(
        max_active_per_user=1,
        max_active_global=2,
        starts_per_hour=10,
    )
    async with busy_admission.reserve("user-1"):
        with pytest.raises(ContentUploadModuleError) as busy:
            async with busy_admission.reserve("user-1"):
                pass
        assert busy.value.code == "content_upload.busy"

    rate_admission = ContentUploadAdmission(
        max_active_per_user=1,
        max_active_global=2,
        starts_per_hour=1,
    )
    async with rate_admission.reserve("user-1"):
        pass
    with pytest.raises(ContentUploadModuleError) as limited:
        async with rate_admission.reserve("user-1"):
            pass
    assert limited.value.code == "content_upload.rate_limited"
    assert limited.value.retry_after == 60


@pytest.mark.asyncio
async def test_external_cancellation_waits_for_receive_cleanup(upload_runtime):
    session_factory, store, _config = upload_runtime
    transfer_started = asyncio.Event()
    release_transfer = threading.Event()
    loop = asyncio.get_running_loop()
    module = _module(upload_runtime)

    class BlockingSource:
        def __init__(self):
            self.sent = False

        def read(self, _size):
            if self.sent:
                return b""
            self.sent = True
            loop.call_soon_threadsafe(transfer_started.set)
            assert release_transfer.wait(timeout=2)
            return b"cancelled-bytes"

    task = asyncio.create_task(
        module.accept(
            user_id="account-1",
            upload=SimpleNamespace(filename="book.epub", file=BlockingSource()),
        )
    )
    await asyncio.wait_for(transfer_started.wait(), timeout=1)
    task.cancel()
    await asyncio.sleep(0.05)
    assert not task.done()
    release_transfer.set()
    with pytest.raises(asyncio.CancelledError):
        await task

    assert list(store.incoming_root.iterdir()) == []
    async with session_factory() as db:
        assert await db.scalar(select(func.count(ContentUploadAsset.id))) == 0


@pytest.mark.asyncio
async def test_cancelled_receive_leaves_no_partial_file(upload_runtime):
    _session_factory, store, _config = upload_runtime
    module = _module(upload_runtime)

    class CancelledSource:
        def read(self, _size):
            raise asyncio.CancelledError

    with pytest.raises(asyncio.CancelledError):
        await module.accept(
            user_id="account-1",
            upload=SimpleNamespace(filename="book.epub", file=CancelledSource()),
        )

    assert list(store.incoming_root.iterdir()) == []
