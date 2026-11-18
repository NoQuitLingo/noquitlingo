"""Exact qualified member integrity, bounded decoding and one-stream delivery."""

import asyncio
from contextlib import asynccontextmanager
from dataclasses import replace
import gzip
import hashlib
from io import BytesIO
from pathlib import Path
from random import Random
from threading import Event, get_ident
from types import SimpleNamespace
from unittest.mock import Mock
import zlib

import pytest

from app.models.content.content_publication_schemas import (
    ContentResourceSpec,
    GzipMemberDelivery,
    WholeObjectDelivery,
    ZipMemberDelivery,
)
from app.services.content.core.content_publications import ContentResourceRead
from app.services.content.core import managed_resource_read as reader
from app.services.content_providers.epub.delivery_manifest import image_aliases
from app.services.core.managed_storage import StorageError
from app.services.core.storage_read_cache import StorageReadCache
from app.services.core.storage_work import StorageWork
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_workspace import StorageWorkspaces


def resource(kind, payload):
    if kind == "gzip":
        encoded = gzip.compress(payload, mtime=0)
        delivery = GzipMemberDelivery(
            offset=17,
            length=len(encoded),
            decoded_length=len(payload),
            sha256=hashlib.sha256(payload).hexdigest(),
        )
        role = "chapter"
    elif kind in {"stored", "deflate"}:
        compressor = zlib.compressobj(wbits=-15)
        encoded = (
            payload
            if kind == "stored"
            else compressor.compress(payload) + compressor.flush()
        )
        delivery = ZipMemberDelivery(
            offset=17,
            length=len(encoded),
            decoded_length=len(payload),
            method=kind,
            crc32=zlib.crc32(payload),
        )
        role = "image"
    else:
        encoded, delivery, role = payload, WholeObjectDelivery(), "image"
    return encoded, ContentResourceRead(
        "p",
        1,
        "epub",
        "d" * 64,
        ContentResourceSpec(
            key="image" if role == "image" else "chapters/0",
            role=role,
            object_id="a" * 32,
            media_type="application/json",
            delivery=delivery,
        ),
        len(encoded) + (17 if kind != "object" else 0),
        "f" * 64,
    )


class Files:
    def __init__(self, encoded, *, memory_bytes=64 * 1024**2, work=None):
        self.encoded = encoded
        self.work = work or StorageWork(workers=1, queued=1)
        self.read_cache = StorageReadCache(total_bytes=memory_bytes, retained_bytes=0)
        self.ranges, self.streams, self.closed = [], [], 0
        self.read_sizes, self.bodies = [], []
        self.open_body = lambda: BytesIO(self.encoded)

    @asynccontextmanager
    async def borrow_range(self, object_id, *, batch_end=None, **kwargs):
        if batch_end is not None:
            kwargs["batch_end"] = batch_end
        self.ranges.append(kwargs)
        with memoryview(self.encoded) as view:
            yield view

    @asynccontextmanager
    async def stream(self, object_id, **kwargs):
        self.streams.append(kwargs)

        def close(body):
            self.closed += 1
            body.close()

        async with self.work.resource(self.open_body, close=close) as body:
            self.bodies.append(body)

            async def read(size):
                self.read_sizes.append(size)
                return await self.work.run(body.read, size)

            yield SimpleNamespace(read=read)

    async def close(self):
        await self.read_cache.aclose()
        await self.work.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["gzip", "stored", "deflate", "object"])
@pytest.mark.parametrize("stream", [False, True])
async def test_exact_member_cached_or_single_stream(kind, stream, monkeypatch):
    payload = ("A chapter with Unicode: 你好. " * 10000).encode()
    encoded, admitted = resource(kind, payload)
    files = Files(encoded)
    monkeypatch.setattr(reader, "MAX_READ_BYTES", 1 if stream else len(encoded))
    try:
        async with reader.read_resource_bytes(
            files, admitted, maximum=len(payload)
        ) as value:
            assert value == payload
            assert files.read_cache.used_bytes >= len(payload)
        assert files.read_cache.used_bytes == 0
        assert len(files.ranges) == (0 if stream else 1)
        assert len(files.streams) == (1 if stream else 0)
        assert files.closed == (1 if stream else 0)
        assert (files.streams or files.ranges)[0] == {
            "start": 0 if kind == "object" else 17,
            "end": admitted.object_size - 1,
        }
    finally:
        await files.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["gzip", "stored", "deflate", "object"])
@pytest.mark.parametrize("corruption", ["short", "extra", "changed", "output_bound"])
async def test_bad_member_never_yields_partial_success(kind, corruption):
    payload = b"the exact imported chapter or image" * 100
    encoded, admitted = resource(kind, payload)
    if corruption == "short":
        encoded = encoded[:-1]
    elif corruption == "extra":
        encoded += b"x"
    elif corruption == "changed":
        if kind == "object":
            # Immutable whole objects do not gain a new read-time hashing layer.
            return
        changed = bytearray(encoded)
        changed[len(encoded) // 2] ^= 8
        encoded = bytes(changed)
    else:
        if kind == "object":
            admitted = replace(admitted, object_size=admitted.object_size - 1)
        else:
            admitted = replace(
                admitted,
                resource=admitted.resource.model_copy(
                    update={
                        "delivery": admitted.resource.delivery.model_copy(
                            update={"decoded_length": len(payload) - 1}
                        )
                    }
                ),
            )
    files = Files(encoded)
    try:
        with pytest.raises(StorageError, match="storage.integrity_failed"):
            async with reader.read_resource_bytes(
                files, admitted, maximum=len(payload)
            ):
                pytest.fail("corrupt bytes escaped")
        assert files.read_cache.used_bytes == 0
    finally:
        await files.close()


@pytest.mark.asyncio
async def test_capacity_is_admitted_before_any_provider_io():
    encoded, admitted = resource("gzip", b"x" * 1024)
    files = Files(encoded)
    try:
        with files.read_cache.reserve(64 * 1024**2):
            with pytest.raises(StorageError, match="storage.busy"):
                async with reader.read_resource_bytes(files, admitted, maximum=1024):
                    pytest.fail("over-budget decode")
        assert not files.ranges and not files.streams
    finally:
        await files.close()


class Destination:
    """Instrument real exclusive file IO without replacing worker ownership."""

    def __init__(self, monkeypatch, path, *, write=None, close=None, opened=None):
        self.raw = None
        self.write_sizes, self.threads = [], []
        self.write_hook, self.close_hook = write, close
        original_open = Path.open

        def open_file(candidate, mode="r", *args, **kwargs):
            if candidate != path or mode != "xb":
                return original_open(candidate, mode, *args, **kwargs)
            self.threads.append(get_ident())
            self.raw = original_open(candidate, mode, *args, **kwargs)
            if opened is not None:
                opened()
            return self

        monkeypatch.setattr(Path, "open", open_file)

    def write(self, chunk):
        self.threads.append(get_ident())
        self.write_sizes.append(len(chunk))
        if self.write_hook is not None:
            return self.write_hook(self.raw, chunk)
        return self.raw.write(chunk)

    def close(self):
        self.threads.append(get_ident())
        if self.close_hook is not None:
            return self.close_hook(self.raw)
        self.raw.close()


def with_delivery(admitted, **changes):
    return replace(
        admitted,
        resource=admitted.resource.model_copy(
            update={"delivery": admitted.resource.delivery.model_copy(update=changes)}
        ),
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["gzip", "stored", "deflate", "object"])
@pytest.mark.parametrize("compressible", [True, False])
async def test_spool_exceeds_ram_budget_with_one_stream(
    kind, compressible, tmp_path, monkeypatch
):
    payload = (
        ("A large chapter/image: 你好. " * 50000).encode()
        if compressible
        else Random(42).randbytes(1024 * 1024)
    )
    encoded, admitted = resource(kind, payload)
    if kind != "object":
        # Other members follow this span: never fetch through the object's end.
        admitted = replace(admitted, object_size=admitted.object_size + 123)
    memory = Files(encoded)
    try:
        async with reader.read_resource_bytes(
            memory, admitted, maximum=len(payload)
        ) as expected:
            assert expected == payload
    finally:
        await memory.close()

    budget = 6 * 64 * 1024
    assert len(payload) > budget
    files = Files(encoded, memory_bytes=budget)
    path = tmp_path / "decoded"
    destination = Destination(monkeypatch, path)
    reserve = Mock(wraps=files.read_cache.reserve)
    monkeypatch.setattr(files.read_cache, "reserve", reserve)
    forbidden = Mock(side_effect=AssertionError("whole/cached byte work is forbidden"))
    for name in (
        "borrow_range",
        "cached_range",
        "read_range",
        "materialize",
        "fingerprint",
        "verify",
    ):
        monkeypatch.setattr(files, name, forbidden, raising=False)
    monkeypatch.setattr(files.read_cache, "read", forbidden)
    monkeypatch.setattr(files.read_cache, "borrow_range", forbidden)
    if kind != "gzip":
        # Neither whole files nor ZIP members acquire a new SHA layer. gzip
        # alone must keep the existing incremental canonical fragment digest.
        monkeypatch.setattr(reader.hashlib, "sha256", forbidden)
    try:
        assert await reader.write_resource(
            files, admitted, path, maximum=len(payload)
        ) == len(payload)
        assert path.read_bytes() == payload
        assert destination.raw.closed
        assert len(destination.write_sizes) > 1
        assert max(destination.write_sizes) <= 64 * 1024
        assert all(thread != get_ident() for thread in destination.threads)
        reserve.assert_called_once_with(budget)
        forbidden.assert_not_called()
        start = 0 if kind == "object" else 17
        assert files.streams == [{"start": start, "end": start + len(encoded) - 1}]
        assert files.closed == 1 and files.bodies[0].closed
        assert max(files.read_sizes) <= 64 * 1024
        assert files.read_sizes[-1] == 1  # Probe EOF rather than trusting the map.
        assert files.read_cache.used_bytes == 0
    finally:
        await files.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["object", "stored", "deflate"])
async def test_empty_memory_and_spool_parity(kind, tmp_path):
    encoded, admitted = resource(kind, b"")
    files = Files(encoded)
    path = tmp_path / "empty"
    try:
        async with reader.read_resource_bytes(files, admitted, maximum=0) as value:
            assert value == b""
        assert await reader.write_resource(files, admitted, path, maximum=0) == 0
        assert path.read_bytes() == b""
        assert len(files.streams) == (1 if encoded else 0)
        assert files.closed == len(files.streams)
        assert files.read_cache.used_bytes == 0
    finally:
        await files.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["stored", "deflate"])
async def test_empty_member_still_validates_crc_or_compressed_eof(kind, tmp_path):
    encoded, admitted = resource(kind, b"")
    if kind == "stored":
        admitted = with_delivery(admitted, crc32=1)
    else:
        encoded = b""
        admitted = with_delivery(admitted, length=0)
    files = Files(encoded)
    path = tmp_path / "invalid-empty"
    try:
        with pytest.raises(StorageError, match="storage.integrity_failed"):
            async with reader.read_resource_bytes(files, admitted, maximum=0):
                pytest.fail("invalid empty member")
        with pytest.raises(StorageError, match="storage.integrity_failed"):
            await reader.write_resource(files, admitted, path, maximum=0)
        assert not path.exists()
        assert not files.streams
        assert files.read_cache.used_bytes == 0
    finally:
        await files.close()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("kind", "corruption"),
    [
        (kind, corruption)
        for kind in ("gzip", "stored", "deflate", "object")
        for corruption in (
            "short",
            "extra",
            "changed",
            "decoded_small",
            "decoded_large",
        )
        if (kind, corruption) != ("object", "changed")
    ],
)
async def test_spool_failure_removes_partial(kind, corruption, tmp_path):
    payload = b"the exact imported chapter or image" * 10000
    encoded, admitted = resource(kind, payload)
    if corruption == "short":
        encoded = encoded[:-1]
    elif corruption == "extra":
        encoded += b"x"
    elif corruption == "changed":
        changed = bytearray(encoded)
        changed[len(encoded) // 2] ^= 8
        encoded = bytes(changed)
    else:
        size = len(payload) + (1 if corruption == "decoded_large" else -1)
        admitted = (
            replace(admitted, object_size=size)
            if kind == "object"
            else with_delivery(admitted, decoded_length=size)
        )
    files = Files(encoded)
    path = tmp_path / "failed"
    try:
        with pytest.raises(StorageError, match="storage.integrity_failed"):
            await reader.write_resource(files, admitted, path, maximum=len(payload) + 1)
        assert not path.exists()
        assert files.closed == 1 and files.bodies[0].closed
        assert files.read_cache.used_bytes == 0
    finally:
        await files.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["gzip", "deflate"])
@pytest.mark.parametrize("corruption", ["no_eof", "trailing", "concatenated"])
async def test_mapped_compressed_stream_must_end_exactly(kind, corruption, tmp_path):
    payload = b"canonical fragment or image" * 1000
    encoded, admitted = resource(kind, payload)
    encoded = (
        encoded[:-1]
        if corruption == "no_eof"
        else encoded + (b"trailing" if corruption == "trailing" else encoded)
    )
    admitted = replace(
        with_delivery(admitted, length=len(encoded)), object_size=17 + len(encoded)
    )
    files = Files(encoded)
    path = tmp_path / "bad-compressed"
    try:
        with pytest.raises(StorageError, match="storage.integrity_failed"):
            await reader.write_resource(files, admitted, path, maximum=len(payload))
        assert not path.exists()
        assert files.closed == 1
        assert files.read_cache.used_bytes == 0
    finally:
        await files.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["gzip", "stored", "deflate"])
async def test_valid_encoding_must_match_existing_digest_or_crc(kind, tmp_path):
    payload = b"valid bytes with incorrect admitted integrity" * 100
    encoded, admitted = resource(kind, payload)
    admitted = with_delivery(
        admitted,
        **(
            {"sha256": "0" * 64}
            if kind == "gzip"
            else {"crc32": admitted.resource.delivery.crc32 ^ 1}
        ),
    )
    files = Files(encoded)
    path = tmp_path / "bad-digest"
    try:
        with pytest.raises(StorageError, match="storage.integrity_failed"):
            await reader.write_resource(files, admitted, path, maximum=len(payload))
        assert not path.exists()
        assert files.read_cache.used_bytes == 0
    finally:
        await files.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["maximum", "span", "capacity"])
async def test_spool_admission_precedes_file_or_provider_io(failure, tmp_path):
    payload = b"some output"
    encoded, admitted = resource("gzip", payload)
    maximum = len(payload)
    if failure == "span":
        admitted = replace(admitted, object_size=admitted.object_size - 1)
    elif failure == "maximum":
        maximum -= 1
    files = Files(encoded, memory_bytes=1 if failure == "capacity" else 1024**2)
    path = tmp_path / "not-created"
    try:
        code = "storage.busy" if failure == "capacity" else "storage.integrity_failed"
        with pytest.raises(StorageError, match=code):
            await reader.write_resource(files, admitted, path, maximum=maximum)
        assert not path.exists()
        assert not files.streams and not files.ranges
        assert files.read_cache.used_bytes == 0
    finally:
        await files.close()


@pytest.mark.asyncio
async def test_spool_does_not_overwrite_or_unlink_existing_path(tmp_path):
    encoded, admitted = resource("object", b"new bytes")
    path = tmp_path / "existing"
    path.write_bytes(b"original bytes")
    files = Files(encoded)
    try:
        with pytest.raises(FileExistsError):
            await reader.write_resource(files, admitted, path, maximum=100)
        assert path.read_bytes() == b"original bytes"
        assert not files.streams and not files.ranges
        assert files.work._resources == 0
        assert files.read_cache.used_bytes == 0
    finally:
        await files.close()


@pytest.mark.asyncio
async def test_spool_rejects_provider_chunk_larger_than_requested(tmp_path):
    encoded, admitted = resource("object", b"x" * 100000)
    files = Files(encoded)

    class Overrun(BytesIO):
        def read(self, size):
            return super().read(size + 1)

    files.open_body = lambda: Overrun(encoded)
    path = tmp_path / "overrun"
    try:
        with pytest.raises(StorageError, match="storage.integrity_failed"):
            await reader.write_resource(files, admitted, path, maximum=len(encoded))
        assert not path.exists()
        assert files.closed == 1 and files.bodies[0].closed
        assert files.read_cache.used_bytes == 0
    finally:
        await files.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["short_write", "write", "close"])
async def test_spool_io_failure_closes_then_unlinks_preserving_cause(
    failure, tmp_path, monkeypatch
):
    encoded, admitted = resource("object", b"x" * 100000)
    files = Files(encoded)
    path = tmp_path / "io-failure"
    cause = OSError("synthetic disk failure")

    def write(raw, chunk):
        if failure == "short_write":
            return raw.write(chunk[:-1])
        if failure == "write":
            raise cause
        return raw.write(chunk)

    def close(raw):
        raw.close()
        # Even failing teardown must not mask the original write exception.
        raise cause if failure == "close" else OSError("synthetic close failure")

    destination = Destination(monkeypatch, path, write=write, close=close)
    original_unlink = Path.unlink
    removed = []

    def unlink(candidate, **kwargs):
        assert destination.raw.closed
        removed.append(candidate)
        return original_unlink(candidate, **kwargs)

    monkeypatch.setattr(Path, "unlink", unlink)
    try:
        with pytest.raises((OSError, StorageError)) as caught:
            await reader.write_resource(files, admitted, path, maximum=len(encoded))
        if failure == "short_write":
            assert caught.value.code == "storage.local_io_failed"
        else:
            assert caught.value is cause
        assert removed == [path] and not path.exists()
        assert destination.raw.closed and files.bodies[0].closed
        assert files.read_cache.used_bytes == 0
    finally:
        await files.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("write_fails", [True, False])
async def test_spool_provider_close_failure_preserves_cause(
    write_fails, tmp_path, monkeypatch
):
    encoded, admitted = resource("object", b"some bytes")
    files = Files(encoded)
    path = tmp_path / "provider-close-failure"
    cause = OSError("original write failure")
    close_error = OSError("provider close failure")

    class BadClose(BytesIO):
        def close(self):
            super().close()
            raise close_error

    files.open_body = lambda: BadClose(encoded)
    destination = Destination(
        monkeypatch, path, write=Mock(side_effect=cause) if write_fails else None
    )
    try:
        with pytest.raises(OSError) as caught:
            await reader.write_resource(files, admitted, path, maximum=len(encoded))
        assert caught.value is (cause if write_fails else close_error)
        assert not path.exists()
        assert destination.raw.closed and files.bodies[0].closed
        assert files.read_cache.used_bytes == 0
    finally:
        await files.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("stage", ["open", "write", "close"])
@pytest.mark.parametrize("shutdown", [False, True])
async def test_spool_cancel_drains_active_file_work_before_removal(
    stage, shutdown, tmp_path, monkeypatch
):
    encoded, admitted = resource("object", b"x" * 100000)
    files = Files(encoded)
    path = tmp_path / "canceled"
    entered, release = Event(), Event()
    events = []

    def block():
        entered.set()
        assert release.wait(5)
        assert path.exists() and not destination.raw.closed

    def write(raw, chunk):
        if stage == "write":
            events.append("write-start")
            block()
        result = raw.write(chunk)
        events.append("write-end")
        return result

    def close(raw):
        if stage == "close" and not raw.closed:
            block()
        raw.close()
        events.append("closed")

    destination = Destination(
        monkeypatch,
        path,
        write=write,
        close=close,
        opened=block if stage == "open" else None,
    )
    original_unlink = Path.unlink

    def unlink(candidate, **kwargs):
        assert destination.raw.closed
        events.append("removed")
        return original_unlink(candidate, **kwargs)

    monkeypatch.setattr(Path, "unlink", unlink)
    task = asyncio.create_task(
        reader.write_resource(files, admitted, path, maximum=len(encoded))
    )
    stopping = None
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        task.cancel("original disconnect")
        if shutdown:
            stopping = asyncio.create_task(files.work.aclose())
        await asyncio.sleep(0)
        task.cancel("repeated disconnect")
        await asyncio.sleep(0)
        assert not task.done()
        assert stopping is None or not stopping.done()
        assert not destination.raw.closed and path.exists()
        assert files.read_cache.used_bytes == 6 * 64 * 1024
        if stage == "write":
            assert files.closed == 0 and not files.bodies[0].closed
        release.set()
        with pytest.raises(asyncio.CancelledError, match="original disconnect"):
            await task
        assert not path.exists() and destination.raw.closed
        assert events[-2:] == ["closed", "removed"]
        assert files.closed == (0 if stage == "open" else 1)
        assert files.work._resources == files.work._admitted == 0
        assert files.read_cache.used_bytes == 0
        if stopping is not None:
            await stopping
    finally:
        release.set()
        await asyncio.gather(
            task, *([stopping] if stopping else []), return_exceptions=True
        )
        await files.close()


@pytest.mark.asyncio
@pytest.mark.parametrize("cancel_queued", [True, False])
async def test_spool_queued_write_cleans_up_despite_pool_saturation(
    cancel_queued, tmp_path, monkeypatch
):
    encoded, admitted = resource("object", b"x" * 100000)
    work = StorageWork(workers=1, queued=1, queue_timeout=0.02)
    files = Files(encoded, work=work)
    path = tmp_path / "queued"
    destination = Destination(monkeypatch, path)
    entered, release = Event(), Event()
    busy = None
    original_stream = files.stream

    def occupy():
        entered.set()
        assert release.wait(5)

    @asynccontextmanager
    async def stream(*args, **kwargs):
        nonlocal busy
        async with original_stream(*args, **kwargs) as body:

            async def read(size):
                nonlocal busy
                chunk = await body.read(size)
                if busy is None:
                    busy = asyncio.create_task(work.run(occupy))
                    assert await asyncio.to_thread(entered.wait, 5)
                return chunk

            yield SimpleNamespace(read=read)

    monkeypatch.setattr(files, "stream", stream)
    task = asyncio.create_task(
        reader.write_resource(files, admitted, path, maximum=len(encoded))
    )
    try:
        async with asyncio.timeout(5):
            while work._admitted != 2:
                await asyncio.sleep(0)
        if cancel_queued:
            task.cancel("queued disconnect")
        await asyncio.sleep(0.04)  # Teardown outlives the foreground deadline.
        task.cancel("repeated disconnect")
        await asyncio.sleep(0)
        assert not task.done()
        assert destination.write_sizes == [] and not destination.raw.closed
        assert files.closed == 0 and not files.bodies[0].closed
        assert files.read_cache.used_bytes == 6 * 64 * 1024
        release.set()
        await busy
        with pytest.raises(
            asyncio.CancelledError if cancel_queued else StorageError,
            match="queued disconnect" if cancel_queued else "storage.busy",
        ):
            await task
        assert destination.raw.closed and not path.exists()
        assert files.closed == 1
        assert work._resources == work._admitted == 0
        assert files.read_cache.used_bytes == 0
    finally:
        release.set()
        await asyncio.gather(task, *([busy] if busy else []), return_exceptions=True)
        await files.close()


@pytest.mark.asyncio
async def test_spool_cancel_drains_provider_read_before_closing_or_unlinking(
    tmp_path, monkeypatch
):
    encoded, admitted = resource("object", b"some bytes")
    files = Files(encoded)
    path = tmp_path / "blocked-provider"
    destination = Destination(monkeypatch, path)
    entered, release = Event(), Event()

    class BlockedBody(BytesIO):
        def read(self, size):
            entered.set()
            assert release.wait(5)
            assert not self.closed
            assert path.exists() and not destination.raw.closed
            return super().read(size)

    files.open_body = lambda: BlockedBody(encoded)
    task = asyncio.create_task(
        reader.write_resource(files, admitted, path, maximum=len(encoded))
    )
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert not destination.raw.closed and not files.bodies[0].closed
        assert files.read_cache.used_bytes == 6 * 64 * 1024
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert not path.exists()
        assert destination.raw.closed and files.bodies[0].closed
        assert not destination.write_sizes
        assert files.work._resources == files.work._admitted == 0
        assert files.read_cache.used_bytes == 0
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)
        await files.close()


@pytest.mark.asyncio
async def test_request_workspace_reclaims_validated_file_when_final_return_is_canceled(
    tmp_path, monkeypatch
):
    encoded, admitted = resource("object", b"complete validated response")
    files = Files(encoded)
    budget = DiskBudget(tmp_path, total_bytes=1024**2, min_free_bytes=0)
    workspaces = StorageWorkspaces(tmp_path / "work", budget, files.work)
    entered, release = Event(), Event()
    original_close = reader._FileSink.close
    paths = []

    def close(sink):
        if sink.complete:
            assert sink.output.closed
            assert sink.destination.read_bytes() == encoded
            entered.set()
            assert release.wait(5)
        return original_close(sink)

    monkeypatch.setattr(reader._FileSink, "close", close)

    async def request():
        async with workspaces.acquire(1024**2) as workspace:
            path = workspace.root / "decoded"
            paths.append(path)
            return await reader.write_resource(
                files, admitted, path, maximum=len(encoded)
            )

    task = asyncio.create_task(request())
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done() and paths[0].exists()
        assert budget.used_bytes == 1024**2 and files.closed == 1
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert not paths[0].exists() and not list(workspaces.root.iterdir())
        assert budget.used_bytes == files.read_cache.used_bytes == 0
        assert files.work._resources == files.work._admitted == 0
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)
        await workspaces.aclose()
        await files.close()


@pytest.mark.parametrize("kind", ["epub", "pdf"])
@pytest.mark.parametrize("status", [400, 404, 409, 502, 503])
def test_managed_read_error_retries_only_temporary_unavailability(kind, status):
    from app.services.content.reading.managed_epub_read import epub_error
    from app.services.content.reading.managed_pdf_read import managed_pdf_error

    error = (epub_error if kind == "epub" else managed_pdf_error)(status=status)
    assert error.retryable is (status == 503)
    assert error.headers["Cache-Control"] == "private, no-store"


@pytest.mark.parametrize("failure", [False, True])
def test_cached_decoder_releases_zero_copy_chunks_even_in_retained_tracebacks(failure):
    payload = b"a" * (2 * reader._CHUNK + 7)
    _, admitted = resource("object", payload)
    views = []
    output = bytearray()
    decoder = reader._Decoder(admitted.resource.delivery, len(payload), output.extend)
    original = decoder.feed

    def feed(chunk):
        assert isinstance(chunk, memoryview) and chunk.readonly
        assert chunk.obj is payload  # No per-chunk or parent copies.
        views.append(chunk)
        original(chunk)
        if failure:
            raise StorageError("storage.integrity_failed")

    decoder.feed = feed
    with memoryview(payload) as parent:
        if failure:
            with pytest.raises(StorageError) as caught:
                decoder.consume(parent)
            assert caught.value.__traceback__ is not None
        else:
            assert decoder.consume(parent) == len(payload)
            assert output == payload
        assert parent.obj is payload  # Decoder only releases its own exports.
        for view in views:
            with pytest.raises(ValueError, match="released memoryview"):
                _ = view.obj


class PackedFiles(Files):
    """Real shared physical range-cache lifetime, deterministic transport only."""

    def __init__(self, encoded):
        super().__init__(encoded)
        self.read_cache = StorageReadCache(total_bytes=1024**2, retained_bytes=65536)

    @asynccontextmanager
    async def borrow_range(self, object_id, *, start, end, batch_end=None):
        async def load(first, last):
            self.ranges.append({"start": first, "end": last})
            return self.encoded[first : last + 1]

        async with self.read_cache.borrow_range(
            object_id, start, end, load, batch_end=batch_end
        ) as view:
            yield view


@pytest.mark.asyncio
@pytest.mark.parametrize("corrupt_neighbor", [False, True])
async def test_batched_members_decode_only_demand_then_reuse_compressed_neighbor(
    corrupt_neighbor, monkeypatch
):
    first, a = resource("gzip", b"first requested chapter" * 100)
    second, b = resource("gzip", b"second requested chapter" * 100)
    gap = b"not a gzip member: untouched padding"
    offset = 17 + len(first) + len(gap)
    packed = b"x" * 17 + first + gap + second
    a = replace(a, object_size=len(packed))
    b = replace(with_delivery(b, offset=offset), object_size=len(packed))
    if corrupt_neighbor:
        b = with_delivery(b, sha256="0" * 64)
    files = PackedFiles(packed)
    decoded = []
    original = reader._Decoder.finish

    def finish(decoder):
        decoded.append(decoder.delivery.offset)
        return original(decoder)

    monkeypatch.setattr(reader._Decoder, "finish", finish)
    try:
        async with reader.read_resource_bytes(
            files, a, maximum=10000, batch_end=len(packed) - 1
        ) as value:
            assert value == b"first requested chapter" * 100
        assert decoded == [17]  # Speculative member/gaps never decoded early.
        assert files.ranges == [{"start": 17, "end": len(packed) - 1}]
        if corrupt_neighbor:
            with pytest.raises(StorageError, match="storage.integrity_failed"):
                async with reader.read_resource_bytes(files, b, maximum=10000):
                    pytest.fail("An existing parent fill is not integrity validation")
        else:
            async with reader.read_resource_bytes(files, b, maximum=10000) as value:
                assert value == b"second requested chapter" * 100
        assert decoded == [17, offset]
        assert len(files.ranges) == 1  # The later demand borrows the parent bytes.
        assert files.read_cache.used_bytes == len(packed) - 17
    finally:
        await files.close()
    assert files.read_cache.used_bytes == 0


def test_image_aliases_preserve_exact_then_opf_relative_then_unique_basename():
    images = [
        SimpleNamespace(path=path, key=str(i))
        for i, path in enumerate(
            (
                "OEBPS/Images/cover.png",
                "Images/cover.png",
                "OEBPS/Art/cover.png",
                "OEBPS/Art/unique.png",
            )
        )
    ]
    aliases = image_aliases(images, "OEBPS")
    assert aliases["Images/cover.png"] == "1"  # Full path wins over OPF-relative.
    assert aliases["Art/cover.png"] == "2"
    assert "cover.png" not in aliases  # Ambiguous basename never guesses.
    assert aliases["unique.png"] == aliases["Art/unique.png"] == "3"
