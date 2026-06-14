from io import BytesIO
from types import SimpleNamespace

import pytest
from PIL import Image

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
