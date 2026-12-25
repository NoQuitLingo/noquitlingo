# ruff: noqa: F811 -- shared SQLite/opt-in PostgreSQL fixture
"""One stable cover GET negotiates only after fresh account/content admission."""

import asyncio
from dataclasses import replace
from datetime import timedelta
from threading import Event
from urllib.parse import urlencode

import jwt
import pytest
from sqlalchemy import delete, text

from app.api.security import auth_deps
from app.core.datetime_utils import utc_now
from app.models.auth.user_orm import User
from app.models.content.content_orm import ContentSource, SourceItem
from app.models.content.content_publication_orm import ContentPublicationResource
from app.models.core.managed_storage_orm import ManagedObject
from app.services.content.core import content_delivery
from app.services.content.core.content_delivery import ContentDelivery
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.content_publications import (
    activate_content_publication,
    prepare_content_publication,
    withdraw_content_entry,
)
from app.services.core import auth
from tests.integration.test_content_delivery import (
    BACKEND_SECRET,
    PREFIX,
    assert_public_projection,
    assert_signed_ticket,
    delivery,  # noqa: F401
    publish_book,
    user_headers,
)
from tests.helpers.library_runtime import library_database  # noqa: F401

pytestmark = pytest.mark.integration

ACCEPT = "X-NoQuitLingo-Accept-Delivery"
MEDIA_TYPE = "application/vnd.noquitlingo.delivery+json"


def cover_url(book, variant="cover-thumb", **query):
    suffix = "?" + urlencode(query) if query else ""
    return f"{PREFIX}/cover/{book.item_id}/{variant}{suffix}"


def private_cover(response):
    is_content = response.headers.get("x-noquitlingo-local-retention") == "v1"
    assert response.headers["cache-control"] == (
        "private, max-age=0" if is_content else "private, no-store"
    )
    if is_content:
        assert response.headers["x-noquitlingo-content-key"].startswith("book-cover/")
        assert response.headers["x-noquitlingo-content-revision"]
        assert response.headers["etag"]
    assert ACCEPT.lower() in {
        value.strip().lower() for value in response.headers["vary"].split(",")
    }
    assert "location" not in response.headers


def forbid(*args, **kwargs):
    pytest.fail("cover GET must not resolve again, mint/sign, or scan legacy content")


def server_only(rt):
    owner = ContentDelivery(
        rt.files,
        rt.sessions,
        rt.config.model_copy(update={"CONTENT_DELIVERY_BACKEND": "server"}),
    )
    rt.owners.append(owner)
    rt.owner = owner
    rt.app.state.content_runtime.delivery = owner


@pytest.mark.asyncio
@pytest.mark.parametrize("delivery", ["local", "s3", "b2"], indirect=True)
async def test_server_cover_is_one_admission_and_one_stream_without_a_resolver(
    delivery, monkeypatch
):
    rt = delivery
    book = await publish_book(rt)
    if rt.backend == "b2":
        server_only(rt)
    monkeypatch.setattr(rt.owner, "resolve", forbid)
    monkeypatch.setattr(rt.owner, "server_response", forbid)
    monkeypatch.setattr(rt.owner.security, "mint", forbid)
    monkeypatch.setattr(rt.provider, "generate_presigned_url", forbid)
    monkeypatch.setattr(rt.files, "materialize", forbid)
    original_admit = content_delivery.resolve_content_resource
    admissions = 0

    async def counted(*args, **kwargs):
        nonlocal admissions
        admissions += 1
        return await original_admit(*args, **kwargs)

    monkeypatch.setattr(content_delivery, "resolve_content_resource", counted)
    for variant in ("cover-thumb", "cover-large"):
        for negotiate in (False, True):
            admissions = 0
            rt.provider.calls.clear()
            response = await rt.client.get(
                cover_url(book, variant, v=book.revision),
                headers={
                    **user_headers(rt.users[0]),
                    **({ACCEPT: "v3"} if negotiate else {}),
                },
            )
            assert response.status_code == 200, response.text
            private_cover(response)
            assert response.content == book.payloads[variant]
            assert response.headers["content-type"] == "image/webp"
            assert admissions == 1
            assert [call[0] for call in rt.provider.calls] == (
                [] if rt.backend == "local" else ["get"]
            )
            assert not rt.files._readers and not rt.owner._operations
            assert rt.engine.pool.checkedout() == 0


@pytest.mark.asyncio
async def test_only_opted_eligible_get_returns_the_existing_exact_resolution(
    delivery, monkeypatch
):
    rt = delivery
    book = await publish_book(rt)
    headers = user_headers(rt.users[0], expires=timedelta(seconds=120))
    verified = auth.verify_token(headers["Authorization"].removeprefix("Bearer "))
    original_mint = rt.owner.security.mint

    def checked_mint(scope, authority, *, context=None):
        assert rt.engine.pool.checkedout() == 0
        assert not rt.provider.calls
        assert scope.token_version == verified.token_version == 7
        assert scope.expires_at <= verified.expires_at
        assert scope.expires_at <= scope.issued_at + 300
        signings = list(rt.provider.signings)
        issued = original_mint(scope, authority, context=context)
        assert rt.provider.signings == signings
        return issued

    monkeypatch.setattr(rt.owner.security, "mint", checked_mint)
    monkeypatch.setattr(rt.owner, "resolve", forbid)
    for variant in ("cover-thumb", "cover-large"):
        plain = await rt.client.get(cover_url(book, variant), headers=headers)
        assert plain.status_code == 200 and plain.content == book.payloads[variant]
        private_cover(plain)
        rt.provider.calls.clear()
        response = await rt.client.get(
            cover_url(book, variant, v=book.revision),
            headers={**headers, ACCEPT: "v3"},
        )
        private_cover(response)
        assert response.headers["content-type"] == MEDIA_TYPE
        result = assert_public_projection(response, rt, book, headers)
        assert result["selection"] == {
            "kind": "book-cover",
            "item_id": book.item_id,
            "variant": variant,
            "revision": book.revision,
        }
        assert plain.headers["etag"] == '"' + result["validator"] + '"'
        assert result["read"]["authorization"] == "capability"
        assert 0 < verified.expires_at - result["read"]["expires_at"] <= 2
        claims = rt.owner.security.verify(result["read"]["capability"])
        assert (claims.token_version, claims.validator) == (7, result["validator"])
        assert not rt.provider.calls
        assert not rt.files._readers
        assert_signed_ticket(rt, result, book.objects[variant].receipt)
        assert len(rt.provider.signings) == 1 and not rt.provider.calls
        fallback = await rt.client.get(result["server"]["url"], headers=headers)
        assert fallback.content == book.payloads[variant]
        assert fallback.headers["etag"] == plain.headers["etag"]
        rt.provider.calls.clear()
        rt.provider.signings.clear()


@pytest.mark.asyncio
async def test_head_conditional_and_invalid_range_never_mint_or_open_a_body(
    delivery, monkeypatch
):
    rt = delivery
    book = await publish_book(rt)
    headers = {**user_headers(rt.users[0]), ACCEPT: "v3"}
    monkeypatch.setattr(rt.owner.security, "mint", forbid)
    initial = await rt.client.head(cover_url(book), headers=headers)
    assert initial.status_code == 200
    etag = initial.headers["etag"]
    size = len(book.payloads["cover-thumb"])
    cases = [
        ("HEAD", {}, 200, str(size)),
        ("HEAD", {"Range": "bytes=2-14"}, 206, "13"),
        ("HEAD", {"If-None-Match": etag}, 304, None),
        ("GET", {"If-None-Match": "W/" + etag, "Range": "invalid"}, 304, None),
        ("GET", {"If-None-Match": "*"}, 304, None),
        ("GET", {"Range": "bytes=0-1,4-5"}, 416, None),
        ("HEAD", {"Range": "bytes=999999-"}, 416, None),
    ]
    for method, extra, status, length in cases:
        response = await rt.client.request(
            method, cover_url(book), headers={**headers, **extra}
        )
        assert response.status_code == status, response.text
        private_cover(response)
        if status != 416:
            assert not response.content
            assert response.headers["etag"] == etag
            assert response.headers.get("content-length") == length
        if status == 304:
            assert "content-range" not in response.headers
            assert "content-type" not in response.headers
        if status == 416:
            assert response.headers["content-range"] == f"bytes */{size}"
    assert not rt.provider.calls and not rt.provider.signings
    assert not rt.files._readers and rt.engine.pool.checkedout() == 0


@pytest.mark.asyncio
async def test_ranges_keep_original_validator_and_if_range_policy(delivery):
    rt = delivery
    book = await publish_book(rt)
    headers = user_headers(rt.users[0])
    head = await rt.client.head(cover_url(book), headers=headers)
    etag = head.headers["etag"]
    cases = [
        ({"Range": "bytes=2-14"}, 206, book.payloads["cover-thumb"][2:15]),
        (
            {"Range": "bytes=-9", "If-Range": etag},
            206,
            book.payloads["cover-thumb"][-9:],
        ),
        (
            {"Range": "bytes=2-14", "If-Range": '"old"'},
            200,
            book.payloads["cover-thumb"],
        ),
        (
            {"Range": "invalid", "If-Range": "W/" + etag},
            200,
            book.payloads["cover-thumb"],
        ),
    ]
    for extra, status, expected in cases:
        rt.provider.calls.clear()
        response = await rt.client.get(cover_url(book), headers={**headers, **extra})
        private_cover(response)
        assert response.status_code == status and response.content == expected
        assert response.headers["etag"] == etag
        assert [call[0] for call in rt.provider.calls] == ["get"]
        rt.provider.calls.clear()
        negotiated = await rt.client.get(
            cover_url(book), headers={**headers, **extra, ACCEPT: "v3"}
        )
        private_cover(negotiated)
        assert negotiated.status_code == 200
        assert negotiated.headers["content-type"] == MEDIA_TYPE
        assert '"' + negotiated.json()["validator"] + '"' == etag
        assert_signed_ticket(rt, negotiated.json(), book.objects["cover-thumb"].receipt)
        assert not rt.provider.calls
        rt.provider.signings.clear()


@pytest.mark.asyncio
async def test_asset_cookie_legacy_and_access_query_compatibility(
    delivery, monkeypatch
):
    rt = delivery
    book = await publish_book(rt)
    legacy = jwt.encode(
        {"sub": str(rt.users[0].id), "token_version": 7, "type": "access"},
        BACKEND_SECRET,
        algorithm="HS256",
    )
    refresh, _ = auth.create_refresh_token(
        {"sub": str(rt.users[0].id), "token_version": 7}
    )
    headers = user_headers(rt.users[0])
    access = headers["Authorization"].removeprefix("Bearer ")
    for alias in ("token", "access_token"):
        query = await rt.client.get(
            cover_url(book, **{alias: access}), headers={ACCEPT: "v3"}
        )
        private_cover(query)
        assert query.headers["content-type"] == MEDIA_TYPE
    monkeypatch.setattr(rt.owner.security, "mint", forbid)
    for identity in (
        {"Authorization": "Bearer " + legacy},
        {"Cookie": "refresh_token=" + refresh},
        {"Authorization": "Bearer invalid", "Cookie": "refresh_token=" + refresh},
    ):
        response = await rt.client.get(
            cover_url(book), headers={**identity, ACCEPT: "v3"}
        )
        private_cover(response)
        assert (
            response.status_code == 200
            and response.content == book.payloads["cover-thumb"]
        )
    wrong_refresh, _ = auth.create_refresh_token(
        {"sub": str(rt.users[0].id), "token_version": 6}
    )
    denied = await rt.client.get(
        cover_url(book),
        headers={"Cookie": "refresh_token=" + wrong_refresh, ACCEPT: "v3"},
    )
    assert denied.status_code == 401
    private_cover(denied)


@pytest.mark.asyncio
@pytest.mark.parametrize("refresh", [False, True])
async def test_epoch_change_after_asset_auth_cannot_mint_using_a_reread_epoch(
    delivery, monkeypatch, refresh
):
    rt = delivery
    book = await publish_book(rt)
    headers = user_headers(rt.users[0])
    if refresh:
        token, _ = auth.create_refresh_token(
            {"sub": str(rt.users[0].id), "token_version": 7}
        )
        headers = {"Cookie": "refresh_token=" + token}
    original = rt.owner.cover_response

    async def changed_after_auth(actor, *args, **kwargs):
        assert actor.token_version == 7
        assert (actor.token_expires_at is None) is refresh
        assert rt.engine.pool.checkedout() == 0
        async with rt.sessions() as db:
            user = await db.get(User, rt.users[0].id)
            user.token_version = 8
            await db.commit()
        return await original(actor, *args, **kwargs)

    monkeypatch.setattr(rt.owner, "cover_response", changed_after_auth)
    monkeypatch.setattr(rt.owner.security, "mint", forbid)
    response = await rt.client.get(
        cover_url(book), headers={**headers, ACCEPT: "v3", "If-None-Match": "*"}
    )
    private_cover(response)
    assert response.status_code == 401
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
async def test_local_profile_cover_is_always_a_server_image(delivery, monkeypatch):
    rt = delivery
    profile = "negotiated-cover-local"
    monkeypatch.setattr(
        auth_deps,
        "settings",
        rt.config.model_copy(
            update={
                "DATABASE_URL": "sqlite+aiosqlite:///synthetic-local.db",
                "NOQUITLINGO_LOCAL_DATABASE_PATH": str(rt.root / "synthetic-local.db"),
                "NOQUITLINGO_LOCAL_PROFILE_ID": profile,
            }
        ),
    )
    book = await publish_book(rt, members=["local:" + profile])
    monkeypatch.setattr(rt.owner.security, "mint", forbid)
    for query, identity in (
        ({}, {"X-NoQuitLingo-Local-Profile-Id": profile}),
        ({"local_profile_id": profile}, {}),
    ):
        response = await rt.client.get(
            cover_url(book, **query), headers={**identity, ACCEPT: "v3"}
        )
        private_cover(response)
        assert (
            response.status_code == 200
            and response.content == book.payloads["cover-thumb"]
        )
    rt.provider.calls.clear()
    denied = await rt.client.get(cover_url(book), headers={ACCEPT: "v3"})
    private_cover(denied)
    assert denied.status_code == 401
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
@pytest.mark.parametrize("disabled", [False, True])
async def test_exact_renewal_rejects_revision_validator_or_replacement_even_when_disabled(
    delivery, disabled
):
    rt = delivery
    book = await publish_book(rt)
    headers = {**user_headers(rt.users[0]), ACCEPT: "v3"}
    result = (await rt.client.get(cover_url(book), headers=headers)).json()
    if disabled:
        server_only(rt)
    query = {"revision": book.revision, "validator": result["validator"]}
    good = await rt.client.get(cover_url(book, **query), headers=headers)
    private_cover(good)
    assert good.status_code == 200
    if disabled:
        assert good.content == book.payloads["cover-thumb"]
    else:
        assert good.json()["selection"] == result["selection"]
        assert good.json()["validator"] == result["validator"]
    rt.provider.calls.clear()
    rt.provider.signings.clear()
    for changes in ({"revision": "sha256:" + "f" * 64}, {"validator": "f" * 64}):
        for method in ("GET", "HEAD"):
            rejected = await rt.client.request(
                method,
                cover_url(book, **{**query, **changes}),
                headers={**headers, "If-None-Match": "*"},
            )
            assert rejected.status_code == 409
            private_cover(rejected)
    async with rt.sessions() as db:
        new_id = await prepare_content_publication(
            db,
            item_id=book.item_id,
            operation_key="replacement",
            spec=book.spec.model_copy(update={"build_fingerprint": "b" * 64}),
        )
        await activate_content_publication(
            db, item_id=book.item_id, publication_id=new_id, user_id=str(rt.users[0].id)
        )
        await db.commit()
    stale = await rt.client.get(
        cover_url(book, **query), headers={**headers, "If-None-Match": "*"}
    )
    private_cover(stale)
    assert stale.status_code == 409
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change,status",
    [
        ("withdrawn", 404),
        ("foreign", 404),
        ("epoch", 401),
        ("inactive", 401),
        ("deleted", 403),
        ("source", 404),
        ("unmanaged", 404),
        ("missing-variant", 404),
        ("stale-index", 404),
    ],
)
async def test_every_warm_get_head_and_conditional_rechecks_live_access(
    delivery, change, status
):
    rt = delivery
    book = await publish_book(rt)
    headers = user_headers(rt.users[0])
    warm = await rt.client.get(cover_url(book), headers=headers)
    assert warm.status_code == 200
    grant = (
        await rt.client.get(cover_url(book), headers={**headers, ACCEPT: "v3"})
    ).json()
    assert_signed_ticket(rt, grant, book.objects["cover-thumb"].receipt)
    rt.provider.calls.clear()
    rt.provider.signings.clear()
    async with rt.sessions() as db:
        user = await db.get(User, rt.users[0].id)
        item = await db.get(SourceItem, book.item_id)
        if change == "withdrawn":
            await withdraw_content_entry(db, item_id=book.item_id, user_id=str(user.id))
        elif change == "foreign":
            headers = user_headers(rt.users[2])
        elif change == "epoch":
            user.token_version += 1
        elif change == "inactive":
            user.is_active = False
        elif change == "deleted":
            user.deleted_at = utc_now()
        elif change == "source":
            (await db.get(ContentSource, rt.source_id)).status = "inactive"
        elif change == "unmanaged":
            item = await get_source_item_content(db, book.item_id)
            item.detail_json = {**item.detail_json, "storage_mode": "legacy"}
        elif change == "stale-index":
            item.checksum = "sha256:" + "f" * 64
        elif change == "missing-variant":
            await db.execute(
                delete(ContentPublicationResource).where(
                    ContentPublicationResource.publication_id == book.publication_id,
                    ContentPublicationResource.resource_key == "cover-thumb",
                )
            )
        await db.commit()
    for method in ("GET", "HEAD"):
        for accept in ({}, {ACCEPT: "v3"}):
            for conditional in ({}, {"If-None-Match": warm.headers["etag"]}):
                denied = await rt.client.request(
                    method,
                    cover_url(book),
                    headers={**headers, **accept, **conditional},
                )
                private_cover(denied)
                assert denied.status_code == status
    for method in ("GET", "HEAD"):
        denied = await rt.client.request(
            method, grant["server"]["url"], headers={**headers, "If-None-Match": "*"}
        )
        assert denied.status_code == status
        assert denied.headers["cache-control"] == "private, no-store"
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
async def test_validation_auth_unknown_items_and_unavailable_owner_all_vary_without_echo(
    delivery, monkeypatch
):
    rt = delivery
    book = await publish_book(rt)
    headers = user_headers(rt.users[0])
    monkeypatch.setattr(rt.owner.security, "mint", forbid)
    for identity in ("0", "-1", "+1", "01", "1.0", "1e0", "true", str(2**31), "9" * 40):
        response = await rt.client.get(
            f"{PREFIX}/cover/{identity}/cover-thumb", headers=headers
        )
        assert response.status_code == 422
        private_cover(response)
    revision_only = await rt.client.head(
        cover_url(book, revision=book.revision), headers=headers
    )
    assert revision_only.status_code == 200 and not revision_only.content
    private_cover(revision_only)
    assert revision_only.headers["x-noquitlingo-content-revision"] == book.revision
    stale = await rt.client.head(
        cover_url(book, revision="sha256:" + "f" * 64), headers=headers
    )
    assert stale.status_code == 409
    private_cover(stale)
    for url, extra in (
        (cover_url(book, "document"), {}),
        (cover_url(book, validator="a" * 64), {}),
        (cover_url(book, revision="/private", validator="a" * 64), {}),
        (cover_url(book, revision=book.revision, validator="bad"), {}),
        (cover_url(book, v="x" * 257), {}),
        (cover_url(book, v="private/path"), {}),
        (cover_url(book) + "?v=a&v=b", {}),
        (cover_url(book), {ACCEPT: "v2-private-unknown-input"}),
        (cover_url(book), {ACCEPT: "v1,v2"}),
        (cover_url(book), {ACCEPT: ""}),
    ):
        response = await rt.client.get(url, headers={**headers, **extra})
        assert response.status_code == 422, (url, extra, response.status_code)
        private_cover(response)
        assert "private" not in response.text and "unknown-input" not in response.text
    repeated = await rt.client.get(
        cover_url(book), headers=[*headers.items(), (ACCEPT, "v3"), (ACCEPT, "unknown")]
    )
    assert repeated.status_code == 422
    private_cover(repeated)
    anonymous = await rt.client.head(cover_url(book), headers={ACCEPT: "v3"})
    assert anonymous.status_code == 401
    private_cover(anonymous)
    unknown = await rt.client.get(
        f"{PREFIX}/cover/{2**31 - 1}/cover-thumb", headers=headers
    )
    assert unknown.status_code == 404
    private_cover(unknown)
    rt.app.state.content_runtime.delivery = None
    unavailable = await rt.client.get(cover_url(book), headers=headers)
    assert unavailable.status_code == 503
    private_cover(unavailable)
    assert not rt.provider.calls and not rt.provider.signings


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "fault,status",
    [("member", 409), ("media", 502), ("receipt", 502), ("missing-body", 404)],
)
async def test_invalid_managed_resources_never_fall_back_and_stream_open_errors_vary(
    delivery, fault, status
):
    rt = delivery
    book = await publish_book(
        rt,
        member_cover=fault == "member",
        cover_type="image/png" if fault == "media" else "image/webp",
    )
    if fault == "receipt":
        async with rt.sessions() as db:
            obj = await db.get(ManagedObject, book.objects["cover-thumb"].object_id)
            obj.receipt_json = replace(
                book.objects["cover-thumb"].receipt, bucket="wrong-bucket"
            ).to_dict()
            await db.commit()
    elif fault == "missing-body":
        receipt = book.objects["cover-thumb"].receipt
        del rt.provider.objects[(receipt.key, receipt.version_id)]
    # Plain GET deliberately exercises lazy transport failure, not just negotiation.
    response = await rt.client.get(cover_url(book), headers=user_headers(rt.users[0]))
    private_cover(response)
    assert response.status_code == status
    if fault != "missing-body":
        assert not rt.provider.calls
    assert not rt.provider.signings and not rt.files._readers


@pytest.mark.asyncio
async def test_lazy_stream_owns_its_lifetime_after_sql_and_cover_operation_release(
    delivery, monkeypatch
):
    rt = delivery
    book = await publish_book(rt)
    entered, release = Event(), Event()
    original = rt.files.storage.open_read

    def blocked(*args, **kwargs):
        assert rt.engine.pool.checkedout() == 0
        assert not rt.owner._operations
        assert rt.files._readers == {book.objects["cover-thumb"].object_id: 1}
        entered.set()
        assert release.wait(10), "stream barrier was not released"
        return original(*args, **kwargs)

    monkeypatch.setattr(rt.files.storage, "open_read", blocked)
    operation = asyncio.create_task(
        rt.client.get(cover_url(book), headers=user_headers(rt.users[0]))
    )
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        assert rt.engine.pool.checkedout() == 0
        async with rt.sessions() as db:
            assert await db.scalar(text("SELECT 1")) == 1
        release.set()
        response = await asyncio.wait_for(operation, 5)
        private_cover(response)
        assert (
            response.status_code == 200
            and response.content == book.payloads["cover-thumb"]
        )
    finally:
        release.set()
        await asyncio.gather(operation, return_exceptions=True)
    assert [call[0] for call in rt.provider.calls] == ["get"]
    assert not rt.files._readers and rt.engine.pool.checkedout() == 0


def test_cover_get_is_public_but_head_is_not_in_openapi():
    from fastapi import FastAPI
    from app.api.routers.content_interfaces.content_delivery import router

    app = FastAPI()
    app.include_router(router)
    operations = app.openapi()["paths"][PREFIX + "/cover/{item_id}/{variant}"]
    assert set(operations) == {"get"}
