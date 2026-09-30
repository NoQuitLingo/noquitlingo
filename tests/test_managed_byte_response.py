"""Real ASGI response lifetimes over synthetic, instrumented blocking storage."""

import asyncio
from contextlib import asynccontextmanager
from dataclasses import replace
import hashlib
import json
from threading import Event, get_ident

import anyio
import pytest
import pytest_asyncio
from starlette.background import BackgroundTask
from starlette.middleware.gzip import GZipMiddleware
from starlette.requests import ClientDisconnect

from app.models.content.content_publication_schemas import (
    ContentResourceSpec,
    GzipMemberDelivery,
    WholeObjectDelivery,
    ZipMemberDelivery,
)
from app.services.content.core.content_publications import ContentResourceRead
from app.services.content.core.managed_byte_response import managed_byte_response
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import ObjectReceipt, StorageError
from app.services.core.observability import ApplicationError
from app.services.core.s3_storage import S3ObjectStream
from app.services.core.storage_work import StorageWork

CHUNK = 64 * 1024
PRIVATE = "https://private.invalid/bucket/key?credential=secret"


def payload(start, length):
    offset = start % 16
    return (b"0123456789abcdef" * ((length + offset) // 16 + 1))[
        offset : offset + length
    ]


class Gate:
    def __init__(self):
        self.entered, self.release = Event(), Event()

    def wait(self):
        self.entered.set()
        assert self.release.wait(10), "test did not release storage work"

    async def reached(self):
        assert await asyncio.to_thread(self.entered.wait, 5)


class Body:
    def __init__(self, storage, start, length):
        self.storage = storage
        self.position = start
        self.remaining = length + storage.body_length_delta
        self.closed = False
        self.calls = 0

    def read(self, size):
        assert not self.closed
        self.storage.threads.append(get_ident())
        self.storage.read_sizes.append(size)
        self.calls += 1
        if self.storage.read_gate is not None:
            self.storage.read_gate.wait()
        assert not self.closed, "closed while worker still reading"
        if self.calls == self.storage.fail_read_at:
            raise RuntimeError(PRIVATE)
        actual = min(size, self.remaining)
        self.remaining -= actual
        chunk = payload(self.position, actual)
        self.position += actual
        return chunk

    def close(self):
        assert not self.closed
        self.storage.threads.append(get_ident())
        if self.storage.close_gate is not None:
            self.storage.close_gate.wait()
        self.closed = True
        self.storage.closes += 1
        if self.storage.fail_close:
            raise OSError(PRIVATE)


class SyntheticStorage:
    def __init__(self):
        self.opens = []
        self.bodies = []
        self.closes = 0
        self.read_sizes = []
        self.threads = []
        self.body_length_delta = 0
        self.stream_length_delta = 0
        self.open_gate = self.read_gate = self.close_gate = None
        self.fail_open = None
        self.fail_read_at = None
        self.fail_close = False

    def open_read(self, receipt, *, start=None, end=None):
        self.threads.append(get_ident())
        self.opens.append((receipt, start, end))
        if self.open_gate is not None:
            self.open_gate.wait()
        if self.fail_open is not None:
            raise self.fail_open
        length = receipt.size_bytes if start is None else end - start + 1
        body = Body(self, start or 0, length)
        self.bodies.append(body)
        return S3ObjectStream(body, length + self.stream_length_delta, lambda: None)

    def close(self):
        assert all(body.closed for body in self.bodies)


class SyntheticFiles(ManagedFiles):
    """Replace only SQL receipt lookup; use real stream/worker/close ownership."""

    def __init__(self):
        super().__init__(None, SyntheticStorage(), work=StorageWork(workers=2))
        self.receipt = ObjectReceipt(
            backend="s3",
            location="https://private.invalid",
            bucket="private-bucket",
            key="lumoralingo/objects/" + "c" * 32,
            version_id="private-version",
            etag='"private-provider-validator"',
            size_bytes=20,
            sha256=hashlib.sha256(b"synthetic immutable identity").hexdigest(),
            content_type="application/octet-stream",
        )
        self.lease_calls = []
        self.active_leases = 0
        self.lease_error = None

    @asynccontextmanager
    async def lease(self, object_id):
        self.lease_calls.append(object_id)
        if self.lease_error:
            raise self.lease_error
        self.active_leases += 1
        try:
            yield self.receipt
        finally:
            self.active_leases -= 1

    def admitted(self, size=20, media_type="application/pdf"):
        self.receipt = replace(self.receipt, size_bytes=size)
        return ContentResourceRead(
            publication_id="b" * 32,
            item_id=123,
            kind="pdf" if media_type == "application/pdf" else "audiobook",
            revision="sha256:" + "d" * 64,
            resource=ContentResourceSpec(
                key="document" if media_type == "application/pdf" else "audio/0",
                role="source" if media_type == "application/pdf" else "audio",
                object_id="a" * 32,
                media_type=media_type,
                delivery=WholeObjectDelivery(),
            ),
            object_size=size,
            object_sha256=self.receipt.sha256,
        )


@pytest_asyncio.fixture(loop_scope="function")
async def files():
    value = SyntheticFiles()
    try:
        yield value
    finally:
        # Always release test-owned blockers even if an assertion fails.
        for gate in (
            value.storage.open_gate,
            value.storage.read_gate,
            value.storage.close_gate,
        ):
            if gate is not None:
                gate.release.set()
        await value.aclose()
        assert value.active_leases == 0
        assert value.work._admitted == 0
        assert all(body.closed for body in value.storage.bodies)


def scope(method="GET", spec="2.4"):
    return {
        "type": "http",
        "method": method,
        "path": "/synthetic-content",
        "headers": [(b"accept-encoding", b"gzip")],
        "asgi": {"version": "3.0", "spec_version": spec},
    }


async def disconnected_never():
    await asyncio.Future()


async def run_response(response, *, method="GET", send=None, receive=None, spec="2.4"):
    messages = []

    async def capture(message):
        messages.append(message)
        if send is not None:
            await send(message)

    await response(scope(method, spec), receive or disconnected_never, capture)
    return messages


def headers(messages):
    assert messages[0]["type"] == "http.response.start"
    return {key.decode(): value.decode() for key, value in messages[0]["headers"]}


def body(messages):
    return b"".join(message.get("body", b"") for message in messages)


def assert_private(actual):
    assert actual["cache-control"] == "private, no-store"
    assert actual["content-encoding"] == "identity"
    assert actual["accept-ranges"] == "bytes"
    assert actual["x-content-type-options"] == "nosniff"
    rendered = str(actual)
    for forbidden in (
        "private.invalid",
        "private-bucket",
        "private-version",
        "private-provider-validator",
        "lumoralingo/objects",
        "location",
    ):
        assert forbidden not in rendered


@pytest.mark.parametrize("media_type", ["application/pdf", "audio/mpeg", "audio/mp4"])
@pytest.mark.parametrize(
    "range_header,bounds",
    [
        (None, None),
        ("bytes=3-8", (3, 8)),
        ("bytes=12-", (12, 19)),
        ("bytes=-5", (15, 19)),
        ("bytes=-200", (0, 19)),
        ("bytes=8-999999999999999999999", (8, 19)),
        ("bytes=19-19", (19, 19)),
        ("bytes=0-0", (0, 0)),
        (" BYTES=01-02\t", (1, 2)),
    ],
)
async def test_exact_whole_and_single_ranges(files, media_type, range_header, bounds):
    admitted = files.admitted(media_type=media_type)
    response = await managed_byte_response(
        admitted, files, method="GET", range_header=range_header
    )
    assert files.storage.opens == []  # abandoned/unstarted responses own no body
    messages = await run_response(response)
    actual = headers(messages)
    assert_private(actual)
    start, end = bounds or (0, 19)
    assert messages[0]["status"] == (206 if bounds else 200)
    assert actual["content-type"] == media_type  # not the dedup receipt's type
    assert actual["content-length"] == str(end - start + 1)
    assert body(messages) == payload(start, end - start + 1)
    if bounds:
        assert actual["content-range"] == f"bytes {start}-{end}/20"
    else:
        assert "content-range" not in actual
    assert files.storage.opens == [(files.receipt, *(bounds or (None, None)))]
    assert files.storage.closes == 1
    assert files.active_leases == 0
    assert get_ident() not in files.storage.threads
    assert messages[-1]["more_body"] is False


@pytest.mark.parametrize(
    "range_header,status,length",
    [
        (None, 200, 20),
        ("bytes=2-4", 206, 3),
        ("bytes=-2", 206, 2),
        ("bytes=7-", 206, 13),
    ],
)
async def test_head_never_opens_a_provider_body(files, range_header, status, length):
    response = await managed_byte_response(
        files.admitted(), files, method="HEAD", range_header=range_header
    )
    messages = await run_response(response, method="HEAD")
    actual = headers(messages)
    assert messages[0]["status"] == status
    assert_private(actual)
    assert actual["content-length"] == str(length)
    assert body(messages) == b""
    assert len(files.lease_calls) == 1
    assert files.storage.opens == []
    assert files.storage.read_sizes == []


@pytest.mark.parametrize("method", ["GET", "HEAD"])
@pytest.mark.parametrize(
    "value",
    [
        "",
        "bytes=",
        "bytes=-",
        "items=1-3",
        "bytes=1-2,4-5",
        "bytes=20-",
        "bytes=9-3",
        "bytes=-0",
        "bytes=-1-2",
        "bytes=+1-2",
        "bytes=1-+2",
        "bytes=1 -2",
        "bytes=１-２",
        "bytes=1_0-12",
        "bytes=0-1\r\n",
        pytest.param("bytes=" + "9" * 1100 + "-", id="oversized-range"),
    ],
)
async def test_invalid_and_multi_ranges_are_safe_416_without_io(files, method, value):
    with pytest.raises(ApplicationError) as error:
        await managed_byte_response(
            files.admitted(), files, method=method, range_header=value
        )
    assert error.value.status_code == 416
    assert error.value.code == "content.range.not.satisfiable"
    assert error.value.headers["Content-Range"] == "bytes */20"
    assert error.value.headers["Cache-Control"] == "private, no-store"
    assert error.value.safe_params == {"size_bytes": 20}
    assert files.storage.opens == []
    assert files.active_leases == 0


@pytest.mark.parametrize("method", ["GET", "HEAD"])
@pytest.mark.parametrize("condition", ["strong", "weak", "list", "star"])
async def test_conditional_precedes_range_and_never_opens_bytes(
    files, method, condition
):
    admitted = files.admitted()
    etag = (await managed_byte_response(admitted, files, method="HEAD")).headers["etag"]
    values = {
        "strong": etag,
        "weak": "W/" + etag,
        "list": f'"unrelated,tag", W/{etag}',
        "star": "*",
    }
    response = await managed_byte_response(
        admitted,
        files,
        method=method,
        if_none_match=values[condition],
        range_header="invalid",
    )
    messages = await run_response(response, method=method)
    actual = headers(messages)
    assert messages[0]["status"] == 304
    assert actual["etag"] == etag
    assert_private(actual)
    assert "content-range" not in actual
    assert "content-length" not in actual
    assert body(messages) == b""
    assert files.storage.opens == []
    assert len(files.lease_calls) == 2  # no cached receipt/admission on 304


@pytest.mark.parametrize(
    "condition",
    [
        '"other"',
        "W/other",
        '*, "other"',
        '"unterminated',
        '"bad" junk',
        '"' + "x" * 8200 + '"',
    ],
)
async def test_unmatched_or_malformed_if_none_match_is_not_a_304(files, condition):
    response = await managed_byte_response(
        files.admitted(), files, method="GET", if_none_match=condition
    )
    assert (await run_response(response))[0]["status"] == 200
    assert len(files.storage.opens) == 1


@pytest.mark.parametrize("method", ["GET", "HEAD"])
@pytest.mark.parametrize(
    "condition,partial",
    [
        ("matching", True),
        ("weak", False),
        ('"other"', False),
        ("Wed, 21 Oct 2015 07:28:00 GMT", False),
        ("", False),
    ],
)
async def test_if_range_only_accepts_strong_current_validator(
    files, method, condition, partial
):
    admitted = files.admitted()
    etag = (await managed_byte_response(admitted, files, method="HEAD")).headers["etag"]
    condition = {"matching": etag, "weak": "W/" + etag}.get(condition, condition)
    response = await managed_byte_response(
        admitted, files, method=method, range_header="bytes=1-3", if_range=condition
    )
    messages = await run_response(response, method=method)
    assert messages[0]["status"] == (206 if partial else 200)
    assert headers(messages)["content-length"] == ("3" if partial else "20")
    assert headers(messages)["etag"] == etag
    assert body(messages) == (
        b"" if method == "HEAD" else payload(1, 3) if partial else payload(0, 20)
    )


async def test_if_range_mismatch_ignores_even_an_invalid_range(files):
    response = await managed_byte_response(
        files.admitted(),
        files,
        method="GET",
        range_header="malformed",
        if_range='"old"',
    )
    assert (await run_response(response))[0]["status"] == 200


async def test_validator_is_stable_across_ranges_but_binds_publication_and_revision(
    files,
):
    admitted = files.admitted()
    full = await managed_byte_response(admitted, files, method="HEAD")
    partial = await managed_byte_response(
        admitted, files, method="HEAD", range_header="bytes=2-3"
    )
    # Pin the pre-extraction content identity and its exact order/encoding.
    identity = (
        admitted.publication_id,
        admitted.item_id,
        admitted.kind,
        admitted.revision,
        admitted.resource.key,
        admitted.resource.object_id,
        admitted.resource.media_type,
        admitted.object_size,
        admitted.object_sha256,
    )
    digest = hashlib.sha256(
        json.dumps(identity, ensure_ascii=True, separators=(",", ":")).encode("ascii")
    ).hexdigest()
    assert full.headers["etag"] == partial.headers["etag"] == f'"{digest}"'
    assert not full.headers["etag"].startswith("W/")
    for changed in (
        replace(admitted, revision="sha256:" + "e" * 64),
        replace(admitted, publication_id="f" * 32),
    ):
        response = await managed_byte_response(
            changed, files, method="HEAD", if_none_match=full.headers["etag"]
        )
        assert response.status_code == 200
        assert response.headers["etag"] != full.headers["etag"]


@pytest.mark.parametrize("method", ["GET", "HEAD"])
async def test_zero_length_whole_and_unsatisfiable_range(files, method):
    admitted = files.admitted(size=0)
    response = await managed_byte_response(admitted, files, method=method)
    messages = await run_response(response, method=method)
    assert headers(messages)["content-length"] == "0"
    assert body(messages) == b""
    with pytest.raises(ApplicationError) as error:
        await managed_byte_response(
            admitted, files, method=method, range_header="bytes=0-"
        )
    assert error.value.headers["Content-Range"] == "bytes */0"
    assert len(files.storage.opens) == (1 if method == "GET" else 0)


@pytest.mark.parametrize(
    "delivery,role",
    [
        (
            GzipMemberDelivery(offset=0, length=10, decoded_length=20, sha256="e" * 64),
            "chapter",
        ),
        (
            ZipMemberDelivery(
                method="stored", offset=0, length=10, decoded_length=10, crc32=0
            ),
            "image",
        ),
    ],
)
@pytest.mark.parametrize("method", ["GET", "HEAD", "POST"])
async def test_rejects_non_whole_deliveries_before_lease(files, delivery, role, method):
    admitted = files.admitted()
    admitted = replace(
        admitted,
        resource=admitted.resource.model_copy(
            update={"delivery": delivery, "role": role}
        ),
    )
    with pytest.raises(ApplicationError) as error:
        await managed_byte_response(admitted, files, method=method, if_none_match="*")
    assert error.value.code == (
        "content.method.not.allowed"
        if method == "POST"
        else "content.unsupported.delivery"
    )
    assert files.lease_calls == []


@pytest.mark.parametrize("method", ["POST", "OPTIONS", "DELETE"])
async def test_only_get_head_are_admitted(files, method):
    with pytest.raises(ApplicationError) as error:
        await managed_byte_response(files.admitted(), files, method=method)
    assert error.value.status_code == 405
    assert error.value.headers["Allow"] == "GET, HEAD"
    assert files.lease_calls == []


@pytest.mark.parametrize(
    "change",
    [
        {"object_size": -1},
        {"object_size": True},
        {"object_size": 5 * 1024**3 + 1},
        {"object_sha256": PRIVATE},
    ],
)
async def test_bad_snapshot_metadata_is_safe(files, change):
    with pytest.raises(ApplicationError) as error:
        await managed_byte_response(
            replace(files.admitted(), **change), files, method="HEAD"
        )
    assert error.value.code == "content.resource.integrity.failed"
    assert PRIVATE not in str(error.value)
    assert files.lease_calls == []


@pytest.mark.parametrize("method,condition", [("HEAD", None), ("GET", "*")])
@pytest.mark.parametrize("change", [{"size_bytes": 21}, {"sha256": "e" * 64}])
async def test_head_and_304_validate_persisted_receipt_without_open(
    files, method, condition, change
):
    admitted = files.admitted()
    files.receipt = replace(files.receipt, **change)
    with pytest.raises(ApplicationError) as error:
        await managed_byte_response(
            admitted, files, method=method, if_none_match=condition
        )
    assert error.value.code == "content.resource.integrity.failed"
    assert files.storage.opens == []


async def test_stream_rechecks_receipt_without_rebinding_snapshot(files):
    response = await managed_byte_response(files.admitted(), files, method="GET")
    files.receipt = replace(files.receipt, sha256="f" * 64)
    messages = []

    async def send(message):
        messages.append(message)

    with pytest.raises(ApplicationError) as error:
        await run_response(response, send=send)
    assert error.value.code == "content.resource.integrity.failed"
    assert messages == []
    assert files.storage.closes == 1


@pytest.mark.parametrize(
    "failure,status",
    [
        (StorageError("storage.not_found"), 404),
        (StorageError("storage.busy", retryable=True), 503),
        (RuntimeError(PRIVATE), 503),
        (StorageError("storage.object_changed"), 502),
    ],
)
async def test_receipt_failures_are_safe_even_on_conditional_requests(
    files, failure, status
):
    admitted = files.admitted()
    files.lease_error = failure
    with pytest.raises(ApplicationError) as error:
        await managed_byte_response(admitted, files, method="GET", if_none_match="*")
    assert error.value.status_code == status
    assert PRIVATE not in str(error.value)
    assert files.storage.opens == []


async def test_large_stream_uses_one_get_bounded_reads_and_backpressure(files):
    size = 12 * 1024 * 1024 + 37  # larger than the in-memory read_range helper cap
    response = await managed_byte_response(
        files.admitted(size=size), files, method="GET", range_header="bytes=1-"
    )
    total = 0
    chunks = 0

    async def send(message):
        nonlocal total, chunks
        chunk = message.get("body", b"")
        if chunk:
            assert chunk == payload(1 + total, len(chunk))
            total += len(chunk)
            chunks += 1
            reads = len(files.storage.read_sizes)
            await asyncio.sleep(0)
            assert len(files.storage.read_sizes) == reads  # no eager read-ahead

    # Do not use the collecting helper for this large-object check.
    await GZipMiddleware(response, minimum_size=1)(scope(), disconnected_never, send)
    assert total == size - 1
    assert chunks > 100
    assert max(files.storage.read_sizes) <= CHUNK
    assert len(files.storage.opens) == 1
    assert files.storage.closes == 1


@pytest.mark.parametrize("delta", [-1, 1])
async def test_truncation_and_overrun_never_finish_a_partial_response(files, delta):
    files.storage.body_length_delta = delta
    response = await managed_byte_response(
        files.admitted(size=CHUNK + 7), files, method="GET"
    )
    messages = []

    async def send(message):
        messages.append(message)

    with pytest.raises(ApplicationError) as error:
        await response(scope(), disconnected_never, send)
    assert error.value.code == "content.resource.integrity.failed"
    assert len(body(messages)) <= CHUNK + 6
    assert not any(message.get("more_body") is False for message in messages)
    assert files.storage.closes == 1
    assert files.active_leases == 0


@pytest.mark.parametrize(
    "phase", ["open", "first_read", "late_read", "close", "length"]
)
async def test_io_failures_are_safe_and_release_the_real_response_lifetime(
    files, phase
):
    if phase == "open":
        files.storage.fail_open = RuntimeError(PRIVATE)
    elif phase in {"first_read", "late_read"}:
        files.storage.fail_read_at = 1 if phase == "first_read" else 2
    elif phase == "close":
        files.storage.fail_close = True
    else:
        files.storage.stream_length_delta = 1
    response = await managed_byte_response(
        files.admitted(size=CHUNK + 20), files, method="GET"
    )
    messages = []

    async def send(message):
        messages.append(message)

    with pytest.raises(ApplicationError) as error:
        await response(scope(), disconnected_never, send)
    assert PRIVATE not in str(error.value)
    assert error.value.__suppress_context__
    assert error.value.code in {
        "content.resource.unavailable",
        "content.resource.integrity.failed",
    }
    if phase in {"open", "first_read", "length"}:
        assert messages == []
    assert not any(message.get("more_body") is False for message in messages)
    assert files.storage.closes == (0 if phase == "open" else 1)
    assert files.active_leases == 0


@pytest.mark.parametrize("spec", ["2.0", "2.4"])
@pytest.mark.parametrize(
    "failure", [RuntimeError("ASGI send failed"), OSError("disconnected")]
)
@pytest.mark.parametrize("phase", ["start", "body", "end"])
async def test_send_failure_closes_suspended_iterator(files, spec, failure, phase):
    response = await managed_byte_response(
        files.admitted(size=CHUNK + 20), files, method="GET"
    )

    async def send(message):
        target = (
            "start"
            if message["type"] == "http.response.start"
            else "body"
            if message["more_body"]
            else "end"
        )
        if phase == target:
            raise failure

    with pytest.raises(
        ClientDisconnect if isinstance(failure, OSError) else RuntimeError
    ):
        await response(scope(spec=spec), disconnected_never, send)
    assert files.storage.closes == 1
    assert files.active_leases == 0


@pytest.mark.parametrize("spec", ["2.0", "2.4"])
async def test_disconnect_after_first_chunk_does_not_drain_the_object(files, spec):
    response = await managed_byte_response(
        files.admitted(size=100 * CHUNK), files, method="GET"
    )
    sent = asyncio.Event()

    async def send(message):
        if message.get("body"):
            sent.set()
            await asyncio.Future()

    async def receive():
        await sent.wait()
        return {"type": "http.disconnect"}

    await asyncio.wait_for(response(scope(spec=spec), receive, send), 5)
    assert len(files.storage.read_sizes) == 1
    assert files.storage.closes == 1
    assert files.active_leases == 0


async def test_receive_exception_also_cleans_up(files):
    response = await managed_byte_response(
        files.admitted(size=CHUNK * 2), files, method="GET"
    )
    sent = asyncio.Event()

    async def send(message):
        if message.get("body"):
            sent.set()
            await asyncio.Future()

    async def receive():
        await sent.wait()
        raise RuntimeError("ASGI receive failed")

    with pytest.raises(RuntimeError, match="ASGI receive failed"):
        await response(scope(), receive, send)
    assert files.storage.closes == 1


@pytest.mark.parametrize("phase", ["open", "read", "close"])
@pytest.mark.parametrize("cancel_kind", ["task", "disconnect", "anyio"])
async def test_repeated_cancellation_drains_blocking_io_before_release(
    files, phase, cancel_kind
):
    gate = Gate()
    setattr(files.storage, phase + "_gate", gate)
    response = await managed_byte_response(
        files.admitted(size=CHUNK * 2), files, method="GET"
    )
    disconnect = asyncio.Event()
    cancellation_scope = anyio.CancelScope()

    async def send(message):
        pass

    async def receive():
        await disconnect.wait()
        return {"type": "http.disconnect"}

    async def invoke():
        with cancellation_scope:
            await response(scope(), receive, send)

    task = asyncio.create_task(invoke())
    try:
        await gate.reached()
        if cancel_kind == "task":
            task.cancel()
        elif cancel_kind == "disconnect":
            disconnect.set()
        else:
            cancellation_scope.cancel()
        for _ in range(3):
            await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert files.active_leases == 1
        assert files.storage.closes == 0
    finally:
        gate.release.set()
        await asyncio.wait_for(asyncio.gather(task, return_exceptions=True), 5)
    assert files.active_leases == 0
    assert files.work._admitted == 0
    assert files.storage.closes == 1


async def test_framework_background_task_runs_after_stream_cleanup(files):
    response = await managed_byte_response(files.admitted(), files, method="GET")
    finished = []

    async def after_response():
        assert files.storage.closes == 1
        assert files.active_leases == 0
        finished.append(True)

    response.background = BackgroundTask(after_response)
    await run_response(response)
    assert finished == [True]


@pytest.mark.parametrize("queued", [0, 1])
@pytest.mark.parametrize("mode", ["disconnect", "iterator"])
async def test_saturated_pool_cannot_abandon_a_stream_close(files, queued, mode):
    await files.work.aclose()
    files.work = StorageWork(workers=1, queued=queued, queue_timeout=0.02)
    response = await managed_byte_response(
        files.admitted(size=CHUNK * 3), files, method="GET"
    )
    first, disconnect = asyncio.Event(), asyncio.Event()

    async def send(message):
        if message.get("body"):
            first.set()
            await asyncio.Future()

    async def receive():
        await disconnect.wait()
        return {"type": "http.disconnect"}

    if mode == "disconnect":
        running = asyncio.create_task(response(scope(), receive, send))
        await asyncio.wait_for(first.wait(), 5)
    else:
        assert len(await anext(response.body_iterator)) == CHUNK
    gate = Gate()
    occupant = asyncio.create_task(files.work.run(gate.wait))
    await gate.reached()
    if mode == "disconnect":
        disconnect.set()
    else:
        running = asyncio.create_task(response.body_iterator.aclose())
    try:
        await asyncio.sleep(0.04)  # longer than the foreground queue deadline
        assert not running.done()
        assert files.active_leases == 1
        assert files.work._resources == 1
        assert not files.storage.bodies[0].closed
    finally:
        gate.release.set()
        await occupant
        await asyncio.wait_for(running, 5)
    assert files.storage.bodies[0].closed
    assert files.active_leases == files.work._resources == 0


async def test_early_iterator_close_releases_owned_body_without_gc(files):
    response = await managed_byte_response(
        files.admitted(size=CHUNK * 3), files, method="GET"
    )
    assert len(await anext(response.body_iterator)) == CHUNK
    assert files.active_leases == 1
    await response.body_iterator.aclose()
    assert files.storage.closes == 1
    assert len(files.storage.read_sizes) == 1
    assert files.active_leases == 0
