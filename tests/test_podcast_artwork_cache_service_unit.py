import asyncio
import threading
from io import BytesIO
from types import SimpleNamespace

import pytest
from PIL import Image
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.services.content.podcast import podcast_artwork_cache_service as service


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
async def test_artwork_generation_does_not_hold_the_database_connection(
    monkeypatch, tmp_path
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
        assert scope == "feed"
        assert scope_id == 1
        await db.execute(text("SELECT 1"))
        return "https://8.8.8.8/art.jpg"

    async def fake_generate(source_url: str, *, variant: str):
        assert source_url == "https://8.8.8.8/art.jpg"
        assert variant == "thumb"
        generation_started.set()
        await release_generation.wait()
        return b"image", "image/webp"

    monkeypatch.setattr(service, "_resolve_artwork_url", fake_resolve_artwork_url)
    monkeypatch.setattr(
        service,
        "get_or_create_podcast_artwork_variant",
        fake_generate,
    )

    async def generate_artwork():
        async with session_factory() as db:
            return await service.get_podcast_artwork_asset(
                db,
                scope="feed",
                scope_id=1,
            )

    try:
        artwork_task = asyncio.create_task(generate_artwork())
        await asyncio.wait_for(generation_started.wait(), timeout=1)
        checked_out_during_generation = engine.pool.checkedout()
        release_generation.set()
        await asyncio.wait_for(artwork_task, timeout=1)
    finally:
        release_generation.set()
        await engine.dispose()

    assert checked_out_during_generation == 0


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

    first = await service.get_or_create_podcast_artwork_thumbnail(
        "https://8.8.8.8/art.jpg"
    )
    second = await service.get_or_create_podcast_artwork_thumbnail(
        "https://8.8.8.8/art.jpg"
    )

    assert calls == 1
    assert first == second
    assert first is not None
    assert first[1] == "image/webp"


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
async def test_podcast_artwork_rejects_private_host_without_download(monkeypatch, tmp_path):
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(cover_cache=tmp_path / "cache" / "covers"),
    )

    async def fail_download(_url: str) -> tuple[bytes, str]:
        raise AssertionError("private hosts must not be downloaded")

    monkeypatch.setattr(service, "download_artwork_bytes", fail_download)

    assert await service.get_or_create_podcast_artwork_thumbnail("http://127.0.0.1/a.jpg") is None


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
    assert await service.get_or_create_podcast_artwork_thumbnail(url) is None
    assert calls == 1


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

    class FakeResponse:
        url = source_url
        headers = {"content-type": "image/png"}
        content = image_data

        def raise_for_status(self):
            return None

    class FakeClient:
        def __init__(self, **_kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def get(self, url: str):
            assert url == source_url
            return FakeResponse()

    monkeypatch.setattr(service.httpx, "AsyncClient", FakeClient)

    result = await service.get_or_create_podcast_artwork_thumbnail(source_url)

    assert result is not None
    assert result[1] == "image/webp"


@pytest.mark.asyncio
async def test_podcast_artwork_allows_proxy_fake_ip_domain_resolution(
    monkeypatch, tmp_path
):
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(cover_cache=tmp_path / "cache" / "covers"),
    )

    def fake_getaddrinfo(host, *args, **kwargs):
        assert host == "image.simplecastcdn.com"
        return [(None, None, None, "", ("198.18.1.130", 443))]

    calls = 0

    async def fake_download(url: str) -> tuple[bytes, str]:
        nonlocal calls
        calls += 1
        assert url == "https://image.simplecastcdn.com/art.jpg"
        return _jpeg_bytes(), "image/jpeg"

    monkeypatch.setattr(service.socket, "getaddrinfo", fake_getaddrinfo)
    monkeypatch.setattr(service, "download_artwork_bytes", fake_download)

    result = await service.get_or_create_podcast_artwork_thumbnail(
        "https://image.simplecastcdn.com/art.jpg"
    )

    assert calls == 1
    assert result is not None
    assert result[1] == "image/webp"
    assert service._is_allowed_artwork_url("https://198.18.1.130/art.jpg") is False


@pytest.mark.asyncio
async def test_podcast_artwork_hostname_validation_does_not_block_event_loop(
    monkeypatch, tmp_path
):
    monkeypatch.setattr(
        service,
        "content_paths",
        SimpleNamespace(cover_cache=tmp_path / "cache" / "covers"),
    )
    lookup_started = threading.Event()
    release_lookup = threading.Event()
    heartbeat_ran = threading.Event()
    heartbeat_seen_before_release: list[bool] = []

    def blocking_getaddrinfo(host, *args, **kwargs):
        assert host == "slow.example.com"
        lookup_started.set()
        if not release_lookup.wait(timeout=1):
            raise RuntimeError("test DNS lookup was not released")
        return [(None, None, None, "", ("8.8.8.8", 443))]

    async def fail_download(_url: str) -> tuple[bytes, str]:
        raise ValueError("remote image unavailable")

    def release_lookup_after_heartbeat():
        if lookup_started.wait(timeout=1):
            heartbeat_seen_before_release.append(heartbeat_ran.wait(timeout=0.2))
            release_lookup.set()

    async def mark_heartbeat():
        heartbeat_ran.set()

    monkeypatch.setattr(service.socket, "getaddrinfo", blocking_getaddrinfo)
    monkeypatch.setattr(service, "download_artwork_bytes", fail_download)
    release_thread = threading.Thread(
        target=release_lookup_after_heartbeat, daemon=True
    )
    release_thread.start()

    artwork_task = asyncio.create_task(
        service.get_or_create_podcast_artwork_thumbnail(
            "https://slow.example.com/art.jpg"
        )
    )
    heartbeat_task = asyncio.create_task(mark_heartbeat())
    try:
        await asyncio.wait_for(heartbeat_task, timeout=1)
        assert await asyncio.wait_for(artwork_task, timeout=1) is None
    finally:
        release_lookup.set()
        if not artwork_task.done():
            artwork_task.cancel()
        release_thread.join(timeout=1)

    assert lookup_started.is_set()
    assert heartbeat_seen_before_release == [True]


@pytest.mark.asyncio
async def test_podcast_artwork_rejects_private_redirect(monkeypatch):
    class FakeResponse:
        url = "http://127.0.0.1/private.jpg"
        headers = {"content-type": "image/jpeg"}
        content = _jpeg_bytes()

        def raise_for_status(self):
            return None

    class FakeClient:
        def __init__(self, **_kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def get(self, url: str):
            assert url == "https://example.com/art.jpg"
            return FakeResponse()

    monkeypatch.setattr(service.httpx, "AsyncClient", FakeClient)

    with pytest.raises(ValueError, match="redirect target"):
        await service.download_artwork_bytes("https://example.com/art.jpg")
