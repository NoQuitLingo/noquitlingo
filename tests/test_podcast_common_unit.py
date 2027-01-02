from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.api.routers.content_interfaces import podcast_common as module
from app.services.content.podcast.url_policy import (
    UnsafePodcastUrlError,
    validate_podcast_url,
)


def test_build_response_helpers_and_sign_verify_roundtrip(monkeypatch):
    feed = SimpleNamespace(
        id=1,
        title="Feed",
        description="d",
        author="a",
        image_url="img",
        rss_url="rss",
        category="tech",
        episode_count=3,
    )
    resp = module.build_feed_response(feed, episode_count=3)
    assert resp.id == 1 and resp.episode_count == 3

    ep = module.build_episode_response(
        {
            "id": 2,
            "guid": "g",
            "title": "t",
            "description": "d",
            "audio_url": "u",
            "duration_seconds": 10,
            "published_at": None,
            "transcript_status": "completed",
            "position_seconds": 0,
            "position_updated_at_ms": 1767225600000,
            "is_finished": False,
        }
    )
    assert ep.id == 2
    assert ep.position_seconds == 0
    assert ep.position_updated_at_ms == 1767225600000

    detail = module.build_feed_detail_response({"feed": feed, "episodes": []})
    assert detail.feed.title == "Feed"
    assert detail.feed.episode_count == 3
    assert detail.total_episodes == 0

    monkeypatch.setattr(module.settings, "SECRET_KEY", "secret")
    source_url = "https://example.com/img.jpg"
    signed = module.sign_url(source_url)
    assert module.verify_signed_url(signed) == source_url
    assert module.verify_signed_url("bad-token") is None

    scoped = module.sign_discovery_artwork_thumb_url(source_url)
    assert module.verify_discovery_artwork_thumb_token(scoped) == source_url
    assert module.verify_discovery_artwork_thumb_token(signed) is None
    assert module.verify_discovery_artwork_thumb_token(f"{scoped}tampered") is None
    assert module.sign_discovery_artwork_thumb_url("   ") == ""

    legacy_payload = module.verify_signed_url(scoped)
    assert legacy_payload is not None
    with pytest.raises(UnsafePodcastUrlError):
        validate_podcast_url(legacy_payload)

    monkeypatch.setattr(module.settings, "SECRET_KEY", "rotated-secret")
    rotated = module.sign_discovery_artwork_thumb_url(source_url)
    assert rotated != scoped
    assert module.verify_discovery_artwork_thumb_token(scoped) is None
    assert module.verify_discovery_artwork_thumb_token(rotated) == source_url


@pytest.mark.parametrize(
    ("feed_count", "filtered_total"), [(418, 0), (418, 2), (418, 418), (0, 0)]
)
def test_feed_detail_keeps_catalog_count_separate_from_filtered_total(
    feed_count, filtered_total
):
    feed = SimpleNamespace(
        id=1,
        title="Feed",
        description=None,
        author=None,
        image_url=None,
        rss_url="https://example.test/feed.xml",
        category=None,
        episode_count=feed_count,
    )
    # An empty offset page or no-match search must not relabel the shared feed.
    detail = module.build_feed_detail_response(
        {"feed": feed, "episodes": [], "total_episodes": filtered_total}
    )

    assert detail.feed.episode_count == feed_count
    assert detail.total_episodes == filtered_total
    assert detail.episodes == []


@pytest.mark.asyncio
async def test_proxy_image_validation_and_cache_hit(monkeypatch, tmp_path):
    monkeypatch.setattr(
        module,
        "settings",
        SimpleNamespace(
            PROXY_URL=None,
            OUTBOUND_SSL_VERIFY=True,
            SECRET_KEY="secret",
        ),
    )
    monkeypatch.setattr(
        module,
        "content_paths",
        SimpleNamespace(downloaded_podcasts=tmp_path),
    )

    with pytest.raises(HTTPException) as exc:
        await module.proxy_image("", "x.jpg")
    assert exc.value.status_code == 404

    with pytest.raises(HTTPException) as exc2:
        await module.proxy_image("ftp://a", "x.jpg")
    assert exc2.value.status_code == 400

    import hashlib

    url = "https://example.com/img.jpg"
    h = hashlib.md5(url.encode("utf-8")).hexdigest()
    cached = tmp_path / f"{h}.jpg"
    cached.write_bytes(b"cached")
    resp = await module.proxy_image(url, filename="x.jpg")
    assert "immutable" in resp.headers.get("cache-control", "")


@pytest.mark.asyncio
async def test_proxy_image_fetch_paths(monkeypatch, tmp_path):
    monkeypatch.setattr(
        module,
        "settings",
        SimpleNamespace(
            PROXY_URL=None,
            OUTBOUND_SSL_VERIFY=True,
            SECRET_KEY="secret",
        ),
    )
    monkeypatch.setattr(
        module,
        "content_paths",
        SimpleNamespace(downloaded_podcasts=tmp_path),
    )
    import httpx

    async def fake_download(url):
        if url.endswith("404.jpg"):
            request = httpx.Request("GET", url)
            response = httpx.Response(404, request=request)
            raise httpx.HTTPStatusError("not found", request=request, response=response)
        if url.endswith("err.jpg"):
            raise httpx.ConnectError("network")
        return b"image-bytes", "image/jpeg"

    monkeypatch.setattr(module, "download_artwork_bytes", fake_download)

    async def fake_run_in_threadpool(func):
        func()

    monkeypatch.setattr(
        module,
        "logger",
        SimpleNamespace(warning=lambda *a, **k: None, error=lambda *a, **k: None),
    )

    from fastapi import concurrency

    monkeypatch.setattr(concurrency, "run_in_threadpool", fake_run_in_threadpool)

    ok = await module.proxy_image("https://example.com/a.jpg", filename="a.jpg")
    assert ok.media_type == "image/jpeg"

    with pytest.raises(HTTPException) as exc:
        await module.proxy_image("https://example.com/404.jpg", filename="x.jpg")
    assert exc.value.status_code == 404

    with pytest.raises(HTTPException) as exc2:
        await module.proxy_image("https://example.com/err.jpg", filename="x.jpg")
    assert exc2.value.status_code == 502

    async def boom_threadpool(func):
        raise RuntimeError("io fail")

    monkeypatch.setattr(concurrency, "run_in_threadpool", boom_threadpool)
    with pytest.raises(HTTPException) as exc3:
        await module.proxy_image("https://example.com/io.jpg", filename="x.jpg")
    assert exc3.value.status_code == 500
