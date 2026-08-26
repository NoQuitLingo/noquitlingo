"""Regression tests for podcast download HEAD/GET routes.

Mirrors the contracts covered by `test_podcast_download_routes_unit.py`
but with the original brittle MagicMock-based approach updated to the
cache-aware shape: cache admission is refused so the legacy pass-through
path runs, and the upstream HEAD probe goes through GET-with-Range
(`bytes=0-0`).
"""

from unittest.mock import AsyncMock, MagicMock, patch

import socket

import pytest

from app.services.content.podcast import podcast_outbound, url_policy


@pytest.fixture(autouse=True)
def bypass_audio_dns(monkeypatch):
    def fake_dns(_hostname):
        return [
            (
                socket.AF_INET,
                socket.SOCK_STREAM,
                socket.IPPROTO_TCP,
                "",
                ("93.184.216.34", 0),
            )
        ]

    async def fake_resolve(value, **kwargs):
        return await url_policy.resolve_podcast_url(
            value,
            resolver=fake_dns,
            **kwargs,
        )

    monkeypatch.setattr(podcast_outbound, "resolve_podcast_url", fake_resolve)


@pytest.mark.asyncio
async def test_download_endpoint_range_header():
    """The download endpoint forwards client Range to upstream on a cache miss."""

    with (
        patch(
            "app.services.content.podcast.podcast_service.podcast_service.get_episode_audio_url",
            AsyncMock(return_value="http://example.com/audio.mp3"),
        ),
        patch(
            "app.services.content.podcast.podcast_upstream.httpx.AsyncClient"
        ) as MockClient,
    ):
        mock_client_instance = MockClient.return_value

        mock_response = MagicMock()
        mock_response.status_code = 206
        mock_response.headers = {
            "Content-Length": "100",
            "Content-Range": "bytes 0-99/1000",
            "Content-Type": "audio/mpeg",
        }

        async def async_gen(chunk_size=None):
            yield b"fake_audio_data"

        mock_response.aiter_raw = async_gen
        mock_response.aclose = AsyncMock()

        mock_request_obj = MagicMock()
        mock_client_instance.build_request.return_value = mock_request_obj
        mock_client_instance.send = AsyncMock(return_value=mock_response)
        mock_client_instance.aclose = AsyncMock()

        from app.api.routers.content_interfaces.podcast_download_routes import (
            download_episode,
        )
        from fastapi import Request

        mock_request = MagicMock(spec=Request)
        mock_request.headers = {"range": "bytes=0-99"}
        mock_db = MagicMock()

        response = await download_episode(
            episode_id=1,
            request=mock_request,
            user_id="test_user",
            db=mock_db,
        )

        call_args = mock_client_instance.build_request.call_args
        headers_passed = call_args.kwargs.get("headers")
        assert headers_passed is not None
        assert "User-Agent" in headers_passed
        assert "Mozilla/5.0" in headers_passed["User-Agent"]
        assert headers_passed["Range"] == "bytes=0-99"

        assert response.status_code == 206
        assert response.headers["Content-Range"] == "bytes 0-99/1000"
        assert response.headers["Accept-Ranges"] == "bytes"
        body = [chunk async for chunk in response.body_iterator]
        assert b"fake_audio_data" in body


@pytest.mark.asyncio
async def test_download_head_endpoint_headers():
    """HEAD probes upstream via GET with `Range: bytes=0-0` (SOCKS5+CloudFront
    refuse no-Range requests in production) and forwards the User-Agent."""

    with (
        patch(
            "app.services.content.podcast.podcast_service.podcast_service.get_episode_audio_url",
            AsyncMock(return_value="http://example.com/audio.mp3"),
        ),
        patch(
            "app.services.content.podcast.podcast_upstream.httpx.AsyncClient"
        ) as MockClient,
    ):
        mock_client_instance = MockClient.return_value

        mock_response = MagicMock()
        mock_response.status_code = 206
        mock_response.headers = {
            "Content-Length": "1",
            "Content-Range": "bytes 0-0/12345",
            "Content-Type": "audio/mpeg",
        }
        mock_response.aclose = AsyncMock()

        mock_client_instance.build_request.return_value = MagicMock()
        mock_client_instance.send = AsyncMock(return_value=mock_response)
        mock_client_instance.aclose = AsyncMock()

        from app.api.routers.content_interfaces.podcast_download_routes import (
            download_episode_head,
        )

        await download_episode_head(
            episode_id=1,
            user_id="test_user",
            db=MagicMock(),
        )

        call_args = mock_client_instance.build_request.call_args
        headers_passed = call_args.kwargs.get("headers")

        assert headers_passed is not None
        assert "User-Agent" in headers_passed
        assert "Mozilla/5.0" in headers_passed["User-Agent"]
        assert headers_passed["Range"] == "bytes=0-0"
