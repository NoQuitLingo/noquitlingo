"""Real auth, routes and preference persistence; provider I/O is replaced at the edge."""

import asyncio
import base64
import hashlib
import json
from io import BytesIO
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, Mock
from urllib.parse import parse_qs, urlsplit
import uuid
import wave

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.routers.content_interfaces import reading
from app.api.routers.learning import sentence_study
from app.api.routers.voice_interfaces import realtime_caption
from app.asr_config import parse_asr_profiles
from app.config import settings
from app.core.db import Base, get_async_session_factory, get_db
from app.main import app
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.models.core.preferences_orm import UserPreference
from app.models.orm import ContentSource, LibraryEntry, SourceItem
from app.services.content.podcast import alignment_service, clip_asr
from app.services.core.auth import verify_token
from app.services.core.llm import llm_service
from app.services.learning.reading_wordwise_service import ReadingWordWiseService
from app.services.usage.chat import GuardedChatClient
from app.services.voice.realtime_caption.models import (
    CaptionProviderTerminal,
    CaptionTranscriptFinal,
    CaptionWord,
)
from app.services.voice.realtime_caption.module import RealtimeCaptionModule

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]
PATH = "/api/settings/ai-consent"
WORD = "/api/sentence-study/explain-word"
LIBRARY = "/api/content/library-collections/ai/preview"


ASR_MAIN = {
    "ASR_MAIN_PROVIDER": "aliyun",
    "ASR_MAIN_WORKSPACE_HOST": "consent-fixture.cn-beijing.maas.aliyuncs.com",
    "ASR_MAIN_API_KEY": "consent-fixture-key",
    "ASR_MAIN_FEATURES": "clip,live_cc,dictation",
}


def configure_asr(monkeypatch, **overrides):
    monkeypatch.setattr(
        settings, "ASR_PROFILES", parse_asr_profiles({**ASR_MAIN, **overrides})
    )


async def account(client):
    email = f"consent-{uuid.uuid4().hex}@example.com"
    password = "fixture-only-12"
    registered = await client.post(
        "/api/auth/register",
        json={"email": email, "password": password, "terms_version": "1.0"},
    )
    assert registered.status_code == 201, registered.text
    logged_in = await client.post(
        "/api/auth/login", json={"email": email, "password": password}
    )
    assert logged_in.status_code == 200
    return {"Authorization": f"Bearer {logged_in.json()['access_token']}"}


def word_request():
    return {
        "text": "spill the beans",
        "sentence": f"Don't spill the beans before the surprise. {uuid.uuid4().hex}",
        "learning_language": "en",
        "explanation_locale": "en-US",
    }


async def client_features(client, headers):
    reply = await client.get("/api/client-capabilities", headers=headers)
    assert reply.status_code == 200
    assert reply.headers["cache-control"] == "private, no-store"
    return reply.json()["features"]


async def snapshot(client, headers):
    reply = await client.get(PATH, headers=headers)
    assert reply.status_code == 200, reply.text
    assert reply.headers["cache-control"] == "private, no-store"
    return {row["feature"]: row for row in reply.json()["choices"]}


async def change(client, headers, feature, enabled, version=None):
    return await client.patch(
        PATH,
        headers=headers,
        json={
            "feature": feature,
            "enabled": enabled,
            "disclosure_version": version,
        },
    )


@pytest.fixture
def providers(monkeypatch):
    for key, value in {
        "ALLOW_REGISTRATION": True,
        "USAGE_ENFORCEMENT": "self_hosted",
        "ASR_PROFILES": parse_asr_profiles(ASR_MAIN),
    }.items():
        monkeypatch.setattr(settings, key, value)

    def chat(endpoint, content):
        async def create(*, stream=False, **_kwargs):
            if stream:

                async def chunks():
                    yield NS(
                        choices=[NS(delta=NS(content=content), finish_reason=None)]
                    )
                    yield NS(choices=[NS(delta=NS(content=None), finish_reason="stop")])

                return chunks()
            return NS(choices=[NS(message=NS(content=content))])

        send = AsyncMock(side_effect=create)
        raw = NS(chat=NS(completions=NS(create=send)))
        return send, GuardedChatClient(raw, "fixture", endpoint)

    first = "https://llm-fixture.ap-northeast-1.maas.aliyuncs.com/compatible-mode/v1"
    second = "https://api.deepseek.com/v1"
    primary, client = chat(first, "fixture explanation")
    fallback, backup = chat(second, "fixture backup")
    for key, value in {
        "async_client": client,
        "base_url": first,
        "model_name": "fixture-a",
        "fallback_client": backup,
        "fallback_base_url": second,
        "fallback_model_name": "fixture-b",
    }.items():
        monkeypatch.setattr(llm_service, key, value)
    clip_client = Mock(side_effect=AssertionError("Unexpected Clip submission"))
    monkeypatch.setattr(clip_asr, "_client", clip_client)
    return primary, fallback, clip_client


async def test_phrase_stays_enabled_after_model_change_until_turned_off(
    db_only_client, db_session, monkeypatch, providers
):
    client = db_only_client
    primary, fallback, clip_client = providers
    assert (await client.get(PATH)).status_code == 401
    first, second = await account(client), await account(client)
    choices = await snapshot(client, first)
    assert {feature: row["enabled"] for feature, row in choices.items()} == {
        "phrase": False,
        "library": False,
        "clip": False,
        "dictation": False,
        "live_cc": False,
    }
    version = choices["phrase"]["disclosure_version"]
    assert choices["phrase"]["recipients"] == ["Alibaba Cloud Model Studio", "DeepSeek"]
    assert choices["clip"]["recipients"] == ["Alibaba Cloud Model Studio"]
    assert (
        await db_session.scalar(
            select(UserPreference).where(UserPreference.namespace == "ai_consent")
        )
        is None
    )

    payload = word_request()
    blocked = await client.post(WORD, json=payload, headers=first)
    assert blocked.status_code == 403
    assert blocked.json()["error"] == "ai.consent.required"
    selection = await client.post(
        "/api/dictionary/explain-selection",
        headers=first,
        json={
            "learning_language": "en",
            "text": "spill the beans",
            "explanation_locale": "en-US",
        },
    )
    assert (
        selection.status_code == 403
        and selection.json()["error"] == "ai.consent.required"
    )
    assert (
        await client.post(
            LIBRARY, json={"instruction": "Group by genre"}, headers=first
        )
    ).status_code == 403
    assert (
        await client.post(
            "/api/podcast/episode/1/transcribe-recent", json={}, headers=first
        )
    ).status_code == 403
    primary.assert_not_awaited()
    fallback.assert_not_awaited()
    clip_client.assert_not_called()

    stale = await change(client, first, "phrase", True, "stale")
    assert stale.status_code == 409
    assert stale.json()["error"] == "ai.consent.disclosure.changed"
    assert (await change(client, first, "phrase", True, version)).status_code == 200
    own = await snapshot(client, first)
    assert own["phrase"]["enabled"] and not own["library"]["enabled"]
    assert not (await snapshot(client, second))["phrase"]["enabled"]
    allowed = await client.post(WORD, json=payload, headers=first)
    assert "fixture explanation" in allowed.text
    primary.assert_awaited_once()
    fallback.assert_not_awaited()
    assert (
        await client.post(
            LIBRARY, json={"instruction": "Group by genre"}, headers=first
        )
    ).status_code == 403
    assert (
        await client.post(WORD, json=word_request(), headers=second)
    ).status_code == 403

    monkeypatch.setattr(llm_service, "model_name", "fixture-a-updated")
    updated = (await snapshot(client, first))["phrase"]
    assert updated["enabled"]
    assert updated["recipients"] == own["phrase"]["recipients"]
    assert updated["disclosure_version"] != version
    allowed = await client.post(WORD, json=word_request(), headers=first)
    assert "fixture explanation" in allowed.text
    assert primary.await_args.kwargs["model"] == "fixture-a-updated"

    # A new fallback recipient is material even if the primary didn't change.
    monkeypatch.setattr(llm_service, "fallback_base_url", "https://api.openai.com/v1")
    changed = (await snapshot(client, first))["phrase"]
    assert not changed["enabled"] and changed["attention"] == "review"
    assert changed["previous_recipients"] == own["phrase"]["recipients"]
    assert changed["recipients"] == ["Alibaba Cloud Model Studio", "OpenAI"]
    assert (await client.post(WORD, json=payload, headers=first)).status_code == 403

    assert (await change(client, first, "phrase", False)).status_code == 200
    # Off blocks the optional action even if a prior result exists in cache.
    assert (await client.post(WORD, json=payload, headers=first)).status_code == 403
    assert primary.await_count == 2
    fallback.assert_not_awaited()


async def extension_account(client, monkeypatch, web_headers):
    client_id = "explanation-extension"
    redirect_uri = f"https://{'a' * 32}.chromiumapp.org/oauth/callback"
    monkeypatch.setattr(settings, "AUTH_EXTENSION_CLIENTS", {client_id: [redirect_uri]})
    verifier = "v" * 43
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
        .rstrip(b"=")
        .decode()
    )
    context = await client.get(
        "/api/auth/extension/authorization-context",
        params={
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "state": "s" * 32,
        },
    )
    assert context.status_code == 200
    approval = await client.post(
        "/api/auth/extension/authorize",
        json={"request_token": context.json()["request_token"]},
        headers=web_headers,
    )
    assert approval.status_code == 200
    code = parse_qs(urlsplit(approval.json()["redirect_url"]).query)["code"][0]
    tokens = await client.post(
        "/api/auth/extension/token",
        data={
            "grant_type": "authorization_code",
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "code": code,
            "code_verifier": verifier,
        },
    )
    assert tokens.status_code == 200
    return {"Authorization": f"Bearer {tokens.json()['access_token']}"}


async def test_extension_can_request_explanations_only_with_ai_consent(
    db_only_client, monkeypatch, providers
):
    client = db_only_client
    primary, _, _ = providers
    web_headers = await account(client)
    extension_headers = await extension_account(client, monkeypatch, web_headers)
    phrase_choice = (await snapshot(client, extension_headers))["phrase"]
    assert not phrase_choice["enabled"]
    assert (
        await change(
            client,
            extension_headers,
            "phrase",
            True,
            phrase_choice["disclosure_version"],
        )
    ).status_code == 403

    selection = "/api/dictionary/explain-selection"
    requests = {
        WORD: {**word_request(), "explanation_locale": "zh-CN"},
        selection: {
            "learning_language": "en",
            "text": "spill the beans",
            "explanation_locale": "zh-CN",
        },
    }
    staged_headers = {
        **extension_headers,
        "Accept": "text/event-stream; profile=lumora-context-stages-v1",
    }
    for path, payload in requests.items():
        blocked = await client.post(path, json=payload, headers=staged_headers)
        assert blocked.status_code == 403
        assert blocked.json()["error"] == "ai.consent.required"
    primary.assert_not_awaited()

    version = (await snapshot(client, web_headers))["phrase"]["disclosure_version"]
    assert (
        await change(client, web_headers, "phrase", True, version)
    ).status_code == 200
    assert (await snapshot(client, extension_headers))["phrase"]["enabled"]
    contextual = await client.post(WORD, json=requests[WORD], headers=extension_headers)
    assert contextual.status_code == 200
    assert "fixture explanation" in contextual.text
    standalone = await client.post(
        selection, json=requests[selection], headers=extension_headers
    )
    assert standalone.status_code == 200
    assert standalone.json() == {"stage": "brief", "explanation": "fixture explanation"}
    assert primary.await_count == 2

    # The staged contextual response must not reuse the legacy answer cached above.
    for count, (path, payload) in enumerate(requests.items(), 3):
        staged = await client.post(path, json=payload, headers=staged_headers)
        assert staged.status_code == 200
        assert staged.headers["content-type"].startswith("text/event-stream")
        assert staged.headers["x-accel-buffering"] == "no"
        assert [
            json.loads(line.removeprefix("data: "))
            for line in staged.text.splitlines()
            if line.startswith("data: ")
        ] == [{"type": "chunk", "content": "fixture explanation"}, {"type": "done"}]
        assert primary.await_count == count
        assert primary.await_args.kwargs["stream"] is True
        prompt = primary.await_args.kwargs["messages"][-1]["content"]
        assert "## EN\n" in prompt and "## SE\n" in prompt and "## LOCAL\n" in prompt
        assert "Simplified Chinese (zh-CN)" in prompt
        assert payload["text"] in prompt
        if path == WORD:
            assert payload["sentence"] in prompt
        else:
            assert "No surrounding document context was supplied" in prompt
    assert (await change(client, web_headers, "phrase", False)).status_code == 200
    assert not (await snapshot(client, extension_headers))["phrase"]["enabled"]


async def test_extension_wordwise_checks_phrase_permission_before_provider_send(
    db_only_client, monkeypatch, providers
):
    client = db_only_client
    primary, fallback, _ = providers
    web_headers = await account(client)
    extension_headers = await extension_account(client, monkeypatch, web_headers)
    path = "/api/reading/wordwise/extension"
    item = {"id": "one", "term": "fragile", "context": "This box is not fragile."}
    payload = {"learning_language": "en", "items": [item]}
    service = ReadingWordWiseService()
    monkeypatch.setattr(reading, "reading_wordwise_service", service)

    assert (await client.post(path, json=payload)).status_code == 401
    denied = await client.post(path, json=payload, headers=extension_headers)
    assert denied.status_code == 403 and denied.json()["error"] == "ai.consent.required"
    primary.assert_not_awaited()

    version = (await snapshot(client, web_headers))["phrase"]["disclosure_version"]
    assert (
        await change(client, web_headers, "phrase", True, version)
    ).status_code == 200
    assert (
        await client.post(
            "/api/reading/wordwise", json=payload, headers=extension_headers
        )
    ).status_code == 403
    assert (
        await client.post(
            path,
            json={**payload, "items": [{**item, "lookupKind": "word"}]},
            headers=extension_headers,
        )
    ).status_code == 422
    primary.assert_not_awaited()
    primary.side_effect = None
    primary.return_value = NS(
        choices=[
            NS(message=NS(content='{"glosses":[{"id":"one","gloss":"easily broken"}]}'))
        ]
    )
    allowed = await client.post(path, json=payload, headers=extension_headers)
    assert allowed.status_code == 200
    assert allowed.json() == {
        "items": [{"id": "one", "status": "ready", "gloss": "easily broken"}]
    }
    primary.assert_awaited_once()
    assert json.loads(primary.await_args.kwargs["messages"][-1]["content"]) == {
        "items": [item]
    }

    generate = service.generate

    async def withdraw_before_provider_send(user_id, items, *, learning_language):
        assert (await change(client, web_headers, "phrase", False)).status_code == 200
        return await generate(user_id, items, learning_language=learning_language)

    monkeypatch.setattr(service, "generate", withdraw_before_provider_send)
    missed = {**payload, "items": [{**item, "context": "The fragile display broke."}]}
    withdrawn = await client.post(path, json=missed, headers=extension_headers)
    assert withdrawn.status_code == 403
    assert withdrawn.json()["error"] == "ai.consent.required"
    # Withdrawal also prevents returning a previously generated hint.
    assert (
        await client.post(path, json=payload, headers=extension_headers)
    ).status_code == 403
    primary.assert_awaited_once()
    fallback.assert_not_awaited()


async def test_sentence_help_and_collocations_reuse_cache_without_permission(
    db_only_client, providers
):
    client = db_only_client
    primary, fallback, _ = providers
    headers = await account(client)
    path = "/api/sentence-study"
    cached = f"We should call it a day. {uuid.uuid4().hex}"
    missed = f"We can look into it later. {uuid.uuid4().hex}"
    help_request = {
        "sentence": cached,
        "simplify_type": "vocabulary",
        "workflow": "reading",
        "learning_language": "en",
        "explanation_locale": "en-US",
    }
    batch = {
        "learning_language": "en",
        "sentences": [cached, missed],
        "allow_partial_results": True,
    }
    first = await client.post(f"{path}/simplify", json=help_request, headers=headers)
    assert '"code": "ai.consent.required"' in first.text
    prefetch = await client.post(
        f"{path}/prefetch-collocations",
        headers=headers,
        json={"learning_language": "en", "sentences": [missed]},
    )
    assert prefetch.status_code == 403
    primary.assert_not_awaited()

    version = (await snapshot(client, headers))["phrase"]["disclosure_version"]
    assert (await change(client, headers, "phrase", True, version)).status_code == 200
    generated = await client.post(
        f"{path}/simplify", json=help_request, headers=headers
    )
    assert "fixture explanation" in generated.text
    primary.return_value = NS(choices=[NS(message=NS(content="-"))])
    primary.side_effect = None
    generated = await client.post(
        f"{path}/detect-collocations",
        headers=headers,
        json={"learning_language": "en", "sentence": cached},
    )
    assert generated.json() == {"collocations": []}
    cache_only = await client.post(
        f"{path}/detect-collocations-batch",
        headers=headers,
        json={**batch, "cache_only": True},
    )
    assert cache_only.json()["results"] == {cached: []}
    assert cache_only.json()["failures"][missed]["code"] == "ai.consent.required"

    assert (await change(client, headers, "phrase", False)).status_code == 200
    reused = await client.post(f"{path}/simplify", json=help_request, headers=headers)
    assert '"cached": true' in reused.text and "fixture explanation" in reused.text
    partial = await client.post(
        f"{path}/detect-collocations-batch", headers=headers, json=batch
    )
    assert partial.json() == {
        "results": {cached: []},
        "failures": {
            missed: {
                "code": "ai.consent.required",
                "retryable": False,
                "retry_after_seconds": 0,
            }
        },
    }
    assert primary.await_count == 2
    fallback.assert_not_awaited()


@pytest.mark.parametrize("prefetch", [False, True], ids=["repair", "prefetch"])
async def test_collocation_work_cannot_use_replacement_grant(
    db_only_client, monkeypatch, providers, prefetch
):
    client = db_only_client
    primary, fallback, _ = providers
    headers = await account(client)
    version = (await snapshot(client, headers))["phrase"]["disclosure_version"]
    assert (await change(client, headers, "phrase", True, version)).status_code == 200
    text = f"We can work it out. {uuid.uuid4().hex}"
    path = "/api/sentence-study"

    async def replace_grant():
        assert (await change(client, headers, "phrase", False)).status_code == 200
        assert (
            await change(client, headers, "phrase", True, version)
        ).status_code == 200

    if prefetch:
        monkeypatch.setattr(settings, "COLLOCATION_PREFETCH_MAX_CONCURRENT", 1)
        release = asyncio.Event()
        original = sentence_study._prefetch_collocation_batch

        async def gated(*args, **kwargs):
            await release.wait()
            await original(*args, **kwargs)

        monkeypatch.setattr(sentence_study, "_prefetch_collocation_batch", gated)
        reply = await client.post(
            f"{path}/prefetch-collocations",
            headers=headers,
            json={"learning_language": "en", "sentences": [text]},
        )
        assert reply.json()["count"] == 1
        task = sentence_study._collocation_prefetch_running[-1]
        try:
            await replace_grant()
        finally:
            release.set()
            await asyncio.wait_for(task, timeout=3)
        primary.assert_not_awaited()
    else:

        async def invalid_output(**_kwargs):
            await replace_grant()
            return NS(choices=[NS(message=NS(content="invalid output"))])

        primary.side_effect = invalid_output
        reply = await client.post(
            f"{path}/detect-collocations",
            headers=headers,
            json={"learning_language": "en", "sentence": text},
        )
        assert reply.status_code == 403
        assert reply.json()["error"] == "ai.consent.required"
        primary.assert_awaited_once()
    fallback.assert_not_awaited()


@pytest.mark.parametrize("mode", ["continuous", "dictation"])
async def test_shared_caption_checks_the_initiating_mode_and_grant(
    db_only_client, monkeypatch, providers, mode
):
    client = db_only_client
    headers = await account(client)
    choices = await snapshot(client, headers)
    feature, other = (
        ("live_cc", "dictation") if mode == "continuous" else ("dictation", "live_cc")
    )
    assert choices["live_cc"]["recipients"] == ["Alibaba Cloud"]
    user = verify_token(headers["Authorization"].removeprefix("Bearer "))
    monkeypatch.setattr(
        realtime_caption,
        "require_websocket_auth",
        AsyncMock(return_value=str(user.user_id)),
    )

    async def wait_for_close():
        await asyncio.Event().wait()
        yield CaptionProviderTerminal()

    audio = AsyncMock()
    upstream = NS(send_audio=audio, events=wait_for_close, close=AsyncMock())
    opened = AsyncMock(return_value=upstream)
    module = RealtimeCaptionModule(
        adapters={"fun_asr": NS(provider_id="fun_asr", open=opened)},
        profile_resolver=realtime_caption.realtime_caption_profile_resolver,
    )
    monkeypatch.setattr(realtime_caption, "realtime_caption_module", module)
    sessions = app.dependency_overrides[get_async_session_factory]()
    version = choices[feature]["disclosure_version"]

    async def send_audio_then_resume():
        events = []
        frames = iter(
            [
                {
                    "text": json.dumps(
                        {"type": "session.start", "protocol_version": 1, "mode": mode}
                    )
                },
                {"bytes": b"\x01\x00"},
                {"bytes": b"\x02\x00"},
            ]
        )
        socket = NS(
            accept=AsyncMock(),
            receive=AsyncMock(side_effect=frames),
            send_json=AsyncMock(side_effect=events.append),
            close=AsyncMock(),
        )
        async with asyncio.timeout(3):
            await realtime_caption.realtime_caption_websocket(socket, sessions)
        return events

    assert (
        await change(client, headers, other, True, choices[other]["disclosure_version"])
    ).status_code == 200
    denied = await send_audio_then_resume()
    assert denied[0]["code"] == "ai.consent.required"
    opened.assert_not_awaited()
    assert (await change(client, headers, feature, True, version)).status_code == 200

    async def withdraw_after_first_frame(_frame):
        assert (await change(client, headers, feature, False)).status_code == 200
        assert (
            await change(client, headers, feature, True, version)
        ).status_code == 200

    audio.side_effect = withdraw_after_first_frame
    retired = await send_audio_then_resume()
    assert retired[0]["type"] == "session.ready"
    assert retired[-1]["code"] == "ai.consent.required"
    opened.assert_awaited_once()
    audio.assert_awaited_once_with(b"\x01\x00")
    upstream.close.assert_awaited_once()


async def test_mobile_dictation_checks_its_own_grant_before_provider_and_audio(
    db_only_client, monkeypatch, providers
):
    client = db_only_client
    headers = await account(client)
    token = verify_token(headers["Authorization"].removeprefix("Bearer "))
    monkeypatch.setattr(
        realtime_caption,
        "require_websocket_auth",
        AsyncMock(return_value=str(token.user_id)),
    )
    offer = (await client_features(client, headers))["lookup_dictation"]
    assert offer == {
        "state": "available",
        "mode": "streaming",
        "max_seconds": settings.REALTIME_CAPTION_MAX_SECONDS,
    }

    async def no_results_yet():
        await asyncio.Event().wait()
        yield CaptionProviderTerminal()

    audio_sink = AsyncMock()
    upstream_open = AsyncMock(
        return_value=NS(send_audio=audio_sink, events=no_results_yet, close=AsyncMock())
    )
    monkeypatch.setattr(
        realtime_caption,
        "lookup_dictation_caption_module",
        RealtimeCaptionModule(
            adapters={"fun_asr": NS(provider_id="fun_asr", open=upstream_open)},
            profile_resolver=realtime_caption.realtime_caption_profile_resolver,
        ),
    )
    session_factory = app.dependency_overrides[get_async_session_factory]()
    pcm = b"\x01\x00\x02\x00"

    async def dictate(*, revoke_after_ready=False):
        frames = iter(
            [
                {
                    "text": json.dumps(
                        {
                            "type": "session.start",
                            "protocol_version": 1,
                            "mode": "dictation",
                            "language": "auto",
                        }
                    )
                },
                {"bytes": pcm},
                {"text": json.dumps({"type": "session.close"})},
            ]
        )
        events = []

        async def send_json(event):
            events.append(event)
            if revoke_after_ready and event["type"] == "session.ready":
                response = await change(client, headers, "dictation", False)
                assert response.status_code == 200

        socket = NS(
            accept=AsyncMock(),
            send_json=send_json,
            receive=AsyncMock(side_effect=frames),
            close=AsyncMock(),
        )
        async with asyncio.timeout(3):
            await realtime_caption.lookup_dictation_websocket(socket, session_factory)
        return events

    choices = await snapshot(client, headers)
    assert choices["dictation"]["recipients"] == ["Apple", "Alibaba Cloud"]
    assert (
        await change(
            client, headers, "clip", True, choices["clip"]["disclosure_version"]
        )
    ).status_code == 200
    denied = await dictate()
    assert denied[0]["code"] == "ai.consent.required"
    upstream_open.assert_not_awaited()

    version = choices["dictation"]["disclosure_version"]
    assert (
        await change(client, headers, "dictation", True, version)
    ).status_code == 200
    assert not (await snapshot(client, headers))["phrase"]["enabled"]
    assert (await dictate())[0]["type"] == "session.ready"
    audio_sink.assert_awaited_once_with(pcm)

    with monkeypatch.context() as config:
        configure_asr(
            config,
            ASR_MAIN_FEATURES="clip,live_cc",
            ASR_OTHER_PROVIDER="voxtral",
            ASR_OTHER_FEATURES="dictation",
            ASR_OTHER_ENDPOINT="ws://127.0.0.1:9999/fixture",
        )
        assert (await client_features(client, headers)).get("lookup_dictation") is None
        assert (await dictate())[0]["code"] == "provider_disabled"
        upstream_open.assert_awaited_once()

    endpoint = (
        "wss://consent-fixture.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/inference"
    )
    configure_asr(
        monkeypatch,
        ASR_MAIN_WORKSPACE_HOST="consent-fixture.ap-southeast-1.maas.aliyuncs.com",
    )
    named = (await snapshot(client, headers))["dictation"]
    assert named["enabled"]
    assert named["recipients"] == choices["dictation"]["recipients"]
    assert named["disclosure_version"] != version
    assert (await client_features(client, headers))["lookup_dictation"] == offer
    retired = await dictate(revoke_after_ready=True)
    assert retired[0]["type"] == "session.ready"
    assert retired[-1]["code"] == "ai.consent.required"
    assert upstream_open.await_args.args[0].destination == (
        endpoint,
        "fun-asr-realtime",
    )
    audio_sink.assert_awaited_once_with(pcm)
    assert not (await snapshot(client, headers))["dictation"]["enabled"]


@pytest.fixture
async def library_consent_client(tmp_path, monkeypatch):
    # Library assignment and review make concurrent consent reads. Give each
    # request its own connection, not overlapping savepoints on one connection.
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'library-consent.db'}"
    )
    sessions = async_sessionmaker(engine, expire_on_commit=False)

    async def request_db():
        async with sessions() as db:
            yield db

    monkeypatch.setitem(app.dependency_overrides, get_db, request_db)
    monkeypatch.setitem(
        app.dependency_overrides, get_async_session_factory, lambda: sessions
    )
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with (
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://test"
            ) as client,
            sessions() as db,
        ):
            yield client, db
    finally:
        await engine.dispose()


async def test_library_scope_reaches_only_reviewed_metadata_and_stops_after_off(
    library_consent_client, monkeypatch, providers
):
    client, db_session = library_consent_client
    primary, fallback, _ = providers
    headers = await account(client)
    user = (await client.get("/api/auth/me", headers=headers)).json()
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Books",
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    book = SourceItem(
        source_db_id=source.id,
        item_id="fixture-book",
        item_type="book",
        title="Sample Mystery",
        status="active",
        detail_json={
            "local_book_id": "fixture-book",
            "source_format": "epub",
            "author": "Sample Author",
            "full_text": "PRIVATE book body",
        },
    )
    db_session.add(book)
    await db_session.flush()
    db_session.add(LibraryEntry(user_id=str(user["id"]), source_item_id=book.id))
    await db_session.commit()

    async def classify(*, messages, tool_choice, **unused):
        context = messages[1]["content"]
        assert "Group mysteries" in context and "Sample Mystery" in context
        assert "PRIVATE book body" not in context
        name = tool_choice["function"]["name"]
        if name == "return_library_collection_taxonomy":
            # Change the disclosure version after admission but keep the active
            # route valid. The assignment and review must not ask again.
            monkeypatch.setattr(llm_service, "fallback_model_name", "fixture-b-updated")
            result = {"collections": [{"title": "Mystery", "summary": "Mysteries"}]}
        else:
            prompt = json.loads(context)
            assert name == "return_new_book_collection_assignments"
            result = {
                "assignments": [
                    {
                        "i": prompt["books"][0]["item_id"],
                        "c": [prompt["available_collections"][0]["collection_key"]],
                    }
                ]
            }
        return NS(
            choices=[
                NS(
                    message=NS(
                        tool_calls=[
                            NS(
                                function=NS(name=name, arguments=json.dumps(result)),
                            )
                        ]
                    )
                )
            ]
        )

    primary.side_effect = classify
    version = (await snapshot(client, headers))["library"]["disclosure_version"]
    assert (await change(client, headers, "library", True, version)).status_code == 200
    payload = {"source_id": source.source_id, "instruction": "Group mysteries"}
    response = await client.post(LIBRARY, headers=headers, json=payload)
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["collections"][0]["item_ids"] == ["fixture-book"]
    assert result["quality"]["status"] == "verified"
    calls_before_off = primary.await_count
    assert (await change(client, headers, "library", False)).status_code == 200
    response = await client.post(LIBRARY, headers=headers, json=payload)
    assert response.status_code == 403
    assert primary.await_count == calls_before_off
    fallback.assert_not_awaited()


async def test_revocation_between_text_attempts_denies_fallback(
    db_only_client, providers
):
    primary, fallback, _ = providers
    headers = await account(db_only_client)
    version = (await snapshot(db_only_client, headers))["phrase"]["disclosure_version"]
    assert (
        await change(db_only_client, headers, "phrase", True, version)
    ).status_code == 200

    async def revoke_then_fail(**_kwargs):
        assert (
            await change(db_only_client, headers, "phrase", False)
        ).status_code == 200
        # A later opt-in doesn't revive work started under the old decision.
        assert (
            await change(db_only_client, headers, "phrase", True, version)
        ).status_code == 200
        raise TimeoutError()

    primary.side_effect = revoke_then_fail
    denied = await db_only_client.post(WORD, headers=headers, json=word_request())
    assert denied.status_code == 200, denied.text
    events = [
        json.loads(line.removeprefix("data: "))
        for line in denied.text.splitlines()
        if line.startswith("data: ")
    ]
    assert [(event["type"], event.get("code")) for event in events] == [
        ("error", "ai.consent.required"),
        ("done", None),
    ]
    primary.assert_awaited_once()
    fallback.assert_not_awaited()


async def test_legacy_speech_choices_require_a_matching_disclosure(
    db_only_client, db_session, providers
):
    headers = await account(db_only_client)
    user = verify_token(headers["Authorization"].removeprefix("Bearer "))
    features = ("clip", "dictation", "live_cc")
    original = await snapshot(db_only_client, headers)
    db_session.add(
        UserPreference(
            user_id=str(user.user_id),
            namespace="ai_consent",
            preferences_json={
                feature: {
                    "enabled": True,
                    "version": original[feature]["disclosure_version"]
                    if feature == "live_cc"
                    else "previous-disclosure",
                    "decided_at": "2026-01-01T00:00:00Z",
                }
                for feature in features
            },
        )
    )
    await db_session.commit()

    choices = await snapshot(db_only_client, headers)
    assert choices["live_cc"]["enabled"]
    for feature in ("clip", "dictation"):
        assert not choices[feature]["enabled"]
        assert choices[feature]["attention"] == "review"


async def test_qwen_clip_keeps_saved_permission_and_checks_it_before_sending(
    db_only_client, db_session, monkeypatch, providers
):
    client = db_only_client
    main_url = "wss://fixture.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/inference"
    flash_url = (
        "https://flash-fixture.cn-beijing.maas.aliyuncs.com"
        "/api/v1/services/aigc/multimodal-generation/generation"
    )
    profiles = dict(
        ASR_MAIN_FEATURES="live_cc,dictation",
        ASR_MAIN_API_KEY="fixture-realtime-key",
        ASR_MAIN_WORKSPACE_HOST="fixture.ap-southeast-1.maas.aliyuncs.com",
        ASR_SHORT_PROVIDER="aliyun",
        ASR_SHORT_FEATURES="clip",
        ASR_SHORT_API_KEY="fixture-flash-key",
        ASR_SHORT_WORKSPACE_HOST="consent-fixture.cn-beijing.maas.aliyuncs.com",
    )
    configure_asr(monkeypatch, **profiles)
    headers = await account(client)
    recent = (await client_features(client, headers))["podcast_recent_transcription"]
    assert recent["state"] == "available" and "available" not in recent
    assert recent["window_seconds"] == 15 and recent["prepared_audio"] is True
    assert isinstance(recent["tempo_restoration"], bool)
    before = await snapshot(client, headers)
    assert (
        await change(
            client, headers, "clip", True, before["clip"]["disclosure_version"]
        )
    ).status_code == 200

    feed = PodcastFeed(rss_url="https://example.invalid/flash-feed", title="Flash feed")
    db_session.add(feed)
    await db_session.flush()
    episode = PodcastEpisode(
        feed_id=feed.id,
        guid="flash-episode",
        title="Flash episode",
        audio_url="https://example.invalid/flash-episode.mp3",
    )
    db_session.add(episode)
    await db_session.flush()
    path = f"/api/podcast/episode/{episode.id}/transcribe-recent"
    pcm = b"\x01\x00\xfe\xff" * 120_000
    payload = {
        "pcm_base64": base64.b64encode(pcm).decode(),
        "media_start_seconds": 10,
        "media_end_seconds": 25,
        "prepare_audio": True,
        "capture_stage": "pre_speed",
        "capture_playback_rate": 1,
    }
    sent = []

    def upstream(request):
        sent.append(request)
        assert request.method == "POST" and str(request.url) == flash_url
        assert request.headers["Authorization"] == "Bearer fixture-rotated-clip-key"
        assert request.headers["X-DashScope-SSE"] == "disable"
        body = json.loads(request.content)
        assert body["model"] == "qwen3-asr-flash"
        assert body["parameters"] == {"asr_options": {"enable_itn": False}}
        audio = body["input"]["messages"][0]["content"][0]["audio"]
        assert audio.startswith("data:audio/wav;base64,")
        with wave.open(BytesIO(base64.b64decode(audio.split(",", 1)[1])), "rb") as wav:
            assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) == (
                16000,
                1,
                2,
            )
            assert wav.readframes(wav.getnframes()) == pcm
        return httpx.Response(
            200,
            json={
                "output": {
                    "choices": [
                        {
                            "finish_reason": "stop",
                            "message": {"content": [{"text": "The entire clip."}]},
                        }
                    ]
                }
            },
        )

    monkeypatch.setattr(
        clip_asr,
        "_client",
        lambda _proxy: httpx.AsyncClient(transport=httpx.MockTransport(upstream)),
    )
    profiles.update(
        ASR_SHORT_WORKSPACE_HOST="flash-fixture.cn-beijing.maas.aliyuncs.com",
        ASR_SHORT_CLIP_MODEL="qwen3-asr-flash",
        ASR_SHORT_API_KEY="fixture-rotated-clip-key",
    )
    configure_asr(monkeypatch, **profiles)
    after = await snapshot(client, headers)
    assert after["dictation"] == before["dictation"]
    assert after["clip"]["enabled"]
    assert after["clip"]["recipients"] == ["Alibaba Cloud Model Studio"]
    assert after["clip"]["disclosure_version"] != before["clip"]["disclosure_version"]
    for mode in ("dictation", "continuous"):
        route = realtime_caption.realtime_caption_profile_resolver.resolve(
            "fixture", mode
        )
        assert route.settings.destination == (main_url, "fun-asr-realtime")

    response = await client.post(path, headers=headers, json=payload)
    assert response.status_code == 200, response.text[:200]
    assert response.json()["text"] == "The entire clip."
    assert response.json()["prepared_audio"]["pcm_base64"] == payload["pcm_base64"]
    assert len(sent) == 1
    assert (
        await client.post(
            path.replace("transcribe-recent", "align-transcript"),
            headers=headers,
            json={},
        )
    ).status_code == 403

    async def revoke_during_preparation(pcm, **_kwargs):
        assert (await change(client, headers, "clip", False)).status_code == 200
        return pcm

    monkeypatch.setattr(
        alignment_service, "prepare_recent_audio", revoke_during_preparation
    )
    denied = await client.post(path, headers=headers, json=payload)
    assert denied.status_code == 403 and denied.json()["error"] == "ai.consent.required"
    assert len(sent) == 1


async def test_alignment_uses_the_existing_live_cc_grant_and_named_profile(
    db_only_client, db_session, monkeypatch, providers
):
    client = db_only_client
    profiles = dict(
        ASR_MAIN_FEATURES="clip,dictation",
        ASR_STREAM_PROVIDER="voxtral",
        ASR_STREAM_FEATURES="live_cc",
        ASR_STREAM_ENDPOINT="ws://127.0.0.1:9000/captions",
    )
    configure_asr(monkeypatch, **profiles)
    headers = await account(client)

    async def check_capability(expected):
        offer = (await client_features(client, headers)).get("podcast_alignment")
        if expected:
            assert offer["state"] == "available"
        else:
            assert offer is None

    prior = await snapshot(client, headers)
    prior_version = prior["live_cc"]["disclosure_version"]
    assert "alignment_recipients" not in prior["live_cc"]
    for feature in ("clip", "dictation"):
        saved = await change(
            client, headers, feature, True, prior[feature]["disclosure_version"]
        )
        assert saved.status_code == 200

    endpoint = "wss://consent-fixture.cn-beijing.maas.aliyuncs.com/api-ws/v1/inference"
    expanded = {**profiles, "ASR_MAIN_FEATURES": "clip,dictation,podcast_alignment"}
    configure_asr(monkeypatch, **expanded)
    choices = await snapshot(client, headers)
    subtitle = choices["live_cc"]
    expanded_version = subtitle["disclosure_version"]
    assert set(choices) == set(prior)
    assert subtitle["enabled"] is False
    assert subtitle["recipients"] == ["LumoraLingo"]
    assert subtitle["alignment_recipients"] == ["Alibaba Cloud"]
    # Discovery describes the configured route, not consent to submit audio.
    await check_capability(True)
    # New opt-ins must use the current disclosure; existing grants stay valid.
    assert (
        await change(client, headers, "live_cc", True, prior_version)
    ).status_code == 409

    words = "Today we explore how careful listening helps people learn unfamiliar words".split()
    transcript = [
        {"text": " ".join(words[:6]), "start_time": 100, "end_time": 105.5},
        {"text": " ".join(words[6:]), "start_time": 106, "end_time": 110.5},
    ]
    feed = PodcastFeed(rss_url="https://example.invalid/align-feed", title="Align feed")
    db_session.add(feed)
    await db_session.flush()
    episode = PodcastEpisode(
        feed_id=feed.id,
        guid="align-episode",
        title="Alignment",
        audio_url="https://example.invalid/align.mp3",
        transcript_revision="fixture-r1",
        transcript_segments=transcript,
    )
    db_session.add(episode)
    await db_session.flush()
    path = f"/api/podcast/episode/{episode.id}/align-transcript"
    pcm = b"\x01\x00" * 240_000
    body = {
        "transcript_revision": "fixture-r1",
        "pcm_base64": base64.b64encode(pcm).decode(),
        "media_start_seconds": 137,
        "media_end_seconds": 152,
    }
    sessions = []
    withdraw = False

    class Session:
        def __init__(self):
            self.sent = bytearray()
            self.finished = asyncio.Event()
            self.closed = False

        async def send_audio(self, chunk):
            self.sent.extend(chunk)
            if withdraw and len(self.sent) == len(chunk):
                assert (
                    await change(client, headers, "live_cc", False)
                ).status_code == 200
                # Opting back in cannot revive this request.
                assert (
                    await change(client, headers, "live_cc", True, expanded_version)
                ).status_code == 200

        async def finish_input(self):
            self.finished.set()

        async def events(self):
            await self.finished.wait()
            yield CaptionTranscriptFinal(
                " ".join(words),
                tuple(CaptionWord(word, i, i + 0.5) for i, word in enumerate(words)),
            )
            yield CaptionProviderTerminal()

        async def close(self):
            self.closed = True

    class Adapter:
        async def open(self, provider_settings, _metadata):
            assert provider_settings.destination == (endpoint, "fun-asr-realtime")
            assert provider_settings.api_key == "consent-fixture-key"
            session = Session()
            sessions.append(session)
            return session

    monkeypatch.setattr(
        alignment_service.podcast_alignment_service, "adapter", Adapter()
    )
    # Clip and Dictation do not admit a PCM body for alignment.
    denied = await client.post(path, headers=headers, json={})
    assert denied.status_code == 403 and denied.json()["error"] == "ai.consent.required"
    assert not sessions

    # Live CC stays valid, but new audio use needs its own disclosure.
    with monkeypatch.context() as no_alignment:
        configure_asr(no_alignment, **profiles)
        saved = await change(client, headers, "live_cc", True, prior_version)
        assert saved.status_code == 200, saved.text
    await check_capability(True)
    live = (await snapshot(client, headers))["live_cc"]
    assert live["enabled"] and not live["alignment_enabled"]
    assert live["attention"] == "alignment_added"
    denied = await client.post(path, headers=headers, json=body)
    assert denied.status_code == 403 and not sessions
    assert (
        await change(client, headers, "live_cc", True, expanded_version)
    ).status_code == 200
    assert (await snapshot(client, headers))["live_cc"]["alignment_enabled"]

    # Only the Live CC recipient changes. The unchanged alignment provider
    # must not receive audio while the shared subtitle switch is off.
    with monkeypatch.context() as changed_live:
        configure_asr(
            changed_live, ASR_MAIN_FEATURES="live_cc,clip,dictation,podcast_alignment"
        )
        live = (await snapshot(client, headers))["live_cc"]
        assert live["attention"] == "review" and not live["enabled"]
        assert live["alignment_recipients"] == ["Alibaba Cloud"]
        assert not live["alignment_enabled"]
        denied = await client.post(path, headers=headers, json=body)
        assert denied.status_code == 403 and not sessions

    result = await client.post(path, headers=headers, json=body)
    assert result.status_code == 200, result.text
    assert result.json()["offset_seconds"] == 37
    assert sessions[0].sent == pcm and sessions[0].closed

    withdraw = True
    denied = await asyncio.wait_for(client.post(path, headers=headers, json=body), 8)
    assert denied.status_code == 403 and denied.json()["error"] == "ai.consent.required"
    assert 0 < len(sessions[1].sent) < len(pcm)
    assert sessions[1].closed and not sessions[1].finished.is_set()
    await check_capability(True)

    configure_asr(monkeypatch, **profiles)
    await check_capability(False)
    current = (await snapshot(client, headers))["live_cc"]
    assert current["enabled"] is True and "alignment_recipients" not in current
    disabled = await client.post(path, headers=headers, json=body)
    assert disabled.status_code == 403
    assert len(sessions) == 2

    configure_asr(monkeypatch, **{**expanded, "ASR_STREAM_FEATURES": ""})
    await check_capability(False)
    assert "live_cc" not in await snapshot(client, headers)
