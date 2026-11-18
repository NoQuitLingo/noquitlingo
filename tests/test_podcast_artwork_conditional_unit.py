from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import FastAPI

from app.api.routers.content_interfaces import podcast_feed_routes as routes
from app.core.db import get_db


@pytest.mark.asyncio
async def test_artwork_etag_identifies_bytes_and_supports_weak_get_comparison(
    monkeypatch,
):
    asset = AsyncMock(return_value=(b"first-cover", "image/webp"))
    monkeypatch.setattr(routes, "get_podcast_artwork_asset", asset)
    first = await routes.get_feed_artwork(1, db=object())
    assert first.status_code == 200
    etag = first.headers["etag"]
    assert len(etag) == 66
    for condition in (etag, f"W/{etag}", f'"different", W/{etag}', "*"):
        unchanged = await routes.get_feed_artwork(
            1, db=object(), if_none_match=condition
        )
        assert unchanged.status_code == 304
        assert unchanged.body == b""
        assert unchanged.headers["etag"] == etag
        assert unchanged.headers["cache-control"] == first.headers["cache-control"]

    asset.return_value = (b"updated-cover", "image/webp")
    changed = await routes.get_feed_artwork(1, db=object(), if_none_match=etag)
    assert changed.status_code == 200
    assert changed.body == b"updated-cover"
    assert changed.headers["etag"] != etag


@pytest.mark.asyncio
async def test_episode_variant_bytes_and_discovery_use_the_same_validator_contract(
    monkeypatch,
):
    monkeypatch.setattr(
        routes,
        "get_podcast_artwork_asset",
        AsyncMock(return_value=(b"cover", "image/webp")),
    )
    episode = await routes.get_episode_artwork(2, db=object())
    unchanged = await routes.get_episode_artwork(
        2, db=object(), if_none_match=episode.headers["etag"]
    )
    assert unchanged.status_code == 304
    monkeypatch.setattr(
        routes,
        "verify_discovery_artwork_thumb_token",
        lambda _token: "https://public.test/cover",
    )
    monkeypatch.setattr(
        routes,
        "get_or_create_podcast_artwork_variant",
        AsyncMock(return_value=(b"cover", "image/webp")),
    )
    discovery = await routes.get_discovery_artwork(
        "valid", if_none_match=episode.headers["etag"]
    )
    assert discovery.status_code == 304


@pytest.mark.asyncio
async def test_missing_and_temporary_feed_fallback_never_become_cached_304(monkeypatch):
    monkeypatch.setattr(
        routes, "get_podcast_artwork_asset", AsyncMock(return_value=None)
    )
    missing = await routes.get_feed_artwork(1, db=object(), if_none_match="*")
    assert missing.status_code == 404
    assert missing.headers["cache-control"] == "no-store"
    assert "etag" not in missing.headers
    monkeypatch.setattr(
        routes, "get_episode_artwork_fallback_feed_id", AsyncMock(return_value=1)
    )
    monkeypatch.setattr(
        routes,
        "get_cached_podcast_artwork_asset",
        AsyncMock(return_value=(b"feed-fallback", "image/webp")),
    )
    fallback = await routes.get_episode_artwork(2, db=object(), if_none_match="*")
    assert fallback.status_code == 200
    assert fallback.body == b"feed-fallback"
    assert fallback.headers["cache-control"] == "no-store"
    assert "etag" not in fallback.headers


@pytest.mark.asyncio
async def test_http_if_none_match_header_is_bound_and_bounded_before_loading(
    monkeypatch,
):
    asset = AsyncMock(return_value=(b"cover", "image/webp"))
    monkeypatch.setattr(routes, "get_podcast_artwork_asset", asset)
    app = FastAPI()
    app.include_router(routes.router, prefix="/api/podcast")
    app.dependency_overrides[get_db] = lambda: object()
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        first = await client.get("/api/podcast/feed/1/artwork")
        second = await client.get(
            "/api/podcast/feed/1/artwork",
            headers={"If-None-Match": first.headers["etag"]},
        )
        assert second.status_code == 304
        assert second.content == b""
        oversized = await client.get(
            "/api/podcast/feed/1/artwork", headers={"If-None-Match": "x" * 8193}
        )
        assert oversized.status_code == 422
        assert asset.await_count == 2


@pytest.mark.asyncio
async def test_cold_artwork_admission_failure_is_retryable_not_not_found(monkeypatch):
    monkeypatch.setattr(
        routes,
        "get_podcast_artwork_asset",
        AsyncMock(side_effect=routes.PodcastArtworkBusyError()),
    )
    response = await routes.get_feed_artwork(1, db=object())
    assert response.status_code == 503
    assert response.headers["retry-after"] == "5"
    assert response.headers["cache-control"] == "no-store"
