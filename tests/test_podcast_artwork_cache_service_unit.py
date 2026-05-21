from io import BytesIO
from types import SimpleNamespace

import pytest
from PIL import Image

from app.services.content import podcast_artwork_cache_service as service


def _jpeg_bytes() -> bytes:
    output = BytesIO()
    Image.new("RGB", (900, 900), "yellow").save(output, format="JPEG")
    return output.getvalue()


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
