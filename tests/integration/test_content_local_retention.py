"""Delivery retention contracts. Auth, leases and bytes use the real route fixture."""

import pytest

from tests.integration.test_content_delivery import (
    delivery as delivery,
    publish_book,
    user_headers,
)
from tests.helpers.library_runtime import library_database as library_database

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]


@pytest.mark.parametrize("delivery", ["local", "b2"], indirect=True)
async def test_cover_direct_and_304_bind_the_exact_publication(delivery):
    rt = delivery
    book = await publish_book(rt)
    route = f"/api/content/delivery/cover/{book.item_id}/cover-thumb"
    auth = user_headers(rt.users[0])
    response = await rt.client.get(route, params={"v": book.revision}, headers=auth)
    assert response.status_code == 200
    assert response.content == book.payloads["cover-thumb"]
    conditional = await rt.client.get(
        route,
        params={"v": book.revision},
        headers={**auth, "If-None-Match": response.headers["etag"]},
    )
    assert conditional.status_code == 304 and not conditional.content
    for field in (
        "etag",
        "cache-control",
        "x-noquitlingo-local-retention",
        "x-noquitlingo-content-key",
        "x-noquitlingo-content-revision",
    ):
        assert conditional.headers[field] == response.headers[field]
    assert response.headers["cache-control"] == "private, max-age=0"
    assert (
        response.headers["x-noquitlingo-content-key"]
        == f"book-cover/{book.item_id}/cover-thumb"
    )
    assert response.headers["x-noquitlingo-content-revision"] == book.revision
    stale = await rt.client.get(route, params={"v": "obsolete"}, headers=auth)
    assert stale.status_code == 409
    assert "x-noquitlingo-local-retention" not in stale.headers
    anonymous = await rt.client.get(route, params={"v": book.revision})
    assert anonymous.status_code == 401
    assert "x-noquitlingo-local-retention" not in anonymous.headers


@pytest.mark.parametrize("delivery", ["b2"], indirect=True)
async def test_negotiation_envelope_is_ephemeral_while_signed_bytes_are_retainable(
    delivery,
):
    rt = delivery
    book = await publish_book(rt)
    response = await rt.client.get(
        f"/api/content/delivery/cover/{book.item_id}/cover-thumb",
        params={"v": book.revision},
        headers={**user_headers(rt.users[0]), "X-NoQuitLingo-Accept-Delivery": "v3"},
    )
    assert response.status_code == 200
    assert response.headers["content-type"].startswith(
        "application/vnd.noquitlingo.delivery+json"
    )
    assert response.headers["cache-control"] == "private, no-store"
    assert "x-noquitlingo-local-retention" not in response.headers
    resolution = response.json()
    import base64
    import json

    payload = resolution["read"]["capability"].split(".")[1]
    claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    assert claims["version"] == 3
    assert (
        claims["authority"]["headers"]["X-NoQuitLingo-Content-Revision"]
        == book.revision
    )
    assert claims["authority"]["headers"]["Cache-Control"] == "private, max-age=0"
