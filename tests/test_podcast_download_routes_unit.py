import asyncio
import ipaddress
import logging
import socket
from contextlib import asynccontextmanager
from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI, HTTPException

from app.api.routers.content_interfaces import podcast_download_routes as router
from app.app_factory import register_exception_handlers
from app.config import settings
from app.services.content.podcast import podcast_outbound
from app.services.content.podcast import podcast_slice_proxy
from app.services.content.podcast import podcast_upstream
from app.services.content.podcast import url_policy


class _Session:
    async def connection(self):
        return object()


@asynccontextmanager
async def _session_context():
    yield _Session()


def _session_factory():
    return _session_context()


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


def _patch_internal_media_identity(
    monkeypatch,
    audio_url: str,
    *,
    enclosure_length: int | None = 2_097_152,
):
    normalized_url = podcast_upstream.normalize_podcast_audio_url(audio_url)

    async def fake_resolver(db, episode_id):
        return podcast_slice_proxy.PodcastMediaIdentity(
            episode_id=episode_id,
            upstream_audio_url=normalized_url,
            enclosure_length=enclosure_length,
            revision=podcast_slice_proxy.build_media_revision(
                episode_id,
                normalized_url,
                enclosure_length=enclosure_length,
            ),
        )

    monkeypatch.setattr(router, "resolve_podcast_media_identity", fake_resolver)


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


def test_internal_routes_reject_untrusted_network_callers():
    for route in router.internal_router.routes:
        dependency_calls = [
            dependency.call for dependency in route.dependant.dependencies
        ]
        assert router.require_trusted_podcast_proxy in dependency_calls

    router.require_trusted_podcast_proxy(
        SimpleNamespace(client=SimpleNamespace(host="172.18.0.4"))
    )
    router.require_trusted_podcast_proxy(
        SimpleNamespace(client=SimpleNamespace(host="127.0.0.1"))
    )

    with pytest.raises(HTTPException) as public_exc:
        router.require_trusted_podcast_proxy(
            SimpleNamespace(client=SimpleNamespace(host="203.0.113.9"))
        )
    assert public_exc.value.status_code == 403

    with pytest.raises(HTTPException) as missing_exc:
        router.require_trusted_podcast_proxy(SimpleNamespace(client=None))
    assert missing_exc.value.status_code == 403


def test_media_revision_includes_stable_enclosure_length():
    first = podcast_slice_proxy.build_media_revision(
        42,
        "https://cdn.example.com/audio.mp3?token=first",
        enclosure_length=2_097_152,
    )
    refreshed_token = podcast_slice_proxy.build_media_revision(
        42,
        "https://cdn.example.com/audio.mp3?token=second",
        enclosure_length=2_097_152,
    )
    replaced_enclosure = podcast_slice_proxy.build_media_revision(
        42,
        "https://cdn.example.com/audio.mp3?token=second",
        enclosure_length=3_145_728,
    )

    assert first == refreshed_token
    assert first != replaced_enclosure


@pytest.mark.asyncio
async def test_media_identity_resolver_owns_normalization_and_revision(monkeypatch):
    async def fake_media_source(db, episode_id):
        assert db is not None
        assert episode_id == 42
        return SimpleNamespace(
            audio_url=(
                "https://prfx.byspotify.com/e/traffic.megaphone.fm/episode.mp3"
                "?token=rotating"
            ),
            file_size=2_097_152,
        )

    monkeypatch.setattr(
        podcast_slice_proxy.podcast_service,
        "get_episode_media_source",
        fake_media_source,
    )

    identity = await podcast_slice_proxy.resolve_podcast_media_identity(
        object(),
        42,
    )

    assert identity is not None
    assert identity.upstream_audio_url == ("https://traffic.megaphone.fm/episode.mp3")
    assert identity.enclosure_length == 2_097_152
    assert identity.revision == podcast_slice_proxy.build_media_revision(
        42,
        identity.upstream_audio_url,
        enclosure_length=2_097_152,
    )


def test_device_cache_tag_binds_the_publisher_resource_and_strong_version():
    def tag(url="https://publisher.example/episode.mp3", *, etag='"v1"', **headers):
        response = httpx.Response(
            206,
            headers={"ETag": etag, **headers},
            extensions={"podcast_logical_media_url": url},
        )
        return podcast_slice_proxy.podcast_device_cache_tag(response)

    original = tag()
    assert original is not None
    assert original == tag(Vary="Accept-Encoding")
    assert original != tag("https://other.example/episode.mp3")
    assert original != tag(etag='"v2"')
    assert tag(etag='W/"v1"') is None
    assert tag(**{"Cache-Control": "max-age=60, No-Store"}) is None
    assert tag(Vary="Cookie") is None


def test_slice_validation_rejects_short_non_eof_response():
    requested = podcast_slice_proxy.parse_podcast_slice_range("bytes=1048576-2097151")

    with pytest.raises(podcast_slice_proxy.PodcastSliceUpstreamError):
        podcast_slice_proxy.validate_podcast_slice_response(
            requested=requested,
            status_code=206,
            content_range="bytes 1048576-1572863/3145728",
            content_length=str(512 * 1024),
        )


def test_slice_validation_accepts_short_final_slice_only_at_eof():
    requested = podcast_slice_proxy.parse_podcast_slice_range("bytes=1048576-2097151")

    validated = podcast_slice_proxy.validate_podcast_slice_response(
        requested=requested,
        status_code=206,
        content_range="bytes 1048576-1572863/1572864",
        content_length=str(512 * 1024),
    )

    assert validated.end == 1_572_863


def test_slice_validation_rejects_encoded_byte_range_response():
    requested = podcast_slice_proxy.parse_podcast_slice_range("bytes=0-1048575")

    with pytest.raises(podcast_slice_proxy.PodcastSliceUpstreamError):
        podcast_slice_proxy.validate_podcast_slice_response(
            requested=requested,
            status_code=206,
            content_range="bytes 0-1048575/2097152",
            content_length=str(1024 * 1024),
            content_encoding="gzip",
        )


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
        session_factory=_session_factory,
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
            session_factory=_session_factory,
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

    assert (
        await download_user_dep(
            episode_id=42,
            authorization_token=None,
            token_query=None,
            access_token_query=None,
            media_token=token_by_episode[42],
            refresh_token_cookie=None,
            session_factory=_session_factory,
        )
        == "7"
    )
    with pytest.raises(HTTPException):
        await download_user_dep(
            episode_id=43,
            authorization_token=None,
            token_query=None,
            access_token_query=None,
            media_token=token_by_episode[42],
            refresh_token_cookie=None,
            session_factory=_session_factory,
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
        session_factory=_session_factory,
    )

    assert user_id == "local:local-profile-1"


@pytest.mark.asyncio
async def test_internal_authorization_preserves_policy_reason_for_nginx(monkeypatch):
    async def insecure_source(*args):
        return SimpleNamespace(
            audio_url="http://cdn.example.com/audio.mp3", file_size=100
        )

    monkeypatch.setattr(
        router.podcast_service, "get_episode_media_source", insecure_source
    )
    with pytest.raises(router.InsecurePodcastAudioError) as exc:
        await router.authorize_episode_media(42, user_id="7", db=object())
    assert exc.value.status_code == 403
    assert exc.value.headers["X-Podcast-Error-Code"] == "insecure_audio_source"


@pytest.mark.asyncio
async def test_internal_authorize_returns_stable_media_revision(monkeypatch):
    _patch_internal_media_identity(
        monkeypatch,
        "https://cdn.example.com/audio.mp3?token=rotating",
    )

    response = await router.authorize_episode_media(
        42,
        user_id="7",
        db=object(),
    )

    assert response.status_code == 204
    revision = response.headers["X-Media-Revision"]
    assert revision == podcast_slice_proxy.build_media_revision(
        42,
        "https://cdn.example.com/audio.mp3?token=refreshed",
        enclosure_length=2_097_152,
    )
    assert revision != podcast_slice_proxy.build_media_revision(
        43,
        "https://cdn.example.com/audio.mp3?token=rotating",
        enclosure_length=2_097_152,
    )
    assert "rotating" not in revision


@pytest.mark.asyncio
async def test_internal_authorize_restores_media_token_from_original_uri(monkeypatch):
    async def fake_get_user_by_id(db, user_id):
        return SimpleNamespace(id=user_id, is_active=True)

    monkeypatch.setattr(router, "get_user_by_id", fake_get_user_by_id)
    media_token, _expires_at = router.create_podcast_playback_token(
        user_id="7",
        episode_id=42,
    )

    user_id = await router.get_podcast_internal_authorization_user_id(
        episode_id=42,
        original_uri=("/api/podcast/episode/42/download?media_token=" + media_token),
        authorization_token=None,
        local_profile_id=None,
        refresh_token_cookie=None,
        session_factory=_session_factory,
    )

    assert user_id == "7"


@pytest.mark.asyncio
async def test_disabled_relay_denies_a_previously_authorized_media_token(monkeypatch):
    async def get_active_user(_db, user_id):
        return SimpleNamespace(id=user_id, is_active=True)

    monkeypatch.setattr(router, "get_user_by_id", get_active_user)
    monkeypatch.setattr(settings, "PODCAST_AUDIO_RELAY_ALLOWED", True)
    _patch_internal_media_identity(monkeypatch, "https://cdn.example.com/audio.mp3")
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(router.router, prefix="/api/podcast")
    app.include_router(router.internal_router)
    app.dependency_overrides[router.get_db] = object
    app.dependency_overrides[router.get_async_session_factory] = lambda: (
        _session_factory
    )
    token, _ = router.create_podcast_playback_token(user_id="7", episode_id=42)
    download = f"/api/podcast/episode/42/download?media_token={token}"
    authorization = "/_internal/podcast/episode/42/authorize"
    original = {"X-Original-URI": download}

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        before = await client.get(authorization, headers=original)
        assert before.status_code == 204

        monkeypatch.setattr(settings, "PODCAST_AUDIO_RELAY_ALLOWED", False)
        for method, path, headers in (
            ("GET", authorization, original),
            ("GET", download, {}),
            ("HEAD", download, {}),
        ):
            denied = await client.request(method, path, headers=headers)
            assert denied.status_code == 403
            assert denied.headers["x-podcast-error-code"] == "relay_disabled"


@pytest.mark.asyncio
async def test_internal_media_requires_authorized_revision_and_bounded_range(
    monkeypatch,
):
    _patch_httpx(monkeypatch)
    _patch_internal_media_identity(
        monkeypatch,
        "https://cdn.example.com/audio.mp3",
    )
    revision = podcast_slice_proxy.build_media_revision(
        42,
        "https://cdn.example.com/audio.mp3",
        enclosure_length=2_097_152,
    )

    with pytest.raises(HTTPException) as revision_exc:
        await router.stream_episode_media_internal(
            42,
            SimpleNamespace(method="GET", headers={"range": "bytes=0-1048575"}),
            media_revision="wrong",
            db=object(),
        )
    assert revision_exc.value.status_code == 403
    assert _FakeClient.requests == []

    with pytest.raises(HTTPException) as range_exc:
        await router.stream_episode_media_internal(
            42,
            SimpleNamespace(method="GET", headers={"range": "bytes=0-"}),
            media_revision=revision,
            db=object(),
        )
    assert range_exc.value.status_code == 400
    assert _FakeClient.requests == []

    with pytest.raises(HTTPException) as oversized_exc:
        await router.stream_episode_media_internal(
            42,
            SimpleNamespace(method="GET", headers={"range": "bytes=0-1048576"}),
            media_revision=revision,
            db=object(),
        )
    assert oversized_exc.value.status_code == 416
    assert _FakeClient.requests == []


@pytest.mark.asyncio
async def test_internal_media_streams_one_validated_slice(monkeypatch):
    _patch_httpx(monkeypatch)
    _patch_internal_media_identity(
        monkeypatch,
        "https://cdn.example.com/audio.mp3",
    )
    _FakeClient.send_results = [
        _FakeStreamResponse(
            status_code=206,
            headers={
                "Content-Length": "4",
                "Content-Range": "bytes 1048576-1048579/2097152",
                "Content-Type": "audio/mpeg",
                "ETag": '"version-1"',
            },
            chunks=[b"data"],
        )
    ]
    revision = podcast_slice_proxy.build_media_revision(
        42,
        "https://cdn.example.com/audio.mp3",
        enclosure_length=2_097_152,
    )

    response = await router.stream_episode_media_internal(
        42,
        SimpleNamespace(
            method="GET",
            headers={"range": "bytes=1048576-1048579"},
        ),
        media_revision=revision,
        db=object(),
    )

    assert response.status_code == 206
    assert response.headers["Content-Range"] == "bytes 1048576-1048579/2097152"
    assert response.headers["Cache-Control"] == "public, max-age=604800, immutable"
    assert len(response.headers["X-NoQuitLingo-Podcast-Device-Cache-Tag"]) == 64
    assert "X-Accel-Buffering" not in response.headers
    assert _FakeClient.requests[0]["headers"]["Range"] == "bytes=1048576-1048579"
    assert [chunk async for chunk in response.body_iterator] == [b"data"]
    assert _FakeClient.instances[0].closed is True


@pytest.mark.asyncio
async def test_internal_media_head_returns_full_length_without_body(monkeypatch):
    _patch_httpx(monkeypatch)
    _patch_internal_media_identity(
        monkeypatch,
        "https://cdn.example.com/audio.mp3",
    )
    _FakeClient.send_results = [
        _FakeStreamResponse(
            status_code=206,
            headers={
                "Content-Length": "1",
                "Content-Range": "bytes 0-0/2097152",
                "Content-Type": "audio/mpeg",
            },
            chunks=[b"x"],
        )
    ]

    response = await router.stream_episode_media_internal(
        42,
        SimpleNamespace(method="HEAD", headers={"range": "bytes=0-0"}),
        media_revision=podcast_slice_proxy.build_media_revision(
            42,
            "https://cdn.example.com/audio.mp3",
            enclosure_length=2_097_152,
        ),
        db=object(),
    )

    assert response.status_code == 200
    assert response.headers["Content-Length"] == "2097152"
    assert response.body == b""
    assert _FakeClient.requests[0]["method"] == "GET"
    assert _FakeClient.instances[0].closed is True


@pytest.mark.asyncio
async def test_internal_media_rejects_origin_that_ignores_fixed_range(monkeypatch):
    _patch_httpx(monkeypatch)
    _patch_internal_media_identity(
        monkeypatch,
        "https://cdn.example.com/audio.mp3",
    )
    _FakeClient.send_results = [
        _FakeStreamResponse(
            status_code=200,
            headers={"Content-Length": "2097152"},
            chunks=[b"full-body"],
        )
    ]

    with pytest.raises(HTTPException) as exc:
        await router.stream_episode_media_internal(
            42,
            SimpleNamespace(method="GET", headers={"range": "bytes=0-1048575"}),
            media_revision=podcast_slice_proxy.build_media_revision(
                42,
                "https://cdn.example.com/audio.mp3",
                enclosure_length=2_097_152,
            ),
            db=object(),
        )

    assert exc.value.status_code == 502
    assert _FakeClient.instances[0].closed is True


class _FakeStreamResponse:
    def __init__(self, status_code=200, headers=None, chunks=None):
        self.status_code = status_code
        self.headers = headers or {}
        self.extensions = {}
        self._chunks = chunks or [b"a", b"b"]
        self.closed = False

    async def aiter_bytes(self, chunk_size=65536):
        for chunk in self._chunks:
            yield chunk

    async def aiter_raw(self, chunk_size=65536):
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
    monkeypatch.setattr(podcast_upstream, "PODCAST_RETRY_DELAYS", (0,))


def _patch_audio_dns_answers(monkeypatch, addresses_by_host):
    def dns(hostname):
        address = addresses_by_host[hostname]
        return [
            (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", (address, 0))
        ]

    async def resolve(value, **kwargs):
        return await url_policy.resolve_podcast_url(value, resolver=dns, **kwargs)

    monkeypatch.setattr(podcast_outbound, "resolve_podcast_url", resolve)


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["GET", "HEAD"])
async def test_audio_trusted_dns_setting_allows_system_routing_across_redirects(
    monkeypatch, method
):
    _patch_httpx(monkeypatch)
    monkeypatch.setattr(podcast_upstream.settings, "PROXY_URL", "")
    monkeypatch.setattr(
        podcast_upstream.settings,
        "PODCAST_TRUSTED_DNS_CIDRS",
        [ipaddress.ip_network("198.18.0.0/16"), ipaddress.ip_network("198.19.0.0/16")],
    )
    _patch_audio_dns_answers(
        monkeypatch,
        {
            "cdn.example.com": "198.18.0.27",
            "cdn2.example.com": "198.19.0.28",
        },
    )
    redirect = _FakeStreamResponse(
        status_code=302, headers={"Location": "https://cdn2.example.com/final.mp3"}
    )
    _FakeClient.send_results = [redirect, _FakeStreamResponse(status_code=200)]

    client, response = await podcast_upstream.send_upstream_request_with_retry(
        method=method,
        audio_url="https://cdn.example.com/audio.mp3",
        headers={"Range": "bytes=0-1"},
        episode_id=42,
    )
    await response.aclose()
    await client.aclose()

    assert [request["url"] for request in _FakeClient.requests] == [
        "https://198.18.0.27/audio.mp3",
        "https://198.19.0.28/final.mp3",
    ]
    for request, host in zip(
        _FakeClient.requests, ["cdn.example.com", "cdn2.example.com"]
    ):
        assert request["method"] == method
        assert request["headers"]["Host"] == host
        assert request["extensions"]["sni_hostname"] == host
    assert all(instance.kwargs["proxy"] is None for instance in _FakeClient.instances)
    assert redirect.closed is True


@pytest.mark.asyncio
async def test_audio_empty_trusted_dns_setting_still_rejects_fake_ip(monkeypatch):
    _patch_httpx(monkeypatch)
    monkeypatch.setattr(podcast_upstream.settings, "PROXY_URL", "")
    monkeypatch.setattr(podcast_upstream.settings, "PODCAST_TRUSTED_DNS_CIDRS", [])
    _patch_audio_dns_answers(monkeypatch, {"cdn.example.com": "198.18.0.27"})

    with pytest.raises(HTTPException) as exc:
        await podcast_upstream.send_upstream_request_with_retry(
            method="GET",
            audio_url="https://cdn.example.com/audio.mp3",
            headers={},
            episode_id=42,
        )

    assert exc.value.status_code == 502
    assert _FakeClient.requests == []
    assert _FakeClient.instances[0].closed is True


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "redirect_address", ["198.19.0.28", "10.0.0.7", "127.0.0.1", "169.254.169.254"]
)
async def test_audio_trusted_dns_still_rejects_untrusted_redirect_answers(
    monkeypatch, redirect_address
):
    _patch_httpx(monkeypatch)
    monkeypatch.setattr(podcast_upstream.settings, "PROXY_URL", "")
    monkeypatch.setattr(
        podcast_upstream.settings,
        "PODCAST_TRUSTED_DNS_CIDRS",
        [ipaddress.ip_network("198.18.0.0/16")],
    )
    _patch_audio_dns_answers(
        monkeypatch,
        {
            "cdn.example.com": "198.18.0.27",
            "cdn2.example.com": redirect_address,
        },
    )
    redirect = _FakeStreamResponse(
        status_code=302, headers={"Location": "https://cdn2.example.com/final.mp3"}
    )
    _FakeClient.send_results = [redirect]

    with pytest.raises(HTTPException) as exc:
        await podcast_upstream.send_upstream_request_with_retry(
            method="GET",
            audio_url="https://cdn.example.com/audio.mp3",
            headers={},
            episode_id=42,
        )

    assert exc.value.status_code == 502
    assert len(_FakeClient.requests) == 1
    assert redirect.closed is True
    assert _FakeClient.instances[0].closed is True


def test_podcast_upstream_uses_bounded_first_byte_budget():
    assert podcast_upstream.PODCAST_MEDIA_TIMEOUT.connect == 10.0
    assert podcast_upstream.PODCAST_MEDIA_TIMEOUT.read == 20.0
    assert podcast_upstream.PODCAST_RETRY_DELAYS == (0.25,)
    assert podcast_upstream.PODCAST_FIRST_BYTE_DEADLINE_SECONDS == 30.0


@pytest.mark.asyncio
async def test_podcast_upstream_enforces_total_first_byte_deadline(monkeypatch):
    class SlowFakeClient(_FakeClient):
        async def send(self, req, stream=True):
            self.requests.append(req)
            await asyncio.Event().wait()

    _FakeClient.instances = []
    monkeypatch.setattr(podcast_upstream.httpx, "AsyncClient", SlowFakeClient)
    monkeypatch.setattr(
        podcast_upstream,
        "PODCAST_FIRST_BYTE_DEADLINE_SECONDS",
        0.01,
    )

    with pytest.raises(HTTPException) as exc:
        await podcast_upstream.send_upstream_request_with_retry(
            method="GET",
            audio_url="https://cdn.example.com/slow.mp3",
            headers={"Range": "bytes=0-1048575"},
            episode_id=42,
        )

    assert exc.value.status_code == 504
    assert _FakeClient.instances[0].closed is True


@pytest.mark.asyncio
async def test_podcast_upstream_logs_structured_timings_without_credentials(
    monkeypatch,
    caplog,
):
    _patch_httpx(monkeypatch)
    _FakeClient.send_results = [
        _FakeStreamResponse(
            status_code=206,
            headers={
                "Content-Length": "1",
                "Content-Range": "bytes 0-0/2",
            },
            chunks=[b"x"],
        )
    ]

    with caplog.at_level(logging.INFO, logger=podcast_upstream.__name__):
        client, response = await podcast_upstream.send_upstream_request_with_retry(
            method="GET",
            audio_url="https://cdn.example.com/audio.mp3?token=do-not-log",
            headers={"Range": "bytes=0-0"},
            episode_id=42,
        )
    await response.aclose()
    await client.aclose()

    log_text = caplog.text
    assert "episode_id=42" in log_text
    assert "upstream_host=cdn.example.com" in log_text
    assert "requested_range=bytes=0-0" in log_text
    assert "upstream_attempt=1/2" in log_text
    assert "connect_latency_ms=" in log_text
    assert "first_byte_latency_ms=" in log_text
    assert "do-not-log" not in log_text


@pytest.mark.asyncio
async def test_secure_audio_policy_rejects_http_before_transport_creation(monkeypatch):
    _patch_httpx(monkeypatch)
    with pytest.raises(router.InsecurePodcastAudioError) as exc:
        await podcast_upstream.send_upstream_request_with_retry(
            method="GET",
            audio_url="http://cdn.example.com/audio.mp3",
            headers={},
            episode_id=42,
            require_secure_audio=True,
        )
    assert exc.value.code == "podcast.audio.insecure"
    assert exc.value.retryable is False
    assert exc.value.headers["X-Podcast-Error-Code"] == "insecure_audio_source"
    assert _FakeClient.instances == []


@pytest.mark.asyncio
async def test_secure_audio_policy_closes_redirect_without_following_or_retrying(
    monkeypatch,
):
    _patch_httpx(monkeypatch)
    redirect = _FakeStreamResponse(
        status_code=302, headers={"location": "http://cdn.example.com/final.mp3"}
    )
    _FakeClient.send_results = [redirect]
    with pytest.raises(router.InsecurePodcastAudioError):
        await podcast_upstream.send_upstream_request_with_retry(
            method="GET",
            audio_url="https://cdn.example.com/start.mp3",
            headers={},
            episode_id=42,
            require_secure_audio=True,
        )
    assert len(_FakeClient.requests) == 1
    assert len(_FakeClient.instances) == 1
    assert redirect.closed is True
    assert _FakeClient.instances[0].closed is True


@pytest.mark.asyncio
async def test_http_sources_cannot_obtain_tokens_or_enter_server_downloads(monkeypatch):
    _patch_httpx(monkeypatch)

    async def audio_url(*args):
        return "http://cdn.example.com/audio.mp3"

    monkeypatch.setattr(router.podcast_service, "get_episode_audio_url", audio_url)
    with pytest.raises(router.InsecurePodcastAudioError):
        await router.get_podcast_playback_token(42, "user", object())
    with pytest.raises(router.InsecurePodcastAudioError):
        await router.download_episode_head(42, "user", object())
    with pytest.raises(router.InsecurePodcastAudioError):
        await router.download_episode(42, SimpleNamespace(headers={}), "user", object())
    assert _FakeClient.instances == []
    result = await router.get_podcast_playback_tokens(
        router.PodcastPlaybackTokenBatchRequest(episode_ids=[42]), "user", object()
    )
    assert result.tokens == []


@pytest.mark.asyncio
async def test_audio_redirects_are_checked_and_re_pinned_per_hop(monkeypatch):
    _patch_httpx(monkeypatch)
    first = _FakeStreamResponse(
        status_code=302,
        headers={"location": "https://cdn2.example.com/final.mp3"},
    )
    second = _FakeStreamResponse(status_code=200, headers={}, chunks=[b"ok"])
    _FakeClient.send_results = [first, second]

    client, response = await podcast_upstream.send_upstream_request_with_retry(
        method="GET",
        audio_url="https://cdn.example.com/redirect.mp3",
        headers={"Range": "bytes=0-1"},
        episode_id=42,
    )

    assert _FakeClient.requests[0]["url"] == ("https://93.184.216.34/redirect.mp3")
    assert _FakeClient.requests[0]["headers"]["Host"] == "cdn.example.com"
    assert _FakeClient.requests[1]["url"] == ("https://93.184.216.34/final.mp3")
    assert _FakeClient.requests[1]["headers"]["Host"] == "cdn2.example.com"
    await response.aclose()
    await client.aclose()
    assert first.closed is True


@pytest.mark.asyncio
async def test_audio_redirect_rebuilds_client_when_proxy_mode_changes(monkeypatch):
    _patch_httpx(monkeypatch)
    monkeypatch.setattr(
        podcast_upstream.settings, "PROXY_URL", "socks5://127.0.0.1:1080"
    )
    first = _FakeStreamResponse(
        status_code=302,
        headers={"location": "https://traffic.megaphone.fm/final.mp3"},
    )
    second = _FakeStreamResponse(status_code=200, headers={}, chunks=[b"ok"])
    _FakeClient.send_results = [first, second]

    client, response = await podcast_upstream.send_upstream_request_with_retry(
        method="GET",
        audio_url="https://cdn.example.com/redirect.mp3",
        headers={"Range": "bytes=0-1"},
        episode_id=42,
    )

    assert len(_FakeClient.instances) == 2
    assert _FakeClient.instances[0].kwargs["proxy"] == "socks5://127.0.0.1:1080"
    assert _FakeClient.instances[0].closed is True
    assert _FakeClient.instances[1].kwargs["proxy"] is None
    await response.aclose()
    await client.aclose()


@pytest.mark.asyncio
async def test_audio_redirect_to_private_target_is_rejected(monkeypatch):
    _patch_httpx(monkeypatch)
    redirect = _FakeStreamResponse(
        status_code=302,
        headers={"location": "http://127.0.0.1:8000/metadata"},
    )
    _FakeClient.send_results = [redirect]

    with pytest.raises(HTTPException) as exc:
        await podcast_upstream.send_upstream_request_with_retry(
            method="GET",
            audio_url="https://cdn.example.com/redirect.mp3",
            headers={"Range": "bytes=0-1"},
            episode_id=42,
        )

    assert exc.value.status_code == 502
    assert redirect.closed is True
    assert _FakeClient.instances[0].closed is True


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
    assert resp.headers["Cache-Control"] == "private, no-store"
    assert _FakeClient.requests[0]["headers"]["Accept-Encoding"] == "identity"
    assert _FakeClient.requests[0]["headers"]["Range"] == "bytes=0-0"
    assert "Mozilla/5.0" in _FakeClient.requests[0]["headers"]["User-Agent"]

    _FakeClient.send_results = [
        _FakeStreamResponse(
            status_code=206,
            headers={"Content-Length": "1", "Content-Range": "bytes 0-0/*"},
        )
    ]
    with pytest.raises(HTTPException) as metadata_exc:
        await router.download_episode_head(1, user_id="u1", db=object())
    assert metadata_exc.value.status_code == 502

    encoded_response = _FakeStreamResponse(
        status_code=206,
        headers={
            "Content-Encoding": "gzip",
            "Content-Length": "1",
            "Content-Range": "bytes 0-0/123",
        },
    )
    _FakeClient.send_results = [encoded_response]
    with pytest.raises(HTTPException) as encoding_exc:
        await router.download_episode_head(1, user_id="u1", db=object())
    assert encoding_exc.value.status_code == 502
    assert encoded_response.closed is True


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
            "ETag": '"version-1"',
        },
        chunks=[b"x", b"y"],
    )
    resp = await router.download_episode(1, req, user_id="u1", db=object())
    assert resp.status_code == 206
    assert resp.headers["Content-Range"] == "bytes 0-1/2"
    assert resp.headers["Cache-Control"] == "private, no-store"
    assert len(resp.headers["X-NoQuitLingo-Podcast-Device-Cache-Tag"]) == 64
    assert resp.media_type == "audio/mpeg"

    # Ensure iterator closes upstream response/client.
    out = []
    async for chunk in resp.body_iterator:
        out.append(chunk)
    assert out == [b"x", b"y"]
    assert _FakeClient.requests[-1]["headers"]["Accept-Encoding"] == "identity"
    assert _FakeClient.requests[-1]["headers"]["Range"] == "bytes=0-99"
    assert "Mozilla/5.0" in _FakeClient.requests[-1]["headers"]["User-Agent"]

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
async def test_download_episode_rejects_encoded_range_and_closes_upstream(monkeypatch):
    _patch_httpx(monkeypatch)

    async def fake_audio_url(db, episode_id):
        return "https://cdn.example.com/audio/episode.mp3"

    monkeypatch.setattr(router.podcast_service, "get_episode_audio_url", fake_audio_url)
    encoded_response = _FakeStreamResponse(
        status_code=206,
        headers={
            "Content-Encoding": "gzip",
            "Content-Length": "2",
            "Content-Range": "bytes 0-1/2",
        },
        chunks=[b"xy"],
    )
    _FakeClient.stream_response = encoded_response

    with pytest.raises(HTTPException) as exc:
        await router.download_episode(
            1,
            SimpleNamespace(headers={"range": "bytes=0-1"}),
            user_id="u1",
            db=object(),
        )

    assert exc.value.status_code == 502
    assert encoded_response.closed is True
    assert _FakeClient.instances[-1].closed is True


@pytest.mark.asyncio
async def test_download_episode_uses_direct_development_passthrough(monkeypatch):
    async def fake_audio_url(db, episode_id):
        return "https://cdn.example.com/audio/episode.mp3"

    async def fake_passthrough(*, episode_id, upstream_audio_url, client_range_header):
        return SimpleNamespace(passthrough=True)

    monkeypatch.setattr(router.podcast_service, "get_episode_audio_url", fake_audio_url)
    monkeypatch.setattr(router, "_passthrough_response", fake_passthrough)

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
        "https://93.184.216.34/SIXMSB8901989881.mp3"
    )
    assert _FakeClient.requests[0]["headers"]["Host"] == "traffic.megaphone.fm"


@pytest.mark.asyncio
async def test_download_episode_forwards_range_when_tracking_url_is_normalized(
    monkeypatch,
):
    _patch_httpx(monkeypatch)
    monkeypatch.setattr(
        podcast_upstream.settings, "PROXY_URL", "socks5://127.0.0.1:1080"
    )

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
        "https://93.184.216.34/SIXMSB8901989881.mp3"
    )
    assert _FakeClient.requests[0]["headers"]["Host"] == "traffic.megaphone.fm"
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
        "https://93.184.216.34/audio/episode.mp3?keep=1"
    )
    assert _FakeClient.requests[0]["headers"]["Host"] == "cdn.example.com"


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
        "https://93.184.216.34/SIXMSB8901989881.mp3"
    )
    assert _FakeClient.requests[0]["headers"]["Host"] == "traffic.megaphone.fm"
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
