# ruff: noqa: F811 -- shared SQLite/PostgreSQL ledger fixture
"""Authenticated Clip requests with real consent and accounting, no provider I/O."""

import asyncio
import base64
from io import BytesIO
import json
from unittest.mock import AsyncMock
import wave

from fastapi import FastAPI
import httpx
import pytest
from sqlalchemy import select

from app.api.routers.content_interfaces import podcast_alignment_routes
from app.api.routers.core import client_capabilities
from app.app_factory import register_exception_handlers
from app.asr_config import parse_asr_profiles
from app.config import settings
from app.core.db import get_async_session_factory
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.models.core.ai_consent_schemas import AiConsentUpdate
from app.models.core.preferences_orm import UserPreference
from app.models.usage.orm import UsageAttempt, UsageBucket, UsageOperation
from app.services.asr import FUN_ASR_FLASH
from app.services.content.podcast import alignment_service, clip_asr
from app.services.core import ai_consent
from app.services.core.auth import create_access_token
from app.services.usage import runtime as usage_runtime
from app.services.usage.service import usage_error
from tests.integration.test_usage_ledger import ledger  # noqa: F401
from tests.integration.test_usage_media_boundaries import configure

pytestmark = [pytest.mark.integration, pytest.mark.asyncio(loop_scope="session")]

PATH = "/api/podcast/episode/1/transcribe-recent"
HOST = "clip-test.ap-southeast-1.maas.aliyuncs.com"
ENDPOINT = f"https://{HOST}/api/v1/services/aigc/multimodal-generation/generation"


def profiles(**overrides):
    return parse_asr_profiles(
        {
            "ASR_SHORT_FEATURES": "clip",
            "ASR_SHORT_PROVIDER": "aliyun",
            "ASR_SHORT_WORKSPACE_HOST": HOST,
            "ASR_SHORT_API_KEY": "synthetic",
            **overrides,
        }
    )


def window(seconds=15, **options):
    return {
        "pcm_base64": base64.b64encode(bytes(seconds * 32_000)).decode(),
        "media_start_seconds": 1,
        "media_end_seconds": 16,
        **options,
    }


@pytest.fixture
async def clip(ledger, monkeypatch):
    _, sessions, engine = ledger
    runtime, _ = configure(
        ledger,
        monkeypatch,
        "podcast_clip",
        "aliyun",
        ENDPOINT,
        FUN_ASR_FLASH,
        "pcm16_duration_v1",
        ["audio_seconds"],
        protocol="short_audio",
        unit="actions",
        caption_estimate="fixed_estimate",
        daily=1,
        max_input_units=30_000,
        max_duration_seconds=31,
        max_output_units=4,
        max_attempts_per_operation=1,
    )
    monkeypatch.setattr(usage_runtime, "get_usage_runtime", lambda: runtime)
    monkeypatch.setattr(settings, "USAGE_ENFORCEMENT", "on")
    monkeypatch.setattr(settings, "ASR_PROFILES", profiles())
    async with engine.begin() as connection:
        for model in (UserPreference, PodcastFeed, PodcastEpisode):
            await connection.run_sync(model.__table__.create)
    async with sessions() as db:
        db.add(
            PodcastEpisode(
                id=1,
                feed=PodcastFeed(rss_url="https://example.invalid/feed", title="Feed"),
                guid="clip",
                title="Clip",
                audio_url="https://example.invalid/episode",
            )
        )
        await db.commit()
        await ai_consent.update_ai_consent(
            db,
            "1",
            AiConsentUpdate(
                feature="clip",
                enabled=True,
                disclosure_version=ai_consent.current_disclosures()["clip"].version,
            ),
        )

    upstream = AsyncMock(side_effect=AssertionError("Unexpected Clip submission"))
    monkeypatch.setattr(
        clip_asr,
        "_client",
        lambda _: httpx.AsyncClient(transport=httpx.MockTransport(upstream)),
    )
    app = FastAPI()
    register_exception_handlers(app)
    app.add_middleware(usage_runtime.UsageContextMiddleware)
    app.include_router(podcast_alignment_routes.router, prefix="/api/podcast")
    app.include_router(client_capabilities.router)
    app.dependency_overrides[get_async_session_factory] = lambda: sessions
    token = create_access_token({"sub": "1", "token_version": 0})[0]
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://test",
        headers={"Authorization": f"Bearer {token}", "Idempotency-Key": "clip-1"},
    ) as client:
        yield client, upstream, runtime


async def offer(client):
    response = await client.get("/api/client-capabilities")
    assert response.status_code == 200
    return response.json()["features"].get("podcast_recent_transcription")


async def test_clip_discovery_and_direct_post_require_the_same_paid_route(
    clip, monkeypatch
):
    client, upstream, runtime = clip
    assert (await offer(client))["window_seconds"] == 15
    other_host = profiles(ASR_SHORT_WORKSPACE_HOST=HOST.replace("clip-test", "other"))
    for obj, name, value in (
        (runtime.service, "paid_enabled", False),
        (runtime.service, "enabled_features", frozenset({"audio_transcription"})),
        (runtime.settings, "USAGE_PROVIDER_ACCOUNT_REF", "other"),
        (settings, "ASR_PROFILES", profiles(ASR_SHORT_CLIP_MODEL="qwen3-asr-flash")),
        (settings, "ASR_PROFILES", other_host),
    ):
        with monkeypatch.context() as patch:
            patch.setattr(obj, name, value)
            assert await offer(client) is None
            assert "clip" not in ai_consent.current_disclosures()
            # Refuse even a previously granted client before parsing its upload.
            denied = await client.post(PATH, json={})
            assert denied.status_code == 403
            assert denied.json()["error"] == "ai.consent.unavailable"
    upstream.assert_not_awaited()
    async with runtime.service.sessions() as db:
        assert await db.scalar(select(UsageOperation)) is None


@pytest.mark.parametrize("retime", [False, True], ids=["half-speed", "restored-3x"])
async def test_clip_funds_the_exact_submitted_pcm_once(
    clip, ledger, monkeypatch, retime
):
    client, upstream, _ = clip
    _, sessions, engine = ledger
    pcm = b"\x01\x00" * 240_001 if retime else bytes(960_000)
    quantities = {"audio_seconds": "15.0000625" if retime else "30"}
    # The synthetic tariff rounds each task up to whole seconds at $1 per 1,000.
    cost = 16_000 if retime else 30_000
    payload = window(30)
    if retime:
        payload = window(
            5, prepare_audio=True, capture_stage="post_speed", capture_playback_rate=3
        )
        monkeypatch.setattr(
            alignment_service, "prepare_recent_audio", AsyncMock(return_value=pcm)
        )

    async def accept(request):
        assert engine.pool.checkedout() == 0
        assert request.method == "POST" and str(request.url) == ENDPOINT
        content = json.loads(request.content)["input"]["messages"][0]["content"][0]
        encoded = content["input_audio"]["data"].split(",", 1)[1]
        with wave.open(BytesIO(base64.b64decode(encoded))) as wav:
            assert wav.readframes(wav.getnframes()) == pcm
        async with sessions() as db:
            attempt = (await db.scalars(select(UsageAttempt))).one()
            assert attempt.state == "submission_started" and attempt.capacity_held
            assert attempt.bounded_quantities == quantities
            assert attempt.reserved_micro_usd == cost
        return httpx.Response(200, text='data: {"output":{"text":"okay"}}\n\n')

    upstream.side_effect = accept
    result = await client.post(PATH, json=payload)
    assert result.status_code == 200 and result.json()["text"] == "okay"
    replay = await client.post(PATH, json=payload)
    assert replay.status_code == 409
    assert replay.json()["error"] == "usage.operation_conflict"
    denied = await client.post(PATH, json=payload, headers={"Idempotency-Key": "new"})
    assert denied.status_code == 429
    assert denied.json()["error"] == "usage.quota_exhausted"
    upstream.assert_awaited_once()
    async with sessions() as db:
        operation = (await db.scalars(select(UsageOperation))).one()
        assert operation.feature == "podcast_clip" and operation.voice
        assert operation.action_consumed and operation.capacity_state == "released"
        attempt = (await db.scalars(select(UsageAttempt))).one()
        assert attempt.observed_quantities == quantities and attempt.product_units == 1
        assert attempt.settled_micro_usd == cost and attempt.evidence == "estimated"
        assert attempt.state == "settled" and not attempt.capacity_held


async def test_clip_limits_prepared_pcm_and_transcript_bytes(clip, monkeypatch):
    client, upstream, runtime = clip
    monkeypatch.setattr(
        alignment_service,
        "prepare_recent_audio",
        AsyncMock(return_value=bytes(960_002)),  # One sample past max_input_units.
    )
    payload = window(
        10, prepare_audio=True, capture_stage="post_speed", capture_playback_rate=1.5
    )
    oversized = await client.post(PATH, json=payload)
    assert oversized.status_code == 429
    upstream.assert_not_awaited()
    async with runtime.service.sessions() as db:
        assert await db.scalar(select(UsageOperation)) is None

    upstream.side_effect = None
    upstream.return_value = httpx.Response(
        200, text='data: {"output":{"text":"你好"}}\n\n'
    )
    response = await client.post(PATH, json=window())
    assert response.status_code == 503 and "你好" not in response.text
    async with runtime.service.sessions() as db:
        attempt = (await db.scalars(select(UsageAttempt))).one()
        assert attempt.state == "settled" and attempt.settled_micro_usd == 15_000


@pytest.mark.parametrize("changed", ["consent", "policy"])
async def test_clip_revocation_at_handoff_prevents_send_and_charge(
    clip, monkeypatch, changed
):
    client, upstream, runtime = clip
    service = runtime.service
    authorize = ai_consent.require_live_consent

    def stale():
        raise usage_error("temporarily_unavailable")

    async def revoke_at_handoff(*args, **kwargs):
        async with service.sessions() as db:
            started = (
                await db.scalar(select(UsageAttempt.state)) == "submission_started"
            )
            if started and changed == "consent":
                await ai_consent.update_ai_consent(
                    db, "1", AiConsentUpdate(feature="clip", enabled=False)
                )
        await authorize(*args, **kwargs)
        if started and changed == "policy":
            monkeypatch.setattr(service, "admission_guard", stale)

    monkeypatch.setattr(ai_consent, "require_live_consent", revoke_at_handoff)
    response = await client.post(PATH, json=window())
    if changed == "consent":
        assert response.status_code == 403
        assert response.json()["error"] == "ai.consent.required"
    else:
        assert response.status_code == 503
        assert response.json()["error"] == "usage.temporarily_unavailable"
    upstream.assert_not_awaited()
    async with service.sessions() as db:
        attempt = (await db.scalars(select(UsageAttempt))).one()
        assert attempt.state == "cancelled" and not attempt.capacity_held
        operation = (await db.scalars(select(UsageOperation))).one()
        assert not operation.action_consumed
        buckets = list(await db.scalars(select(UsageBucket)))
        assert all(b.reserved == 0 for b in buckets)
        assert {b.meter for b in buckets if b.used} == {"podcast_clip:starts"}


async def test_clip_cancel_before_start_releases_unsubmitted_holds(clip, monkeypatch):
    client, upstream, runtime = clip
    waiting = asyncio.Event()

    async def block(*args, **kwargs):
        waiting.set()
        await asyncio.Event().wait()

    monkeypatch.setattr(ai_consent, "require_live_consent", block)
    async with asyncio.timeout(5):
        task = asyncio.create_task(client.post(PATH, json=window()))
        await waiting.wait()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    upstream.assert_not_awaited()
    async with runtime.service.sessions() as db:
        attempt = (await db.scalars(select(UsageAttempt))).one()
        assert attempt.state == "cancelled" and not attempt.capacity_held
        operation = (await db.scalars(select(UsageOperation))).one()
        assert not operation.action_consumed and operation.capacity_state == "released"
        assert all(b.reserved == 0 for b in await db.scalars(select(UsageBucket)))


async def test_lost_clip_response_keeps_holds_and_never_retries(clip):
    client, upstream, runtime = clip
    upstream.side_effect = httpx.ReadTimeout("lost response")
    assert (await client.post(PATH, json=window())).status_code == 503
    assert (await client.post(PATH, json=window())).status_code == 409
    runtime.service.paid_enabled = False
    assert (await client.post(PATH, json=window())).status_code == 403
    upstream.assert_awaited_once()
    async with runtime.service.sessions() as db:
        attempt = (await db.scalars(select(UsageAttempt))).one()
        assert attempt.state == "uncertain" and attempt.capacity_held
        operation = (await db.scalars(select(UsageOperation))).one()
        assert operation.state == "uncertain" and operation.capacity_state == "active"
        money = await db.scalars(
            select(UsageBucket.reserved).where(UsageBucket.meter.like("money:%"))
        )
        assert money.all() == [15_000] * 4
