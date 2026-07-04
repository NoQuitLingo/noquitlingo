from types import SimpleNamespace

import httpx
import pytest
from fastapi import HTTPException

from app.api.routers.content_interfaces import podcast_download_routes as router
from app.services.content.podcast import podcast_upstream


def test_download_routes_accept_query_token_auth():
    download_user_dep = getattr(router, "get_podcast_download_user_id", None)
    assert download_user_dep is not None
    download_routes = [
        route
        for route in router.router.routes
        if getattr(route, "path", "") == "/episode/{episode_id}/download"
    ]

    assert len(download_routes) == 2
    for route in download_routes:
        dependencies = [dependency.call for dependency in route.dependant.dependencies]
        assert download_user_dep in dependencies


def test_download_routes_use_media_token_aware_auth():
    download_user_dep = getattr(router, "get_podcast_download_user_id", None)
    assert download_user_dep is not None

    download_routes = [
        route
        for route in router.router.routes
        if getattr(route, "path", "") == "/episode/{episode_id}/download"
    ]

    assert len(download_routes) == 2
    for route in download_routes:
        dependencies = [dependency.call for dependency in route.dependant.dependencies]
        assert download_user_dep in dependencies


@pytest.mark.asyncio
async def test_download_media_token_is_episode_scoped(monkeypatch):
    create_token = getattr(router, "create_podcast_playback_token", None)
    download_user_dep = getattr(router, "get_podcast_download_user_id", None)
    assert create_token is not None
    assert download_user_dep is not None

    async def fake_get_user_by_id(db, user_id):
        return SimpleNamespace(id=user_id, is_active=True)

    monkeypatch.setattr(router, "get_user_by_id", fake_get_user_by_id)

    media_token, _expires_at = create_token(user_id="7", episode_id=42)

    user_id = await download_user_dep(
        episode_id=42,
        authorization_token=None,
        token_query=None,
        access_token_query=None,
        media_token=media_token,
        refresh_token_cookie=None,
        db=object(),
    )
    assert user_id == "7"

    with pytest.raises(HTTPException):
        await download_user_dep(
            episode_id=43,
            authorization_token=None,
            token_query=None,
            access_token_query=None,
            media_token=media_token,
            refresh_token_cookie=None,
            db=object(),
        )


@pytest.mark.asyncio
async def test_batch_playback_tokens_are_episode_scoped(monkeypatch):
    batch_token_endpoint = getattr(router, "get_podcast_playback_tokens", None)
    download_user_dep = getattr(router, "get_podcast_download_user_id", None)
    assert batch_token_endpoint is not None
    assert download_user_dep is not None

    async def fake_audio_url(db, episode_id):
        return f"https://cdn.example.com/{episode_id}.mp3"

    async def fake_get_user_by_id(db, user_id):
        return SimpleNamespace(id=user_id, is_active=True)

    monkeypatch.setattr(router.podcast_service, "get_episode_audio_url", fake_audio_url)
    monkeypatch.setattr(router, "get_user_by_id", fake_get_user_by_id)

    response = await batch_token_endpoint(
        router.PodcastPlaybackTokenBatchRequest(episode_ids=[42, 43, 42]),
        user_id="7",
        db=object(),
    )

    assert [item.episode_id for item in response.tokens] == [42, 43]
    token_by_episode = {item.episode_id: item.media_token for item in response.tokens}

    assert await download_user_dep(
        episode_id=42,
        authorization_token=None,
        token_query=None,
        access_token_query=None,
        media_token=token_by_episode[42],
        refresh_token_cookie=None,
        db=object(),
    ) == "7"
    with pytest.raises(HTTPException):
        await download_user_dep(
            episode_id=43,
            authorization_token=None,
            token_query=None,
            access_token_query=None,
            media_token=token_by_episode[42],
            refresh_token_cookie=None,
            db=object(),
        )


@pytest.mark.asyncio
async def test_download_media_token_accepts_local_profile_subject():
    create_token = getattr(router, "create_podcast_playback_token", None)
    download_user_dep = getattr(router, "get_podcast_download_user_id", None)
    assert create_token is not None
    assert download_user_dep is not None

    media_token, _expires_at = create_token(
        user_id="local:local-profile-1",
        episode_id=42,
    )

    user_id = await download_user_dep(
        episode_id=42,
        authorization_token=None,
        token_query=None,
        access_token_query=None,
        media_token=media_token,
        refresh_token_cookie=None,
        db=object(),
    )

    assert user_id == "local:local-profile-1"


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
    stream_response = _FakeStreamResponse()
    send_results = []
    requests = []
    instances = []

    def __init__(self, **kwargs):
        self.kwargs = kwargs
        self.closed = False
        self.requests = []
        _FakeClient.instances.append(self)

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    def build_request(self, method, url, headers=None):
        return {"method": method, "url": url, "headers": headers}

    async def send(self, req, stream=True):
        self.requests.append(req)
        _FakeClient.requests.append(req)
        if _FakeClient.send_results:
            result = _FakeClient.send_results.pop(0)
        else:
            result = _FakeClient.stream_response
        if isinstance(result, BaseException):
            raise result
        return result

    async def aclose(self):
        self.closed = True


def _patch_httpx(monkeypatch):
    _FakeClient.stream_response = _FakeStreamResponse()
    _FakeClient.send_results = []
    _FakeClient.requests = []
    _FakeClient.instances = []
    monkeypatch.setattr(podcast_upstream.httpx, "AsyncClient", _FakeClient)
    monkeypatch.setattr(podcast_upstream, "PODCAST_RETRY_DELAYS", (0, 0))

    # Existing tests exercise the pass-through path. Force cache misses and
    # suppress the background download task so assertions stay focused on the
    # streaming response.
    def _cache_miss(episode_id):
        return False

    async def _ignore_background_download(*args, **kwargs):
        return None

    monkeypatch.setattr(router.podcast_file_store, "is_complete", _cache_miss)
    monkeypatch.setattr(
        router.podcast_file_store,
        "need_download",
        _ignore_background_download,
    )


@pytest.mark.asyncio
async def test_download_episode_head_paths(monkeypatch):
    _patch_httpx(monkeypatch)

    async def fake_audio_url(db, episode_id):
        return None if episode_id == 0 else "https://a.mp3"

    monkeypatch.setattr(router.podcast_service, "get_episode_audio_url", fake_audio_url)

    with pytest.raises(HTTPException) as exc:
        await router.download_episode_head(0, user_id="u1", db=object())
    assert exc.value.status_code == 404

    _FakeClient.send_results = [
        _FakeStreamResponse(
            status_code=206,
            headers={
                "Content-Length": "1",
                "Content-Range": "bytes 0-0/123",
                "Content-Type": "audio/mp3",
                "Accept-Ranges": "bytes",
            },
        )
    ]
    resp = await router.download_episode_head(1, user_id="u1", db=object())
    assert resp.headers["Content-Length"] == "123"
    assert resp.headers["Content-Type"] == "audio/mp3"
    assert resp.headers["Content-Range"] == "bytes 0-0/123"
    assert _FakeClient.requests[0]["headers"]["Range"] == "bytes=0-0"

    _FakeClient.send_results = [
        _FakeStreamResponse(
            status_code=206,
            headers={"Content-Length": "1", "Content-Range": "bytes 0-0/*"},
        )
    ]
    with pytest.raises(HTTPException) as metadata_exc:
        await router.download_episode_head(1, user_id="u1", db=object())
    assert metadata_exc.value.status_code == 502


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
    assert _FakeClient.requests[-1]["headers"]["Range"] == "bytes=0-99"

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


@pytest.mark.asyncio
async def test_download_episode_miss_does_not_start_background_download(monkeypatch):
    async def fake_audio_url(db, episode_id):
        return "https://cdn.example.com/audio/episode.mp3"

    async def fake_need_download(episode_id, upstream_url):
        raise AssertionError("cache miss should use the current stream only")

    async def fake_passthrough(*, episode_id, upstream_audio_url, client_range_header):
        return SimpleNamespace(passthrough=True)

    def fail_create_task(coro, *args, **kwargs):
        coro.close()
        raise AssertionError("cache miss should not spawn a background download")

    monkeypatch.setattr(router.podcast_service, "get_episode_audio_url", fake_audio_url)
    monkeypatch.setattr(router.podcast_file_store, "is_complete", lambda _episode_id: False)
    monkeypatch.setattr(router.podcast_file_store, "need_download", fake_need_download)
    monkeypatch.setattr(router, "_passthrough_response", fake_passthrough)
    monkeypatch.setattr(router.asyncio, "create_task", fail_create_task)

    response = await router.download_episode(
        42,
        SimpleNamespace(headers={}),
        user_id="u1",
        db=object(),
    )

    assert response.passthrough is True


@pytest.mark.asyncio
async def test_download_episode_normalizes_spotify_megaphone_tracking_url(monkeypatch):
    _patch_httpx(monkeypatch)

    async def fake_audio_url(db, episode_id):
        return (
            "https://prfx.byspotify.com/e/pscrb.fm/rss/p/claritaspod.com/"
            "measure/traffic.megaphone.fm/SIXMSB8901989881.mp3"
        )

    monkeypatch.setattr(router.podcast_service, "get_episode_audio_url", fake_audio_url)

    resp = await router.download_episode(
        22318, SimpleNamespace(headers={}), user_id="u1", db=object()
    )

    assert resp.status_code == 200
    chunks = []
    async for chunk in resp.body_iterator:
        chunks.append(chunk)

    assert _FakeClient.requests[0]["url"] == (
        "https://traffic.megaphone.fm/SIXMSB8901989881.mp3"
    )


@pytest.mark.asyncio
async def test_download_episode_forwards_range_when_tracking_url_is_normalized(
    monkeypatch,
):
    _patch_httpx(monkeypatch)
    monkeypatch.setattr(podcast_upstream.settings, "PROXY_URL", "socks5://127.0.0.1:1080")

    async def fake_audio_url(db, episode_id):
        return (
            "https://prfx.byspotify.com/e/rss/p/measure/"
            "traffic.megaphone.fm/SIXMSB8901989881.mp3"
        )

    monkeypatch.setattr(router.podcast_service, "get_episode_audio_url", fake_audio_url)

    await router.download_episode(
        22318,
        SimpleNamespace(headers={"range": "bytes=100-199"}),
        user_id="u1",
        db=object(),
    )

    assert _FakeClient.requests[0]["url"] == (
        "https://traffic.megaphone.fm/SIXMSB8901989881.mp3"
    )
    assert _FakeClient.requests[0]["headers"]["Range"] == "bytes=100-199"
    assert _FakeClient.instances[0].kwargs["proxy"] is None


@pytest.mark.asyncio
async def test_download_episode_leaves_unrelated_audio_url_unchanged(monkeypatch):
    _patch_httpx(monkeypatch)

    async def fake_audio_url(db, episode_id):
        return "https://cdn.example.com/audio/episode.mp3?keep=1"

    monkeypatch.setattr(router.podcast_service, "get_episode_audio_url", fake_audio_url)

    resp = await router.download_episode(
        1, SimpleNamespace(headers={}), user_id="u1", db=object()
    )

    chunks = []
    async for chunk in resp.body_iterator:
        chunks.append(chunk)

    assert _FakeClient.requests[0]["url"] == (
        "https://cdn.example.com/audio/episode.mp3?keep=1"
    )


@pytest.mark.asyncio
async def test_download_episode_no_range_sends_upstream_range_immediately(monkeypatch):
    """SOCKS5 + CloudFront refuses no-Range requests in production.

    The route therefore must always send a Range header upstream, even when
    the client did not, and downgrade an upstream 206 to a 200 for the client.
    """
    _patch_httpx(monkeypatch)

    async def fake_audio_url(db, episode_id):
        return "https://cdn.example.com/audio/episode.mp3"

    monkeypatch.setattr(router.podcast_service, "get_episode_audio_url", fake_audio_url)
    _FakeClient.stream_response = _FakeStreamResponse(
        status_code=206,
        headers={
            "Content-Length": "1000",
            "Content-Range": "bytes 0-999/2048",
            "Content-Type": "audio/mpeg",
        },
        chunks=[b"x"],
    )

    resp = await router.download_episode(
        1, SimpleNamespace(headers={}), user_id="u1", db=object()
    )

    # Upstream was called with a Range header.
    assert len(_FakeClient.requests) == 1
    assert _FakeClient.requests[0]["headers"]["Range"] == "bytes=0-"

    # 206 from upstream is downgraded to 200 for the no-Range client.
    assert resp.status_code == 200
    assert resp.headers["Content-Length"] == "2048"
    assert "Content-Range" not in resp.headers
    assert resp.headers["Content-Disposition"] == 'attachment; filename="episode_1.mp3"'
    assert resp.headers["Accept-Ranges"] == "bytes"
    assert resp.headers["X-Accel-Buffering"] == "no"


@pytest.mark.asyncio
async def test_download_episode_no_range_consumes_normalized_upstream_chunks(
    monkeypatch,
):
    _patch_httpx(monkeypatch)

    async def fake_audio_url(db, episode_id):
        return (
            "https://prfx.byspotify.com/e/rss/p/measure/"
            "traffic.megaphone.fm/SIXMSB8901989881.mp3"
        )

    monkeypatch.setattr(router.podcast_service, "get_episode_audio_url", fake_audio_url)
    _FakeClient.stream_response = _FakeStreamResponse(
        status_code=200, headers={}, chunks=[b"x", b"y"]
    )

    resp = await router.download_episode(
        22318, SimpleNamespace(headers={}), user_id="u1", db=object()
    )

    chunks = []
    async for chunk in resp.body_iterator:
        chunks.append(chunk)

    assert chunks == [b"x", b"y"]
    assert _FakeClient.requests[0]["url"] == (
        "https://traffic.megaphone.fm/SIXMSB8901989881.mp3"
    )
    assert _FakeClient.requests[0]["headers"]["Range"].startswith("bytes=0-")
    assert _FakeClient.instances[0].closed is True


@pytest.mark.asyncio
async def test_download_episode_no_range_passes_through_upstream_200(monkeypatch):
    """When upstream ignores Range and returns 200, forward the full body."""
    _patch_httpx(monkeypatch)

    async def fake_audio_url(db, episode_id):
        return "https://cdn.example.com/audio/episode.mp3"

    monkeypatch.setattr(router.podcast_service, "get_episode_audio_url", fake_audio_url)
    _FakeClient.stream_response = _FakeStreamResponse(
        status_code=200,
        headers={"Content-Length": "8"},
        chunks=[b"full", b"body"],
    )

    resp = await router.download_episode(
        1, SimpleNamespace(headers={}), user_id="u1", db=object()
    )

    chunks = []
    async for chunk in resp.body_iterator:
        chunks.append(chunk)

    assert resp.status_code == 200
    assert resp.headers["Content-Length"] == "8"
    assert chunks == [b"full", b"body"]
    assert len(_FakeClient.requests) == 1
    assert _FakeClient.requests[0]["headers"]["Range"] == "bytes=0-"


@pytest.mark.asyncio
async def test_download_episode_retries_transient_pre_header_failure(monkeypatch):
    _patch_httpx(monkeypatch)

    async def fake_audio_url(db, episode_id):
        return "https://a.mp3?token=secret"

    monkeypatch.setattr(router.podcast_service, "get_episode_audio_url", fake_audio_url)
    _FakeClient.send_results = [
        httpx.ConnectError("temporary connect failure"),
        _FakeStreamResponse(
            status_code=206,
            headers={"Content-Length": "2", "Content-Range": "bytes 0-1/2"},
            chunks=[b"ok"],
        ),
    ]

    req = SimpleNamespace(headers={"range": "bytes=0-99"})
    resp = await router.download_episode(1, req, user_id="u1", db=object())

    assert resp.status_code == 206
    assert len(_FakeClient.requests) == 2
    assert [call["headers"]["Range"] for call in _FakeClient.requests] == [
        "bytes=0-99",
        "bytes=0-99",
    ]
    assert _FakeClient.instances[0].closed is True

    chunks = []
    async for chunk in resp.body_iterator:
        chunks.append(chunk)
    assert chunks == [b"ok"]
    assert _FakeClient.instances[1].closed is True


@pytest.mark.asyncio
async def test_download_episode_exhausted_errors_map_to_http_status(monkeypatch):
    _patch_httpx(monkeypatch)

    async def fake_audio_url(db, episode_id):
        return "https://a.mp3"

    monkeypatch.setattr(router.podcast_service, "get_episode_audio_url", fake_audio_url)

    _FakeClient.send_results = [
        httpx.RemoteProtocolError("no response"),
        httpx.RemoteProtocolError("no response"),
        httpx.RemoteProtocolError("no response"),
    ]
    with pytest.raises(HTTPException) as protocol_exc:
        await router.download_episode(
            1,
            SimpleNamespace(headers={"range": "bytes=0-99"}),
            user_id="u1",
            db=object(),
        )
    assert protocol_exc.value.status_code == 502

    _FakeClient.send_results = [
        httpx.ReadTimeout("slow upstream"),
        httpx.ReadTimeout("slow upstream"),
        httpx.ReadTimeout("slow upstream"),
    ]
    with pytest.raises(HTTPException) as timeout_exc:
        await router.download_episode(
            1,
            SimpleNamespace(headers={"range": "bytes=0-99"}),
            user_id="u1",
            db=object(),
        )
    assert timeout_exc.value.status_code == 504


@pytest.mark.asyncio
async def test_download_episode_iterator_cancellation_closes_upstream(monkeypatch):
    _patch_httpx(monkeypatch)

    async def fake_audio_url(db, episode_id):
        return "https://a.mp3"

    monkeypatch.setattr(router.podcast_service, "get_episode_audio_url", fake_audio_url)
    upstream = _FakeStreamResponse(status_code=200, headers={}, chunks=[b"a", b"b"])
    _FakeClient.send_results = [upstream]

    resp = await router.download_episode(
        1, SimpleNamespace(headers={}), user_id="u1", db=object()
    )
    assert await resp.body_iterator.__anext__() == b"a"
    await resp.body_iterator.aclose()

    assert upstream.closed is True
    assert _FakeClient.instances[0].closed is True


def test_download_episode_log_url_redaction():
    redacted = podcast_upstream.redact_url_for_log(
        "https://example.com/audio.mp3?token=abc&X-Amz-Signature=sig&keep=1#frag"
    )

    assert "abc" not in redacted
    assert "sig" not in redacted
    assert "token=%3Credacted%3E" in redacted
    assert "X-Amz-Signature=%3Credacted%3E" in redacted
    assert "keep=1" in redacted
    assert "frag" not in redacted
