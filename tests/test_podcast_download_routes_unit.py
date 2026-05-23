import sys
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.api.routers.content_interfaces import podcast_download_routes as router


def test_download_routes_accept_query_token_auth():
    from app.api.deps.auth import get_current_user_id_with_access_or_refresh

    download_routes = [
        route
        for route in router.router.routes
        if getattr(route, "path", "") == "/episode/{episode_id}/download"
    ]

    assert len(download_routes) == 2
    for route in download_routes:
        dependencies = [dependency.call for dependency in route.dependant.dependencies]
        assert get_current_user_id_with_access_or_refresh in dependencies


class _FakeHeadResponse:
    def __init__(self, headers=None):
        self.headers = headers or {}


class _FakeStreamResponse:
    def __init__(self, status_code=200, headers=None, chunks=None):
        self.status_code = status_code
        self.headers = headers or {}
        self._chunks = chunks or [b"a", b"b"]
        self.closed = False

    async def aiter_bytes(self, chunk_size=65536):
        for chunk in self._chunks:
            yield chunk

    async def aclose(self):
        self.closed = True


class _FakeClient:
    head_error = False
    stream_response = _FakeStreamResponse()

    def __init__(self, **kwargs):
        self.kwargs = kwargs
        self.closed = False

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def head(self, url):
        if _FakeClient.head_error:
            raise RuntimeError("head failed")
        return _FakeHeadResponse(
            headers={"content-length": "123", "content-type": "audio/mp3"}
        )

    def build_request(self, method, url, headers=None):
        return {"method": method, "url": url, "headers": headers}

    async def send(self, req, stream=True):
        return _FakeClient.stream_response

    async def aclose(self):
        self.closed = True


def _patch_httpx(monkeypatch):
    monkeypatch.setitem(sys.modules, "httpx", SimpleNamespace(AsyncClient=_FakeClient))


@pytest.mark.asyncio
async def test_download_episode_head_paths(monkeypatch):
    _patch_httpx(monkeypatch)

    async def fake_audio_url(db, episode_id):
        return None if episode_id == 0 else "https://a.mp3"

    monkeypatch.setattr(router.podcast_service, "get_episode_audio_url", fake_audio_url)

    with pytest.raises(HTTPException) as exc:
        await router.download_episode_head(0, user_id="u1", db=object())
    assert exc.value.status_code == 404

    _FakeClient.head_error = False
    resp = await router.download_episode_head(1, user_id="u1", db=object())
    assert resp.headers["Content-Length"] == "123"
    assert resp.headers["Content-Type"] == "audio/mp3"

    _FakeClient.head_error = True
    fallback = await router.download_episode_head(1, user_id="u1", db=object())
    assert fallback.headers["Content-Length"] == "0"
    assert fallback.headers["Content-Type"] == "audio/mpeg"


@pytest.mark.asyncio
async def test_download_episode_streaming_and_content_type_fallback(monkeypatch):
    _patch_httpx(monkeypatch)

    async def fake_audio_url(db, episode_id):
        if episode_id == 0:
            return None
        if episode_id == 2:
            return "https://a.m4a"
        if episode_id == 3:
            return "https://a.ogg"
        return "https://a.mp3"

    monkeypatch.setattr(router.podcast_service, "get_episode_audio_url", fake_audio_url)

    req = SimpleNamespace(headers={"range": "bytes=0-99"})
    with pytest.raises(HTTPException):
        await router.download_episode(0, req, user_id="u1", db=object())

    _FakeClient.stream_response = _FakeStreamResponse(
        status_code=206,
        headers={
            "Content-Length": "2",
            "Content-Range": "bytes 0-1/2",
            "Content-Type": "audio/mpeg",
        },
        chunks=[b"x", b"y"],
    )
    resp = await router.download_episode(1, req, user_id="u1", db=object())
    assert resp.status_code == 206
    assert resp.headers["Content-Range"] == "bytes 0-1/2"
    assert resp.media_type == "audio/mpeg"

    # Ensure iterator closes upstream response/client.
    out = []
    async for chunk in resp.body_iterator:
        out.append(chunk)
    assert out == [b"x", b"y"]

    _FakeClient.stream_response = _FakeStreamResponse(
        status_code=200, headers={}, chunks=[b"m4a"]
    )
    resp_m4a = await router.download_episode(
        2, SimpleNamespace(headers={}), user_id="u1", db=object()
    )
    assert resp_m4a.media_type == "audio/mp4"

    _FakeClient.stream_response = _FakeStreamResponse(
        status_code=200, headers={}, chunks=[b"ogg"]
    )
    resp_ogg = await router.download_episode(
        3, SimpleNamespace(headers={}), user_id="u1", db=object()
    )
    assert resp_ogg.media_type == "audio/ogg"
