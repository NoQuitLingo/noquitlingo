"""Test-only HTTP caller: live SQL admission, then diskless managed byte delivery.

This intentionally does not wire or claim readiness of any product domain route.
"""

import asyncio
from threading import Event
from types import SimpleNamespace

from fastapi import FastAPI, Request
from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from starlette.middleware.gzip import GZipMiddleware

from app.app_factory import register_exception_handlers
from app.db.pragmas import install_sqlite_pragmas
from app.models.content.content_publication_orm import (
    ContentPublication,
    ContentPublicationResource,
    ContentPublicationUnit,
)
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.services.content.core.content_publications import (
    ContentPublicationError,
    resolve_content_resource,
    withdraw_content_entry,
)
from app.services.content.core.managed_byte_response import managed_byte_response
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import FilesystemObjectStore, ManagedStorage
from app.services.core.observability import ApplicationError
from tests.helpers.managed_storage import fake_s3
from tests.integration.test_content_publications import publish_pdf
from tests.integration.test_library_entries import seed_runtime

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(params=["local", "s3"], loop_scope="function")
async def delivery(request, tmp_path, monkeypatch):
    url = f"sqlite+aiosqlite:///{(tmp_path / 'delivery.db').as_posix()}"
    engine = create_async_engine(url, pool_size=1, max_overflow=0)
    install_sqlite_pragmas(engine, database_url=url)
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    ids = await seed_runtime(engine, sessions)
    async with engine.begin() as conn:
        for model in (
            ManagedObject,
            ManagedObjectPublication,
            ManagedObjectReference,
            ContentPublication,
            ContentPublicationResource,
            ContentPublicationUnit,
        ):
            await conn.run_sync(model.__table__.create)
    s3, provider = fake_s3()
    files = ManagedFiles(
        sessions,
        ManagedStorage(
            FilesystemObjectStore(tmp_path / "objects"), s3=s3, default=request.param
        ),
    )
    publication_fixture = (files, sessions, ids, provider)
    payload = b"%PDF-synthetic\n" + bytes(range(256)) * 513
    _, published, spec = await publish_pdf(
        publication_fixture, tmp_path, payload=payload
    )
    (tmp_path / "first").unlink()  # received/preparation bytes are no longer present
    provider.calls.clear()
    opens = []
    open_read = files.storage.open_read

    def tracked_open(receipt, **kwargs):
        assert engine.pool.checkedout() == 0
        opens.append((receipt, kwargs))
        return open_read(receipt, **kwargs)

    monkeypatch.setattr(files.storage, "open_read", tracked_open)
    app = FastAPI()
    register_exception_handlers(app)
    app.add_middleware(GZipMiddleware, minimum_size=1)

    @app.api_route("/resource", methods=["GET", "HEAD"])
    async def resource(request: Request):
        # Only a test account seam, not a production authentication substitute.
        async with sessions() as db:
            try:
                admitted = await resolve_content_resource(
                    db,
                    user_id=request.headers.get("x-user"),
                    item_id=ids[0],
                    resource_key="document",
                    expected_revision=request.query_params.get("revision"),
                )
            except ContentPublicationError as exc:
                raise ApplicationError(
                    code=exc.code,
                    status_code=409 if exc.code == "content.revision_changed" else 404,
                    safe_message="This content is not available.",
                    headers={"Cache-Control": "private, no-store"},
                ) from None
        return await managed_byte_response(
            admitted,
            files,
            method=request.method,
            range_header=request.headers.get("range"),
            if_none_match=request.headers.get("if-none-match"),
            if_range=request.headers.get("if-range"),
        )

    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            yield SimpleNamespace(
                client=client,
                engine=engine,
                sessions=sessions,
                files=files,
                provider=provider,
                opens=opens,
                item_id=ids[0],
                published=published,
                spec=spec,
                payload=payload,
                publication_fixture=publication_fixture,
            )
    finally:
        await files.aclose()
        await engine.dispose()


def forbid_bytes(*args, **kwargs):
    raise AssertionError("metadata/normal reads must not verify, hash, or materialize")


async def test_whole_head_range_conditional_and_private_headers(delivery, monkeypatch):
    d = delivery
    monkeypatch.setattr(d.files, "materialize", forbid_bytes)
    monkeypatch.setattr(d.files.storage, "verify", forbid_bytes)
    monkeypatch.setattr(d.files.storage, "read_range", forbid_bytes)
    monkeypatch.setattr(d.files.storage.local, "local_path", forbid_bytes)
    monkeypatch.setattr("app.services.core.managed_storage.fingerprint", forbid_bytes)
    head = await d.client.head("/resource", headers={"x-user": "alice"})
    assert head.status_code == 200
    assert head.content == b""
    assert int(head.headers["content-length"]) == len(d.payload)
    etag = head.headers["etag"]
    unchanged = await d.client.get(
        "/resource", headers={"x-user": "alice", "if-none-match": etag}
    )
    assert unchanged.status_code == 304
    assert unchanged.content == b""
    assert "content-length" not in unchanged.headers
    assert d.opens == []
    assert d.provider.calls == []  # not even remote HEAD/GET

    partial = await d.client.get(
        "/resource",
        headers={"x-user": "alice", "range": "bytes=65534-65540", "if-range": etag},
    )
    assert partial.status_code == 206
    assert partial.content == d.payload[65534:65541]
    assert partial.headers["content-range"] == f"bytes 65534-65540/{len(d.payload)}"
    assert partial.headers["content-length"] == "7"
    assert d.opens[-1][1] == {"start": 65534, "end": 65540}
    whole = await d.client.get("/resource", headers={"x-user": "alice"})
    assert whole.status_code == 200
    assert whole.content == d.payload
    assert len(d.opens) == 2
    assert d.files._readers == {}
    for response in (head, unchanged, partial, whole):
        assert response.headers["content-encoding"] == "identity"
        assert response.headers["cache-control"] == "private, no-store"
        assert response.headers["etag"] == etag
        assert "location" not in response.headers
        assert "synthetic-bucket" not in str(response.headers)


async def test_new_requests_reauthorize_head_conditional_and_ranges(delivery):
    d = delivery
    for actor in (None, "bob"):
        denied = await d.client.get(
            "/resource", headers={} if actor is None else {"x-user": actor}
        )
        assert denied.status_code == 404
    assert d.opens == []
    head = await d.client.head("/resource", headers={"x-user": "alice"})
    etag = head.headers["etag"]
    async with d.sessions() as db:
        await withdraw_content_entry(db, item_id=d.item_id, user_id="alice")
        await db.commit()
    for method, headers in [
        ("HEAD", {}),
        ("GET", {"if-none-match": etag}),
        ("GET", {"range": "bytes=0-5", "if-range": etag}),
    ]:
        denied = await d.client.request(
            method, "/resource", headers={"x-user": "alice", **headers}
        )
        assert denied.status_code == 404
        assert "etag" not in denied.headers
        assert denied.headers["cache-control"] == "private, no-store"
    assert d.opens == []
    assert d.provider.calls == []


async def test_416_and_open_errors_use_real_safe_error_serializer(
    delivery, monkeypatch, caplog
):
    d = delivery
    invalid = await d.client.get(
        "/resource", headers={"x-user": "alice", "range": "bytes=0-2,4-5"}
    )
    assert invalid.status_code == 416
    assert invalid.json()["error"] == "content.range.not.satisfiable"
    assert invalid.headers["content-range"] == f"bytes */{len(d.payload)}"
    assert int(invalid.headers["content-length"]) == len(invalid.content)
    assert invalid.headers["content-encoding"] == "identity"
    assert invalid.headers["cache-control"] == "private, no-store"
    assert d.opens == []

    def failed(*args, **kwargs):
        raise RuntimeError("https://private.invalid/bucket/key?secret=provider-secret")

    monkeypatch.setattr(d.files.storage, "open_read", failed)
    unavailable = await d.client.get("/resource", headers={"x-user": "alice"})
    assert unavailable.status_code == 503
    assert unavailable.json()["error"] == "content.resource.unavailable"
    assert unavailable.headers["cache-control"] == "private, no-store"
    assert "private.invalid" not in unavailable.text + caplog.text
    assert "provider-secret" not in unavailable.text + caplog.text
    assert d.files._readers == {}


@pytest.mark.parametrize("phase", ["open", "read"])
async def test_real_pool_size_one_is_released_through_blocked_provider_work(
    delivery, monkeypatch, phase
):
    d = delivery
    entered, release = Event(), Event()
    original = d.files.storage.open_read

    def block():
        assert d.engine.pool.checkedout() == 0
        entered.set()
        assert release.wait(10)

    def open_read(*args, **kwargs):
        if phase == "open":
            block()
        stream = original(*args, **kwargs)
        if phase == "read":
            read = stream.read

            def read_blocked(size):
                block()
                return read(size)

            stream.read = read_blocked
        return stream

    monkeypatch.setattr(d.files.storage, "open_read", open_read)
    request = asyncio.create_task(
        d.client.get("/resource", headers={"x-user": "alice", "range": "bytes=10-29"})
    )
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        assert d.engine.pool.checkedout() == 0
        async with asyncio.timeout(2):
            async with d.sessions() as db:
                assert (
                    await db.scalar(
                        select(ManagedObject.id).where(
                            ManagedObject.id == d.published.object_id
                        )
                    )
                    == d.published.object_id
                )
                # Already admitted responses may finish; later requests cannot.
                await withdraw_content_entry(db, item_id=d.item_id, user_id="alice")
                await db.commit()
            async with d.sessions() as db:
                assert await db.scalar(text("SELECT 1")) == 1
    finally:
        release.set()
        result = await asyncio.wait_for(request, 5)
    assert result.status_code == 206
    assert result.content == d.payload[10:30]
    assert d.files._readers == {}
    assert (
        await d.client.head("/resource", headers={"x-user": "alice"})
    ).status_code == 404


async def test_admitted_revision_never_falls_back_to_replacement(delivery, tmp_path):
    d = delivery
    async with d.sessions() as db:
        admitted = await resolve_content_resource(
            db, user_id="alice", item_id=d.item_id, resource_key="document"
        )
    response = await managed_byte_response(
        admitted, d.files, method="GET", range_header="bytes=0-19"
    )
    replacement = b"%PDF-distinct-replacement-version"
    _, _, new_spec = await publish_pdf(
        d.publication_fixture, tmp_path, operation="replacement", payload=replacement
    )
    (tmp_path / "replacement").unlink()
    chunks = []

    async def receive():
        await asyncio.Future()

    async def send(message):
        chunks.append(message.get("body", b""))

    await response(
        {"type": "http", "method": "GET", "asgi": {"spec_version": "2.4"}},
        receive,
        send,
    )
    assert b"".join(chunks) == d.payload[:20]
    assert d.opens[-1][0] == d.published.receipt
    old = await d.client.get(
        "/resource", params={"revision": d.spec.revision}, headers={"x-user": "alice"}
    )
    assert old.status_code == 409
    assert len(d.opens) == 1  # no fallback/rebinding from a stale requested revision
    new = await d.client.get(
        "/resource",
        params={"revision": new_spec.revision},
        headers={"x-user": "alice", "if-none-match": response.headers["etag"]},
    )
    assert new.status_code == 200
    assert new.content == replacement
    assert new.headers["etag"] != response.headers["etag"]
