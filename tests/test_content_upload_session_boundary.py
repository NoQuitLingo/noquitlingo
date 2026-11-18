from __future__ import annotations

import asyncio
import threading
from types import SimpleNamespace

import pytest
from sqlalchemy import text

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


async def _assert_pool_probe_completes(runtime) -> None:
    assert runtime.engine.pool.checkedout() == 0

    async def probe():
        async with runtime.session_factory() as db:
            await db.execute(text("SELECT 1"))

    await asyncio.wait_for(probe(), timeout=0.5)


def _valid_epub_result() -> UploadValidationResult:
    return UploadValidationResult(
        document=ValidatedUpload(
            format="epub",
            media_type="application/epub+zip",
            title="Boundary Book",
        )
    )


@pytest.mark.asyncio
async def test_transfer_does_not_hold_database_connection(runtime):
    transfer_started = asyncio.Event()
    release_transfer = threading.Event()
    loop = asyncio.get_running_loop()

    class BlockingSource:
        def __init__(self):
            self.sent = False

        def read(self, _size):
            if self.sent:
                return b""
            self.sent = True
            loop.call_soon_threadsafe(transfer_started.set)
            assert release_transfer.wait(timeout=2)
            return b"transfer-bytes"

    module = runtime.module(schedule_background=False)
    task = asyncio.create_task(
        module.accept(
            user_id="owner",
            upload=SimpleNamespace(filename="book.epub", file=BlockingSource()),
        )
    )
    try:
        await asyncio.wait_for(transfer_started.wait(), timeout=1)
        await _assert_pool_probe_completes(runtime)
    finally:
        release_transfer.set()
    await asyncio.wait_for(task, timeout=2)


@pytest.mark.asyncio
async def test_validation_wait_does_not_hold_database_connection(runtime):
    accepted = await runtime.module(schedule_background=False).accept(
        user_id="owner",
        upload=memory_upload("book.epub", b"validation-bytes"),
    )
    validation_started = asyncio.Event()
    release_validation = asyncio.Event()

    async def validate(_path, _filename):
        validation_started.set()
        await release_validation.wait()
        return UploadValidationResult(error_code="content_upload.invalid_epub")

    module = runtime.module(
        validation_runner=validate,
        schedule_background=False,
    )
    task = asyncio.create_task(module._process_asset(accepted.asset_id))
    await asyncio.wait_for(validation_started.wait(), timeout=1)
    await _assert_pool_probe_completes(runtime)
    release_validation.set()
    await asyncio.wait_for(task, timeout=2)


@pytest.mark.asyncio
async def test_publication_thread_does_not_hold_database_connection(
    runtime,
    monkeypatch,
):
    accepted = await runtime.module(schedule_background=False).accept(
        user_id="owner",
        upload=memory_upload("book.epub", b"publication-bytes"),
    )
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
        return _valid_epub_result()

    async def index():
        return {"status": "completed"}

    module = runtime.module(
        validation_runner=validate,
        index_runner=index,
        schedule_background=False,
    )
    task = asyncio.create_task(module._process_asset(accepted.asset_id))
    try:
        await asyncio.wait_for(publication_started.wait(), timeout=1)
        await _assert_pool_probe_completes(runtime)
    finally:
        release_publication.set()
    await asyncio.wait_for(task, timeout=2)


@pytest.mark.asyncio
async def test_index_wait_does_not_hold_database_connection(runtime):
    accepted = await runtime.module(schedule_background=False).accept(
        user_id="owner",
        upload=memory_upload("book.epub", b"index-bytes"),
    )
    index_started = asyncio.Event()
    release_index = asyncio.Event()

    async def validate(_path, _filename):
        return _valid_epub_result()

    async def index():
        index_started.set()
        await release_index.wait()
        return {"status": "completed"}

    module = runtime.module(
        validation_runner=validate,
        index_runner=index,
        schedule_background=False,
    )
    task = asyncio.create_task(module._process_asset(accepted.asset_id))
    await asyncio.wait_for(index_started.wait(), timeout=1)
    await _assert_pool_probe_completes(runtime)
    release_index.set()
    await asyncio.wait_for(task, timeout=2)
