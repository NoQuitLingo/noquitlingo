import shutil
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest
from fastapi import HTTPException

from app.api.routers.content_interfaces import podcast_common
from app.api.routers.content_interfaces.podcast import _proxy_image

# Test setup
# We override the podcast download cache for testing to avoid cluttering real content.
TEST_CACHE_DIR = Path("tests/temp_cache")


@pytest.fixture(autouse=True)
def clean_cache():
    """Clean up cache directory before and after tests."""
    with patch(
        "app.api.routers.content_interfaces.podcast_common.settings"
    ) as mock_settings:
        mock_settings.PROXY_URL = None
        mock_settings.SECRET_KEY = "test-secret"
        mock_settings.OUTBOUND_SSL_VERIFY = True
        with patch(
            "app.api.routers.content_interfaces.podcast_common.content_paths"
        ) as mock_paths:
            mock_paths.downloaded_podcasts = TEST_CACHE_DIR

            if TEST_CACHE_DIR.exists():
                shutil.rmtree(TEST_CACHE_DIR)
            TEST_CACHE_DIR.mkdir(parents=True, exist_ok=True)

            yield

            if TEST_CACHE_DIR.exists():
                shutil.rmtree(TEST_CACHE_DIR)


@pytest.mark.asyncio
async def test_proxy_image_cache_miss_then_hit(monkeypatch):
    """Test that image is fetched, cached, and then served from cache."""

    url = "http://example.com/image.jpg"
    dummy_content = b"\xff\xd8\xff\xe0\x00\x10JFIF"  # Fake JPEG header
    calls = []

    async def fake_download(source_url: str) -> tuple[bytes, str]:
        calls.append(source_url)
        return dummy_content, "image/jpeg"

    monkeypatch.setattr(podcast_common, "download_artwork_bytes", fake_download)

    response = await _proxy_image(url)

    assert response.status_code == 200
    assert "image.jpg" in response.headers["content-disposition"]
    assert calls == [url]

    import hashlib

    url_hash = hashlib.md5(url.encode("utf-8")).hexdigest()
    expected_path = TEST_CACHE_DIR / f"{url_hash}.jpg"
    assert expected_path.exists()
    assert expected_path.read_bytes() == dummy_content

    response2 = await _proxy_image(url)

    assert str(response2.path) == str(expected_path)
    assert calls == [url]


@pytest.mark.asyncio
async def test_proxy_image_invalid_url():
    """Test validation."""
    with pytest.raises(HTTPException) as exc:
        await _proxy_image("ftp://bad-protocol.com")
    assert exc.value.status_code == 400


@pytest.mark.asyncio
async def test_proxy_image_upstream_404(monkeypatch):
    """Test upstream 404 handling."""
    url = "http://example.com/notfound.jpg"
    request = httpx.Request("GET", url)
    response = httpx.Response(404, request=request)

    async def fake_download(_source_url: str) -> tuple[bytes, str]:
        raise httpx.HTTPStatusError(
            "upstream returned 404",
            request=request,
            response=response,
        )

    monkeypatch.setattr(podcast_common, "download_artwork_bytes", fake_download)

    with pytest.raises(HTTPException) as exc:
        await _proxy_image(url)
    assert exc.value.status_code == 404
