import threading
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.router import api_router
from app.api.routers.content_interfaces import podcast_download_routes
from app.api.routers.core.client_capabilities import router as capabilities_router
from app.api.routers.voice_interfaces import realtime_caption
from app.api.security.auth_deps import (
    LOCAL_PROFILE_ID_HEADER,
    AuthenticatedPrincipal,
    get_current_user,
)
from app.asr_config import parse_asr_profiles
from app.config import settings
from app.core.db import get_async_session_factory, get_db
from app.services.core import client_capabilities, feature_access, feedback
from app.services.core.extension_auth import extension_request_allowed
from app.services.voice.realtime_caption.configured import (
    ConfiguredRealtimeCaptionProfileResolver,
)
from app.services.voice.realtime_caption.module import RealtimeCaptionModule

PATH = "/api/client-capabilities"


@pytest.fixture
def app(monkeypatch):
    instance = FastAPI()
    instance.include_router(capabilities_router)
    monkeypatch.setattr(settings, "USAGE_ENFORCEMENT", "self_hosted")
    return instance


def _account(app, user_id=7, *, verified=True):
    app.dependency_overrides[get_current_user] = lambda: AuthenticatedPrincipal(
        user_id=user_id, is_verified=verified
    )


@pytest.mark.asyncio
async def test_slow_discovery_is_omitted_from_the_profile(monkeypatch):
    release = threading.Event()
    workers = threading.BoundedSemaphore(1)
    monkeypatch.setattr(client_capabilities, "_profile_workers", workers)
    calls = []

    def blocked(user_id, **kwargs):
        calls.append(user_id)
        return release.wait(timeout=2)

    monkeypatch.setattr(client_capabilities, "client_capabilities", blocked)
    try:
        assert (
            await client_capabilities.profile_capabilities(
                "7", verification_only=False, fixture=False
            )
            is None
        )
        # The first call timed out, but its worker is still busy.
        assert (
            await client_capabilities.profile_capabilities(
                "8", verification_only=False, fixture=False
            )
            is None
        )
        assert calls == ["7"]
    finally:
        release.set()


def test_single_discovery_is_private_and_not_an_extension_permission():
    app = FastAPI()
    app.include_router(api_router)
    assert not extension_request_allowed("GET", PATH)
    with TestClient(app) as client:
        assert client.get(PATH).status_code == 401
        for retired in (
            "/api/client-policy",
            "/api/assistant/v2/providers",
            "/api/feedback/capability",
            "/api/content/ocr/capability",
            "/api/speech-synthesis/providers",
            "/api/voice/captions/capability",
            "/api/voice/captions/dictation/capability",
            "/api/podcast/transcription/capability",
            "/api/podcast/alignment/capability",
            "/api/podcast/recent-transcription/capability",
        ):
            assert client.get(retired).status_code == 404, retired


@pytest.mark.parametrize(
    "relay,beta,version", [(False, True, ""), (True, False, "v1.2")]
)
def test_private_operator_snapshot(app, monkeypatch, relay, beta, version):
    _account(app)
    monkeypatch.setattr(settings, "PODCAST_AUDIO_RELAY_ALLOWED", relay)
    monkeypatch.setattr(settings, "BETA_OPT_IN_AVAILABLE", beta)
    monkeypatch.setattr(settings, "RELEASE_VERSION", version)
    monkeypatch.setattr(
        client_capabilities,
        "MINIMUM_CLIENT_VERSIONS",
        client_capabilities.MinimumClientVersions(android="1.2.0"),
    )
    with TestClient(app) as client:
        response = client.get(PATH)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "private, no-store"
    snapshot = response.json()
    assert snapshot["schema_version"] == 1
    assert snapshot["backend_version"] == (version or None)
    assert snapshot["minimum_client_versions"]["android"] == "1.2.0"
    features = snapshot["features"]
    assert features["podcast_rss"] == {"state": "available", "fetch_mode": "server"}
    assert features.get("podcast_audio_relay") == (
        {"state": "available"} if relay else None
    )
    assert features.get("beta_opt_in") == ({"state": "available"} if beta else None)


def test_local_and_verification_only_access_cannot_be_combined(app, monkeypatch):
    monkeypatch.setattr(settings, "AUTH_EMAIL_VERIFICATION_ENABLED", True)
    monkeypatch.setattr(settings, "DATABASE_URL", "sqlite+aiosqlite:///local.db")
    monkeypatch.setattr(settings, "LUMORALINGO_LOCAL_DATABASE_PATH", "local.db")
    monkeypatch.setattr(settings, "LUMORALINGO_LOCAL_PROFILE_ID", "owner")
    monkeypatch.setattr(settings, "PODCAST_MOBILE_TRANSCRIPTION_INPUT", "publisher_url")
    monkeypatch.setattr(
        settings, "PODCAST_CONNECTED_DESKTOP_TRANSCRIPTION_EXECUTOR", "server"
    )
    monkeypatch.setattr(
        settings,
        "ASR_PROFILES",
        parse_asr_profiles(
            {
                "ASR_MAIN_PROVIDER": "aliyun",
                "ASR_MAIN_WORKSPACE_HOST": "fixture.cn-beijing.maas.aliyuncs.com",
                "ASR_MAIN_API_KEY": "synthetic",
                "ASR_MAIN_FEATURES": "podcast_transcription",
            }
        ),
    )
    monkeypatch.setattr(feedback, "available", lambda: True)
    app.state.assistant_fixture = True
    headers = {LOCAL_PROFILE_ID_HEADER: "owner"}
    with TestClient(app) as client:
        assert (
            client.get(PATH, headers={LOCAL_PROFILE_ID_HEADER: "other"}).status_code
            == 401
        )
        local = client.get(PATH, headers=headers).json()["features"]
        assert local["podcast_rss"]["state"] == "available"
        assert local["podcast_transcription"] == {
            "state": "available",
            "desktop_executor": "desktop_local",
            "mobile_input": "unavailable",
        }
        assert local.get("feedback") is None and local.get("live_assistant") is None

        _account(app, verified=False)
        limited = client.get(PATH, headers=headers).json()["features"]
        assert {name for name, offer in limited.items() if offer} == {"feedback"}
        assert limited["feedback"]["state"] == "available"


def test_optional_failure_isolated_from_fixture_and_safe_to_log(
    app, monkeypatch, caplog
):
    _account(app)
    app.state.assistant_fixture = True
    monkeypatch.setattr(settings, "LIVE_ASSISTANT_ENABLED_MODELS", [])

    def broken_ocr():
        raise ValueError("private-provider-configuration")

    monkeypatch.setattr(client_capabilities, "content_ocr_available", broken_ocr)
    with TestClient(app) as client:
        response = client.get(PATH)
    assert response.status_code == 200
    features = response.json()["features"]
    assert features.get("ocr") is None
    assert features["live_assistant"]["surface"] == "fixture"
    assert features["live_assistant"]["models"] == []
    assert "private-provider-configuration" not in response.text + caplog.text


def test_relay_rechecks_the_subject_after_discovery(app, monkeypatch):
    _account(app)
    app.include_router(podcast_download_routes.router, prefix="/api/podcast")
    app.dependency_overrides[get_async_session_factory] = lambda: AsyncMock
    app.dependency_overrides[get_db] = object
    monkeypatch.setattr(
        podcast_download_routes,
        "get_user_by_id",
        AsyncMock(return_value=SimpleNamespace(id=7, is_active=True)),
    )
    monkeypatch.setattr(settings, "PODCAST_AUDIO_RELAY_ALLOWED", True)
    token, _ = podcast_download_routes.create_podcast_playback_token(
        user_id="7", episode_id=1
    )
    with TestClient(app) as client:
        assert client.get(PATH).json()["features"]["podcast_audio_relay"]
        monkeypatch.setattr(
            feature_access,
            "feature_allowed",
            lambda subject, feature: (subject, feature) != ("7", "podcast_audio_relay"),
        )
        denied = client.get(
            "/api/podcast/episode/1/download", params={"media_token": token}
        )
        assert denied.status_code == 403
        assert denied.headers["x-podcast-error-code"] == "relay_disabled"
        assert client.get(PATH).json()["features"].get("podcast_audio_relay") is None
        _account(app, 8)
        assert client.get(PATH).json()["features"]["podcast_audio_relay"]


def test_caption_offer_needs_no_grant_read_and_socket_rechecks_access(app, monkeypatch):
    _account(app)
    app.include_router(realtime_caption.router)
    monkeypatch.setattr(
        settings,
        "ASR_PROFILES",
        parse_asr_profiles(
            {
                "ASR_LOCAL_PROVIDER": "voxtral",
                "ASR_LOCAL_ENDPOINT": "ws://127.0.0.1:8001/v1/realtime",
                "ASR_LOCAL_FEATURES": "live_cc,dictation",
                "ASR_TIMED_PROVIDER": "aliyun",
                "ASR_TIMED_WORKSPACE_HOST": "fixture.cn-beijing.maas.aliyuncs.com",
                "ASR_TIMED_API_KEY": "synthetic",
                "ASR_TIMED_FEATURES": "podcast_alignment",
            }
        ),
    )
    resolver = ConfiguredRealtimeCaptionProfileResolver(settings)
    monkeypatch.setattr(realtime_caption, "realtime_caption_profile_resolver", resolver)
    monkeypatch.setattr(
        realtime_caption,
        "realtime_caption_module",
        RealtimeCaptionModule(adapters={}, profile_resolver=resolver),
    )
    monkeypatch.setattr(
        realtime_caption, "require_websocket_auth", AsyncMock(return_value="7")
    )
    app.dependency_overrides[get_async_session_factory] = lambda: (
        lambda: pytest.fail("unexpected database read")
    )
    with TestClient(app) as client:
        features = client.get(PATH).json()["features"]
        assert features["podcast_alignment"] == {
            "state": "available",
            "window_seconds": 15,
            "max_window_seconds": 30,
        }
        assert features["dictation"]["state"] == "available"
        assert features.get("lookup_dictation") is None
        with client.websocket_connect("/api/voice/captions/dictation/ws") as socket:
            socket.send_json(
                {"type": "session.start", "protocol_version": 1, "mode": "dictation"}
            )
            assert socket.receive_json()["code"] == "provider_disabled"
        monkeypatch.setattr(
            feature_access,
            "feature_allowed",
            lambda subject, feature: feature != "dictation",
        )
        offers = client.get(PATH).json()["features"]
        assert offers.get("dictation") is None
        assert offers["captions"]["state"] == "available"
        with client.websocket_connect("/api/voice/captions/ws") as socket:
            socket.send_json(
                {"type": "session.start", "protocol_version": 1, "mode": "dictation"}
            )
            assert socket.receive_json()["code"] == "provider_disabled"
