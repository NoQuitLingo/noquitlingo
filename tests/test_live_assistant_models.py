"""No upstream calls: exercise the actual v2 start and admission boundary."""

import asyncio
import base64
import json
from threading import Event
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import FastAPI, WebSocketDisconnect
from fastapi.testclient import TestClient
from pydantic import SecretStr, ValidationError

from app.api.routers.voice_interfaces import live_assistant
from app.api.security import websocket_auth
from app.config import Settings, settings
from app.services.assistant.configured import assistant_capability
from app.services.core import feature_access
from app.services.core.llm import llm_service
from scripts.serve_assistant_fixture import FixtureSession, mount_fixture

MINI = "gpt-realtime-2.1-mini"
FULL = "gpt-realtime-2.1"
LIVE_11 = "gpt-live-1.1"
LIVE_12 = "gpt-live-1.2"

REALTIME = dict(
    model_id=FULL, provider="openai", permission="allow_openai_realtime_for_session"
)
LIVE = dict(
    model_id=LIVE_12, provider="openai_live", permission="allow_openai_live_for_session"
)


@pytest.fixture
def configured(monkeypatch):
    monkeypatch.setattr(settings, "USAGE_ENFORCEMENT", "self_hosted")
    monkeypatch.setattr(settings, "OPENAI_API_KEY", SecretStr("test-key"))
    monkeypatch.setattr(settings, "OPENAI_LIVE_BACKEND_MODEL", "gpt-6-sol")
    monkeypatch.setattr(
        settings, "LIVE_ASSISTANT_ENABLED_MODELS", [MINI, FULL, LIVE_11, LIVE_12]
    )


def test_model_allowlist_accepts_distinct_variants_not_free_form_vendor_ids(
    monkeypatch,
):
    monkeypatch.setenv("LIVE_ASSISTANT_ENABLED_MODELS", f"{MINI}, {FULL}, {MINI}")
    assert Settings(_env_file=None).LIVE_ASSISTANT_ENABLED_MODELS == [MINI, FULL]
    monkeypatch.setenv("LIVE_ASSISTANT_ENABLED_MODELS", "unlisted-model")
    with pytest.raises(ValidationError, match="LIVE_ASSISTANT_ENABLED_MODELS"):
        Settings(_env_file=None)


def test_surface_and_model_choices_follow_server_configuration(configured, monkeypatch):
    offer = assistant_capability("7", fixture=False)
    assert offer.surface == "api"
    assert [(m.id, m.provider, m.name) for m in offer.models] == [
        (MINI, "openai", "GPT Realtime 2.1 Mini"),
        (FULL, "openai", "GPT Realtime 2.1"),
        (LIVE_11, "openai_live", "GPT-Live 1.1"),
        (LIVE_12, "openai_live", "GPT-Live 1.2"),
    ]
    assert "gpt-6-sol" not in offer.model_dump_json()
    assert "test-key" not in offer.model_dump_json()
    assert assistant_capability("local:desktop", fixture=False) is None

    with monkeypatch.context() as disabled:
        disabled.setattr(settings, "LIVE_ASSISTANT_ENABLED_MODELS", [])
        assert assistant_capability("7", fixture=False) is None
        assert not assistant_capability("7", fixture=True).models
    monkeypatch.setattr(settings, "OPENAI_LIVE_BACKEND_MODEL", "unsupported")
    fixture = assistant_capability("7", fixture=True)
    assert fixture.surface == "fixture"
    assert [m.id for m in fixture.models] == [MINI, FULL]
    monkeypatch.setattr(settings, "OPENAI_API_KEY", SecretStr(""))
    assert assistant_capability("7", fixture=False) is None


def test_duplex_and_gemini_4_are_independent_offers_with_the_same_grant(
    configured, monkeypatch
):
    duplex = "gemini-live-duplex-1"
    monkeypatch.setattr(
        settings, "LIVE_ASSISTANT_ENABLED_MODELS", ["gemini-4-live", duplex]
    )
    monkeypatch.setattr(settings, "GEMINI_API_KEY", "")
    assert assistant_capability("7", fixture=False) is None
    monkeypatch.setattr(settings, "GEMINI_API_KEY", "synthetic")
    monkeypatch.setattr(settings, "GEMINI_VOICE_MODEL_NAME", "gemini-4-live")
    monkeypatch.setattr(settings, "GEMINI_CONVERSATION_VOICE_NAME", "Puck")
    models = assistant_capability("7", fixture=False).models
    assert [(m.id, m.provider, m.supports_text) for m in models] == [
        ("gemini-4-live", "gemini", True),
        (duplex, "gemini", False),
    ]
    monkeypatch.setattr(settings, "GEMINI_CONVERSATION_VOICE_NAME", "")
    assert assistant_capability("7", fixture=False).models == [models[1]]

    app = FastAPI()
    app.include_router(live_assistant.router)
    monkeypatch.setattr(
        live_assistant, "require_websocket_auth", AsyncMock(return_value="7")
    )
    provider = FixtureSession()
    provider.send_text = AsyncMock()
    monkeypatch.setattr(
        live_assistant, "open_live_session", AsyncMock(return_value=provider)
    )
    envelope = dict(protocol_version=2, generation=1, session_id="voice")
    with (
        TestClient(app) as client,
        client.websocket_connect("/api/assistant/v2/ws") as ws,
    ):
        ws.send_json(
            dict(
                **envelope,
                type="session.start",
                event_id="init",
                model_id=duplex,
                provider="gemini",
                permission="allow_google_live_for_session",
                platform="web",
                capabilities=[],
                camera_version=2,
                resume=False,
            )
        )
        ready = ws.receive_json()
        profile = ready["profile"]
        assert profile["conversation_mode"] == "full_duplex"
        assert profile["playback_mode"] == profile["camera_mode"] == "continuous"
        assert (
            profile["supports_text"] is False
            and ready["camera"]["min_interval_ms"] == 1000
        )
        ws.send_json(dict(**envelope, type="input.text", event_id="msg", text="hello"))
        with pytest.raises(WebSocketDisconnect) as closed:
            ws.receive_json()
        assert closed.value.code == 1008
        provider.send_text.assert_not_awaited()


def test_fixture_http_requires_auth_and_renews_only_attached_sessions(
    configured, monkeypatch
):
    app = FastAPI()
    mount_fixture(app)
    query = AsyncMock(return_value={"status": "denied", "code": "not_available"})
    monkeypatch.setattr(live_assistant, "bind_learning_queries", lambda *_: query)
    with TestClient(app) as client:
        for action in ("query", "renew"):
            assert (
                client.post(f"/api/_fixture/assistant/v2/{action}", json={}).status_code
                == 401
            )

        app.dependency_overrides[live_assistant.require_current_user] = lambda: (
            SimpleNamespace(user_id=7)
        )
        result = client.post(
            "/api/_fixture/assistant/v2/query",
            json={"name": "find_highlight", "query": "word", "learning_language": "en"},
        )
        assert result.status_code == 200 and result.json()["code"] == "not_available"
        assert query.await_args.args[1] == "7"
        renewal = client.post(
            "/api/_fixture/assistant/v2/renew", json={"start_event_id": "unknown"}
        )
        assert renewal.status_code == 409 and renewal.json()["detail"] == "not_attached"


def test_fixture_preserves_scripted_checks_without_exposing_product(
    configured, monkeypatch
):
    app = FastAPI()
    app.include_router(live_assistant.router)
    mount_fixture(app)
    monkeypatch.setattr(settings, "LIVE_ASSISTANT_ENABLED_MODELS", [])
    authenticate = AsyncMock(return_value=SimpleNamespace(id=7))
    monkeypatch.setattr(websocket_auth, "authenticate_token", authenticate)
    with TestClient(app) as client:
        assert client.post("/api/assistant/v2/query", json={}).status_code == 404
        with pytest.raises(WebSocketDisconnect) as closed:
            with client.websocket_connect("/api/assistant/v2/ws"):
                pytest.fail("fixture admitted product socket")
        assert closed.value.code == 4403

        start = dict(
            protocol_version=2,
            type="session.start",
            generation=1,
            session_id="s",
            event_id="start",
            model_id="gemini-4-live",
            provider="gemini",
            permission="allow_google_live_for_session",
            platform="web",
            capabilities=[],
            resume=False,
            camera_version=1,
        )
        protocols = ["noquitlingo-assistant-v2", "bearer.synthetic"]
        with client.websocket_connect(
            "/_fixture/assistant/v2/ws", subprotocols=protocols
        ) as ws:
            ws.send_json(start)
            ready = ws.receive_json()
            assert ready["type"] == "session.ready"
            assert ready["camera"]["min_interval_ms"] == 2000
            authenticate.assert_awaited_once_with("synthetic", expected_type="access")

        with client.websocket_connect(
            "/_fixture/assistant/v2/chat", subprotocols=protocols
        ) as ws:
            ws.send_json(start)
            with pytest.raises(WebSocketDisconnect) as closed:
                ws.receive_json()
            assert closed.value.code == 1008  # text-only, never a camera receiver


def test_product_handshake_guards_are_independent_of_offers(configured, monkeypatch):
    app = FastAPI()
    app.include_router(live_assistant.router)
    monkeypatch.setattr(settings, "WS_ALLOWED_ORIGINS", ["https://learning.example"])
    path = "/api/assistant/v2/ws"
    with TestClient(app) as client:

        def denied(code, url=path, origin="https://learning.example"):
            with pytest.raises(WebSocketDisconnect) as closed:
                with client.websocket_connect(url, headers={"Origin": origin}):
                    pytest.fail("unexpected socket admission")
            assert closed.value.code == code

        denied(4401)
        denied(4403, origin="https://untrusted.example")
        denied(4403, url=path + "?token=synthetic")
        monkeypatch.setattr(settings, "USAGE_ENFORCEMENT", "on")
        assert assistant_capability("7", fixture=False) is None
        assert assistant_capability("7", fixture=True) is None
        denied(4403)


@pytest.mark.asyncio
async def test_gemini_checkpoint_cannot_restore_withdrawn_access(
    configured, monkeypatch
):
    from app.services.voice.realtime_conversation.assistant_gemini import (
        AssistantGeminiSession,
        llm_service,
    )

    monkeypatch.setattr(settings, "GEMINI_API_KEY", "synthetic")
    monkeypatch.setattr(settings, "GEMINI_VOICE_MODEL_NAME", "gemini-4-live")
    monkeypatch.setattr(settings, "GEMINI_CONVERSATION_VOICE_NAME", "Puck")
    monkeypatch.setattr(settings, "LIVE_ASSISTANT_ENABLED_MODELS", ["gemini-4-live"])
    client = MagicMock()
    monkeypatch.setattr(llm_service, "get_voice_client", lambda: client)
    session = await AssistantGeminiSession.open("7", {})
    session.checkpoint = "checkpoint"
    monkeypatch.setattr(feature_access, "feature_allowed", lambda *_: False)
    with pytest.raises(ValueError, match="provider_unavailable"):
        await session.renew_if_idle()
    client.aio.live.connect.assert_called_once()


def test_gpt_live_stays_connected_after_delayed_mobile_audio(configured, monkeypatch):
    app = FastAPI()
    app.include_router(live_assistant.router)
    monkeypatch.setattr(
        live_assistant, "require_websocket_auth", AsyncMock(return_value="7")
    )
    replies = asyncio.Queue()

    async def send(raw):
        event = json.loads(raw)
        if event["type"] == "session.start":
            reply = {
                "type": "session.started",
                "session": {**event["session"], "id": "test"},
            }
        elif event["type"] == "session.close":
            reply = {
                "type": "session.closed",
                "session": {"id": "test"},
                "usage": {"seconds": 4},
            }
        else:
            # Echo voiced frames only. Receiving the next marker proves the same
            # paced upstream stream kept working, not just that the app sent bytes.
            if not any(base64.b64decode(event["audio"])):
                return
            reply = {"type": "session.output_audio.delta", "delta": event["audio"]}
        replies.put_nowait(json.dumps(reply))

    async def recv():
        return await asyncio.wait_for(replies.get(), 3)

    closed = Event()
    upstream = SimpleNamespace(
        send=send, recv=recv, close=AsyncMock(side_effect=closed.set)
    )
    connect = AsyncMock(return_value=upstream)
    monkeypatch.setattr(llm_service, "open_assistant_socket", connect)
    with (
        TestClient(app) as client,
        client.websocket_connect("/api/assistant/v2/ws") as ws,
    ):
        ws.send_json(
            dict(
                **LIVE,
                protocol_version=2,
                type="session.start",
                generation=1,
                session_id="voice",
                event_id="init",
                platform="mobile",
                capabilities=[],
                resume=False,
            )
        )
        assert ws.receive_json()["type"] == "session.ready"
        ws.send_bytes(b"\x01\0" * 640)
        assert ws.receive_bytes() == b"\x01\0" * 960
        # A stalled cellular uplink releases 2.2 s of 100 ms packets together,
        # still within the socket's byte budget. A fresh word follows the gap.
        for _ in range(22):
            ws.send_bytes(bytes(3200))
        ws.send_bytes(b"\x00\x10" * 1600)
        # The marker can start partway through a paced 40 ms frame. Check a
        # full frame's worth of consecutive samples across the boundary.
        echoed = ws.receive_bytes() + ws.receive_bytes()
        assert b"\x00\x10" * 960 in echoed
        connect.assert_awaited_once()
        # Let the provider drain final usage before TestClient cancels the ASGI task.
        ws.close()
        assert closed.wait(timeout=5)


@pytest.mark.parametrize(
    "choice, alternate_id, other_service",
    [(REALTIME, MINI, LIVE), (LIVE, LIVE_11, REALTIME)],
)
def test_socket_pins_exact_model_and_rechecks_stale_offers(
    configured, monkeypatch, choice, alternate_id, other_service
):
    app = FastAPI()
    app.include_router(live_assistant.router)
    monkeypatch.setattr(
        live_assistant, "require_websocket_auth", AsyncMock(return_value="7")
    )
    provider = FixtureSession()
    provider.discard_input = AsyncMock()  # Realtime resets input on reattachment.
    opening = AsyncMock(return_value=provider)
    monkeypatch.setattr(live_assistant, "open_live_session", opening)
    start = dict(
        protocol_version=2,
        type="session.start",
        generation=1,
        session_id="s",
        event_id="start",
        **choice,
        platform="web",
        capabilities=[],
        resume=False,
    )
    with TestClient(app) as client:

        def rejected(code, **changes):
            with client.websocket_connect("/api/assistant/v2/ws") as ws:
                ws.send_json({**start, **changes})
                with pytest.raises(WebSocketDisconnect) as closed:
                    ws.receive_json()
                assert closed.value.code == code

        rejected(1008, model_id="invented")
        rejected(1008, model_id=other_service["model_id"])
        rejected(1008, permission=other_service["permission"])
        rejected(
            1008,
            model_id="gemini-4-live",
            provider="gemini",
            permission="allow_google_live_for_session",
            camera_version=1,  # scripted fixture only
        )
        with monkeypatch.context() as denial:
            denial.setattr(feature_access, "feature_allowed", lambda *_: False)
            rejected(4404)
        with monkeypatch.context() as stale:
            stale.setattr(settings, "LIVE_ASSISTANT_ENABLED_MODELS", [alternate_id])
            rejected(4404)
        opening.assert_not_awaited()

        start["camera_version"] = 2
        with client.websocket_connect("/api/assistant/v2/ws") as ws:
            ws.send_json(start)
            ready = ws.receive_json()
            assert ready["type"] == "session.ready" and ready["camera"]
            assert opening.await_args.kwargs["models"].voice == choice["model_id"]
            ws.close(code=1012)  # Leave a resumable session, not a busy socket.

        rejected(4409, resume=True, model_id=alternate_id)
        with client.websocket_connect("/api/assistant/v2/ws") as ws:
            ws.send_json({**start, "resume": True})
            assert ws.receive_json()["type"] == "session.ready"
            opening.assert_awaited_once()

            # Negotiating limits doesn't authorize a different recipient's camera grant.
            ws.send_json(
                {
                    "protocol_version": 2,
                    "type": "camera.start",
                    "generation": 1,
                    "session_id": "s",
                    "event_id": "share",
                    "permission": "share_camera_with_google_for_session",
                }
            )
            with pytest.raises(WebSocketDisconnect) as closed:
                ws.receive_json()
            assert closed.value.code == 1008
