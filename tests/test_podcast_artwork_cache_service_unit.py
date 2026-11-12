import asyncio
import os
import threading
from io import BytesIO
from types import SimpleNamespace

import httpx
import pytest
from PIL import Image
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.routers.content_interfaces import podcast_feed_routes
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.services.content.podcast import podcast_artwork_cache_service as service
from app.services.content.podcast.url_policy import UnsafePodcastUrlError


def _jpeg_bytes() -> bytes:
    output = BytesIO()
    Image.new("RGB", (900, 900), "yellow").save(output, format="JPEG")
    return output.getvalue()


def _moderately_large_png_bytes() -> bytes:
    output = BytesIO()
    Image.effect_noise((1800, 1800), 100).convert("RGB").save(output, format="PNG")
    data = output.getvalue()
    assert len(data) > 5 * 1024 * 1024
    return data


@pytest.mark.asyncio
@pytest.mark.parametrize("episode_request", [False, True])
async def test_artwork_generation_does_not_hold_the_database_connection(
    monkeypatch, tmp_path, episode_request
):
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'artwork-pool.db'}",
        pool_size=1,
        max_overflow=0,
    )
    session_factory = async_sessionmaker(engine, expire_on_commit=False)
    generation_started = asyncio.Event()
    release_generation = asyncio.Event()

    async def fake_resolve_artwork_url(db, *, scope, scope_id):
        assert scope == ("episode" if episode_request else "feed")
        assert scope_id == 1
        await db.execute(text("SELECT 1"))
        return "https://8.8.8.8/art.jpg"

    async def fake_download(source_url: str):
        assert source_url == "https://8.8.8.8/art.jpg"
        generation_started.set()
        await release_generation.wait()
        return b"image", "image/jpeg"

    async def no_fallback_feed(db, _episode_id):
        await db.execute(text("SELECT 1"))
        return None

    monkeypatch.setattr(service, "_resolve_artwork_url", fake_resolve_artwork_url)
    monkeypatch.setattr(service, "download_artwork_bytes", fake_download)
    monkeypatch.setattr(service, "content_paths", SimpleNamespace(cover_cache=tmp_path))
    monkeypatch.setattr(
        service, "_build_variant_bytes", lambda *_args, **_kwargs: b"webp"
    )
    monkeypatch.setattr(
        podcast_feed_routes, "get_episode_artwork_fallback_feed_id", no_fallback_feed
    )

    async def generate_artwork():
        async with session_factory() as db:
            if episode_request:
                return await podcast_feed_routes.get_episode_artwork(1, db=db)
            return await service.get_podcast_artwork_asset(
                db,
                scope="feed",
                scope_id=1,
            )

    async def use_only_pool_connection():
        async with session_factory() as db:
            assert (await db.execute(text("SELECT 1"))).scalar_one() == 1

    artwork_task = asyncio.create_task(generate_artwork())
    try:
        await asyncio.wait_for(generation_started.wait(), timeout=1)
        await asyncio.wait_for(use_only_pool_connection(), timeout=1)
        assert not release_generation.is_set()
        assert not artwork_task.done()
    finally:
        release_generation.set()
        await asyncio.wait_for(artwork_task, timeout=1)
        await engine.dispose()


@pytest.mark.asyncio
async def test_podcast_artwork_lazy_generates_thumbnail(monkeypatch, tmp_path):
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(cover_cache=tmp_path / "cache" / "covers"),
    )

    calls = 0

    async def fake_download(url: str) -> tuple[bytes, str]:
        nonlocal calls
        calls += 1
        assert url == "https://8.8.8.8/art.jpg"
        return _jpeg_bytes(), "image/jpeg"

    monkeypatch.setattr(service, "download_artwork_bytes", fake_download)

    source_url = "https://8.8.8.8/art.jpg"
    first = await service.get_or_create_podcast_artwork_thumbnail(source_url)
    cache_path = service._podcast_artwork_cache_path(source_url)
    os.utime(cache_path, (1.0, 1.0))
    second = await service.get_or_create_podcast_artwork_thumbnail(source_url)

    assert calls == 1
    assert cache_path.stat().st_mtime > 1.0
    assert first == second
    assert first is not None
    assert first[1] == "image/webp"


@pytest.mark.asyncio
async def test_podcast_artwork_pillow_conversion_uses_threadpool(monkeypatch, tmp_path):
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(cover_cache=tmp_path / "cache" / "covers"),
    )

    async def fake_download(_url: str) -> tuple[bytes, str]:
        return _jpeg_bytes(), "image/jpeg"

    threadpool_calls = []

    async def fake_threadpool(function, *args, **kwargs):
        threadpool_calls.append(function)
        return function(*args, **kwargs)

    monkeypatch.setattr(service, "download_artwork_bytes", fake_download)
    monkeypatch.setattr(service, "run_in_threadpool", fake_threadpool)

    result = await service.get_or_create_podcast_artwork_thumbnail(
        "https://8.8.8.8/threadpool-art.jpg"
    )

    assert result is not None
    assert threadpool_calls.count(service._build_variant_bytes) == 1
    assert service._read_cached_podcast_artwork_variant in threadpool_calls
    assert service._publish_validated_artwork in threadpool_calls


@pytest.mark.asyncio
async def test_podcast_artwork_large_variant_uses_separate_cached_size(
    monkeypatch, tmp_path
):
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(cover_cache=tmp_path / "cache" / "covers"),
    )

    calls = 0

    async def fake_download(url: str) -> tuple[bytes, str]:
        nonlocal calls
        calls += 1
        assert url == "https://8.8.8.8/art.jpg"
        return _jpeg_bytes(), "image/jpeg"

    monkeypatch.setattr(service, "download_artwork_bytes", fake_download)

    thumb = await service.get_or_create_podcast_artwork_variant(
        "https://8.8.8.8/art.jpg",
        variant="thumb",
    )
    large = await service.get_or_create_podcast_artwork_variant(
        "https://8.8.8.8/art.jpg",
        variant="large",
    )
    second_large = await service.get_or_create_podcast_artwork_variant(
        "https://8.8.8.8/art.jpg",
        variant="large",
    )

    assert calls == 2
    assert thumb is not None
    assert large is not None
    assert second_large == large
    assert thumb != large
    assert large[1] == "image/webp"


@pytest.mark.asyncio
async def test_podcast_artwork_rejects_private_host_without_download(
    monkeypatch, tmp_path
):
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(cover_cache=tmp_path / "cache" / "covers"),
    )

    async def fail_download(_url: str) -> tuple[bytes, str]:
        raise AssertionError("private hosts must not be downloaded")

    monkeypatch.setattr(service, "download_artwork_bytes", fail_download)

    assert (
        await service.get_or_create_podcast_artwork_thumbnail("http://127.0.0.1/a.jpg")
        is None
    )


@pytest.mark.asyncio
async def test_podcast_artwork_caches_generation_failures(monkeypatch, tmp_path):
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(cover_cache=tmp_path / "cache" / "covers"),
    )

    calls = 0

    async def fail_download(_url: str) -> tuple[bytes, str]:
        nonlocal calls
        calls += 1
        raise ValueError("remote image unavailable")

    monkeypatch.setattr(service, "download_artwork_bytes", fail_download)

    url = "https://8.8.8.8/missing.jpg"

    assert await service.get_or_create_podcast_artwork_thumbnail(url) is None
    failure_path = service._podcast_artwork_failure_path(
        service._podcast_artwork_cache_path(url)
    )
    first_failure_mtime = failure_path.stat().st_mtime_ns

    assert await service.get_or_create_podcast_artwork_thumbnail(url) is None

    assert calls == 1
    assert failure_path.stat().st_mtime_ns == first_failure_mtime


def test_podcast_artwork_cleanup_removes_expired_auxiliary_files_and_old_webps(
    monkeypatch,
    tmp_path,
):
    cover_cache = tmp_path / "cache" / "covers"
    root = cover_cache / "podcast"
    shard = root / "aa"
    shard.mkdir(parents=True)
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(cover_cache=cover_cache),
    )
    now = 1_800_000_000.0

    old_webp = shard / "old-thumb.webp"
    fresh_webp = shard / "fresh-thumb.webp"
    old_failure = shard / "old-thumb.failed"
    fresh_failure = shard / "fresh-thumb.failed"
    old_temp = shard / ".old-thumb.webp.dead.tmp"
    fresh_temp = shard / ".fresh-thumb.webp.live.tmp"
    unknown = shard / "keep.txt"
    for path, data in (
        (old_webp, b"old-webp"),
        (fresh_webp, b"fresh-webp"),
        (old_failure, b"old-failure"),
        (fresh_failure, b"fresh-failure"),
        (old_temp, b"old-temp"),
        (fresh_temp, b"fresh-temp"),
        (unknown, b"unknown"),
    ):
        path.write_bytes(data)

    os.utime(old_webp, (now - 31 * 86400, now - 31 * 86400))
    os.utime(fresh_webp, (now - 2 * 86400, now - 2 * 86400))
    os.utime(
        old_failure,
        (
            now - service.PODCAST_ARTWORK_FAILURE_TTL_SECONDS - 1,
            now - service.PODCAST_ARTWORK_FAILURE_TTL_SECONDS - 1,
        ),
    )
    os.utime(fresh_failure, (now - 1, now - 1))
    os.utime(
        old_temp,
        (
            now - service.PODCAST_ARTWORK_TEMP_TTL_SECONDS - 1,
            now - service.PODCAST_ARTWORK_TEMP_TTL_SECONDS - 1,
        ),
    )
    os.utime(fresh_temp, (now - 1, now - 1))

    stats = service.cleanup_podcast_artwork_cache(
        max_age_days=30,
        max_bytes=0,
        now=now,
    )

    assert stats.scanned_files == 7
    assert stats.deleted_files == 3
    assert stats.deleted_bytes == len(b"old-webpold-failureold-temp")
    assert stats.retained_bytes == len(b"fresh-webp")
    assert not old_webp.exists()
    assert not old_failure.exists()
    assert not old_temp.exists()
    assert fresh_webp.exists()
    assert fresh_failure.exists()
    assert fresh_temp.exists()
    assert unknown.exists()


def test_podcast_artwork_cleanup_prunes_oldest_webps_to_byte_cap(
    monkeypatch,
    tmp_path,
):
    cover_cache = tmp_path / "cache" / "covers"
    root = cover_cache / "podcast" / "bb"
    root.mkdir(parents=True)
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(cover_cache=cover_cache),
    )
    now = 1_800_000_000.0
    paths = [root / f"asset-{index}-thumb.webp" for index in range(3)]
    for index, path in enumerate(paths):
        path.write_bytes(bytes([index]) * 10)
        timestamp = now - (3 - index) * 10
        os.utime(path, (timestamp, timestamp))

    stats = service.cleanup_podcast_artwork_cache(
        max_age_days=0,
        max_bytes=20,
        now=now,
    )

    assert stats.deleted_files == 1
    assert stats.deleted_bytes == 10
    assert stats.retained_bytes == 20
    assert not paths[0].exists()
    assert paths[1].exists()
    assert paths[2].exists()


def test_podcast_artwork_cleanup_missing_root_is_noop(monkeypatch, tmp_path):
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(cover_cache=tmp_path / "missing"),
    )

    stats = service.cleanup_podcast_artwork_cache(
        max_age_days=30,
        max_bytes=100,
        now=1.0,
    )

    assert stats == service.PodcastArtworkCacheCleanupStats()


@pytest.mark.asyncio
async def test_podcast_artwork_uses_system_hostname_transport(monkeypatch):
    source_url = "https://cdn.example.com/art.jpg"
    image_data = _jpeg_bytes()

    async def reject_dns_pinning(*_args, **_kwargs):
        raise AssertionError("Artwork fetch should not pre-resolve or pin the hostname")

    monkeypatch.setattr(
        "app.services.content.podcast.podcast_outbound.resolve_podcast_url",
        reject_dns_pinning,
    )
    monkeypatch.setattr(service.settings, "PROXY_URL", "")

    async def handler(request: httpx.Request) -> httpx.Response:
        assert str(request.url) == source_url
        return httpx.Response(
            200,
            headers={"Content-Type": "image/jpeg"},
            content=image_data,
        )

    def fake_create_client(*, timeout, proxy_url, headers):
        assert timeout == 10.0
        assert proxy_url is None
        return httpx.AsyncClient(
            transport=httpx.MockTransport(handler),
            headers=headers,
            follow_redirects=False,
        )

    monkeypatch.setattr(service, "create_podcast_http_client", fake_create_client)

    data, content_type = await service.download_artwork_bytes(source_url)

    assert data == image_data
    assert content_type == "image/jpeg"


@pytest.mark.asyncio
async def test_podcast_artwork_retries_direct_after_proxy_transport_failure(
    monkeypatch,
):
    source_url = "https://cdn.example.com/art.jpg"
    proxy_url = "socks5://proxy.example.com:1080"
    monkeypatch.setattr(service.settings, "PROXY_URL", proxy_url)
    calls: list[str | None] = []

    async def fake_download_once(url: str, *, proxy_url: str | None, headers):
        assert url == source_url
        assert headers["Accept"].startswith("image/")
        calls.append(proxy_url)
        if proxy_url is not None:
            raise httpx.ConnectError("proxy transport failed")
        return _jpeg_bytes(), "image/jpeg"

    monkeypatch.setattr(service, "_download_artwork_bytes_once", fake_download_once)

    data, content_type = await service.download_artwork_bytes(source_url)

    assert data == _jpeg_bytes()
    assert content_type == "image/jpeg"
    assert calls == [proxy_url, None]


@pytest.mark.asyncio
async def test_podcast_artwork_does_not_retry_direct_for_http_status(
    monkeypatch,
):
    source_url = "https://cdn.example.com/missing.jpg"
    proxy_url = "socks5://proxy.example.com:1080"
    monkeypatch.setattr(service.settings, "PROXY_URL", proxy_url)
    calls: list[str | None] = []

    async def fake_download_once(url: str, *, proxy_url: str | None, headers):
        assert url == source_url
        calls.append(proxy_url)
        request = httpx.Request("GET", source_url)
        response = httpx.Response(404, request=request)
        raise httpx.HTTPStatusError(
            "not found",
            request=request,
            response=response,
        )

    monkeypatch.setattr(service, "_download_artwork_bytes_once", fake_download_once)

    with pytest.raises(httpx.HTTPStatusError):
        await service.download_artwork_bytes(source_url)

    assert calls == [proxy_url]


@pytest.mark.asyncio
async def test_episode_artwork_uses_feed_as_redirect_fallback_not_primary_source(
    db_session,
):
    feed = PodcastFeed(
        rss_url="https://feeds.example.com/artwork-fallback.xml",
        title="Artwork fallback feed",
        image_url="https://cdn.example.com/feed.jpg",
    )
    db_session.add(feed)
    await db_session.flush()
    episode = PodcastEpisode(
        feed_id=feed.id,
        guid="artwork-fallback-episode",
        title="Episode without artwork",
        audio_url="https://cdn.example.com/audio.mp3",
        image_url=None,
    )
    db_session.add(episode)
    await db_session.flush()

    source_url = await service._resolve_artwork_url(
        db_session,
        scope="episode",
        scope_id=episode.id,
    )
    fallback_feed_id = await service.get_episode_artwork_fallback_feed_id(
        db_session,
        episode.id,
    )

    assert source_url is None
    assert fallback_feed_id == feed.id


@pytest.mark.asyncio
async def test_podcast_artwork_generates_thumbnail_for_moderately_large_source(
    monkeypatch, tmp_path
):
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(cover_cache=tmp_path / "cache" / "covers"),
    )

    source_url = "https://8.8.8.8/large-artwork.png"
    image_data = _moderately_large_png_bytes()

    async def fake_download(url: str) -> tuple[bytes, str]:
        assert url == source_url
        return image_data, "image/png"

    monkeypatch.setattr(service, "download_artwork_bytes", fake_download)

    result = await service.get_or_create_podcast_artwork_thumbnail(source_url)

    assert result is not None
    assert result[1] == "image/webp"


@pytest.mark.asyncio
async def test_podcast_artwork_allows_public_hostname_before_download(
    monkeypatch, tmp_path
):
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(cover_cache=tmp_path / "cache" / "covers"),
    )

    calls = 0

    async def fake_download(url: str) -> tuple[bytes, str]:
        nonlocal calls
        calls += 1
        assert url == "https://image.simplecastcdn.com/art.jpg"
        return _jpeg_bytes(), "image/jpeg"

    monkeypatch.setattr(service, "download_artwork_bytes", fake_download)

    result = await service.get_or_create_podcast_artwork_thumbnail(
        "https://image.simplecastcdn.com/art.jpg"
    )

    assert calls == 1
    assert result is not None
    assert result[1] == "image/webp"


@pytest.mark.asyncio
async def test_podcast_artwork_hostname_validation_does_not_block_event_loop():
    lookup_started = threading.Event()
    release_lookup = threading.Event()
    heartbeat_ran = threading.Event()
    heartbeat_seen_before_release: list[bool] = []

    def blocking_getaddrinfo(host):
        assert host == "slow.example.com"
        lookup_started.set()
        if not release_lookup.wait(timeout=1):
            raise RuntimeError("test DNS lookup was not released")
        return [(None, None, None, "", ("8.8.8.8", 443))]

    def release_lookup_after_heartbeat():
        if lookup_started.wait(timeout=1):
            heartbeat_seen_before_release.append(heartbeat_ran.wait(timeout=0.2))
            release_lookup.set()

    async def mark_heartbeat():
        heartbeat_ran.set()

    from app.services.content.podcast import url_policy

    release_thread = threading.Thread(
        target=release_lookup_after_heartbeat, daemon=True
    )
    release_thread.start()
    artwork_task = asyncio.create_task(
        url_policy.resolve_podcast_url(
            "https://slow.example.com/art.jpg",
            resolver=blocking_getaddrinfo,
        )
    )
    heartbeat_task = asyncio.create_task(mark_heartbeat())
    try:
        await asyncio.wait_for(heartbeat_task, timeout=1)
        resolved = await asyncio.wait_for(artwork_task, timeout=1)
    finally:
        release_lookup.set()
        if not artwork_task.done():
            artwork_task.cancel()
        release_thread.join(timeout=1)

    assert resolved.targets[0].address == "8.8.8.8"
    assert lookup_started.is_set()
    assert heartbeat_seen_before_release == [True]


@pytest.mark.asyncio
async def test_podcast_artwork_rejects_private_redirect(monkeypatch):
    source_url = "https://example.com/art.jpg"
    redirect_url = "http://127.0.0.1/private.jpg"
    calls: list[str] = []
    monkeypatch.setattr(service.settings, "PROXY_URL", "")

    async def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        return httpx.Response(
            302,
            headers={"location": redirect_url},
        )

    def fake_create_client(*, timeout, proxy_url, headers):
        return httpx.AsyncClient(
            transport=httpx.MockTransport(handler),
            headers=headers,
            follow_redirects=False,
        )

    monkeypatch.setattr(service, "create_podcast_http_client", fake_create_client)

    with pytest.raises(UnsafePodcastUrlError):
        await service.download_artwork_bytes(source_url)

    assert calls == [source_url]
