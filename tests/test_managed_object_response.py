"""Domain-neutral managed-object transport over real local/fake-S3 storage.

These tests construct only ManagedByteRead and managed-file journals: no content
resource, content publication or fabricated domain authorization is involved.
Callers remain responsible for live domain admission before the transport seam.
"""

import asyncio
from contextlib import asynccontextmanager
from dataclasses import FrozenInstanceError, replace
import hashlib
import json
from threading import get_ident
from types import SimpleNamespace

import pytest
import pytest_asyncio
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from starlette.middleware.gzip import GZipMiddleware
from starlette.requests import ClientDisconnect

from app.db.pragmas import install_sqlite_pragmas
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.services.core.managed_byte_response import (
    ManagedByteRead,
    ManagedStreamingResponse,
    managed_object_iterator,
    managed_object_response,
)
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import (
    MAX_OBJECT_BYTES,
    FilesystemObjectStore,
    ManagedStorage,
    StorageError,
)
from app.services.core.observability import ApplicationError
from tests.helpers.managed_storage import fake_s3
from tests.test_managed_byte_response import (
    CHUNK,
    PRIVATE,
    Gate,
    body,
    disconnected_never,
    headers,
    run_response,
    scope,
)


@pytest_asyncio.fixture(params=["local", "s3"], loop_scope="function")
async def delivery(request, tmp_path, monkeypatch):
    url = f"sqlite+aiosqlite:///{(tmp_path / 'objects.db').as_posix()}"
    engine = create_async_engine(url, pool_size=1, max_overflow=0)
    install_sqlite_pragmas(engine, database_url=url)
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    async with engine.begin() as conn:
        for model in (ManagedObject, ManagedObjectPublication, ManagedObjectReference):
            await conn.run_sync(model.__table__.create)
    s3, provider = fake_s3()
    files = ManagedFiles(
        sessions,
        ManagedStorage(
            FilesystemObjectStore(tmp_path / "objects"), s3=s3, default=request.param
        ),
    )
    try:
        payload = bytes(range(256)) * 513
        source = tmp_path / "received"
        source.write_bytes(payload)
        published = await files.publish(source, operation_key="test-object")
        source.unlink()
        admitted = ManagedByteRead(
            object_id=published.object_id,
            size_bytes=len(payload),
            sha256=published.receipt.sha256,
            media_type="image/webp",
            validator=(
                "user-avatar",
                "learner-用户",
                "avatar-v1",
                published.object_id,
                "image/webp",
                len(payload),
                published.receipt.sha256,
            ),
        )
        lease_calls, opens, read_sizes, closed = [], [], [], []
        lease, open_read = files.lease, files.storage.open_read

        @asynccontextmanager
        async def tracked_lease(object_id):
            lease_calls.append(object_id)
            async with lease(object_id) as receipt:
                assert engine.pool.checkedout() == 0
                yield receipt

        def tracked_open(receipt, *, start=None, end=None):
            assert get_ident() != main_thread
            assert engine.pool.checkedout() == 0
            opens.append((receipt, start, end))
            stream = open_read(receipt, start=start, end=end)
            read, close = stream.read, stream.close

            def tracked_read(size):
                assert get_ident() != main_thread
                assert engine.pool.checkedout() == 0
                read_sizes.append(size)
                return read(size)

            def tracked_close():
                assert get_ident() != main_thread
                close()
                closed.append(stream)

            monkeypatch.setattr(stream, "read", tracked_read)
            monkeypatch.setattr(stream, "close", tracked_close)
            return stream

        main_thread = get_ident()
        monkeypatch.setattr(files, "lease", tracked_lease)
        monkeypatch.setattr(files.storage, "open_read", tracked_open)
        provider.calls.clear()
        yield SimpleNamespace(
            files=files,
            admitted=admitted,
            payload=payload,
            provider=provider,
            sessions=sessions,
            engine=engine,
            receipt=published.receipt,
            lease_calls=lease_calls,
            opens=opens,
            read_sizes=read_sizes,
            closed=closed,
        )
    finally:
        await files.aclose()
        await engine.dispose()
        assert not files._readers
        assert files.work._admitted == files.work._resources == 0
        assert files.read_cache.used_bytes == 0


def forbid_bytes(*args, **kwargs):
    raise AssertionError("normal delivery must not hash, cache or materialize bytes")


def test_descriptor_is_frozen_without_a_content_resource():
    admitted = ManagedByteRead("object", 0, "a" * 64, "image/webp", ("domain", 123))
    with pytest.raises(FrozenInstanceError):
        admitted.object_id = "replacement"
    assert admitted.validator == ("domain", 123)


@pytest.mark.parametrize("method", ["GET", "HEAD"])
async def test_metadata_leases_without_provider_body_ram_or_disk(
    delivery, monkeypatch, method
):
    d = delivery
    for name in ("materialize", "read_range", "cached_range", "borrow_range"):
        monkeypatch.setattr(d.files, name, forbid_bytes)
    monkeypatch.setattr(d.files.storage, "verify", forbid_bytes)
    monkeypatch.setattr(d.files.storage, "open_read", forbid_bytes)
    monkeypatch.setattr("app.services.core.managed_storage.fingerprint", forbid_bytes)
    d.files.read_cache._total = 1
    assert d.files.workspaces is None
    head = await managed_object_response(d.admitted, d.files, method="HEAD")
    expected = hashlib.sha256(
        json.dumps(
            d.admitted.validator, ensure_ascii=True, separators=(",", ":")
        ).encode("ascii")
    ).hexdigest()
    assert head.headers["etag"] == f'"{expected}"'
    assert head.headers["content-type"] == "image/webp"
    assert head.headers["content-length"] == str(len(d.payload))
    assert body(await run_response(head, method="HEAD")) == b""
    unchanged = await managed_object_response(
        d.admitted,
        d.files,
        method=method,
        if_none_match="W/" + head.headers["etag"],
        range_header="invalid",
    )
    assert unchanged.status_code == 304
    assert "content-length" not in unchanged.headers
    assert "content-range" not in unchanged.headers
    assert body(await run_response(unchanged, method=method)) == b""
    assert d.lease_calls == [d.admitted.object_id] * 2
    assert not d.provider.calls and not d.opens and not d.read_sizes
    assert not d.files._readers and d.files.read_cache.used_bytes == 0


@pytest.mark.parametrize("method", ["GET", "HEAD"])
@pytest.mark.parametrize("bounds", [None, (0, 0), (CHUNK - 2, CHUNK + 4), (9, 99)])
async def test_whole_and_ranges_use_one_lazy_bounded_stream(
    delivery, monkeypatch, method, bounds
):
    d = delivery
    monkeypatch.setattr(d.files, "materialize", forbid_bytes)
    monkeypatch.setattr(d.files, "cached_range", forbid_bytes)
    monkeypatch.setattr(d.files.storage, "verify", forbid_bytes)
    response = await managed_object_response(
        d.admitted,
        d.files,
        method=method,
        range_header=None if bounds is None else f"bytes={bounds[0]}-{bounds[1]}",
    )
    assert not d.opens and not d.files._readers
    sent = []

    async def send(message):
        sent.append(message)
        if method == "GET":
            assert d.files.read_cache.used_bytes == 3 * CHUNK
        read_count = len(d.read_sizes)
        await asyncio.sleep(0)
        assert len(d.read_sizes) == read_count

    await GZipMiddleware(response, minimum_size=1)(
        scope(method), disconnected_never, send
    )
    actual = headers(sent)
    start, end = bounds or (0, len(d.payload) - 1)
    assert sent[0]["status"] == (200 if bounds is None else 206)
    assert actual["content-type"] == "image/webp"  # domain type, not dedup receipt
    assert actual["content-length"] == str(end - start + 1)
    assert actual["cache-control"] == "private, no-store"
    assert actual["content-encoding"] == "identity"
    assert actual["x-content-type-options"] == "nosniff"
    assert actual["accept-ranges"] == "bytes"
    assert body(sent) == (d.payload[start : end + 1] if method == "GET" else b"")
    assert d.opens == (
        [(d.receipt, *(bounds or (None, None)))] if method == "GET" else []
    )
    assert len(d.closed) == (1 if method == "GET" else 0)
    assert max(d.read_sizes, default=0) <= CHUNK
    assert "location" not in actual
    for private in (d.receipt.location, d.receipt.key, d.admitted.object_id, "learner"):
        assert private not in str(actual)


@pytest.mark.parametrize(
    "value", ["bytes=1-2,4-5", "bytes=-0", "items=0-1", "bytes=１-２"]
)
async def test_invalid_range_remains_safe_and_metadata_only(delivery, value):
    d = delivery
    with pytest.raises(ApplicationError) as error:
        await managed_object_response(
            d.admitted, d.files, method="GET", range_header=value
        )
    assert error.value.status_code == 416
    assert error.value.code == "content.range.not.satisfiable"
    assert error.value.safe_params == {"size_bytes": len(d.payload)}
    assert error.value.headers["Content-Range"] == f"bytes */{len(d.payload)}"
    assert error.value.headers["Cache-Control"] == "private, no-store"
    assert d.lease_calls == [d.admitted.object_id]
    assert not d.opens and not d.provider.calls


@pytest.mark.parametrize("condition", ["strong", "weak", "old"])
async def test_if_range_and_domain_revision_identity(delivery, condition):
    d = delivery
    etag = (await managed_object_response(d.admitted, d.files, method="HEAD")).headers[
        "etag"
    ]
    response = await managed_object_response(
        d.admitted,
        d.files,
        method="GET",
        range_header="bytes=-5",
        if_range={"strong": etag, "weak": "W/" + etag, "old": '"old"'}[condition],
    )
    assert response.status_code == (206 if condition == "strong" else 200)
    assert response.headers["etag"] == etag
    assert body(await run_response(response)) == (
        d.payload[-5:] if condition == "strong" else d.payload
    )
    for position, value in (
        (0, "another-domain"),
        (1, "another-user"),
        (2, "avatar-v2"),
    ):
        validator = list(d.admitted.validator)
        validator[position] = value
        changed = replace(d.admitted, validator=tuple(validator))
        current = await managed_object_response(
            changed, d.files, method="HEAD", if_none_match=etag
        )
        assert current.status_code == 200 and current.headers["etag"] != etag


@pytest.mark.parametrize(
    "change",
    [
        {"size_bytes": -1},
        {"size_bytes": True},
        {"size_bytes": MAX_OBJECT_BYTES + 1},
        {"sha256": PRIVATE},
    ],
)
async def test_invalid_descriptor_fails_before_leasing(delivery, change):
    d = delivery
    with pytest.raises(ApplicationError) as error:
        await managed_object_response(
            replace(d.admitted, **change), d.files, method="HEAD"
        )
    assert error.value.code == "content.resource.integrity.failed"
    assert PRIVATE not in str(error.value)
    assert not d.lease_calls and not d.opens


async def test_method_precedes_metadata_and_provider(delivery):
    d = delivery
    with pytest.raises(ApplicationError) as error:
        await managed_object_response(
            replace(d.admitted, size_bytes=-1), d.files, method="POST"
        )
    assert error.value.status_code == 405
    assert error.value.headers["Allow"] == "GET, HEAD"
    assert not d.lease_calls and not d.opens


@pytest.mark.parametrize("phase", ["head", "conditional", "lazy"])
@pytest.mark.parametrize("field", ["sha256", "size_bytes"])
async def test_receipt_mismatch_is_checked_before_headers(delivery, phase, field):
    d = delivery
    response = None
    if phase == "lazy":
        response = await managed_object_response(d.admitted, d.files, method="GET")
    async with d.sessions() as db:
        row = await db.get(ManagedObject, d.admitted.object_id)
        row.receipt_json = {
            **row.receipt_json,
            field: "f" * 64 if field == "sha256" else len(d.payload) + 1,
        }
        await db.commit()
    messages = []

    async def send(message):
        messages.append(message)

    with pytest.raises(ApplicationError) as error:
        if response is not None:
            await run_response(response, send=send)
        else:
            await managed_object_response(
                d.admitted,
                d.files,
                method="HEAD" if phase == "head" else "GET",
                if_none_match="*",
            )
    assert error.value.status_code == 502
    assert error.value.code == "content.resource.integrity.failed"
    assert not messages and not d.files._readers
    if phase != "lazy":
        assert not d.opens and not d.provider.calls


async def test_conditional_checks_object_availability_not_just_validator(delivery):
    d = delivery
    async with d.sessions() as db:
        row = await db.get(ManagedObject, d.admitted.object_id)
        row.state = "deleting"
        await db.commit()
    with pytest.raises(ApplicationError) as error:
        await managed_object_response(
            d.admitted, d.files, method="GET", if_none_match="*"
        )
    assert error.value.status_code == 404
    assert error.value.code == "content.resource.unavailable"
    assert not d.opens and not d.provider.calls


@pytest.mark.parametrize(
    "failure,status",
    [
        (RuntimeError(PRIVATE), 503),
        (StorageError("storage.not_found"), 404),
        (StorageError("storage.object_changed"), 502),
    ],
)
async def test_provider_errors_remain_safe_before_headers(
    delivery, monkeypatch, failure, status
):
    d = delivery

    def fail(*args, **kwargs):
        raise failure

    monkeypatch.setattr(d.files.storage, "open_read", fail)
    response = await managed_object_response(d.admitted, d.files, method="GET")
    messages = []

    async def send(message):
        messages.append(message)

    with pytest.raises(ApplicationError) as error:
        await run_response(response, send=send)
    assert error.value.status_code == status
    assert PRIVATE not in str(error.value)
    assert error.value.__suppress_context__
    assert not messages and not d.files._readers


async def test_iterator_is_lazy_and_explicit_close_releases_body(delivery):
    d = delivery
    iterator = managed_object_iterator(
        d.files, d.admitted, start=None, end=None, length=len(d.payload)
    )
    assert not d.lease_calls and not d.opens
    try:
        assert await anext(iterator) == d.payload[:CHUNK]
        assert d.files._readers == {d.admitted.object_id: 1}
        assert len(d.opens) == 1 and not d.closed
    finally:
        await iterator.aclose()
    assert len(d.closed) == 1 and not d.files._readers
    assert d.read_sizes == [CHUNK]


async def test_failed_send_closes_suspended_generic_body(delivery):
    d = delivery
    response = await managed_object_response(d.admitted, d.files, method="GET")
    assert isinstance(response, ManagedStreamingResponse)

    async def send(message):
        if message.get("body"):
            raise OSError(PRIVATE)

    with pytest.raises(ClientDisconnect):
        await run_response(response, send=send)
    assert len(d.closed) == 1 and not d.files._readers
    assert d.files.read_cache.used_bytes == 0


async def test_repeated_cancel_drains_provider_without_holding_sql(
    delivery, monkeypatch
):
    d = delivery
    gate = Gate()
    open_read = d.files.storage.open_read

    def open_blocked(*args, **kwargs):
        stream = open_read(*args, **kwargs)
        read = stream.read

        def blocked_read(size):
            gate.wait()
            return read(size)

        monkeypatch.setattr(stream, "read", blocked_read)
        return stream

    monkeypatch.setattr(d.files.storage, "open_read", open_blocked)
    response = await managed_object_response(d.admitted, d.files, method="GET")
    task = asyncio.create_task(run_response(response))
    try:
        await gate.reached()
        assert d.engine.pool.checkedout() == 0
        async with asyncio.timeout(2):
            async with d.sessions() as db:
                assert await db.scalar(text("SELECT 1")) == 1
                assert await db.scalar(select(ManagedObject.id)) == d.admitted.object_id
        for _ in range(3):
            task.cancel()
            await asyncio.sleep(0)
        assert not task.done()
        assert d.files._readers == {d.admitted.object_id: 1}
        assert not d.closed
    finally:
        gate.release.set()
        result = await asyncio.wait_for(asyncio.gather(task, return_exceptions=True), 5)
    assert isinstance(result[0], asyncio.CancelledError)
    assert len(d.closed) == 1 and not d.files._readers
    assert d.files.read_cache.used_bytes == 0
