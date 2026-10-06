"""Decoded HTTP bodies over real worker/workspace/cache/stream ownership.

Only receipt lookup and the remote byte transport are synthetic. Domain routes,
source hydration and publication authorization are deliberately out of scope.
"""

import asyncio
from contextlib import asynccontextmanager
from dataclasses import replace
from io import BytesIO
from pathlib import Path
from random import Random
from threading import get_ident
from types import MethodType
from unittest.mock import Mock

import anyio
import pytest
import pytest_asyncio
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from starlette.middleware.gzip import GZipMiddleware
from starlette.requests import ClientDisconnect

from app.db.pragmas import install_sqlite_pragmas
from app.models.core.managed_storage_orm import ManagedObject
from app.services.content.core import managed_resource_read as reader
from app.services.content.core import managed_resource_response as owner
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import StorageError
from app.services.core.observability import (
    ApplicationError,
    StructuredJsonFormatter,
    bind_request_context,
    reset_request_context,
)
from app.services.core.s3_storage import S3ObjectStream
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_read_cache import StorageReadCache
from app.services.core.storage_work import StorageWork
from app.services.core.storage_workspace import StorageWorkspaces
from tests.test_managed_byte_response import (
    CHUNK,
    PRIVATE,
    Gate,
    SyntheticFiles,
    SyntheticStorage,
    body,
    disconnected_never,
    headers,
    run_response,
    scope,
)
from tests.test_managed_resource_read import resource, with_delivery


class Storage(SyntheticStorage):
    def __init__(self):
        super().__init__()
        self.data = b""
        self.transform = lambda value: value
        self.ranges = []
        self.range_error = None

    def read_range(self, receipt, *, start, end):
        """Exact synchronous GET seam for real ManagedFiles.cached_range."""
        self.threads.append(get_ident())
        self.ranges.append((receipt, start, end))
        if self.read_gate is not None:
            self.read_gate.wait()
        if self.range_error is not None:
            raise self.range_error
        data = self.transform(self.data[start : end + 1])
        if len(data) != end - start + 1:
            raise StorageError("storage.integrity_failed")
        return data

    def open_read(self, receipt, *, start=None, end=None):
        self.threads.append(get_ident())
        self.opens.append((receipt, start, end))
        storage = self

        class Body(BytesIO):
            def read(self, size):
                storage.threads.append(get_ident())
                storage.read_sizes.append(size)
                if storage.read_gate is not None:
                    storage.read_gate.wait()
                assert not self.closed
                return super().read(size)

            def close(self):
                storage.threads.append(get_ident())
                super().close()
                storage.closes += 1

        data = self.data if start is None else self.data[start : end + 1]
        stream = Body(self.transform(data))
        self.bodies.append(stream)
        return S3ObjectStream(stream, len(data), lambda: None)


@pytest_asyncio.fixture(loop_scope="function")
async def files(tmp_path):
    value = SyntheticFiles()
    await value.work.aclose()
    value.storage = Storage()
    value.work = StorageWork(workers=1, queued=1, queue_timeout=0.05)
    value.read_cache = StorageReadCache(total_bytes=6 * CHUNK, retained_bytes=0)
    budget = DiskBudget(tmp_path, total_bytes=8 * 1024**2, min_free_bytes=0)
    value.workspaces = StorageWorkspaces(tmp_path / "work", budget, value.work)
    try:
        yield value
    finally:
        if value.storage.read_gate is not None:
            value.storage.read_gate.release.set()
        await value.aclose()
        assert value.active_leases == value.work._resources == value.work._admitted == 0
        assert budget.used_bytes == value.read_cache.used_bytes == 0


@pytest_asyncio.fixture(loop_scope="function")
async def cached_files(files):
    await files.read_cache.aclose()
    files.read_cache = StorageReadCache(
        total_bytes=8 * 1024**2, retained_bytes=2 * 1024**2
    )
    return files


def configure(files, kind="deflate", payload=b"decoded image" * 10000):
    encoded, admitted = resource(kind, payload)
    files.storage.data = (
        encoded if kind == "object" else b"p" * 17 + encoded + b"other member"
    )
    files.receipt = replace(
        files.receipt,
        size_bytes=len(files.storage.data),
        sha256=admitted.object_sha256,
    )
    return replace(
        admitted,
        object_size=files.receipt.size_bytes,
        resource=admitted.resource.model_copy(update={"media_type": "image/png"}),
    )


def assert_clean(files):
    assert files.workspaces.budget.used_bytes == files.read_cache.used_bytes == 0
    assert not list(files.workspaces.root.iterdir())
    assert files.work._resources == files.work._admitted == files.active_leases == 0
    assert all(value.closed for value in files.storage.bodies)


class FileSpy:
    """Real file descriptors, with synchronous worker boundary instrumentation."""

    def __init__(self, monkeypatch, files):
        self.handles, self.calls, self.threads = [], [], []
        self.gates, self.failures = {}, {}
        self.deleted = []
        original_open = Path.open
        original_delete = files.workspaces._delete
        spy = self

        class Handle:
            def __init__(self, raw, mode):
                self.raw, self.mode = raw, mode
                spy.handles.append(self)

            def write(self, chunk):
                spy.record("write", len(chunk))
                return self.raw.write(chunk)

            def read(self, size):
                spy.record("read", size)
                assert not self.raw.closed
                return self.raw.read(size)

            def close(self):
                spy.record("close_" + self.mode)
                return self.raw.close()

        def open_file(path, mode="r", *args, **kwargs):
            if path.name != "decoded":
                return original_open(path, mode, *args, **kwargs)
            raw = original_open(path, mode, *args, **kwargs)
            handle = Handle(raw, mode)
            try:
                spy.record("open_" + mode)
            except BaseException:
                raw.close()
                raise
            if mode == "rb":
                assert kwargs.get("buffering") == 0
                assert all(h.raw.closed for h in spy.handles if h.mode == "xb")
            return handle

        def delete(workspace):
            assert all(h.raw.closed for h in spy.handles), "removed before file close"
            spy.record("delete")
            spy.deleted.append(workspace.root)
            return original_delete(workspace)

        monkeypatch.setattr(Path, "open", open_file)
        monkeypatch.setattr(files.workspaces, "_delete", delete)

    def record(self, stage, size=None):
        self.threads.append(get_ident())
        self.calls.append((stage, size))
        if gate := self.gates.get(stage):
            gate.wait()
        if failure := self.failures.get(stage):
            raise failure


@pytest.mark.parametrize("kind", ["gzip", "stored", "deflate", "object"])
@pytest.mark.parametrize("compressible", [True, False])
async def test_large_response_with_tiny_ram_and_exact_one_get(
    files, kind, compressible, monkeypatch
):
    payload = (
        b"large image data" * 100000 if compressible else Random(42).randbytes(1024**2)
    )
    admitted = configure(files, kind, payload)
    spy = FileSpy(monkeypatch, files)
    forbidden = Mock(
        side_effect=AssertionError("source/cache materialization forbidden")
    )
    for name in ("materialize", "borrow_range", "cached_range", "read_range"):
        monkeypatch.setattr(files, name, forbidden)
    monkeypatch.setattr(files.read_cache, "read", forbidden)
    monkeypatch.setattr(files.read_cache, "borrow_range", forbidden)
    response = await owner.managed_resource_response(
        admitted, files, method="GET", maximum=len(payload)
    )
    assert not files.storage.opens and not spy.handles
    assert_clean(files)  # Response abandoned here would retain nothing.
    seen = 0
    chunks = 0
    final_send = False

    async def send(message):
        nonlocal seen, chunks, final_send
        if message["type"] == "http.response.start":
            actual = headers([message])
            assert actual["content-length"] == str(len(payload))
            assert actual["content-type"] == "image/png"
            assert actual["cache-control"] == "private, no-store"
            assert actual["content-encoding"] == "identity"
            assert actual["x-content-type-options"] == "nosniff"
            assert PRIVATE not in str(actual)
            assert ("accept-ranges" in actual) == (kind == "object")
        chunk = message.get("body", b"")
        if chunk:
            assert len(chunk) <= CHUNK
            assert chunk == payload[seen : seen + len(chunk)]
            seen += len(chunk)
            chunks += 1
        if kind != "object":
            assert files.storage.closes == 1  # Verified before even the headers.
            assert files.read_cache.used_bytes == 3 * CHUNK
            assert files.workspaces.budget.used_bytes == len(payload)
            assert len(list(files.workspaces.root.glob("*/decoded"))) == 1
            assert not spy.handles[-1].raw.closed
        else:
            assert files.workspaces.budget.used_bytes == 0
            assert files.read_cache.used_bytes == 3 * CHUNK
            assert not spy.handles
        if message.get("more_body") is False:
            final_send = True  # Owners must survive this final empty send too.

    await GZipMiddleware(response, minimum_size=1)(scope(), disconnected_never, send)
    assert seen == len(payload) and chunks > 10 and final_send
    delivery = admitted.resource.delivery
    expected = (None, None) if kind == "object" else (17, 17 + delivery.length - 1)
    assert files.storage.opens == [(files.receipt, *expected)]
    assert files.storage.closes == 1
    assert max(files.storage.read_sizes) <= CHUNK
    assert all(thread != get_ident() for thread in files.storage.threads + spy.threads)
    assert all(size <= CHUNK for _, size in spy.calls if size is not None)
    forbidden.assert_not_called()
    assert_clean(files)


@pytest.mark.parametrize("kind", ["gzip", "stored", "deflate", "object"])
@pytest.mark.parametrize("condition", [None, "strong", "weak", "list", "star"])
async def test_metadata_only_without_ram_disk_or_provider(files, kind, condition):
    admitted = configure(files, kind)
    workspaces = files.workspaces
    files.workspaces = None
    files.read_cache._total = 1
    try:
        head = await owner.managed_resource_response(
            admitted, files, method="HEAD", maximum=10**6
        )
        etag = head.headers["etag"]
        value = {
            "strong": etag,
            "weak": "W/" + etag,
            "list": f'"other", W/{etag}',
            "star": "*",
        }.get(condition)
        response = (
            head
            if condition is None
            else await owner.managed_resource_response(
                admitted, files, method="GET", maximum=10**6, if_none_match=value
            )
        )
        messages = await run_response(
            response, method="HEAD" if condition is None else "GET"
        )
        assert messages[0]["status"] == (200 if condition is None else 304)
        assert body(messages) == b""
        assert ("content-length" in headers(messages)) == (condition is None)
        assert len(files.lease_calls) == (1 if condition is None else 2)
        assert not files.storage.opens and not files.storage.read_sizes
        assert (
            files.active_leases
            == files.read_cache.used_bytes
            == workspaces.budget.used_bytes
            == 0
        )
    finally:
        files.workspaces = workspaces


async def test_whole_object_needs_no_configured_disk(files):
    admitted = configure(files, "object", b"whole image")
    workspaces = files.workspaces
    files.workspaces = None
    try:
        response = await owner.managed_resource_response(
            admitted, files, method="GET", maximum=100
        )
        assert body(await run_response(response)) == b"whole image"
        assert len(files.storage.opens) == 1
    finally:
        files.workspaces = workspaces


@pytest.mark.parametrize("cached", [False, True])
async def test_whole_object_buffer_refusal_precedes_provider_and_headers(files, cached):
    admitted = configure(files, "object", b"image" * CHUNK)
    files.read_cache._total = 3 * CHUNK - 1
    response = await owner.managed_resource_response(
        admitted, files, method="GET", maximum=10**6, cache_small=cached
    )
    messages = []

    async def send(message):
        messages.append(message)

    with pytest.raises(ApplicationError) as error:
        await response(scope(), disconnected_never, send)
    assert error.value.status_code == 503 and error.value.retryable
    assert not files.storage.opens and not messages
    assert_clean(files)


async def test_etag_stable_and_binds_revision_publication_and_resource(files):
    admitted = configure(files)

    async def head(value, tag=None):
        return await owner.managed_resource_response(
            value, files, method="HEAD", maximum=10**6, if_none_match=tag
        )

    etag = (await head(admitted)).headers["etag"]
    assert (await head(admitted, "W/" + etag)).status_code == 304
    for changed in (
        replace(admitted, revision="e" * 64),
        replace(admitted, publication_id="other"),
        replace(
            admitted, resource=admitted.resource.model_copy(update={"key": "another"})
        ),
    ):
        response = await head(changed, etag)
        assert response.status_code == 200 and response.headers["etag"] != etag
    assert not files.storage.opens


@pytest.mark.parametrize("phase", ["head", "conditional", "lazy"])
async def test_receipt_validation_before_any_body_or_disk(files, phase):
    admitted = configure(files)
    response = None
    if phase == "lazy":
        response = await owner.managed_resource_response(
            admitted, files, method="GET", maximum=10**6
        )
    files.receipt = replace(files.receipt, sha256="0" * 64)
    messages = []

    async def send(message):
        messages.append(message)

    with pytest.raises(ApplicationError) as error:
        if response is not None:
            await response(scope(), disconnected_never, send)
        else:
            await owner.managed_resource_response(
                admitted,
                files,
                method="HEAD" if phase == "head" else "GET",
                maximum=10**6,
                if_none_match="*",
            )
    assert error.value.code == "content.resource.integrity.failed"
    assert not messages and not files.storage.opens
    assert_clean(files)


@pytest.mark.parametrize("kind", ["gzip", "stored", "deflate"])
@pytest.mark.parametrize(
    "failure", ["short", "extra", "integrity", "decoded_small", "decoded_large"]
)
async def test_corrupt_member_fails_before_headers(files, kind, failure):
    payload = b"a verified image" * 10000
    admitted = configure(files, kind, payload)
    if failure == "short":
        files.storage.transform = lambda value: value[:-1]
    elif failure == "extra":
        files.storage.transform = lambda value: value + b"x"
    elif failure == "integrity":
        admitted = with_delivery(
            admitted, **({"sha256": "0" * 64} if kind == "gzip" else {"crc32": 0})
        )
    else:
        admitted = with_delivery(
            admitted,
            decoded_length=len(payload) + (1 if failure == "decoded_large" else -1),
        )
    response = await owner.managed_resource_response(
        admitted, files, method="GET", maximum=10**6
    )
    messages = []

    async def send(message):
        messages.append(message)

    with pytest.raises(ApplicationError) as error:
        await response(scope(), disconnected_never, send)
    assert error.value.status_code == 502
    assert not messages
    assert len(files.storage.opens) == files.storage.closes == 1
    assert_clean(files)


@pytest.mark.parametrize("kind", ["stored", "deflate"])
async def test_empty_member_is_verified_and_cleaned(files, kind):
    admitted = configure(files, kind, b"")
    response = await owner.managed_resource_response(
        admitted, files, method="GET", maximum=0
    )
    messages = await run_response(response)
    assert body(messages) == b"" and headers(messages)["content-length"] == "0"
    assert len(files.storage.opens) == (0 if kind == "stored" else 1)
    assert_clean(files)


@pytest.mark.parametrize(
    "pressure", ["ram", "disk", "free_disk", "read_ram", "unconfigured"]
)
async def test_capacity_refusal_is_safe_retryable_without_residue(
    files, pressure, monkeypatch
):
    admitted = configure(files)
    reservations = []
    workspaces = files.workspaces
    if pressure == "ram":
        files.read_cache._total = 6 * CHUNK - 1
    elif pressure == "disk":
        workspaces.budget.total_bytes = 1
    elif pressure == "free_disk":
        monkeypatch.setattr(workspaces.budget, "_free", lambda root: 0)
    elif pressure == "unconfigured":
        files.workspaces = None
    else:
        original = owner.write_resource

        async def write(*args, **kwargs):
            result = await original(*args, **kwargs)
            reservation = files.read_cache.reserve(6 * CHUNK)
            reservation.__enter__()
            reservations.append(reservation)
            return result

        monkeypatch.setattr(owner, "write_resource", write)
    messages = []

    async def send(message):
        messages.append(message)

    try:
        response = await owner.managed_resource_response(
            admitted, files, method="GET", maximum=10**6
        )
        with pytest.raises(ApplicationError) as error:
            await response(scope(), disconnected_never, send)
        assert error.value.status_code == 503 and error.value.retryable
        assert error.value.headers["Cache-Control"] == "private, no-store"
        assert PRIVATE not in str(error.value)
        assert not messages
        assert len(files.storage.opens) == (1 if pressure == "read_ram" else 0)
    finally:
        files.workspaces = workspaces
        for reservation in reservations:
            reservation.__exit__(None, None, None)
    assert_clean(files)


@pytest.mark.parametrize("failure", ["maximum", "span", "size", "hash", "method"])
async def test_invalid_metadata_or_method_never_acquires(files, failure):
    admitted = configure(files)
    maximum, method = 10**6, "GET"
    if failure == "maximum":
        maximum = 1
    elif failure == "span":
        admitted = with_delivery(admitted, offset=admitted.object_size)
    elif failure == "size":
        admitted = replace(admitted, object_size=True)
    elif failure == "hash":
        admitted = replace(admitted, object_sha256=PRIVATE)
    else:
        method = "POST"
    with pytest.raises(ApplicationError) as error:
        await owner.managed_resource_response(
            admitted, files, method=method, maximum=maximum
        )
    assert error.value.status_code == (405 if failure == "method" else 502)
    assert not files.lease_calls and not files.storage.opens
    assert PRIVATE not in str(error.value)
    assert_clean(files)


@pytest.mark.parametrize("stage", ["open_rb", "read", "write"])
async def test_local_io_errors_are_safe_and_before_headers(
    files, monkeypatch, stage, caplog
):
    admitted = configure(files)
    spy = FileSpy(monkeypatch, files)
    spy.failures[stage] = OSError(PRIVATE)
    response = await owner.managed_resource_response(
        admitted, files, method="GET", maximum=10**6
    )
    messages = []

    async def send(message):
        messages.append(message)

    token = bind_request_context(
        request_id="synthetic-member-failure", method="GET", path="/synthetic-resource"
    )
    try:
        with pytest.raises(ApplicationError) as error:
            await response(scope(), disconnected_never, send)
    finally:
        reset_request_context(token)
    assert error.value.status_code == 503 and error.value.retryable
    assert PRIVATE not in str(error.value) and error.value.__suppress_context__
    records = [r for r in caplog.records if r.name == owner.__name__]
    assert len(records) == 1
    record = records[0]
    assert record.event == "content.resource.read_failed"
    assert record.request_id == "synthetic-member-failure"
    assert record.diagnostic_fields["phase"] == (
        "member_spool" if stage == "write" else "member_read"
    )
    assert record.diagnostic_fields["failure_chain"]
    assert record.exc_info is None
    assert PRIVATE not in StructuredJsonFormatter().format(record)
    assert not messages
    assert all(h.raw.closed for h in spy.handles)
    assert_clean(files)


async def test_existing_destination_not_overwritten(files, monkeypatch):
    admitted = configure(files)
    create, delete = files.workspaces._create, files.workspaces._delete

    def existing(size):
        workspace = create(size)
        (workspace.root / "decoded").write_bytes(b"original")
        return workspace

    def remove(workspace):
        assert (workspace.root / "decoded").read_bytes() == b"original"
        delete(workspace)

    monkeypatch.setattr(files.workspaces, "_create", existing)
    monkeypatch.setattr(files.workspaces, "_delete", remove)
    response = await owner.managed_resource_response(
        admitted, files, method="GET", maximum=10**6
    )
    with pytest.raises(ApplicationError):
        await run_response(response)
    assert not files.storage.opens
    assert_clean(files)


@pytest.mark.parametrize("stage", ["start", "body", "end"])
@pytest.mark.parametrize(
    "failure", [RuntimeError("send failed"), OSError("disconnect")]
)
async def test_failed_send_closes_file_before_workspace(
    files, monkeypatch, stage, failure
):
    spy = FileSpy(monkeypatch, files)
    response = await owner.managed_resource_response(
        configure(files), files, method="GET", maximum=10**6
    )

    async def send(message):
        current = (
            "start"
            if message["type"] == "http.response.start"
            else "body"
            if message["more_body"]
            else "end"
        )
        if current == stage:
            assert not spy.handles[-1].raw.closed
            raise failure

    with pytest.raises(
        ClientDisconnect if isinstance(failure, OSError) else RuntimeError
    ):
        await response(scope(), disconnected_never, send)
    assert all(h.raw.closed for h in spy.handles) and len(spy.deleted) == 1
    assert_clean(files)


async def checkpoint():
    """Schedule a turn, not a timing assumption about worker progress."""
    reached = asyncio.Event()
    asyncio.get_running_loop().call_soon(reached.set)
    await reached.wait()


@pytest.mark.parametrize(
    "stage",
    ["workspace", "write", "validated", "open_rb", "read", "close_rb", "delete"],
)
@pytest.mark.parametrize("cancel_kind", ["disconnect", "task", "anyio"])
async def test_cancellation_drains_file_and_workspace_boundaries(
    files, monkeypatch, stage, cancel_kind
):
    spy = FileSpy(monkeypatch, files)
    gate = Gate()
    if stage == "workspace":
        original = files.workspaces._create

        def create(size):
            workspace = original(size)
            gate.wait()
            return workspace

        monkeypatch.setattr(files.workspaces, "_create", create)
    elif stage == "validated":
        original = reader._FileSink.close

        def close(sink):
            if sink.complete:
                assert sink.output.raw.closed
                gate.wait()
            return original(sink)

        monkeypatch.setattr(reader._FileSink, "close", close)
    else:
        spy.gates[stage] = gate
    response = await owner.managed_resource_response(
        configure(files), files, method="GET", maximum=10**6
    )
    disconnect = asyncio.Event()
    cancel_scope = anyio.CancelScope()

    async def receive():
        await disconnect.wait()
        return {"type": "http.disconnect"}

    async def send(message):
        pass

    async def invoke():
        with cancel_scope:
            await response(scope(), receive, send)

    task = asyncio.create_task(invoke())
    try:
        await gate.reached()
        if cancel_kind == "disconnect":
            disconnect.set()
        elif cancel_kind == "task":
            task.cancel()
        else:
            cancel_scope.cancel()
        await checkpoint()
        task.cancel()
        await checkpoint()
        task.cancel()
        await checkpoint()
        assert not task.done()
        assert files.workspaces.budget.used_bytes > 0
        assert files.work._resources > 0
        if stage in {"write", "validated"}:
            assert files.read_cache.used_bytes == 6 * CHUNK
        elif stage in {"open_rb", "read", "close_rb"}:
            assert files.read_cache.used_bytes == 3 * CHUNK
    finally:
        gate.release.set()
        result = await asyncio.wait_for(asyncio.gather(task, return_exceptions=True), 5)
    assert result[0] is None or isinstance(result[0], asyncio.CancelledError)
    assert all(h.raw.closed for h in spy.handles) and len(spy.deleted) == 1
    assert_clean(files)


@pytest.mark.parametrize("shutdown", [False, True])
@pytest.mark.parametrize("queued", [0, 1])
async def test_saturated_pool_teardown_waits_with_repeated_cancel(
    files, monkeypatch, shutdown, queued
):
    spy = FileSpy(monkeypatch, files)
    response = await owner.managed_resource_response(
        configure(files), files, method="GET", maximum=10**6
    )
    sent, disconnect, closing = asyncio.Event(), asyncio.Event(), asyncio.Event()
    original_close = files.work._close_owned

    async def close(close, value):
        if value is spy.handles[-1]:
            closing.set()
        await original_close(close, value)

    monkeypatch.setattr(files.work, "_close_owned", close)

    async def send(message):
        if message.get("body"):
            sent.set()
            await asyncio.Future()

    async def receive():
        await disconnect.wait()
        return {"type": "http.disconnect"}

    task = asyncio.create_task(response(scope(), receive, send))
    await asyncio.wait_for(sent.wait(), 5)
    gate = Gate()
    occupied = asyncio.create_task(files.work.run(gate.wait))
    files.work._limit = 1 + queued
    files.work._queue_timeout = 5
    stopping = queued_work = None
    try:
        await gate.reached()
        if queued:
            enqueued = asyncio.Event()
            original_acquire = files.work._slots.acquire

            async def acquire():
                enqueued.set()
                return await original_acquire()

            monkeypatch.setattr(files.work._slots, "acquire", acquire)
            queued_work = asyncio.create_task(files.work.run(lambda: None))
            await asyncio.wait_for(enqueued.wait(), 5)
        assert files.work._admitted == files.work._limit
        disconnect.set()
        await asyncio.wait_for(closing.wait(), 5)
        if shutdown:
            stopping = asyncio.create_task(files.aclose())
        task.cancel()
        await checkpoint()
        task.cancel()
        await checkpoint()
        assert not task.done() and (stopping is None or not stopping.done())
        assert not spy.handles[-1].raw.closed and not spy.deleted
        assert files.read_cache.used_bytes == 3 * CHUNK
        assert files.workspaces.budget.used_bytes > 0
    finally:
        gate.release.set()
        await occupied
        if queued_work is not None:
            await queued_work
        await asyncio.wait_for(asyncio.gather(task, return_exceptions=True), 5)
        if stopping is not None:
            await asyncio.wait_for(stopping, 5)
    assert all(h.raw.closed for h in spy.handles)
    assert files.workspaces.budget.used_bytes == files.read_cache.used_bytes == 0
    assert not any(path.exists() for path in spy.deleted)


async def test_unstarted_and_explicit_iterator_close_need_no_gc(files):
    admitted = configure(files)
    unstarted = await owner.managed_resource_response(
        admitted, files, method="GET", maximum=10**6
    )
    canceled = asyncio.create_task(run_response(unstarted))
    canceled.cancel()
    with pytest.raises(asyncio.CancelledError):
        await canceled
    await unstarted.body_iterator.aclose()
    assert not files.storage.opens
    assert_clean(files)
    started = await owner.managed_resource_response(
        admitted, files, method="GET", maximum=10**6
    )
    assert len(await anext(started.body_iterator)) == CHUNK
    assert files.workspaces.budget.used_bytes > 0
    await started.body_iterator.aclose()
    assert_clean(files)


@pytest.mark.parametrize("stage", ["provider", "file"])
@pytest.mark.parametrize("spec", ["2.0", "2.4"])
async def test_receive_disconnect_during_read_drains_before_return(
    files, monkeypatch, stage, spec
):
    spy = FileSpy(monkeypatch, files)
    gate = Gate()
    if stage == "provider":
        files.storage.read_gate = gate
    else:
        spy.gates["read"] = gate
    response = await owner.managed_resource_response(
        configure(files), files, method="GET", maximum=10**6
    )
    disconnected = asyncio.Event()
    messages = []

    async def receive():
        await gate.reached()
        disconnected.set()
        return {"type": "http.disconnect"}

    async def send(message):
        messages.append(message)

    task = asyncio.create_task(response(scope(spec=spec), receive, send))
    try:
        await asyncio.wait_for(disconnected.wait(), 5)
        await checkpoint()
        assert not task.done() and not messages
        assert files.workspaces.budget.used_bytes > 0
        assert not spy.deleted
    finally:
        gate.release.set()
        await asyncio.wait_for(task, 5)
    assert not messages
    assert all(h.raw.closed for h in spy.handles)
    assert_clean(files)


@pytest.mark.integration
async def test_real_receipt_sql_pool_released_before_decode_and_send(files, tmp_path):
    url = f"sqlite+aiosqlite:///{(tmp_path / 'response.db').as_posix()}"
    engine = create_async_engine(url, pool_size=1, max_overflow=0)
    install_sqlite_pragmas(engine, database_url=url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    admitted = configure(files)
    async with engine.begin() as connection:
        await connection.run_sync(ManagedObject.__table__.create)
    async with sessions() as db:
        db.add(
            ManagedObject(
                id=admitted.resource.object_id,
                sha256=files.receipt.sha256,
                size_bytes=files.receipt.size_bytes,
                backend="s3",
                state="ready",
                intent_json=files.receipt.to_dict(),
                receipt_json=files.receipt.to_dict(),
            )
        )
        await db.commit()
    files._sessions = sessions
    files.lease = MethodType(ManagedFiles.lease, files)
    gate = files.storage.read_gate = Gate()
    task = None
    try:
        async with sessions() as db:
            assert (
                await db.scalar(select(ManagedObject.id)) == admitted.resource.object_id
            )
        response = await owner.managed_resource_response(
            admitted, files, method="GET", maximum=10**6
        )

        async def send(message):
            assert engine.pool.checkedout() == 0

        task = asyncio.create_task(response(scope(), disconnected_never, send))
        await gate.reached()
        assert engine.pool.checkedout() == 0
        async with asyncio.timeout(5):
            async with sessions() as db:
                assert await db.scalar(text("SELECT 1")) == 1
        gate.release.set()
        await asyncio.wait_for(task, 5)
        assert not files._readers
        assert_clean(files)
    finally:
        gate.release.set()
        if task is not None:
            await asyncio.gather(task, return_exceptions=True)
        await engine.dispose()


@pytest.mark.parametrize("kind", ["gzip", "stored", "deflate", "object"])
@pytest.mark.parametrize("size", [2 * CHUNK + 13, 1024**2])
async def test_small_cache_warm_reuse_without_workspace(
    cached_files, monkeypatch, kind, size
):
    files = cached_files
    payload = Random(42).randbytes(size)
    admitted = configure(files, kind, payload)
    workspace_owner = files.workspaces
    monkeypatch.setattr(files, "workspaces", None)
    forbidden = Mock(side_effect=AssertionError("cached image must not use disk"))
    monkeypatch.setattr(owner, "write_resource", forbidden)
    monkeypatch.setattr(files, "materialize", forbidden)
    etags = []
    for request in range(2):
        response = await owner.managed_resource_response(
            admitted, files, method="GET", maximum=size, cache_small=True
        )
        assert len(files.storage.ranges) == request
        assert files.read_cache._users == files.active_leases == 0
        seen = 0
        final_send = False

        async def send(message):
            nonlocal seen, final_send
            assert files.read_cache._users == 1
            assert files.read_cache.used_bytes >= 3 * size + 2 * CHUNK
            assert files.active_leases == 1
            assert workspace_owner.budget.used_bytes == 0
            if message["type"] == "http.response.start":
                actual = headers([message])
                assert actual["content-length"] == str(size)
                assert actual["content-type"] == "image/png"
                assert actual["content-encoding"] == "identity"
                assert actual["cache-control"] == "private, no-store"
                assert actual["x-content-type-options"] == "nosniff"
                assert ("accept-ranges" in actual) == (kind == "object")
                etags.append(actual["etag"])
            chunk = message.get("body", b"")
            if chunk:
                assert len(chunk) <= CHUNK
                assert chunk == payload[seen : seen + len(chunk)]
                seen += len(chunk)
            if message.get("more_body") is False:
                final_send = True

        await GZipMiddleware(response, minimum_size=1)(
            scope(), disconnected_never, send
        )
        assert seen == size and final_send
        assert files.read_cache._users == files.active_leases == 0
        assert len(files.storage.ranges) == 1
        assert not files.storage.opens
    span = (
        (0, size - 1)
        if kind == "object"
        else (17, 17 + admitted.resource.delivery.length - 1)
    )
    assert files.storage.ranges == [(files.receipt, *span)]
    assert files.read_cache.used_bytes == span[1] - span[0] + 1
    assert etags[0] == etags[1]
    assert not list(workspace_owner.root.iterdir())
    assert all(thread != get_ident() for thread in files.storage.threads)
    forbidden.assert_not_called()


@pytest.mark.parametrize("kind", ["gzip", "stored", "deflate", "object"])
@pytest.mark.parametrize("method,condition", [("HEAD", None), ("GET", "*")])
async def test_small_cache_metadata_only(
    cached_files, monkeypatch, kind, method, condition
):
    files = cached_files
    admitted = configure(files, kind)
    monkeypatch.setattr(files, "workspaces", None)
    files.read_cache._total = 1
    forbidden = Mock(side_effect=AssertionError("metadata must not touch bytes"))
    monkeypatch.setattr(owner, "read_resource_bytes", forbidden)
    response = await owner.managed_resource_response(
        admitted,
        files,
        method=method,
        maximum=10**6,
        if_none_match=condition,
        cache_small=True,
    )
    messages = await run_response(response, method=method)
    assert messages[0]["status"] == (304 if condition else 200)
    assert body(messages) == b""
    assert not files.storage.ranges and not files.storage.opens
    assert files.read_cache.used_bytes == files.active_leases == 0
    forbidden.assert_not_called()


@pytest.mark.parametrize("kind", ["gzip", "stored", "deflate", "object"])
async def test_cache_small_large_outputs_still_use_default_lane(
    files, monkeypatch, kind
):
    admitted = configure(files, kind, b"x" * (1024**2 + 1))
    forbidden = Mock(
        side_effect=AssertionError("large outputs must not attempt byte admission")
    )
    monkeypatch.setattr(owner, "read_resource_bytes", forbidden)
    response = await owner.managed_resource_response(
        admitted, files, method="GET", maximum=2 * 1024**2, cache_small=True
    )
    assert len(body(await run_response(response))) == 1024**2 + 1
    assert len(files.storage.opens) == 1 and not files.storage.ranges
    forbidden.assert_not_called()
    assert_clean(files)


@pytest.mark.parametrize("kind", ["stored", "deflate", "object"])
async def test_small_cache_empty_output_keeps_lease_through_final_send(
    cached_files, monkeypatch, kind
):
    files = cached_files
    admitted = configure(files, kind, b"")
    monkeypatch.setattr(files, "workspaces", None)
    response = await owner.managed_resource_response(
        admitted, files, method="GET", maximum=0, cache_small=True
    )

    async def send(message):
        assert files.read_cache._users == 1
        assert files.read_cache.used_bytes >= 2 * CHUNK
        assert not message.get("body")

    await response(scope(), disconnected_never, send)
    assert not files.storage.opens
    assert len(files.storage.ranges) == (1 if kind == "deflate" else 0)
    assert files.read_cache._users == files.active_leases == 0


@pytest.mark.parametrize("kind", ["gzip", "stored", "deflate", "object"])
@pytest.mark.parametrize("phase", ["decoder", "range"])
async def test_small_cache_pressure_falls_back_only_after_releasing_failed_admission(
    files, monkeypatch, kind, phase
):
    payload = b"a" * (2 * CHUNK + 13)
    admitted = configure(files, kind, payload)
    size = len(payload)
    encoded_size = size if kind == "object" else admitted.resource.delivery.length
    if phase == "range":
        # Decoder fits; the real shared range fill (two encoded buffers) does not.
        files.read_cache._total = 3 * size + 2 * CHUNK + 2 * encoded_size - 1
    else:
        assert 3 * size + 2 * CHUNK > files.read_cache._total == 6 * CHUNK
    write = owner.write_resource
    fallback_called = []

    async def spool(*args, **kwargs):
        assert files.read_cache.used_bytes == 0
        assert files.read_cache._users == 0
        fallback_called.append(True)
        return await write(*args, **kwargs)

    monkeypatch.setattr(owner, "write_resource", spool)
    if kind == "object":
        monkeypatch.setattr(files, "workspaces", None)
    response = await owner.managed_resource_response(
        admitted, files, method="GET", maximum=size, cache_small=True
    )
    assert not files.storage.ranges and not files.storage.opens
    messages = await run_response(response)
    assert body(messages) == payload
    assert fallback_called == ([] if kind == "object" else [True])
    assert not files.storage.ranges
    assert len(files.storage.opens) == files.storage.closes == 1
    assert files.read_cache.used_bytes == files.active_leases == 0
    expected = (None, None) if kind == "object" else (17, 17 + encoded_size - 1)
    assert files.storage.opens == [(files.receipt, *expected)]
    if kind != "object":
        assert_clean(files)


@pytest.mark.parametrize("kind", ["gzip", "stored", "deflate", "object"])
@pytest.mark.parametrize("failure", ["provider", "unknown", "missing", "short", "crc"])
async def test_small_cache_errors_are_not_retried(
    cached_files, monkeypatch, kind, failure
):
    files = cached_files
    admitted = configure(files, kind)
    forbidden = Mock(
        side_effect=AssertionError("only cache admission pressure may fall back")
    )
    monkeypatch.setattr(owner, "write_resource", forbidden)
    monkeypatch.setattr(owner, "managed_byte_iterator", forbidden)
    if failure == "provider":
        files.storage.range_error = StorageError("storage.unavailable", retryable=True)
    elif failure == "unknown":
        files.storage.range_error = RuntimeError(PRIVATE)
    elif failure == "missing":
        files.storage.range_error = StorageError("storage.not_found")
    elif failure == "short":
        files.storage.transform = lambda data: data[:-1]
    elif kind == "gzip":
        admitted = with_delivery(admitted, sha256="0" * 64)
    elif kind in {"stored", "deflate"}:
        admitted = with_delivery(admitted, crc32=admitted.resource.delivery.crc32 ^ 1)
    else:
        files.storage.range_error = StorageError("storage.integrity_failed")
    response = await owner.managed_resource_response(
        admitted, files, method="GET", maximum=10**6, cache_small=True
    )
    messages = []

    async def send(message):
        messages.append(message)

    with pytest.raises(ApplicationError) as error:
        await response(scope(), disconnected_never, send)
    assert error.value.status_code == (
        503
        if failure in {"provider", "unknown"}
        else 404
        if failure == "missing"
        else 502
    )
    assert PRIVATE not in str(error.value)
    assert not messages and len(files.storage.ranges) == 1
    assert not files.storage.opens
    assert files.read_cache._users == files.active_leases == files.work._admitted == 0
    assert files.workspaces.budget.used_bytes == 0
    forbidden.assert_not_called()


async def test_small_cache_busy_after_data_never_retries(cached_files, monkeypatch):
    files = cached_files
    original = owner.read_resource_bytes

    @asynccontextmanager
    async def context(*args, **kwargs):
        async with original(*args, **kwargs) as value:
            yield value
        raise StorageError("storage.busy", retryable=True)

    monkeypatch.setattr(owner, "read_resource_bytes", context)
    forbidden = Mock(side_effect=AssertionError("cannot fall back after data"))
    monkeypatch.setattr(owner, "write_resource", forbidden)
    response = await owner.managed_resource_response(
        configure(files), files, method="GET", maximum=10**6, cache_small=True
    )
    messages = []

    async def send(message):
        messages.append(message)

    with pytest.raises(ApplicationError) as error:
        await response(scope(), disconnected_never, send)
    assert error.value.status_code == 503
    assert messages[-1].get("more_body") is False
    assert len(files.storage.ranges) == 1 and not files.storage.opens
    assert files.read_cache._users == files.active_leases == 0
    forbidden.assert_not_called()


@pytest.mark.parametrize("cancel", [False, True])
async def test_small_cache_failed_context_drains_before_fallback(
    files, monkeypatch, cancel
):
    admitted = configure(files, "deflate", b"x" * (2 * CHUNK + 13))
    original = owner.read_resource_bytes
    closing, release = asyncio.Event(), asyncio.Event()

    class Context:
        def __init__(self, *args, **kwargs):
            self.inner = original(*args, **kwargs)

        async def __aenter__(self):
            # Genuine decoder admission refusal, before it allocates any output.
            return await self.inner.__aenter__()

        async def __aexit__(self, *args):
            result = await self.inner.__aexit__(*args)
            closing.set()
            await release.wait()
            return result

    monkeypatch.setattr(owner, "read_resource_bytes", Context)
    response = await owner.managed_resource_response(
        admitted, files, method="GET", maximum=10**6, cache_small=True
    )
    task = asyncio.create_task(run_response(response))
    try:
        await asyncio.wait_for(closing.wait(), 5)
        if cancel:
            task.cancel()
            await checkpoint()
            task.cancel()
            await checkpoint()
        assert not task.done()
        assert files.workspaces.budget.used_bytes == files.read_cache.used_bytes == 0
        assert not files.storage.opens and not files.storage.ranges
        release.set()
        if cancel:
            with pytest.raises(asyncio.CancelledError):
                await asyncio.wait_for(task, 5)
            assert not files.storage.opens
        else:
            assert len(body(await asyncio.wait_for(task, 5))) == 2 * CHUNK + 13
            assert len(files.storage.opens) == 1
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)
    assert_clean(files)


@pytest.mark.parametrize("kind", ["deflate", "object"])
@pytest.mark.parametrize("stage", ["start", "body", "end"])
async def test_small_cache_send_failure_releases_context(
    cached_files, monkeypatch, kind, stage
):
    files = cached_files
    files.read_cache._retain = 0
    monkeypatch.setattr(files, "workspaces", None)
    response = await owner.managed_resource_response(
        configure(files, kind), files, method="GET", maximum=10**6, cache_small=True
    )

    async def send(message):
        current = (
            "start"
            if message["type"] == "http.response.start"
            else "body"
            if message["more_body"]
            else "end"
        )
        assert files.read_cache._users == 1
        if current == stage:
            raise OSError(PRIVATE)

    with pytest.raises(ClientDisconnect):
        await response(scope(), disconnected_never, send)
    assert files.read_cache.used_bytes == files.active_leases == 0
    assert len(files.storage.ranges) == 1 and not files.storage.opens


@pytest.mark.parametrize("stage", ["body", "final"])
@pytest.mark.parametrize("kind", ["deflate", "object"])
@pytest.mark.parametrize("cancel_kind", ["disconnect", "task", "anyio"])
async def test_small_cache_retained_through_final_send_and_canceled_teardown(
    cached_files, monkeypatch, stage, kind, cancel_kind
):
    files = cached_files
    files.read_cache._retain = 0
    original = owner.read_resource_bytes
    closing, release = asyncio.Event(), asyncio.Event()

    @asynccontextmanager
    async def context(*args, **kwargs):
        async with original(*args, **kwargs) as value:
            try:
                yield value
            finally:
                closing.set()
                await release.wait()

    monkeypatch.setattr(owner, "read_resource_bytes", context)
    response = await owner.managed_resource_response(
        configure(files, kind), files, method="GET", maximum=10**6, cache_small=True
    )
    sent, disconnect = asyncio.Event(), asyncio.Event()
    cancellation = anyio.CancelScope()

    async def receive():
        await disconnect.wait()
        return {"type": "http.disconnect"}

    async def send(message):
        if (stage == "body" and message.get("body")) or (
            stage == "final" and message.get("more_body") is False
        ):
            sent.set()
            await asyncio.Future()

    async def invoke():
        with cancellation:
            await response(scope(), receive, send)

    task = asyncio.create_task(invoke())
    stopping = None
    try:
        await asyncio.wait_for(sent.wait(), 5)
        assert files.read_cache._users == 1
        assert files.read_cache.used_bytes > 0 and not files.storage.opens
        assert files.workspaces.budget.used_bytes == 0
        if cancel_kind == "disconnect":
            disconnect.set()
        elif cancel_kind == "task":
            task.cancel()
        else:
            cancellation.cancel()
        await asyncio.wait_for(closing.wait(), 5)
        stopping = asyncio.create_task(files.aclose())
        task.cancel()
        await checkpoint()
        task.cancel()
        await checkpoint()
        assert not task.done() and not stopping.done()
        assert files.read_cache._users == 1
        assert files.read_cache.used_bytes > 0
    finally:
        release.set()
        result = await asyncio.wait_for(asyncio.gather(task, return_exceptions=True), 5)
        if stopping is not None:
            await asyncio.wait_for(stopping, 5)
    assert result[0] is None or isinstance(result[0], asyncio.CancelledError)
    assert files.read_cache.used_bytes == files.active_leases == 0
    assert len(files.storage.ranges) == 1 and not files.storage.opens


@pytest.mark.parametrize("cancel_kind", ["disconnect", "task", "anyio"])
async def test_small_cache_cancel_during_real_fill_drains_worker(
    cached_files, cancel_kind
):
    files = cached_files
    files.read_cache._retain = 0
    gate = files.storage.read_gate = Gate()
    response = await owner.managed_resource_response(
        configure(files), files, method="GET", maximum=10**6, cache_small=True
    )
    disconnect = asyncio.Event()
    cancellation = anyio.CancelScope()
    messages = []

    async def receive():
        await disconnect.wait()
        return {"type": "http.disconnect"}

    async def send(message):
        messages.append(message)

    async def invoke():
        with cancellation:
            await response(scope(), receive, send)

    task = asyncio.create_task(invoke())
    try:
        await gate.reached()
        if cancel_kind == "disconnect":
            disconnect.set()
        elif cancel_kind == "task":
            task.cancel()
        else:
            cancellation.cancel()
        await checkpoint()
        task.cancel()
        await checkpoint()
        assert not task.done() and not messages
        assert files.read_cache.used_bytes > 0
        assert files.active_leases > 0 and files.work._admitted == 1
        assert not files.storage.opens and files.workspaces.budget.used_bytes == 0
    finally:
        gate.release.set()
        result = await asyncio.wait_for(asyncio.gather(task, return_exceptions=True), 5)
    assert result[0] is None or isinstance(result[0], asyncio.CancelledError)
    assert not messages and len(files.storage.ranges) == 1
    assert_clean(files)


@pytest.mark.parametrize("kind", ["gzip", "stored", "deflate", "object"])
async def test_small_cache_preserves_default_validators_and_headers(files, kind):
    admitted = configure(files, kind)
    default = await owner.managed_resource_response(
        admitted, files, method="HEAD", maximum=10**6
    )
    cached = await owner.managed_resource_response(
        admitted, files, method="HEAD", maximum=10**6, cache_small=True
    )
    assert dict(default.headers) == dict(cached.headers)
    unchanged = await owner.managed_resource_response(
        admitted,
        files,
        method="GET",
        maximum=10**6,
        if_none_match="W/" + default.headers["etag"],
        cache_small=True,
    )
    assert unchanged.status_code == 304
    assert "content-length" not in unchanged.headers
    assert not files.storage.ranges and not files.storage.opens
    assert_clean(files)


@pytest.mark.parametrize("stage", ["body", "final"])
@pytest.mark.parametrize("failure", ["send", "disconnect", "cancel"])
async def test_small_whole_fallback_drains_the_reused_iterator(
    files, monkeypatch, stage, failure
):
    admitted = configure(files, "object", b"x" * (2 * CHUNK + 13))
    monkeypatch.setattr(files, "workspaces", None)
    response = await owner.managed_resource_response(
        admitted, files, method="GET", maximum=10**6, cache_small=True
    )
    sent = asyncio.Event()

    async def send(message):
        if (stage == "body" and message.get("body")) or (
            stage == "final" and message.get("more_body") is False
        ):
            assert files.active_leases > 0
            assert files.read_cache.used_bytes == 3 * CHUNK
            sent.set()
            if failure == "send":
                raise OSError(PRIVATE)
            await asyncio.Future()

    async def receive():
        await sent.wait()
        if failure != "disconnect":
            await asyncio.Future()
        return {"type": "http.disconnect"}

    task = asyncio.create_task(response(scope(), receive, send))
    try:
        await asyncio.wait_for(sent.wait(), 5)
        if failure == "cancel":
            task.cancel()
            await checkpoint()
            task.cancel()
        if failure == "send":
            with pytest.raises(ClientDisconnect):
                await asyncio.wait_for(task, 5)
        elif failure == "cancel":
            with pytest.raises(asyncio.CancelledError):
                await asyncio.wait_for(task, 5)
        else:
            await asyncio.wait_for(task, 5)
    finally:
        if not task.done():
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert len(files.storage.opens) == files.storage.closes == 1
    assert all(value.closed for value in files.storage.bodies)
    assert not files.storage.ranges
    assert (
        files.read_cache.used_bytes == files.active_leases == files.work._resources == 0
    )


async def test_small_cache_unstarted_response_never_owns_bytes(files):
    response = await owner.managed_resource_response(
        configure(files), files, method="GET", maximum=10**6, cache_small=True
    )
    task = asyncio.create_task(run_response(response))
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    await response.body_iterator.aclose()
    assert not files.storage.ranges and not files.storage.opens
    assert_clean(files)
