import asyncio
import hashlib
from io import BytesIO
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from starlette.datastructures import UploadFile

from app.api.routers.content_interfaces import podcast_feed_routes as router
from app.services.content.podcast import podcast_artwork_cache_service as artwork


async def _collect_streaming_response(response):
    chunks = []
    async for chunk in response.body_iterator:
        chunks.append(chunk.decode("utf-8") if isinstance(chunk, bytes) else chunk)
    return "".join(chunks)


@pytest.mark.asyncio
async def test_proxy_and_image_endpoints(monkeypatch):
    monkeypatch.setattr(router, "verify_signed_url", lambda token: None)
    with pytest.raises(HTTPException) as exc:
        await router.proxy_external_image("bad")
    assert exc.value.status_code == 400

    monkeypatch.setattr(router, "verify_signed_url", lambda token: "https://img")

    async def fake_proxy_image(url, filename):
        return {"url": url, "filename": filename}

    monkeypatch.setattr(router, "proxy_image", fake_proxy_image)
    proxied = await router.proxy_external_image("ok")
    assert proxied["filename"] == "artwork.jpg"

    monkeypatch.setattr(
        router,
        "verify_discovery_artwork_thumb_token",
        lambda token: None,
    )
    invalid_discovery_artwork = await router.get_discovery_artwork("bad")
    assert invalid_discovery_artwork.status_code == 404
    assert invalid_discovery_artwork.headers["cache-control"] == "no-store"

    discovery_artwork_calls = []

    monkeypatch.setattr(
        router,
        "verify_discovery_artwork_thumb_token",
        lambda token: "https://8.8.8.8/discovery.jpg",
    )

    async def fake_discovery_artwork(source_url, *, variant):
        discovery_artwork_calls.append((source_url, variant))
        return b"discovery-thumb", "image/webp"

    monkeypatch.setattr(
        router,
        "get_or_create_podcast_artwork_variant",
        fake_discovery_artwork,
    )
    discovery_artwork = await router.get_discovery_artwork("valid")
    assert discovery_artwork.status_code == 200
    assert discovery_artwork.body == b"discovery-thumb"
    assert discovery_artwork.media_type == "image/webp"
    assert discovery_artwork.headers["cache-control"].startswith(
        "public, max-age=604800"
    )
    assert discovery_artwork_calls == [("https://8.8.8.8/discovery.jpg", "thumb")]

    async def unavailable_discovery_artwork(_source_url, *, variant):
        assert variant == "thumb"
        return None

    monkeypatch.setattr(
        router,
        "get_or_create_podcast_artwork_variant",
        unavailable_discovery_artwork,
    )
    unavailable_artwork = await router.get_discovery_artwork("valid")
    assert unavailable_artwork.status_code == 404
    assert unavailable_artwork.headers["cache-control"] == "no-store"

    async def fake_feed_image_url(db, feed_id):
        return None if feed_id == 0 else "https://feed.img"

    async def fake_episode_image_url(db, episode_id):
        return None if episode_id == 0 else "https://ep.img"

    monkeypatch.setattr(
        router.podcast_service, "get_feed_image_url", fake_feed_image_url
    )
    monkeypatch.setattr(
        router.podcast_service, "get_episode_image_url", fake_episode_image_url
    )

    async def fake_artwork_asset(
        db, *, scope, scope_id, variant, wait_for_refresh=True
    ):
        _ = db
        if scope == "feed" and scope_id == 1 and variant == "thumb":
            return b"feed-thumb", "image/webp"
        if scope == "episode" and scope_id == 2 and variant == "thumb":
            return b"episode-thumb", "image/webp"
        if scope == "episode" and scope_id == 2 and variant == "large":
            return b"episode-large", "image/webp"
        return None

    fallback_lookups = []
    cached_fallback_lookups = []

    async def fake_cached_artwork(db, *, scope, scope_id, variant):
        cached_fallback_lookups.append((scope, scope_id, variant))
        return None

    monkeypatch.setattr(router, "get_cached_podcast_artwork_asset", fake_cached_artwork)

    async def fake_fallback_feed_id(db, episode_id):
        _ = db
        fallback_lookups.append(episode_id)
        return 7 if episode_id == 3 else None

    monkeypatch.setattr(router, "get_podcast_artwork_asset", fake_artwork_asset)
    monkeypatch.setattr(
        router,
        "get_episode_artwork_fallback_feed_id",
        fake_fallback_feed_id,
        raising=False,
    )

    missing_feed_artwork = await router.get_feed_artwork(0, db=object())
    assert missing_feed_artwork.status_code == 404
    assert missing_feed_artwork.headers["cache-control"] == "no-store"
    assert missing_feed_artwork.body == b""

    missing_episode_artwork = await router.get_episode_artwork(0, db=object())
    assert missing_episode_artwork.status_code == 404
    assert missing_episode_artwork.headers["cache-control"] == "no-store"
    assert missing_episode_artwork.body == b""

    fallback_episode_artwork = await router.get_episode_artwork(3, db=object())
    assert fallback_episode_artwork.status_code == 307
    assert fallback_episode_artwork.headers["cache-control"] == "no-store"
    assert fallback_episode_artwork.headers["location"] == (
        "/api/podcast/feed/7/artwork?variant=thumb"
    )

    invalid_variant = await router.get_episode_artwork(
        3,
        variant="unsupported",
        db=object(),
    )
    assert invalid_variant.status_code == 404
    assert fallback_lookups == [0, 3]
    assert cached_fallback_lookups == [("feed", 7, "thumb")]
    for unavailable in (
        missing_feed_artwork,
        missing_episode_artwork,
        fallback_episode_artwork,
        invalid_variant,
    ):
        assert unavailable.headers["cache-control"] == "no-store"
        assert not any(
            header.startswith("x-noquitlingo-") for header in unavailable.headers
        )

    with pytest.raises(HTTPException):
        await router.get_feed_image(0, db=object())
    ok_feed = await router.get_feed_image(1, db=object())
    assert ok_feed["filename"] == "feed_1.jpg"

    with pytest.raises(HTTPException):
        await router.get_episode_image(0, db=object())
    ok_ep = await router.get_episode_image(2, db=object())
    assert ok_ep["filename"] == "episode_2.jpg"

    feed_artwork = await router.get_feed_artwork(1, db=object())
    assert feed_artwork.body == b"feed-thumb"
    assert feed_artwork.media_type == "image/webp"
    assert feed_artwork.headers["cache-control"] == "private, max-age=0"

    episode_artwork = await router.get_episode_artwork(2, db=object())
    assert episode_artwork.body == b"episode-thumb"

    episode_large_artwork = await router.get_episode_artwork(
        2, variant="large", db=object()
    )
    assert episode_large_artwork.body == b"episode-large"

    for artwork_response, content_key in (
        (feed_artwork, "podcast-artwork/feed/1/thumb"),
        (episode_artwork, "podcast-artwork/episode/2/thumb"),
        (episode_large_artwork, "podcast-artwork/episode/2/large"),
    ):
        revision = hashlib.sha256(artwork_response.body).hexdigest()
        assert artwork_response.headers["cache-control"] == "private, max-age=0"
        assert artwork_response.headers["x-noquitlingo-local-retention"] == "v1"
        assert artwork_response.headers["x-noquitlingo-content-key"] == content_key
        assert artwork_response.headers["x-noquitlingo-content-revision"] == revision
        assert artwork_response.headers["etag"] == f'"{revision}"'
        assert set(artwork_response.headers["vary"].split(", ")) == {
            "Authorization",
            "X-NoQuitLingo-Local-Profile-ID",
            "X-NoQuitLingo-Delivery-Capability",
            "Accept-Encoding",
            "X-NoQuitLingo-Accept-Delivery",
        }

    unchanged = await router.get_feed_artwork(
        1, if_none_match=f"W/{feed_artwork.headers['etag']}", db=object()
    )
    assert unchanged.status_code == 304
    assert not unchanged.body
    for header in (
        "cache-control",
        "etag",
        "vary",
        "x-noquitlingo-local-retention",
        "x-noquitlingo-content-key",
        "x-noquitlingo-content-revision",
    ):
        assert unchanged.headers[header] == feed_artwork.headers[header]


@pytest.mark.asyncio
async def test_discovery_artwork_query_validation_runs_before_loader(monkeypatch):
    async def fail_loader(*_args, **_kwargs):
        raise AssertionError("invalid query input must not invoke the artwork loader")

    monkeypatch.setattr(
        router,
        "get_or_create_podcast_artwork_variant",
        fail_loader,
    )
    app = FastAPI()
    app.include_router(router.router, prefix="/api/podcast")

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        missing = await client.get("/api/podcast/discovery/artwork")
        empty = await client.get("/api/podcast/discovery/artwork?token=")
        oversized = await client.get(
            "/api/podcast/discovery/artwork",
            params={"token": "x" * 6145},
        )

    assert missing.status_code == 422
    assert empty.status_code == 422
    assert oversized.status_code == 422


@pytest.mark.asyncio
async def test_episode_artwork_returns_cached_feed_before_origin_and_then_promotes(
    monkeypatch, tmp_path
):
    episode_url = "https://8.8.8.8/episode.jpg"
    feed_url = "https://8.8.8.8/feed.jpg"
    monkeypatch.setattr(artwork, "content_paths", SimpleNamespace(cover_cache=tmp_path))
    feed_path = artwork._podcast_artwork_cache_path(feed_url)
    feed_path.parent.mkdir(parents=True)
    feed_path.write_bytes(b"feed-fallback")
    monkeypatch.setattr(
        artwork, "_build_variant_bytes", lambda *_args, **_kwargs: b"episode-cover"
    )

    async def resolve(_db, *, scope, scope_id):
        return episode_url if scope == "episode" else feed_url

    monkeypatch.setattr(artwork, "_resolve_artwork_url", resolve)
    monkeypatch.setattr(
        router, "get_episode_artwork_fallback_feed_id", AsyncMock(return_value=7)
    )
    release = asyncio.Event()
    downloads = []

    async def download(url):
        downloads.append(url)
        await release.wait()
        return b"origin-raster", "image/jpeg"

    monkeypatch.setattr(artwork, "download_artwork_bytes", download)
    db = SimpleNamespace(rollback=AsyncMock())
    try:
        for _ in range(2):
            response = await asyncio.wait_for(
                router.get_episode_artwork(12, db=db, if_none_match="*"), timeout=1
            )
            assert response.status_code == 200
            assert response.body == b"feed-fallback"
            assert response.headers["cache-control"] == "no-store"
            assert "etag" not in response.headers
            assert not any(h.startswith("x-noquitlingo-") for h in response.headers)
        assert not release.is_set()
        assert downloads == [episode_url]
    finally:
        release.set()
        await artwork.get_or_create_podcast_artwork_variant(episode_url)
    promoted = await router.get_episode_artwork(12, db=db)
    assert promoted.status_code == 200
    assert promoted.body == b"episode-cover"
    assert promoted.headers["cache-control"] == "private, max-age=0"
    unchanged = await router.get_episode_artwork(
        12, db=db, if_none_match=promoted.headers["etag"]
    )
    assert unchanged.status_code == 304
    assert unchanged.body == b""
    assert downloads == [episode_url]


@pytest.mark.asyncio
@pytest.mark.parametrize("fallback_feed_id", [None, 7])
@pytest.mark.parametrize("origin_ready", [False, True])
async def test_episode_artwork_without_cached_fallback_retains_bounded_generation(
    monkeypatch, fallback_feed_id, origin_ready
):
    async def asset(_db, *, wait_for_refresh=True, **_kwargs):
        if not wait_for_refresh:
            return None
        if origin_ready:
            return b"episode-cover", "image/webp"
        await asyncio.Event().wait()

    monkeypatch.setattr(router, "get_podcast_artwork_asset", asset)
    monkeypatch.setattr(
        router,
        "get_episode_artwork_fallback_feed_id",
        AsyncMock(return_value=fallback_feed_id),
    )
    monkeypatch.setattr(
        router, "get_cached_podcast_artwork_asset", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(router, "PODCAST_ARTWORK_EPISODE_FALLBACK_BUDGET_SECONDS", 0.01)
    response = await asyncio.wait_for(router.get_episode_artwork(12, db=object()), 1)
    if origin_ready:
        assert response.status_code == 200
        assert response.body == b"episode-cover"
    else:
        assert response.status_code == (404 if fallback_feed_id is None else 307)
        assert response.headers["cache-control"] == "no-store"
        if fallback_feed_id is not None:
            assert (
                response.headers["location"]
                == "/api/podcast/feed/7/artwork?variant=thumb"
            )


@pytest.mark.asyncio
async def test_search_preview_trending_subscribe_unsubscribe(monkeypatch):
    from app.services.content.podcast.discovery.models import (
        PodcastDiscoveryEntry,
        PodcastDiscoveryPolicy,
    )

    async def fake_discovery_search(*args, **kwargs):
        return [
            PodcastDiscoveryEntry(
                title="t",
                rss_url="https://feeds.example.com/t.xml",
                artwork_url="https://img.example.com/search.jpg",
                is_subscribed=False,
            )
        ]

    async def fake_preview(db, rss_url):
        if rss_url == "bad":
            raise ValueError("invalid rss")
        return SimpleNamespace(id=3)

    async def fake_feed_with_episodes(db, user_id, feed_id, **kwargs):
        if feed_id == 404:
            return None
        return {
            "feed": SimpleNamespace(
                id=feed_id,
                title="Feed",
                description=None,
                author=None,
                image_url=None,
                rss_url="rss",
                category=None,
                episode_count=418,
            ),
            "episodes": [],
            "is_subscribed": True,
            "total_episodes": 0,
        }

    async def fake_discovery_trending(*args, **kwargs):
        return [
            PodcastDiscoveryEntry(
                title="trend",
                rss_url="https://feeds.example.com/trend.xml",
                artwork_url="https://img.example.com/trending.jpg",
                is_subscribed=True,
            )
        ]

    async def fake_discovery_policy(*args, **kwargs):
        return PodcastDiscoveryPolicy(
            providers=("apple",),
            allowed_languages=("en",),
            allow_explicit=False,
        )

    async def fake_accept_subscription(db, user_id, rss_url, *, title):
        if rss_url == "bad":
            raise ValueError("invalid")
        feed = SimpleNamespace(
            id=7,
            title=title,
            description=None,
            author=None,
            image_url=None,
            rss_url=rss_url,
            category=None,
            episode_count=0,
            episode_import_status="pending",
        )
        return feed, True

    async def fake_unsubscribe(db, user_id, feed_id):
        return feed_id != 404

    monkeypatch.setattr(
        router.podcast_discovery_policy_resolver,
        "resolve",
        fake_discovery_policy,
    )
    monkeypatch.setattr(
        router.podcast_discovery_service,
        "search",
        fake_discovery_search,
    )
    monkeypatch.setattr(
        router.podcast_discovery_service,
        "trending",
        fake_discovery_trending,
    )
    monkeypatch.setattr(
        router,
        "sign_discovery_artwork_thumb_url",
        lambda source_url: f"signed:{source_url}",
    )
    monkeypatch.setattr(router.podcast_service, "preview_feed", fake_preview)
    monkeypatch.setattr(
        router.podcast_service, "get_feed_with_episodes", fake_feed_with_episodes
    )
    monkeypatch.setattr(
        router.podcast_service, "accept_subscription", fake_accept_subscription
    )
    monkeypatch.setattr(router.podcast_service, "unsubscribe", fake_unsubscribe)

    search = await router.search_podcasts("q", user_id="u1", db=object())
    assert search[0].title == "t"
    assert search[0].artwork_url == "https://img.example.com/search.jpg"
    assert search[0].artwork is None
    assert len(await router.get_categories()) > 0

    with pytest.raises(HTTPException):
        await router.preview_podcast(
            router.PreviewRequest(rss_url="bad"), user_id="u1", db=object()
        )
    preview = await router.preview_podcast(
        router.PreviewRequest(rss_url="https://good"), user_id="u1", db=object()
    )
    assert preview.feed.id == 3

    trending = await router.get_trending_podcasts(user_id="u1", db=object())
    assert trending[0].title == "trend"
    assert trending[0].artwork_url == "https://img.example.com/trending.jpg"
    assert trending[0].artwork is not None
    assert trending[0].artwork.thumbnail_url == (
        "/api/podcast/discovery/artwork?token="
        "signed:https://img.example.com/trending.jpg"
    )
    assert trending[0].artwork.image_url == "https://img.example.com/trending.jpg"

    subscription_events = []

    async def commit():
        subscription_events.append("commit")

    request = SimpleNamespace(
        app=SimpleNamespace(
            state=SimpleNamespace(
                podcast_episode_importer=SimpleNamespace(
                    wake=lambda: subscription_events.append("wake")
                )
            )
        )
    )
    with pytest.raises(HTTPException):
        await router.subscribe_to_podcast(
            router.SubscribeRequest(rss_url="bad"), request, user_id="u1", db=object()
        )
    subbed = await router.subscribe_to_podcast(
        router.SubscribeRequest(rss_url="https://ok", title="S"),
        request,
        user_id="u1",
        db=SimpleNamespace(commit=commit),
    )
    assert (subbed.id, subbed.episode_import_status) == (7, "pending")
    assert subscription_events == ["commit", "wake"]

    with pytest.raises(HTTPException):
        await router.unsubscribe_from_podcast(404, user_id="u1", db=object())
    ok_unsub = await router.unsubscribe_from_podcast(1, user_id="u1", db=object())
    assert ok_unsub["success"] is True


@pytest.mark.asyncio
async def test_feed_list_detail_refresh_batches_sizes_and_recent(monkeypatch):
    async def fake_subscriptions(db, user_id):
        return [
            {
                "id": 1,
                "title": "F",
                "description": None,
                "author": None,
                "image_url": None,
                "rss_url": "r",
            }
        ]

    async def fake_batch(db, user_id, ids):
        return {"episodes": ids}

    async def fake_feed_with_episodes(db, user_id, feed_id, **kwargs):
        if feed_id == 0:
            return None
        return {
            "feed": SimpleNamespace(
                id=feed_id,
                title="Feed",
                description=None,
                author=None,
                image_url=None,
                rss_url="rss",
                category=None,
                episode_count=418,
            ),
            "episodes": [],
        }

    async def fake_refresh(db, user_id, feed_id):
        return 2

    async def fake_sizes(db, episode_ids):
        return len(episode_ids)

    async def fake_recent(db, user_id, limit=10):
        return [{"id": 1}]

    async def fake_cleanup(db, user_id):
        return {
            "removed_content_progress_cursors": 2,
            "removed_podcast_episode_progress": 1,
        }

    monkeypatch.setattr(router.podcast_service, "get_subscriptions", fake_subscriptions)
    monkeypatch.setattr(router.podcast_service, "get_episodes_batch", fake_batch)
    monkeypatch.setattr(
        router.podcast_service, "get_feed_with_episodes", fake_feed_with_episodes
    )
    monkeypatch.setattr(router.podcast_service, "refresh_feed", fake_refresh)
    monkeypatch.setattr(router.podcast_service, "update_episode_sizes", fake_sizes)
    monkeypatch.setattr(router.podcast_service, "get_recently_played", fake_recent)
    monkeypatch.setattr(
        router.podcast_service,
        "cleanup_unsubscribed_progress",
        fake_cleanup,
    )

    feeds = await router.get_subscriptions(user_id="u1", db=object())
    assert feeds[0].title == "F"

    batch = await router.get_episodes_batch(
        router.BatchEpisodesRequest(episode_ids=[1, 2]), user_id="u1", db=object()
    )
    assert batch["episodes"] == [1, 2]

    with pytest.raises(HTTPException):
        await router.get_feed_detail(0, user_id="u1", db=object())
    detail = await router.get_feed_detail(1, user_id="u1", db=object())
    assert detail.feed.id == 1

    refreshed = await router.refresh_feed(1, user_id="u1", db=object())
    assert refreshed["new_episodes"] == 2

    updated = await router.check_episode_sizes(
        router.CheckSizeRequest(episode_ids=[1, 2, 3]), user_id="u1", db=object()
    )
    assert updated["updated"] == 3

    recent = await router.get_recently_played(user_id="u1", db=object())
    assert recent[0]["id"] == 1

    cleanup = await router.cleanup_unsubscribed_progress(user_id="u1", db=object())
    assert cleanup["removed_content_progress_cursors"] == 2
    assert cleanup["removed_podcast_episode_progress"] == 1


@pytest.mark.asyncio
async def test_get_feed_detail_forwards_progress_filter(monkeypatch):
    async def fake_feed_with_episodes(db, user_id, feed_id, **kwargs):
        assert feed_id == 1
        assert kwargs["progress_filter"] == "unfinished"
        return {
            "feed": SimpleNamespace(
                id=feed_id,
                title="Feed",
                description=None,
                author=None,
                image_url=None,
                rss_url="rss",
                category=None,
                episode_count=418,
            ),
            "episodes": [],
            "is_subscribed": True,
            "total_episodes": 0,
        }

    monkeypatch.setattr(
        router.podcast_service, "get_feed_with_episodes", fake_feed_with_episodes
    )

    detail = await router.get_feed_detail(
        1,
        q="",
        progress_filter="unfinished",
        user_id="u1",
        db=object(),
    )

    assert detail.feed.id == 1
    assert detail.feed.episode_count == 418
    assert detail.total_episodes == 0


@pytest.mark.asyncio
async def test_opml_import_export_and_favorites(monkeypatch):
    async def fake_import(db, user_id, opml_text):
        return {"total": 1, "imported": 1, "skipped": 0, "errors": []}

    monkeypatch.setattr(router.podcast_service, "import_opml", fake_import)
    file = UploadFile(filename="podcasts.opml", file=BytesIO(b"<opml></opml>"))
    imported = await router.import_opml(file=file, user_id="u1", db=object())
    assert imported.imported == 1

    bad_file = UploadFile(filename="bad.opml", file=BytesIO(b"\xff\xfe"))
    with pytest.raises(HTTPException):
        await router.import_opml(file=bad_file, user_id="u1", db=object())

    async def fake_export(db, user_id):
        return "<opml/>"

    monkeypatch.setattr(router.podcast_service, "export_opml", fake_export)
    exported = await router.export_opml(user_id="u1", db=object())
    assert exported.media_type == "application/xml"

    async def fake_favorites(db, user_id, limit=50, offset=0):
        return [{"episode": {"position_seconds": 1.2}, "feed": {}}]

    async def fake_favorite_ids(db, user_id):
        return [1, 2]

    async def fake_set_favorite(db, user_id, episode_id):
        return episode_id != 404

    async def fake_remove_favorite(db, user_id, episode_id):
        return None

    monkeypatch.setattr(router.podcast_service, "get_favorite_episodes", fake_favorites)
    monkeypatch.setattr(
        router.podcast_service, "get_favorite_episode_ids", fake_favorite_ids
    )
    monkeypatch.setattr(
        router.podcast_service, "set_episode_favorite", fake_set_favorite
    )
    monkeypatch.setattr(
        router.podcast_service,
        "remove_episode_favorite",
        fake_remove_favorite,
    )

    favorites = await router.get_favorites(user_id="u1", db=object())
    assert favorites[0].episode["position_seconds"] == 1.2
    ids = await router.get_favorite_ids(user_id="u1", db=object())
    assert ids.episode_ids == [1, 2]

    with pytest.raises(HTTPException):
        await router.add_episode_favorite(404, user_id="u1", db=object())
    added = await router.add_episode_favorite(1, user_id="u1", db=object())
    assert added.is_favorite is True
    removed = await router.remove_episode_favorite(1, user_id="u1", db=object())
    assert removed.is_favorite is False


@pytest.mark.asyncio
async def test_import_opml_streaming(monkeypatch):
    monkeypatch.setattr(
        router.podcast_service,
        "parse_opml",
        lambda _text: [
            {"title": "A", "rss_url": "a"},
            {"title": "B", "rss_url": "b"},
            {"title": "C", "rss_url": "c"},
        ],
    )

    async def fake_subscriptions(db, user_id):
        return [{"rss_url": "a"}]

    async def fake_subscribe(db, user_id, rss_url):
        if rss_url == "c":
            raise RuntimeError("boom")
        return SimpleNamespace(id=1), True

    monkeypatch.setattr(router.podcast_service, "get_subscriptions", fake_subscriptions)
    monkeypatch.setattr(router.podcast_service, "subscribe", fake_subscribe)

    file = UploadFile(filename="podcasts.opml", file=BytesIO(b"<opml></opml>"))
    response = await router.import_opml_streaming(file=file, user_id="u1", db=object())
    payload = await _collect_streaming_response(response)
    assert '"type": "start"' in payload
    assert '"type": "complete"' in payload
    # imported=1 (b), skipped=1 (a), failed=1 (c)
    assert '"imported": 1' in payload
    assert '"skipped": 1' in payload
    assert '"failed": 1' in payload

    bad_file = UploadFile(filename="bad.opml", file=BytesIO(b"\xff\xfe"))
    with pytest.raises(HTTPException):
        await router.import_opml_streaming(file=bad_file, user_id="u1", db=object())


@pytest.mark.asyncio
async def test_discovery_routes_map_rate_limit_and_unavailable_errors(monkeypatch):
    from app.services.content.podcast.discovery.models import PodcastDiscoveryPolicy
    from app.services.content.podcast.discovery.provider import (
        DiscoveryRateLimited,
        DiscoveryUnavailable,
    )

    async def fake_policy(*_args, **_kwargs):
        return PodcastDiscoveryPolicy(
            providers=("apple",),
            allowed_languages=("en",),
            allow_explicit=False,
        )

    monkeypatch.setattr(
        router.podcast_discovery_policy_resolver,
        "resolve",
        fake_policy,
    )

    async def rate_limited(*_args, **_kwargs):
        raise DiscoveryRateLimited("provider is busy", retry_after=19)

    monkeypatch.setattr(router.podcast_discovery_service, "search", rate_limited)

    with pytest.raises(HTTPException) as rate_exc:
        await router.search_podcasts("science", user_id="u1", db=object())
    assert rate_exc.value.status_code == 429
    assert rate_exc.value.headers["Retry-After"] == "19"
    assert rate_exc.value.detail["code"] == "discovery_rate_limited"

    async def unavailable(*_args, **_kwargs):
        raise DiscoveryUnavailable("provider is unavailable")

    monkeypatch.setattr(router.podcast_discovery_service, "trending", unavailable)

    with pytest.raises(HTTPException) as unavailable_exc:
        await router.get_trending_podcasts(user_id="u1", db=object())
    assert unavailable_exc.value.status_code == 503
    assert unavailable_exc.value.detail["code"] == "discovery_unavailable"
