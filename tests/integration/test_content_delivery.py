# ruff: noqa: F811 -- shared SQLite/opt-in PostgreSQL fixture
"""Live delivery admission over real SQL, typed publications and managed bytes.

Only the provider SDK is synthetic. Public issuance/server reads use the real
owners and verified, nonzero-epoch JWTs; ticket verification is offline.
No Worker, live B2, or production migration qualification is claimed here.
"""

import asyncio
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from io import BytesIO
from threading import Event
import time
from types import SimpleNamespace
from urllib.parse import parse_qs, urlencode, urlsplit
from uuid import uuid4

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
import jwt
from PIL import Image
from pydantic import SecretStr
import pytest
import pytest_asyncio
from sqlalchemy import event, select, text

from app.api.routers.content_interfaces.content_delivery import router
from app.api.security import auth_deps
from app.app_factory import register_exception_handlers
from app.config import Settings
from app.core.datetime_utils import utc_now
from app.core.db import get_async_session_factory
from app.models.auth.user_orm import User
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.content_delivery_schemas import (
    BookCoverSelection,
    DeliveryResolveRequest,
)
from app.models.content.content_publication_orm import (
    ContentPublication,
    ContentPublicationResource,
    ContentPublicationUnit,
)
from app.models.content.content_publication_schemas import (
    ContentPublicationSpec,
    ContentResourceSpec,
    ContentUnitSpec,
    WholeObjectDelivery,
    ZipMemberDelivery,
)
from app.models.content.library_entry_orm import LibraryEntry
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.services.content.core.content_delivery import ContentDelivery, DeliveryActor
from app.services.content.core.content_delivery_security import DeliverySecurityError
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.content_publications import (
    activate_content_publication,
    prepare_content_publication,
    withdraw_content_entry,
)
from app.services.core import auth
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import FilesystemObjectStore, ManagedStorage
from app.services.core.observability import ApplicationError
from app.services.core.s3_storage import S3ObjectStore, S3StorageConfig
from tests.helpers.managed_storage import MemoryS3
from tests.helpers.library_runtime import library_database  # noqa: F401

pytestmark = pytest.mark.integration

PREFIX = "/api/content/delivery"
BACKEND_SECRET = "synthetic-backend-only-signing-key-0000001"
SIGNED_URL = "https://provider.example.invalid/exact?signature=synthetic-private"
B2_ORIGIN = "https://s3.us-west-004.backblazeb2.com"
COS_ORIGIN = "https://cos.ap-chengdu.myqcloud.com"


class DeliveryS3(MemoryS3):
    """Exercise real S3 exact signing, recording its SDK inputs without network."""

    def __init__(self, engine):
        super().__init__()
        self.engine = engine
        self.signings = []

    def generate_presigned_url(self, operation, *, Params, ExpiresIn, HttpMethod):
        assert self.engine.pool.checkedout() == 0
        self.signings.append((operation, dict(Params), ExpiresIn, HttpMethod))
        date = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        return (
            SIGNED_URL
            + "&"
            + urlencode({"X-Amz-Date": date, "X-Amz-Expires": str(ExpiresIn)})
        )

    def get_object(self, **kwargs):
        assert self.engine.pool.checkedout() == 0
        return super().get_object(**kwargs)


def user_headers(user, *, version=None, expires=timedelta(minutes=10)):
    token, _ = auth.create_access_token(
        {
            "sub": str(user.id),
            "token_version": user.token_version if version is None else version,
            "jti": uuid4().hex,
        },
        expires_delta=expires,
    )
    return {"Authorization": "Bearer " + token}


@pytest_asyncio.fixture(loop_scope="function")
async def delivery(library_database, request, tmp_path, monkeypatch):
    engine, sessions = library_database
    async with engine.begin() as connection:
        for model in (
            ManagedObject,
            ManagedObjectPublication,
            ManagedObjectReference,
            User,
            ContentSource,
            SourceItem,
            SourceItemUnit,
            LibraryEntry,
            ContentPublication,
            ContentPublicationResource,
            ContentPublicationUnit,
        ):
            await connection.run_sync(model.__table__.create)
    async with sessions() as db:
        users = tuple(
            User(
                email=f"{name}@delivery.example.test",
                hashed_password="unused-no-password-login",
                token_version=version,
                is_active=True,
            )
            for name, version in (("alice", 7), ("bob", 13), ("foreign", 19))
        )
        source = ContentSource(
            source_id="builtin:reading:local",
            source_type="reading",
            title="Managed imports",
            status="active",
        )
        db.add_all([*users, source])
        await db.commit()
    config = Settings(
        _env_file=None,
        SECRET_KEY=BACKEND_SECRET,
        ALGORITHM="HS256",
        CONTENT_ROOT=str(tmp_path / "content"),
        CONTENT_DELIVERY_BACKEND="edge",
        CONTENT_DELIVERY_CLOUDFLARE_URL="https://delivery.example.test",
        CONTENT_DELIVERY_DEPLOYMENT_ID="synthetic-deployment-0001",
        LUMORALINGO_LOCAL_DATABASE_PATH="",
        LUMORALINGO_LOCAL_PROFILE_ID="",
    )
    monkeypatch.setattr(auth, "settings", config)
    monkeypatch.setattr(auth_deps, "settings", config)
    backend = getattr(request, "param", "b2")
    provider = DeliveryS3(engine)
    s3 = S3ObjectStore(
        S3StorageConfig(
            bucket="synthetic-delivery-bucket",
            endpoint_url={
                "b2": B2_ORIGIN,
                "cos": COS_ORIGIN,
                "cos-suffix": "https://cos.ap-chengdu.myqcloud.com.attacker.test",
                "cos-internal": "https://cos-internal.ap-chengdu.myqcloud.com",
                "cos-accelerate": "https://cos.accelerate.myqcloud.com",
                "cos-internal-region": "https://cos.ap-chengdu-internal.myqcloud.com",
            }.get(backend, "https://s3.example.invalid"),
            access_key_id=SecretStr("synthetic-access-key"),
            secret_access_key=SecretStr("synthetic-secret-key"),
        ),
        client=provider,
    )
    files = ManagedFiles(
        sessions,
        ManagedStorage(
            FilesystemObjectStore(tmp_path / "objects"),
            s3=s3,
            default="local" if backend == "local" else "s3",
        ),
    )
    owner = ContentDelivery(files, sessions, config)
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(router)
    app.state.content_runtime = SimpleNamespace(delivery=owner, files=files)
    app.dependency_overrides[get_async_session_factory] = lambda: sessions
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        runtime = SimpleNamespace(
            engine=engine,
            sessions=sessions,
            users=users,
            source_id=source.id,
            config=config,
            backend=backend,
            provider=provider,
            files=files,
            owner=owner,
            owners=[owner],
            app=app,
            client=client,
            root=tmp_path,
        )
        try:
            yield runtime
        finally:
            for current in runtime.owners:
                await current.aclose()
            await files.aclose()


def image_bytes(color, size):
    with BytesIO() as output:
        with Image.new("RGB", size, color) as image:
            image.save(output, format="WEBP", lossless=True)
        return output.getvalue()


async def publish_book(
    runtime, *, members=None, member_cover=False, cover_type="image/webp"
):
    """Small valid typed PDF publication, not one native import per HTTP assertion."""
    members = members if members is not None else [str(runtime.users[0].id)]
    operation = "delivery-test-" + uuid4().hex
    payloads = {
        "document": b"%PDF-1.7\nsynthetic already-prepared SQL fixture\n%%EOF\n",
        "cover-thumb": image_bytes("teal", (32, 48)),
        "cover-large": image_bytes("navy", (64, 96)),
    }
    objects = {}
    for key, payload in payloads.items():
        path = runtime.root / (operation + "-" + key)
        path.write_bytes(payload)
        objects[key] = await runtime.files.publish(
            path,
            operation_key=operation + "/" + key,
            content_type="application/pdf" if key == "document" else cover_type,
        )
    revision = "sha256:" + objects["document"].receipt.sha256
    item_reference = "delivery-pdf-" + uuid4().hex
    async with runtime.sessions() as db:
        item = SourceItem(
            source_db_id=runtime.source_id,
            item_id=item_reference,
            title="Prepared book",
            item_type="book",
            status="active",
            checksum=revision,
            size_bytes=len(payloads["document"]),
            detail_json={
                "source_format": "pdf",
                "storage_mode": "managed",
                "local_book_id": item_reference,
                "index_status": "indexed",
                "indexed_pdf_revision": revision,
                "filename": "private-original-filename.pdf",
            },
        )
        db.add(item)
        await db.flush()
        source_id = f"pdf:{item_reference}:0"
        db.add(
            SourceItemUnit(
                source_item_id=item.id,
                source_id=source_id,
                source_type="pdf",
                unit_index=0,
                title="Pages",
                progress_unit="page",
                progress_total=1,
                status="active",
                detail_json={"document_revision": revision},
            )
        )
        await db.flush()
        resources = []
        for key, published in objects.items():
            descriptor = WholeObjectDelivery()
            if member_cover and key != "document":
                descriptor = ZipMemberDelivery(
                    method="stored",
                    offset=0,
                    length=len(payloads[key]),
                    decoded_length=len(payloads[key]),
                    crc32=0,
                )
            resources.append(
                ContentResourceSpec(
                    key=key,
                    role="source" if key == "document" else "cover",
                    object_id=published.object_id,
                    media_type="application/pdf" if key == "document" else cover_type,
                    delivery=descriptor,
                )
            )
        spec = ContentPublicationSpec(
            kind="pdf",
            revision=revision,
            build_fingerprint="a" * 64,
            resources=tuple(resources),
            units=(
                ContentUnitSpec(
                    source_id=source_id, unit_index=0, resource_key="document"
                ),
            ),
        )
        publication = await prepare_content_publication(
            db, item_id=item.id, operation_key=operation, spec=spec
        )
        for key in objects:
            await runtime.files.release_publication(db, operation + "/" + key)
        for user_id in members:
            await activate_content_publication(
                db, item_id=item.id, publication_id=publication, user_id=user_id
            )
        await db.commit()
    runtime.provider.calls.clear()
    runtime.provider.signings.clear()
    return SimpleNamespace(
        item_id=item.id,
        revision=revision,
        publication_id=publication,
        spec=spec,
        objects=objects,
        payloads=payloads,
    )


def selection(book, variant="cover-thumb"):
    return {
        "kind": "pdf-document" if variant == "document" else "book-cover",
        "item_id": book.item_id,
        "variant": variant,
    }


async def resolve(runtime, book, variant="cover-thumb", *, headers=None, **fields):
    return await runtime.client.post(
        PREFIX + "/resolve",
        headers=user_headers(runtime.users[0]) if headers is None else headers,
        json={"version": 1, "selection": selection(book, variant), **fields},
    )


def assert_private(response):
    if response.headers.get("x-noquitlingo-local-retention") == "v1":
        assert response.status_code in {200, 206, 304}
        assert response.headers["cache-control"] == "private, max-age=0"
        assert response.headers["x-noquitlingo-content-key"]
        assert response.headers["x-noquitlingo-content-revision"]
        assert response.headers["etag"]
    else:
        assert response.headers["cache-control"] == "private, no-store"


def resolved(response):
    assert response.status_code == 200, response.text
    assert_private(response)
    return response.json()


def assert_public_projection(response, runtime, book, auth_headers):
    value = resolved(response)
    assert set(value) == {"version", "selection", "validator", "read", "server"}
    assert value["version"] == 1
    assert len(value["validator"]) == 64
    assert value["selection"]["revision"] == book.revision
    server = value["server"]
    assert server["authorization"] == "session"
    assert server["capability"] is None and server["expires_at"] is None
    parsed = urlsplit(server["url"])
    assert not parsed.scheme and not parsed.netloc
    assert parse_qs(parsed.query) == {
        "revision": [book.revision],
        "validator": [value["validator"]],
    }
    encoded = response.text + str(response.headers)
    forbidden = [
        BACKEND_SECRET,
        SIGNED_URL,
        B2_ORIGIN,
        COS_ORIGIN,
        "synthetic-delivery-bucket",
        "synthetic-access-key",
        "private-original-filename.pdf",
        auth_headers["Authorization"].removeprefix("Bearer "),
        "object_sha256",
    ]
    for published in book.objects.values():
        forbidden.extend([published.object_id, published.receipt.key])
    for secret in forbidden:
        assert secret not in encoded
    return value


def assert_signed_ticket(runtime, resolution, receipt, *, member=None, signings=None):
    """Issuance signs one immutable source, never a live backend callback."""
    capability = resolution["read"]["capability"]
    assert capability.isascii() and len(capability) <= 32 * 1024
    ticket = runtime.owner.security.verify(capability)
    assert ticket.version == 3
    assert 0 < ticket.expires_at - ticket.issued_at <= 300
    assert ticket.expires_at == resolution["read"]["expires_at"]
    assert ticket.validator == resolution.get("validator", resolution.get("binding"))
    for field in ("kind", "item_id", "variant", "revision"):
        assert getattr(ticket, field) == resolution["selection"][field]
    signings = runtime.provider.signings if signings is None else signings
    assert len(signings) == 1
    operation, params, ttl, method = signings[0]
    exact = {
        "Bucket": receipt.bucket,
        "Key": receipt.key,
        "VersionId": receipt.version_id,
        "IfMatch": receipt.etag,
    }
    headers = {"If-Match": receipt.etag}
    if member is not None and member.kind != "object":
        exact["Range"] = headers["Range"] = (
            f"bytes={member.offset}-{member.offset + member.length - 1}"
        )
    assert (operation, params, method) == ("get_object", exact, "GET")
    assert 0 < ttl <= 300
    source = ticket.authority.source
    assert source.headers == headers
    assert source.method == "GET"
    assert source.etag == receipt.etag and source.version_id == receipt.version_id
    assert source.url.startswith(SIGNED_URL + "&")
    query = parse_qs(urlsplit(source.url).query)
    assert query["X-Amz-Expires"] == [str(ttl)]
    signed_at = int(
        datetime.strptime(query["X-Amz-Date"][0], "%Y%m%dT%H%M%SZ")
        .replace(tzinfo=timezone.utc)
        .timestamp()
    )
    assert source.expires_at == ticket.expires_at == signed_at + ttl
    assert ticket.authority.object_size == receipt.size_bytes
    assert ticket.authority.object_sha256 == receipt.sha256
    return ticket


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "delivery",
    [
        "local",
        "s3",
        "b2",
        "cos",
        "cos-suffix",
        "cos-internal",
        "cos-accelerate",
        "cos-internal-region",
    ],
    indirect=True,
)
async def test_resolution_uses_verified_jwt_and_only_known_s3_profiles_are_edge_eligible(
    delivery,
):
    rt = delivery
    book = await publish_book(rt)
    headers = user_headers(rt.users[0], expires=timedelta(seconds=120))
    token = headers["Authorization"].removeprefix("Bearer ")
    verified = auth.verify_token(token)
    assert verified.token_version == 7 and verified.expires_at is not None
    for variant in ("cover-thumb", "cover-large", "document"):
        response = await resolve(rt, book, variant, headers=headers)
        result = assert_public_projection(response, rt, book, headers)
        if rt.backend in {"b2", "cos"}:
            assert result["read"]["authorization"] == "capability"
            assert result["read"]["url"] == "https://delivery.example.test/v1/read"
            claims = rt.owner.security.verify(result["read"]["capability"])
            assert (claims.user_id, claims.token_version) == (rt.users[0].id, 7)
            assert claims.expires_at == result["read"]["expires_at"]
            assert 0 <= verified.expires_at - claims.expires_at <= 2
            assert (
                claims.item_id,
                claims.variant,
                claims.revision,
                claims.validator,
            ) == (book.item_id, variant, book.revision, result["validator"])
            ticket = assert_signed_ticket(rt, result, book.objects[variant].receipt)
            assert ticket.context is None
        else:
            assert result["read"] == result["server"]
            assert not rt.provider.signings
        assert not rt.provider.calls
        # Issuance is complete; forced server/HEAD/304 must do no extra work.
        rt.provider.signings.clear()
        forced = resolved(await resolve(rt, book, variant, preference="server"))
        assert forced["read"] == forced["server"] == result["server"]
        assert not rt.provider.calls and not rt.provider.signings
        head = await rt.client.head(result["server"]["url"], headers=headers)
        assert head.status_code == 200 and not head.content
        assert head.headers["etag"] == '"' + result["validator"] + '"'
        conditional = await rt.client.get(
            result["server"]["url"],
            headers={**headers, "If-None-Match": head.headers["etag"]},
        )
        assert conditional.status_code == 304 and not conditional.content
        assert not rt.provider.calls and not rt.provider.signings
    # Expiry-less legacy JWTs may use the session route, never a detached grant.
    legacy = jwt.encode(
        {"sub": str(rt.users[0].id), "token_version": 7, "type": "access"},
        BACKEND_SECRET,
        algorithm="HS256",
    )
    result = resolved(
        await resolve(rt, book, headers={"Authorization": "Bearer " + legacy})
    )
    assert result["read"] == result["server"]
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
@pytest.mark.parametrize("variant", ["cover-thumb", "document"])
@pytest.mark.parametrize("delivery", ["b2", "cos"], indirect=True)
async def test_ticket_plan_and_server_http_results_bind_the_same_exact_receipt(
    delivery,
    variant,
):
    rt = delivery
    book = await publish_book(rt)
    result = resolved(await resolve(rt, book, variant))
    etag = '"' + result["validator"] + '"'
    payload = book.payloads[variant]
    receipt = book.objects[variant].receipt
    ticket = assert_signed_ticket(rt, result, receipt)
    plan = ticket.authority.model_dump(mode="json")
    assert plan["status_code"] == 200 and plan["body_length"] == len(payload)
    assert plan["object_size"] == len(payload)
    assert plan["object_sha256"] == sha256(payload).hexdigest()
    assert plan["representation"] == (
        "whole-pdf-v1" if variant == "document" else "whole-object-v1"
    )
    assert plan["cache_mode"] == (
        "bypass" if variant == "document" else "complete-image"
    )
    assert plan["headers"]["ETag"] == etag
    assert plan["headers"]["Content-Length"] == str(len(payload))
    assert not rt.provider.calls
    rt.provider.signings.clear()
    # Expected server outcomes are independent of the immutable complete-GET plan.
    cases = [
        ("GET", {}, 200, None, None),
        ("HEAD", {}, 200, None, None),
        ("GET", {"Range": "bytes=2-14"}, 206, 2, 14),
        ("HEAD", {"Range": "bytes=2-14"}, 206, 2, 14),
        (
            "GET",
            {"Range": "bytes=-9", "If-Range": etag},
            206,
            len(payload) - 9,
            len(payload) - 1,
        ),
        ("HEAD", {"Range": "bytes=7-"}, 206, 7, len(payload) - 1),
        ("GET", {"Range": "bytes=2-14", "If-Range": '"old"'}, 200, None, None),
        ("GET", {"Range": "bytes=2-14", "If-Range": "W/" + etag}, 200, None, None),
        (
            "GET",
            {"If-None-Match": "W/" + etag, "Range": "not-a-range"},
            304,
            None,
            None,
        ),
        ("HEAD", {"If-None-Match": etag}, 304, None, None),
        ("GET", {"Range": "bytes=0-1,4-5"}, 416, None, None),
        ("HEAD", {"Range": "bytes=99999-"}, 416, None, None),
    ]
    for method, headers, status, start, end in cases:
        rt.provider.calls.clear()
        rt.provider.signings.clear()
        public = await rt.client.request(
            method,
            result["server"]["url"],
            headers={**user_headers(rt.users[0]), **headers},
        )
        assert_private(public)
        assert public.status_code == status
        assert (
            rt.owner.security.verify(result["read"]["capability"]).authority
            == ticket.authority
        )
        assert not rt.provider.signings
        if status == 416:
            if method == "GET":
                assert public.json()["error"] == "content.range.not.satisfiable"
            assert public.headers["content-range"] == f"bytes */{len(payload)}"
            assert not rt.provider.calls
            continue
        for key, value in {
            "ETag": etag,
            "Content-Encoding": "identity",
            "X-Content-Type-Options": "nosniff",
            "Accept-Ranges": "bytes",
        }.items():
            assert plan["headers"][key] == public.headers[key] == value
        expected = (
            b""
            if status == 304
            else payload
            if start is None
            else payload[start : end + 1]
        )
        assert public.content == (expected if method == "GET" else b"")
        if status == 304:
            assert "content-length" not in public.headers
            assert "content-range" not in public.headers
        else:
            assert public.headers["Content-Length"] == str(len(expected))
            assert (
                public.headers["Content-Type"]
                == plan["headers"]["Content-Type"]
                == ("application/pdf" if variant == "document" else "image/webp")
            )
            if start is not None:
                assert (
                    public.headers["Content-Range"]
                    == f"bytes {start}-{end}/{len(payload)}"
                )
        if method == "HEAD" or status == 304:
            assert not rt.provider.calls
        else:
            assert [call[0] for call in rt.provider.calls] == ["get"]
        assert not rt.files._readers and rt.engine.pool.checkedout() == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("variant", ["cover-thumb", "document"])
async def test_accounts_select_independently_share_cache_identity_and_withdraw_independently(
    delivery,
    variant,
):
    rt = delivery
    book = await publish_book(rt)
    foreign = await resolve(rt, book, variant, headers=user_headers(rt.users[1]))
    assert foreign.status_code == 404
    async with rt.sessions() as db:
        await activate_content_publication(
            db,
            item_id=book.item_id,
            publication_id=book.publication_id,
            user_id=str(rt.users[1].id),
        )
        await db.commit()
    alice = resolved(await resolve(rt, book, variant))
    bob = resolved(await resolve(rt, book, variant, headers=user_headers(rt.users[1])))
    assert alice["read"]["capability"] != bob["read"]["capability"]
    assert alice["validator"] == bob["validator"]
    left = rt.owner.security.verify(alice["read"]["capability"]).authority.model_dump()
    right = rt.owner.security.verify(bob["read"]["capability"]).authority.model_dump()
    assert left["cache_key"] == right["cache_key"]
    assert len(left["cache_key"]) == 64
    different_variant = resolved(await resolve(rt, book, "cover-large"))
    other = rt.owner.security.verify(
        different_variant["read"]["capability"]
    ).authority.model_dump()
    assert other["cache_key"] != left["cache_key"]
    async with rt.sessions() as db:
        await withdraw_content_entry(
            db, item_id=book.item_id, user_id=str(rt.users[0].id)
        )
        await db.commit()
    calls, signs = list(rt.provider.calls), list(rt.provider.signings)
    assert (await resolve(rt, book, variant)).status_code == 404
    # The issued immutable ticket remains verifiable until expiry; new grants
    # and session fallback must independently reject the withdrawn account.
    assert (
        rt.owner.security.verify(alice["read"]["capability"]).authority.model_dump()
        == left
    )
    for method in ("GET", "HEAD"):
        for conditional in (None, '"' + alice["validator"] + '"'):
            headers = user_headers(rt.users[0])
            if conditional:
                headers["If-None-Match"] = conditional
            fallback = await rt.client.request(
                method, alice["server"]["url"], headers=headers
            )
            assert fallback.status_code == 404
            assert_private(fallback)
        allowed = await rt.client.request(
            method,
            bob["server"]["url"],
            headers={**user_headers(rt.users[1]), "If-None-Match": "*"},
        )
        assert allowed.status_code == 304 and not allowed.content
    assert rt.provider.calls == calls and rt.provider.signings == signs


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change,status",
    [
        ("stale-index", 404),
        ("replaced-publication", 409),
        ("inactive-source", 404),
        ("unmanaged", 404),
        ("inactive-account", 401),
        ("deleted-account", 403),
        ("token-epoch", 401),
        ("foreign", 404),
        ("wrong-revision", 409),
        ("wrong-validator", 409),
    ],
)
async def test_live_admission_precedes_get_head_and_conditional_results(
    delivery, change, status
):
    rt = delivery
    book = await publish_book(rt)
    result = resolved(await resolve(rt, book))
    assert_signed_ticket(rt, result, book.objects["cover-thumb"].receipt)
    assert not rt.provider.calls
    rt.provider.signings.clear()  # Measure only live denial below.
    headers = user_headers(rt.users[0])
    url = result["server"]["url"]
    request = {"version": 1, "selection": selection(book)}
    async with rt.sessions() as db:
        item = await get_source_item_content(db, book.item_id)
        user = await db.get(User, rt.users[0].id)
        if change == "stale-index":
            item.checksum = "sha256:" + "f" * 64
        elif change == "replaced-publication":
            new_id = await prepare_content_publication(
                db,
                item_id=book.item_id,
                operation_key="replacement",
                spec=book.spec.model_copy(update={"build_fingerprint": "b" * 64}),
            )
            await activate_content_publication(
                db, item_id=book.item_id, publication_id=new_id, user_id=str(user.id)
            )
            request["expected_validator"] = result["validator"]
        elif change == "inactive-source":
            (await db.get(ContentSource, rt.source_id)).status = "inactive"
        elif change == "unmanaged":
            item.detail_json = {**item.detail_json, "storage_mode": "legacy"}
        elif change == "inactive-account":
            user.is_active = False
        elif change == "deleted-account":
            user.deleted_at = utc_now()
        elif change == "token-epoch":
            user.token_version += 1
        await db.commit()
    if change == "foreign":
        headers = user_headers(rt.users[2])
    elif change in {"wrong-revision", "wrong-validator"}:
        field = "revision" if change == "wrong-revision" else "validator"
        value = "sha256:" + "f" * 64 if field == "revision" else "f" * 64
        url = (
            url.split("?")[0]
            + "?"
            + urlencode(
                {
                    "revision": book.revision,
                    "validator": result["validator"],
                    field: value,
                }
            )
        )
        if field == "revision":
            request["selection"]["revision"] = value
        else:
            request["expected_validator"] = value
    rejected = await rt.client.post(PREFIX + "/resolve", headers=headers, json=request)
    assert rejected.status_code == status, rejected.text
    assert_private(rejected)
    for method in ("GET", "HEAD"):
        for conditional in (None, "*"):
            fallback = await rt.client.request(
                method,
                url,
                headers={
                    **headers,
                    **({"If-None-Match": conditional} if conditional else {}),
                },
            )
            assert fallback.status_code == status
            assert_private(fallback)
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
async def test_pdf_inactive_unit_denies_before_conditional_or_edge_eligibility(
    delivery,
):
    rt = delivery
    book = await publish_book(rt)
    result = resolved(await resolve(rt, book, "document"))
    assert result["read"]["authorization"] == "capability"
    assert_signed_ticket(rt, result, book.objects["document"].receipt)
    assert not rt.provider.calls
    rt.provider.signings.clear()
    assert (
        rt.owner.security.verify(result["read"]["capability"]).authority.representation
        == "whole-pdf-v1"
    )
    active = await rt.client.head(
        result["server"]["url"], headers=user_headers(rt.users[0])
    )
    assert active.status_code == 200 and not active.content
    assert not rt.provider.signings and not rt.provider.calls
    async with rt.sessions() as db:
        unit = await db.scalar(
            select(SourceItemUnit).where(SourceItemUnit.source_item_id == book.item_id)
        )
        unit.status = "inactive"
        await db.commit()
    assert (await resolve(rt, book, "document")).status_code == 409
    for method in ("GET", "HEAD"):
        for conditional in (None, "*"):
            server = await rt.client.request(
                method,
                result["server"]["url"],
                headers={
                    **user_headers(rt.users[0]),
                    **({"If-None-Match": conditional} if conditional else {}),
                },
            )
            assert server.status_code == 409
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "field,value",
    [
        ("bucket", "different-private-bucket"),
        ("location", "https://s3.us-east-005.backblazeb2.com"),
        ("location", "https://cos.ap-beijing.myqcloud.com"),
    ],
)
@pytest.mark.parametrize("delivery", ["b2", "cos"], indirect=True)
async def test_edge_requires_the_exact_configured_s3_receipt_before_even_304(
    delivery, field, value
):
    rt = delivery
    book = await publish_book(rt)
    result = resolved(await resolve(rt, book))
    assert_signed_ticket(rt, result, book.objects["cover-thumb"].receipt)
    assert not rt.provider.calls
    rt.provider.signings.clear()  # Receipt mismatch must reject before signing.
    async with rt.sessions() as db:
        obj = await db.get(ManagedObject, book.objects["cover-thumb"].object_id)
        obj.receipt_json = replace(
            book.objects["cover-thumb"].receipt, **{field: value}
        ).to_dict()
        await db.commit()
    response = await resolve(rt, book)
    assert response.status_code == 502
    for method in ("GET", "HEAD"):
        denied = await rt.client.request(
            method,
            result["server"]["url"],
            headers={**user_headers(rt.users[0]), "If-None-Match": "*"},
        )
        assert denied.status_code == 502
        if method == "GET":
            assert denied.json()["error"] == "content.resource.integrity.failed"
        assert value not in denied.text
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
@pytest.mark.parametrize("kind,status", [("zip-member", 409), ("non-webp", 502)])
async def test_non_whole_or_non_webp_covers_never_get_capabilities(
    delivery, kind, status
):
    rt = delivery
    book = await publish_book(
        rt,
        member_cover=kind == "zip-member",
        cover_type="image/png" if kind == "non-webp" else "image/webp",
    )
    response = await resolve(rt, book)
    assert response.status_code == status
    assert_private(response)
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
@pytest.mark.parametrize("retirement", ["disabled", "expired"])
@pytest.mark.parametrize("denial", ["withdrawn", "foreign", "stale"])
async def test_retired_edge_fallback_requires_fresh_independent_user_admission(
    delivery, retirement, denial
):
    rt = delivery
    book = await publish_book(rt)
    result = resolved(await resolve(rt, book))
    assert_signed_ticket(rt, result, book.objects["cover-thumb"].receipt)
    assert not rt.provider.calls
    rt.provider.signings.clear()  # Session fallback never issues a source.
    capability = result["read"]["capability"]
    if retirement == "disabled":
        retired = ContentDelivery(
            rt.files,
            rt.sessions,
            rt.config.model_copy(update={"CONTENT_DELIVERY_BACKEND": "server"}),
        )
        rt.owners.append(retired)
        rt.app.state.content_runtime.delivery = retired
        with pytest.raises(DeliverySecurityError, match="route_retired"):
            retired.security.verify(capability)
    else:
        with pytest.raises(DeliverySecurityError, match="capability_expired"):
            rt.owner.security.verify(capability, now=result["read"]["expires_at"])
    assert not rt.provider.calls and not rt.provider.signings
    for unauthorized in (
        {},
        {"Authorization": "Bearer " + capability},
        {"X-NoQuitLingo-Delivery-Service": "removed-callback-credential"},
    ):
        response = await rt.client.get(result["server"]["url"], headers=unauthorized)
        assert response.status_code == 401
        assert_private(response)
    fresh = user_headers(rt.users[0])
    good = await rt.client.get(result["server"]["url"], headers=fresh)
    assert good.status_code == 200 and good.content == book.payloads["cover-thumb"]
    rt.provider.calls.clear()
    async with rt.sessions() as db:
        if denial == "withdrawn":
            await withdraw_content_entry(
                db, item_id=book.item_id, user_id=str(rt.users[0].id)
            )
        elif denial == "stale":
            (await db.get(SourceItem, book.item_id)).checksum = "sha256:" + "f" * 64
        await db.commit()
    fresh = user_headers(rt.users[2] if denial == "foreign" else rt.users[0])
    for method in ("GET", "HEAD"):
        rejected = await rt.client.request(
            method, result["server"]["url"], headers={**fresh, "If-None-Match": "*"}
        )
        assert rejected.status_code == 404
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
async def test_expired_invalid_or_jwt_capabilities_do_no_sql_or_provider_work(delivery):
    rt = delivery
    book = await publish_book(rt)
    result = resolved(await resolve(rt, book))
    assert_signed_ticket(rt, result, book.objects["cover-thumb"].receipt)
    assert not rt.provider.calls
    rt.provider.signings.clear()
    token = user_headers(rt.users[0])["Authorization"].removeprefix("Bearer ")
    statements = []

    def observe(_conn, _cursor, statement, _params, _context, _many):
        statements.append(statement)

    event.listen(rt.engine.sync_engine, "before_cursor_execute", observe)
    try:
        for cap in ("invalid.synthetic-capability", token):
            with pytest.raises(
                DeliverySecurityError, match="invalid_capability"
            ) as caught:
                rt.owner.security.verify(cap)
            assert cap not in str(caught.value)
        with pytest.raises(DeliverySecurityError, match="capability_expired"):
            rt.owner.security.verify(
                result["read"]["capability"], now=result["read"]["expires_at"]
            )
        # Removed callback routes never authenticate, query SQL, sign or read.
        for path in ("/authority", "/chapter/context"):
            for method in ("GET", "HEAD", "POST"):
                denied = await rt.client.request(
                    method,
                    PREFIX + path,
                    headers={
                        **user_headers(rt.users[0]),
                        "X-NoQuitLingo-Delivery-Service": "removed-callback-credential",
                    },
                    json={"capability": result["read"]["capability"]},
                )
                assert denied.status_code == 404
                assert result["read"]["capability"] not in denied.text
        assert not statements
    finally:
        event.remove(rt.engine.sync_engine, "before_cursor_execute", observe)
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
async def test_routes_reject_unsupported_scope_body_identity_and_oversized_inputs_without_echo(
    delivery,
):
    rt = delivery
    book = await publish_book(rt)
    result = resolved(await resolve(rt, book))
    assert_signed_ticket(rt, result, book.objects["cover-thumb"].receipt)
    assert not rt.provider.calls
    rt.provider.signings.clear()
    headers = user_headers(rt.users[0])
    sentinel = "never-echo-private-input-https://private.example.invalid/object"
    valid = {"version": 1, "selection": selection(book)}
    malformed = [
        {**valid, "user_id": sentinel},
        {**valid, "capability": sentinel},
        {**valid, "version": True},
        {**valid, "version": "1"},
        {**valid, "expected_validator": sentinel},
        {**valid, "selection": {**selection(book), "item_id": str(book.item_id)}},
    ]
    for kind in (
        "audio",
        "audiobook-chapter",
        "epub-chapter",
        "zip-member",
        "comic-page",
    ):
        malformed.append(
            {
                **valid,
                "selection": {**selection(book), "kind": kind, "variant": sentinel},
            }
        )
    for body in malformed:
        denied = await rt.client.post(PREFIX + "/resolve", headers=headers, json=body)
        assert denied.status_code == 422
        assert_private(denied)
        assert sentinel not in denied.text
    for content, status in (
        (b'{"capability":"' + sentinel.encode() + b'",', 422),
        (sentinel.encode() * ((24 * 1024) // len(sentinel) + 1), 413),
    ):
        denied = await rt.client.post(
            PREFIX + "/resolve",
            headers={**headers, "Content-Type": "application/json"},
            content=content,
        )
        assert denied.status_code == status
        assert_private(denied)
        assert sentinel not in denied.text and len(denied.content) < 1024
    read_path = result["server"]["url"].split("?")[0]
    for url in (
        read_path,
        read_path + "?" + urlencode({"revision": book.revision}),
        result["server"]["url"].replace(f"/{book.item_id}/", f"/{2**31}/"),
        result["server"]["url"].replace("/cover-thumb?", "/document?"),
    ):
        denied = await rt.client.get(url, headers=headers)
        assert denied.status_code == 422
        assert_private(denied)
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
async def test_local_profile_uses_ordinary_local_auth_but_never_mints_an_edge_grant(
    delivery, monkeypatch
):
    rt = delivery
    profile = "delivery-local-profile"
    local_config = rt.config.model_copy(
        update={
            "DATABASE_URL": "sqlite+aiosqlite:///synthetic-local.db",
            "LUMORALINGO_LOCAL_DATABASE_PATH": str(rt.root / "synthetic-local.db"),
            "LUMORALINGO_LOCAL_PROFILE_ID": profile,
        }
    )
    monkeypatch.setattr(auth_deps, "settings", local_config)
    book = await publish_book(rt, members=["local:" + profile])
    headers = {"X-NoQuitLingo-Local-Profile-Id": profile}
    result = resolved(await resolve(rt, book, headers=headers))
    assert result["read"] == result["server"]
    good = await rt.client.get(result["server"]["url"], headers=headers)
    assert good.status_code == 200 and good.content == book.payloads["cover-thumb"]
    rt.provider.calls.clear()
    for wrong in (
        {},
        {"X-NoQuitLingo-Local-Profile-Id": "foreign-profile"},
        user_headers(rt.users[0]),
    ):
        denied = await rt.client.head(
            result["server"]["url"], headers={**wrong, "If-None-Match": "*"}
        )
        assert denied.status_code == (404 if "Authorization" in wrong else 401)
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
async def test_cancellation_drains_real_sql_checkout_before_releasing_operation(
    delivery,
):
    rt = delivery
    book = await publish_book(rt)
    entered, release = asyncio.Event(), asyncio.Event()
    held = False

    async def hold_driver(_driver):
        entered.set()
        await release.wait()

    def hold_first_account_sql(
        connection, _cursor, statement, _params, _context, _many
    ):
        nonlocal held
        if not held and "SELECT users.token_version" in statement:
            held = True
            connection.connection.run_async(hold_driver)

    event.listen(rt.engine.sync_engine, "before_cursor_execute", hold_first_account_sql)
    operation = asyncio.create_task(
        rt.owner.resolve(
            DeliveryActor(str(rt.users[0].id), 7, int(time.time()) + 600),
            DeliveryResolveRequest(
                selection=BookCoverSelection(
                    item_id=book.item_id, variant="cover-thumb"
                )
            ),
        )
    )
    try:
        await asyncio.wait_for(entered.wait(), 5)
        assert rt.engine.pool.checkedout() == 1
        for _ in range(2):
            operation.cancel()
            await asyncio.sleep(0)
        assert not operation.done()
        assert len(rt.owner._operations) == 1
        assert rt.engine.pool.checkedout() == 1
        assert not rt.files._readers and not rt.provider.calls
        assert not rt.provider.signings
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(operation, 5)
    finally:
        release.set()
        await asyncio.gather(operation, return_exceptions=True)
        event.remove(
            rt.engine.sync_engine, "before_cursor_execute", hold_first_account_sql
        )
    assert not rt.owner._operations and not rt.files._readers
    assert rt.engine.pool.checkedout() == 0
    assert not rt.provider.calls
    # Cancellation drains the whole admitted operation, including issuance after
    # SQL releases. It may sign that one source, never open its provider body.
    assert len(rt.provider.signings) == 1
    operation, params, ttl, method = rt.provider.signings[0]
    receipt = book.objects["cover-thumb"].receipt
    assert (operation, params, method) == (
        "get_object",
        {
            "Bucket": receipt.bucket,
            "Key": receipt.key,
            "VersionId": receipt.version_id,
            "IfMatch": receipt.etag,
        },
        "GET",
    )
    assert 0 < ttl <= 300


@pytest.mark.asyncio
async def test_cancelled_signing_and_shutdown_keep_lease_and_worker_until_actual_release(
    delivery, monkeypatch
):
    rt = delivery
    book = await publish_book(rt)
    result = resolved(await resolve(rt, book))
    assert_signed_ticket(rt, result, book.objects["cover-thumb"].receipt)
    assert not rt.provider.calls
    rt.provider.signings.clear()  # The barrier below owns one fresh issuance.
    entered, release = Event(), Event()
    original = rt.provider.generate_presigned_url

    def blocked(*args, **kwargs):
        assert rt.engine.pool.checkedout() == 0
        entered.set()
        assert release.wait(10), "signing barrier was never released"
        return original(*args, **kwargs)

    monkeypatch.setattr(rt.provider, "generate_presigned_url", blocked)
    request = DeliveryResolveRequest(
        selection=BookCoverSelection(item_id=book.item_id, variant="cover-thumb")
    )
    actor = DeliveryActor(str(rt.users[0].id), 7, int(time.time()) + 600)
    operation = asyncio.create_task(rt.owner.resolve(actor, request))
    shutdown = None
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        assert rt.engine.pool.checkedout() == 0
        async with rt.sessions() as db:
            assert await db.scalar(text("SELECT 1")) == 1
        for _ in range(2):
            operation.cancel()
            await asyncio.sleep(0)
        assert not operation.done()
        assert len(rt.owner._operations) == 1
        assert rt.files._readers == {book.objects["cover-thumb"].object_id: 1}
        assert rt.files.work._admitted == 1
        shutdown = asyncio.create_task(rt.owner.aclose())
        await asyncio.sleep(0)
        assert not shutdown.done()
        with pytest.raises(ApplicationError) as busy:
            await rt.owner.resolve(actor, request)
        assert busy.value.status_code == 503 and busy.value.retryable
        assert not rt.provider.calls
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(operation, 5)
        await asyncio.wait_for(shutdown, 5)
    finally:
        release.set()
        await asyncio.gather(
            operation, *([shutdown] if shutdown else []), return_exceptions=True
        )
    assert not rt.owner._operations and not rt.files._readers
    assert rt.files.work._admitted == 0 and rt.engine.pool.checkedout() == 0
    assert not rt.provider.calls
    assert len(rt.provider.signings) == 1
    assert "Range" not in rt.provider.signings[0][1]
    assert 0 < rt.provider.signings[0][2] <= 300
    assert (
        rt.provider.signings[0][1]["IfMatch"]
        == book.objects["cover-thumb"].receipt.etag
    )


@pytest.mark.asyncio
async def test_admission_is_finite_at_32_and_shutdown_drains_already_owned_operations(
    delivery,
):
    rt = delivery
    book = await publish_book(rt)
    entered, release = asyncio.Event(), asyncio.Event()
    count = 0

    @asynccontextmanager
    async def opening_sessions():
        # Hold checkout ownership before SQL, not a fabricated admission result.
        nonlocal count
        async with rt.sessions() as db:
            count += 1
            if count == 32:
                entered.set()
            await release.wait()
            yield db

    owner = ContentDelivery(rt.files, opening_sessions, rt.config)
    rt.owners.append(owner)
    actor = DeliveryActor(str(rt.users[0].id), 7, int(time.time()) + 600)
    # This test owns concurrent admission/SQL drain. Source signing has separate
    # pool-boundary tests; its global pool-zero spy cannot distinguish another
    # operation's legitimate checkout from the signer's own transaction.
    request = DeliveryResolveRequest(
        selection=BookCoverSelection(item_id=book.item_id, variant="cover-thumb"),
        preference="server",
    )
    operations = [asyncio.create_task(owner.resolve(actor, request)) for _ in range(32)]
    shutdown = None
    try:
        await asyncio.wait_for(entered.wait(), 5)
        assert len(owner._operations) == 32
        operations[0].cancel()
        await asyncio.sleep(0)
        assert not operations[0].done() and len(owner._operations) == 32
        with pytest.raises(ApplicationError) as busy:
            await owner.resolve(actor, request)
        assert busy.value.status_code == 503 and busy.value.retryable
        shutdown = asyncio.create_task(owner.aclose())
        await asyncio.sleep(0)
        assert not shutdown.done()
        with pytest.raises(ApplicationError) as closed:
            await owner.resolve(actor, request)
        assert closed.value.status_code == 503
        release.set()
        outcomes = await asyncio.wait_for(
            asyncio.gather(*operations, return_exceptions=True), 10
        )
        assert isinstance(outcomes[0], asyncio.CancelledError)
        for outcome in outcomes[1:]:
            assert not isinstance(outcome, BaseException), repr(outcome)
            assert outcome.selection.item_id == book.item_id
        await asyncio.wait_for(shutdown, 5)
    finally:
        release.set()
        await asyncio.gather(
            *operations, *([shutdown] if shutdown else []), return_exceptions=True
        )
    assert not owner._operations and not rt.files._readers
    assert rt.engine.pool.checkedout() == 0
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
async def test_one_native_pdf_preparation_publishes_the_same_cover_and_document_routes(
    delivery,
):
    """One native preparation journey; other cases reuse cheap typed SQL fixtures."""
    import pypdfium2 as pdfium

    from app.services.content.reading.pdf_import import (
        activate_managed_pdf_index,
        build_pdf_import_candidate,
        publish_pdf_candidate,
    )

    rt = delivery
    source = rt.root / "native-private-input.pdf"
    doc = pdfium.PdfDocument.new()
    try:
        page = doc.new_page(120, 160)
        page.close()
        doc.save(source)
    finally:
        doc.close()
    output = rt.root / "native-prepared"
    reference = "native-delivery-book"
    summary = await rt.files.work.run(
        build_pdf_import_candidate,
        source,
        output,
        item_id=reference,
        filename="native-private-input.pdf",
        title="Native book",
    )
    async with rt.sessions() as db:
        item = SourceItem(
            source_db_id=rt.source_id,
            item_id=reference,
            title="Native book",
            item_type="book",
            status="processing",
            checksum=summary.revision,
            detail_json={
                "source_format": "pdf",
                "storage_mode": "managed",
                "local_book_id": reference,
            },
        )
        db.add(item)
        await db.commit()
    async with publish_pdf_candidate(
        rt.files,
        rt.sessions,
        operation_key="native-delivery",
        source=source,
        output_dir=output,
        summary=summary,
    ) as candidate:
        async with rt.sessions() as db:
            await activate_managed_pdf_index(
                db,
                item_id=item.id,
                candidate=candidate,
                expected_index_fingerprint=None,
            )
            publication = await prepare_content_publication(
                db,
                item_id=item.id,
                operation_key="native-delivery",
                spec=candidate.spec,
            )
            await activate_content_publication(
                db,
                item_id=item.id,
                publication_id=publication,
                user_id=str(rt.users[0].id),
            )
            await db.commit()
    book = SimpleNamespace(item_id=item.id)
    for variant in ("cover-thumb", "cover-large", "document"):
        rt.provider.calls.clear()
        rt.provider.signings.clear()
        result = resolved(await resolve(rt, book, variant))
        assert result["selection"]["revision"] == summary.revision
        async with rt.sessions() as db:
            resource = await db.get(ContentPublicationResource, (publication, variant))
        async with rt.files.lease(resource.object_id) as receipt:
            assert_signed_ticket(rt, result, receipt)
        assert not rt.provider.calls
        rt.provider.signings.clear()
        response = await rt.client.get(
            result["server"]["url"], headers=user_headers(rt.users[0])
        )
        assert response.status_code == 200
        if variant == "document":
            assert result["read"]["authorization"] == "capability"
            assert response.content == source.read_bytes()
            rt.provider.calls.clear()
            plan = rt.owner.security.verify(
                result["read"]["capability"]
            ).authority.model_dump()
            assert plan["representation"] == "whole-pdf-v1"
            assert plan["cache_mode"] == "bypass"
            assert plan["object_sha256"] == sha256(response.content).hexdigest()
            assert not rt.provider.calls
        else:
            assert result["read"]["authorization"] == "capability"
            with Image.open(BytesIO(response.content)) as image:
                assert image.format == "WEBP"
                image.load()
            rt.provider.calls.clear()
            plan = rt.owner.security.verify(
                result["read"]["capability"]
            ).authority.model_dump()
            assert plan["object_sha256"] == sha256(response.content).hexdigest()
            assert not rt.provider.calls
