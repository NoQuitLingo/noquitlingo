import asyncio
from dataclasses import replace
import hashlib
from io import BytesIO
from threading import Event
from unittest.mock import Mock

import pytest
from botocore.exceptions import EndpointConnectionError
from pydantic import SecretStr

from app.services.core.s3_storage import (
    S3ObjectReference,
    S3ObjectStore,
    S3StorageConfig,
    S3StorageError,
)
from app.services.core.storage_work import StorageWork


def receipt(size=20):
    return S3ObjectReference(
        endpoint_url="https://storage.example.invalid",
        bucket="test-bucket",
        key="lumoralingo/objects/immutable-test",
        version_id="exact-version",
        etag='"etag"',
        size_bytes=size,
        sha256=hashlib.sha256(b"x" * 20).hexdigest(),
        content_type="application/octet-stream",
    )


def make_store(body, *, length=20, start=None, end=None, **overrides):
    response = {
        "Body": body,
        "ContentLength": length,
        "ETag": '"etag"',
        "VersionId": "exact-version",
        "ResponseMetadata": {"HTTPStatusCode": 206 if start is not None else 200},
    }
    if start is not None:
        response["ContentRange"] = f"bytes {start}-{end}/20"
    response.update(overrides)
    client = Mock()
    client.get_object.return_value = response
    config = S3StorageConfig(
        bucket="test-bucket",
        endpoint_url="https://storage.example.invalid",
        access_key_id=SecretStr("synthetic"),
        secret_access_key=SecretStr("synthetic"),
    )
    return S3ObjectStore(config, client=client), client


class GeneratedBody:
    def __init__(self, size):
        self.remaining = size
        self.max_read = 0
        self.closed = False

    def read(self, size):
        assert size > 0
        self.max_read = max(self.max_read, size)
        actual = min(size, self.remaining)
        self.remaining -= actual
        return b"x" * actual

    def close(self):
        self.closed = True


def test_whole_large_stream_is_one_get_without_a_full_memory_read():
    size = 32 * 1024 * 1024
    body = GeneratedBody(size)
    store, client = make_store(body, length=size)
    with store:
        with store.open_read(receipt(size)) as stream:
            assert stream.length == size
            total = 0
            while chunk := stream.read(64 * 1024):
                total += len(chunk)
            assert total == size
    assert body.closed
    assert body.max_read <= 64 * 1024
    client.get_object.assert_called_once_with(
        Bucket="test-bucket",
        Key=receipt().key,
        VersionId="exact-version",
        IfMatch='"etag"',
    )


def test_range_can_exceed_in_memory_helper_limit_and_close_early():
    size = 32 * 1024 * 1024
    body = GeneratedBody(size - 2)
    store, client = make_store(
        body,
        length=size - 2,
        start=1,
        end=size - 2,
        ContentRange=f"bytes 1-{size - 2}/{size}",
    )
    with store:
        with store.open_read(receipt(size), start=1, end=size - 2) as stream:
            assert stream.read(3) == b"xxx"
        assert body.remaining == size - 5
        assert body.closed
    assert client.get_object.call_args.kwargs["Range"] == f"bytes=1-{size - 2}"


@pytest.mark.parametrize("payload", [b"short", b"x" * 21])
def test_stream_rejects_short_or_long_body(payload):
    body = BytesIO(payload)
    store, _ = make_store(body)
    with store:
        with store.open_read(receipt()) as stream:
            with pytest.raises(S3StorageError, match="storage.integrity_failed"):
                while stream.read(3):
                    pass
    assert body.closed


@pytest.mark.parametrize(
    "fields",
    [
        {"ContentLength": 19},
        {"ETag": '"replaced"'},
        {"VersionId": "wrong-version"},
        {"ContentEncoding": "gzip"},
        {"ResponseMetadata": {"HTTPStatusCode": 206}},
    ],
)
def test_invalid_response_closes_body_and_releases_client_ownership(fields):
    body = BytesIO(b"x" * 20)
    store, client = make_store(body, **fields)
    with store:
        with pytest.raises(S3StorageError, match="storage.integrity_failed"):
            store.open_read(receipt())
        assert body.closed
    client.close.assert_called_once()


@pytest.mark.parametrize(
    "bounds", [{"start": 1}, {"end": 1}, {"start": True, "end": 2}]
)
def test_partial_or_boolean_range_is_rejected_before_network(bounds):
    store, client = make_store(BytesIO(b"x" * 20))
    with store:
        with pytest.raises(S3StorageError, match="storage.invalid_range"):
            store.open_read(receipt(), **bounds)
    client.get_object.assert_not_called()


def test_empty_object_and_bounded_read_validation():
    store, _ = make_store(BytesIO(), length=0)
    with store:
        with store.open_read(receipt(0)) as stream:
            for size in [0, -1, None, True, 8 * 1024 * 1024 + 1]:
                with pytest.raises(S3StorageError, match="storage.invalid_request"):
                    stream.read(size)
            assert stream.read() == b""
        with pytest.raises(S3StorageError, match="storage.closed"):
            stream.read()
        stream.close()


def test_store_cannot_close_with_an_active_body_and_cannot_reopen():
    store, client = make_store(BytesIO(b"x" * 20))
    stream = store.open_read(receipt())
    with pytest.raises(S3StorageError, match="storage.busy"):
        store.close()
    client.close.assert_not_called()
    stream.close()
    stream.close()
    store.close()
    store.close()
    client.close.assert_called_once()
    with pytest.raises(S3StorageError, match="storage.closed"):
        store.open_read(receipt())


def test_failed_get_releases_stream_ownership_and_hides_provider_details():
    store, client = make_store(BytesIO())
    client.get_object.side_effect = EndpointConnectionError(
        endpoint_url="https://private-provider.invalid?secret=private"
    )
    with store:
        with pytest.raises(S3StorageError, match="^storage.unavailable$"):
            store.open_read(receipt())


def test_wrong_location_does_not_fetch():
    store, client = make_store(BytesIO())
    with store:
        with pytest.raises(S3StorageError, match="storage.location_mismatch"):
            store.open_read(replace(receipt(), bucket="different-bucket"))
    client.get_object.assert_not_called()


@pytest.mark.asyncio
async def test_canceled_acquisition_drains_worker_then_discards_body():
    entered, release = Event(), Event()
    body = BytesIO(b"x" * 20)
    store, client = make_store(body)
    original_get = client.get_object.return_value

    def get(**kwargs):
        entered.set()
        assert release.wait(5)
        assert not body.closed
        return original_get

    client.get_object.side_effect = get
    async with StorageWork(workers=1, queued=0) as work:
        task = asyncio.create_task(
            work.run(store.open_read, receipt(), discard=lambda stream: stream.close())
        )
        assert await asyncio.to_thread(entered.wait, 5)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert not body.closed
        with pytest.raises(S3StorageError, match="storage.busy"):
            await work.run(lambda: None)
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert body.closed
    store.close()


@pytest.mark.asyncio
async def test_queue_deadline_and_shutdown_preserve_running_work():
    entered, release = Event(), Event()

    def blocked():
        entered.set()
        assert release.wait(5)
        return 42

    work = StorageWork(workers=1, queued=1, queue_timeout=0.05)
    running = asyncio.create_task(work.run(blocked))
    assert await asyncio.to_thread(entered.wait, 5)
    queued = asyncio.create_task(work.run(lambda: "must-not-start"))
    await asyncio.sleep(0)
    with pytest.raises(S3StorageError, match="storage.busy"):
        await work.run(lambda: None)
    with pytest.raises(S3StorageError, match="storage.busy"):
        await queued
    stopping = asyncio.create_task(work.aclose())
    await asyncio.sleep(0)
    stopping.cancel()
    await asyncio.sleep(0)
    stopping.cancel()
    with pytest.raises(S3StorageError, match="storage.closed"):
        await work.run(lambda: None)
    assert not stopping.done()
    release.set()
    assert await running == 42
    with pytest.raises(asyncio.CancelledError):
        await stopping
    await work.aclose()


@pytest.mark.asyncio
async def test_cancel_during_read_does_not_close_body_until_read_exits():
    entered, release = Event(), Event()

    class BlockedBody(BytesIO):
        def read(self, size):
            entered.set()
            assert release.wait(5)
            assert not self.closed
            return super().read(size)

    body = BlockedBody(b"x" * 20)
    store, _ = make_store(body)
    async with StorageWork() as work:
        stream = await work.run(store.open_read, receipt(), discard=lambda s: s.close())

        async def consume():
            try:
                await work.run(stream.read, 3)
            finally:
                await work.run(stream.close)

        consuming = asyncio.create_task(consume())
        assert await asyncio.to_thread(entered.wait, 5)
        consuming.cancel()
        await asyncio.sleep(0)
        assert not body.closed
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await consuming
        assert body.closed
    store.close()


@pytest.mark.asyncio
async def test_cancel_queued_work_releases_capacity_without_starting_it():
    entered, release = Event(), Event()
    executed = Mock()
    async with StorageWork(workers=1, queued=1) as work:

        def block():
            entered.set()
            assert release.wait(5)

        running = asyncio.create_task(work.run(block))
        assert await asyncio.to_thread(entered.wait, 5)
        queued = asyncio.create_task(work.run(executed))
        await asyncio.sleep(0)
        queued.cancel()
        with pytest.raises(asyncio.CancelledError):
            await queued
        release.set()
        await running
        assert await work.run(lambda: 12) == 12
    executed.assert_not_called()
