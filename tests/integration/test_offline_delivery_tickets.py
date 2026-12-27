# ruff: noqa: F811 -- imported SQLite/opt-in PostgreSQL fixtures
"""Offline grants over real account/publication SQL; provider SDK is synthetic."""

import asyncio
import base64
import gzip
from hashlib import sha256
import json
from threading import Event
import time

import pytest
from sqlalchemy import event
from starlette.middleware.gzip import GZipMiddleware

from app.models.auth.user_orm import User
from app.services.content.core.content_delivery_security import DeliverySecurityError
from app.services.content.core.content_delivery_tickets import DeliveryTicketTooLarge
from app.services.content.core.content_publications import withdraw_content_entry
from app.services.content.reading.epub_delivery_context import read_core_context
from tests.integration.test_content_delivery import (
    PREFIX,
    assert_private,
    delivery,  # noqa: F401
    library_database,  # noqa: F401
    publish_book,
    resolve,
    resolved,
    user_headers,
)
from tests.integration.test_chapter_delivery import (
    CORE,
    chapter_book,  # noqa: F401
    extent,
    negotiate,
)

from tests.integration.test_original_image_delivery import image_url, publish_image

pytestmark = pytest.mark.integration


def raw_base64(value):
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def assert_uncompressed_control(response, owner):
    assert response.status_code == 200
    assert_private(response)
    assert response.headers["Content-Encoding"] == "identity"
    assert 1000 < len(response.content) <= 64 * 1024
    assert int(response.headers["Content-Length"]) == len(response.content)
    assert owner.security.verify(response.json()["read"]["capability"])


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["cover", "pdf", "image", "resolve"])
async def test_ticket_controls_preserve_exact_length_through_gzip(delivery, kind):
    rt = delivery
    # Exercise the actual middleware threshold and an auto-decoding HTTP client,
    # not merely JSONResponse headers or an uncompressed fixture transport.
    rt.app.add_middleware(GZipMiddleware, minimum_size=1000)
    headers = {
        **user_headers(rt.users[0]),
        "Accept-Encoding": "gzip",
        "X-NoQuitLingo-Accept-Delivery": "v3",
    }
    if kind == "image":
        image = await publish_image(rt)
        response = await rt.client.get(image_url(image), headers=headers)
    else:
        book = await publish_book(rt)
        if kind == "resolve":
            response = await resolve(rt, book, headers=headers)
        else:
            path = (
                f"{PREFIX}/cover/{book.item_id}/cover-thumb"
                if kind == "cover"
                else f"{PREFIX}/pdf/{book.item_id}?revision={book.revision}"
            )
            response = await rt.client.get(path, headers=headers)
    assert_uncompressed_control(response, rt.owner)


@pytest.mark.asyncio
async def test_chapter_control_preserves_exact_length_through_gzip(chapter_book):
    book, rt = chapter_book, chapter_book.rt
    rt.app.add_middleware(GZipMiddleware, minimum_size=1000)
    response = await rt.client.get(
        CORE,
        params={"source_id": book.source_ids[0]},
        headers={
            **book.headers[0],
            "Accept-Encoding": "gzip",
            "X-NoQuitLingo-Accept-Delivery": "v3",
        },
    )
    assert (
        response.headers["Content-Type"]
        == "application/vnd.noquitlingo.chapter-delivery+json"
    )
    assert_uncompressed_control(response, rt.owner)


@pytest.mark.asyncio
@pytest.mark.parametrize("delivery", ["b2", "cos"], indirect=True)
async def test_offline_grants_use_only_public_verification_key_and_bind_full_source(
    delivery,
):
    rt = delivery
    book = await publish_book(rt)
    for variant in ("cover-thumb", "document"):
        rt.provider.signings.clear()
        response = await resolve(rt, book, variant)
        result = resolved(response)
        claims = rt.owner.security.verify(result["read"]["capability"])
        assert claims.version == 3 and claims.context is None
        assert claims.expires_at == result["read"]["expires_at"]
        assert 0 < claims.expires_at - int(time.time()) <= 300
        assert claims.authority.source.expires_at == claims.expires_at
        assert claims.authority.source.headers == {
            "If-Match": book.objects[variant].receipt.etag
        }
        assert (
            claims.authority.object_sha256 == sha256(book.payloads[variant]).hexdigest()
        )
        assert claims.authority.body_length == len(book.payloads[variant])
        assert claims.authority.headers["Content-Length"] == str(
            len(book.payloads[variant])
        )
        assert len(rt.provider.signings) == 1
        _, params, ttl, _ = rt.provider.signings[0]
        assert 60 < ttl <= 300 and "Range" not in params
        assert not rt.provider.calls and rt.engine.pool.checkedout() == 0
        assert len(raw_base64(rt.owner.security.signing_public_key["key"])) == 32
        assert result["read"]["capability"].count(".") == 2


@pytest.mark.asyncio
async def test_only_v2_opt_in_gets_ticket_and_v1_is_rejected(delivery):
    rt = delivery
    book = await publish_book(rt)
    for variant, path in (
        ("cover-thumb", f"{PREFIX}/cover/{book.item_id}/cover-thumb"),
        ("document", f"{PREFIX}/pdf/{book.item_id}?revision={book.revision}"),
    ):
        rt.provider.signings.clear()
        response = await rt.client.get(
            path,
            headers={
                **user_headers(rt.users[0]),
                "X-NoQuitLingo-Accept-Delivery": "v1",
            },
        )
        assert response.status_code == 422
        assert_private(response)
        assert not rt.provider.signings and not rt.provider.calls
        negotiated = await rt.client.get(
            path,
            headers={
                **user_headers(rt.users[0]),
                "X-NoQuitLingo-Accept-Delivery": "v3",
            },
        )
        assert negotiated.status_code == 200
        assert (
            negotiated.headers["content-type"]
            == "application/vnd.noquitlingo.delivery+json"
        )
        assert rt.owner.security.verify(negotiated.json()["read"]["capability"])


@pytest.mark.asyncio
@pytest.mark.parametrize("change,status", [("withdraw", 404), ("epoch", 401)])
async def test_issued_ticket_has_bounded_revocation_lag_but_no_new_grant_or_fallback(
    delivery, change, status
):
    rt = delivery
    book = await publish_book(rt)
    result = resolved(await resolve(rt, book))
    token = result["read"]["capability"]
    claims = rt.owner.security.verify(token)
    async with rt.sessions() as db:
        if change == "withdraw":
            await withdraw_content_entry(
                db, item_id=book.item_id, user_id=str(rt.users[0].id)
            )
        else:
            (await db.get(User, rt.users[0].id)).token_version += 1
        await db.commit()
    statements = []

    def observe(*args):
        statements.append(1)

    event.listen(rt.engine.sync_engine, "before_cursor_execute", observe)
    try:
        assert rt.owner.security.verify(token, now=claims.expires_at - 1) == claims
        assert not statements  # Verification alone never consults SQL.
    finally:
        event.remove(rt.engine.sync_engine, "before_cursor_execute", observe)
    before = list(rt.provider.signings)
    assert (await resolve(rt, book)).status_code == status
    fallback = await rt.client.get(
        result["server"]["url"], headers=user_headers(rt.users[0])
    )
    assert fallback.status_code == status
    assert rt.provider.signings == before and not rt.provider.calls
    with pytest.raises(DeliverySecurityError) as caught:
        rt.owner.security.verify(token, now=claims.expires_at)
    assert caught.value.code == "content.delivery.capability_expired"


@pytest.mark.asyncio
@pytest.mark.parametrize("change,status", [("withdraw", 404), ("epoch", 401)])
async def test_issuance_rechecks_after_ticket_signing_before_return(
    delivery, monkeypatch, change, status
):
    rt = delivery
    book = await publish_book(rt)
    entered, release = Event(), Event()
    original = rt.owner.security.mint

    def blocked(*args, **kwargs):
        ticket = original(*args, **kwargs)
        assert rt.engine.pool.checkedout() == 0
        entered.set()
        assert release.wait(10)
        return ticket

    monkeypatch.setattr(rt.owner.security, "mint", blocked)
    operation = asyncio.create_task(resolve(rt, book))
    try:
        assert await asyncio.to_thread(entered.wait, 10)
        async with rt.sessions() as db:
            if change == "withdraw":
                await withdraw_content_entry(
                    db, item_id=book.item_id, user_id=str(rt.users[0].id)
                )
            else:
                (await db.get(User, rt.users[0].id)).token_version += 1
            await db.commit()
        release.set()
        response = await asyncio.wait_for(operation, 10)
        assert response.status_code == status
        assert "capability" not in response.json()
        assert_private(response)
    finally:
        release.set()
        await asyncio.gather(operation, return_exceptions=True)


@pytest.mark.asyncio
async def test_chapter_ticket_contains_exact_cached_context_without_reading_chapter(
    chapter_book,
):
    book, rt = chapter_book, chapter_book.rt
    result = await negotiate(book)
    token = result["read"]["capability"]
    claims = rt.owner.security.verify(token)
    context = claims.context
    assert context is not None
    body = gzip.decompress(raw_base64(context.data))
    assert len(body) == context.decoded_length <= 256 * 1024
    assert sha256(body).hexdigest() == context.sha256
    async with read_core_context(
        rt.files, book.reads[0], deployment_id=rt.owner.security.deployment_id
    ) as prepared:
        assert prepared.body == body
    assert book.opens == [
        extent(book.reads[0].directory),
        extent(book.reads[0].package),
    ]
    assert extent(book.reads[0].chapter) not in book.opens
    assert len(rt.provider.signings) == 1
    assert len(token) <= 32 * 1024
    value = json.loads(body)
    assert "toc" in value and "image_aliases" in value
    assert all("full_text" not in article for article in value["articles"])
    again = await negotiate(book)
    assert rt.owner.security.verify(again["read"]["capability"]).context == context
    assert len(book.opens) == 2  # Context reuse is not a permission cache.


@pytest.mark.asyncio
async def test_oversized_optional_ticket_preserves_ordinary_core(
    chapter_book, monkeypatch
):
    book, rt = chapter_book, chapter_book.rt

    def too_large(*args, **kwargs):
        raise DeliveryTicketTooLarge()

    monkeypatch.setattr(rt.owner.security, "mint", too_large)
    response = await rt.client.get(
        CORE,
        params={"source_id": book.source_ids[0]},
        headers={**book.headers[0], "X-NoQuitLingo-Accept-Delivery": "v3"},
    )
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/json")
    assert response.json() == book.expected[0, True]
    assert_private(response)


@pytest.mark.asyncio
async def test_v1_chapter_negotiation_is_rejected_without_provider_work(chapter_book):
    book, rt = chapter_book, chapter_book.rt
    response = await rt.client.get(
        CORE,
        params={"source_id": book.source_ids[0]},
        headers={**book.headers[0], "X-NoQuitLingo-Accept-Delivery": "v1"},
    )
    assert response.status_code == 422
    assert not book.opens and not rt.provider.calls and not rt.provider.signings
