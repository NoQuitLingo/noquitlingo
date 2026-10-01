# ruff: noqa: F811 -- shared SQLite/PostgreSQL fixture
"""Uncached PDF negotiation, exact byte fallback and fresh authorization."""

from urllib.parse import urlencode

import pytest

from app.services.content.core.content_delivery import ContentDelivery
from app.services.content.core.content_publications import withdraw_content_entry
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_content_delivery import (  # noqa: F401
    delivery,
    publish_book,
    resolved,
    authority,
    user_headers,
)

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
@pytest.mark.parametrize("delivery", ["local", "s3", "b2"], indirect=True)
async def test_pdf_negotiation_preserves_head_conditions_and_exact_server_rollback(
    delivery,
):
    rt = delivery
    book = await publish_book(rt)
    url = f"/api/content/delivery/pdf/{book.item_id}?{urlencode({'revision': book.revision})}"
    headers = {**user_headers(rt.users[0]), "X-Lumora-Accept-Delivery": "v1"}
    head = await rt.client.head(url, headers=headers)
    assert head.status_code == 200 and not head.content
    assert not rt.provider.calls and not rt.provider.signings
    assert head.headers["accept-ranges"] == "bytes"
    assert head.headers["cache-control"] == "private, no-store"
    assert "X-Lumora-Accept-Delivery" in head.headers["vary"]
    unchanged = await rt.client.get(
        url, headers={**headers, "If-None-Match": head.headers["etag"]}
    )
    assert (
        unchanged.status_code == 304
        and not rt.provider.calls
        and not rt.provider.signings
    )
    response = await rt.client.get(url, headers={**headers, "Range": "bytes=2-14"})
    payload = book.payloads["document"]
    if rt.backend != "b2":
        assert response.status_code == 206 and response.content == payload[2:15]
        return
    assert response.headers["content-type"].startswith(
        "application/vnd.lumora.delivery+json"
    )
    grant = resolved(response)
    plan = resolved(await authority(rt, grant, range_header="bytes=2-14"))
    assert plan["representation"] == "whole-pdf-v1" and plan["cache_mode"] == "bypass"
    assert plan["source"]["headers"]["Range"] == "bytes=2-14"
    assert not rt.provider.calls
    fallback = await rt.client.get(
        grant["server"]["url"], headers={**headers, "Range": "bytes=2-14"}
    )
    assert fallback.status_code == 206 and fallback.content == payload[2:15]
    # Backend-only disabling preserves exact independently admitted server URLs.
    disabled = ContentDelivery(
        rt.files,
        rt.sessions,
        rt.config.model_copy(update={"CONTENT_DELIVERY_BACKEND": "server"}),
    )
    rt.owners.append(disabled)
    rt.app.state.content_runtime.delivery = disabled
    after = await rt.client.get(
        grant["server"]["url"], headers={**headers, "Range": "bytes=-7"}
    )
    assert after.status_code == 206 and after.content == payload[-7:]
    retired = await authority(rt, grant)
    assert retired.status_code == 410


@pytest.mark.asyncio
async def test_pdf_negotiation_controls_and_withdrawal_are_terminal(delivery):
    rt = delivery
    book = await publish_book(rt)
    url = f"/api/content/delivery/pdf/{book.item_id}?{urlencode({'revision': book.revision})}"
    headers = {**user_headers(rt.users[0]), "X-Lumora-Accept-Delivery": "v1"}
    grant = resolved(await rt.client.get(url, headers=headers))
    duplicate = await rt.client.get(url + "&revision=" + book.revision, headers=headers)
    assert duplicate.status_code == 422
    double_header = await rt.client.get(
        url, headers=[*headers.items(), ("X-Lumora-Accept-Delivery", "v1")]
    )
    assert double_header.status_code == 422
    invalid_range = await rt.client.get(
        url, headers={**headers, "Range": "bytes=99999-"}
    )
    assert invalid_range.status_code == 416
    assert not rt.provider.calls and not rt.provider.signings
    async with rt.sessions() as db:
        await withdraw_content_entry(
            db, item_id=book.item_id, user_id=str(rt.users[0].id)
        )
        await db.commit()
    for method in ("GET", "HEAD"):
        for target in (url, grant["server"]["url"]):
            denied = await rt.client.request(
                method, target, headers={**headers, "If-None-Match": "*"}
            )
            assert denied.status_code == 404
            assert denied.headers["cache-control"] == "private, no-store"
        assert (
            await authority(rt, grant, method=method, if_none_match="*")
        ).status_code == 404
    assert not rt.provider.calls and not rt.provider.signings
