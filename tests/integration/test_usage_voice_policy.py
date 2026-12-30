# ruff: noqa: F811 -- shared parameterized ledger fixture
"""Synthetic hosted voice policy changes against a real SQL ledger."""

import asyncio
from copy import copy
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.pragmas import install_sqlite_pragmas
from app.models.usage.orm import UsageAttempt, UsageBucket, UsageOperation
from app.services.core.observability import ApplicationError
from app.services.usage import speech
from app.services.usage.runtime import owned_usage_scope
from app.services.usage.service import usage_error
from app.services.voice.realtime_caption import capabilities
from app.services.voice.realtime_caption.models import CaptionProviderTerminal
from app.services.voice.realtime_caption.module import RealtimeCaptionModule
from app.services.voice.speech_synthesis.base import (
    SynthesisControls,
    SynthesisRequest,
    SynthesisStream,
    VoiceSelection,
)
from tests.integration.test_usage_ledger import ledger  # noqa: F401
from tests.integration.test_usage_media_boundaries import _caption_resolver, configure
from tests.voice.captions.test_module import FakeConnection, FakeProviderSession

pytestmark = [pytest.mark.integration, pytest.mark.asyncio(loop_scope="session")]

REQUEST = SynthesisRequest("abc", None, VoiceSelection(), SynthesisControls())


def _speech(ledger, monkeypatch, *, wait_seconds=2):
    runtime, _ = configure(
        ledger,
        monkeypatch,
        "paid_speech",
        "worker",
        "https://voice.invalid/v1/synthesize",
        "fixture",
        "tts_unicode_v1",
        ["billable_characters"],
        protocol="speech_synthesis",
        unit="characters",
        max_active_global=1,
        queue_wait_seconds=wait_seconds,
    )

    async def audio():
        yield b"test"

    adapter = SimpleNamespace(
        provider_id="worker",
        _base_url="https://voice.invalid",
        _cached_readiness=SimpleNamespace(model_id="fixture"),
        synthesize=AsyncMock(return_value=SynthesisStream(SimpleNamespace(), audio())),
    )
    return runtime, adapter


async def _block(service):
    return await service.begin(
        account_key="2",
        feature="paid_speech",
        idempotency_key="other-worker",
        fingerprint="fixture",
        voice=True,
    )


@pytest.mark.parametrize("ledger", ["sqlite"], indirect=True)
@pytest.mark.parametrize("tighten", [False, True])
async def test_speech_rechecks_binding_and_limits_after_another_worker_releases(
    ledger, monkeypatch, tighten
):
    runtime, adapter = _speech(ledger, monkeypatch)
    peer, _, schema = ledger
    held = await _block(peer)
    engine = create_async_engine(schema.url, pool_size=1, max_overflow=0)
    install_sqlite_pragmas(engine, database_url=str(schema.url))
    worker = copy(peer)
    worker.sessions = async_sessionmaker(
        engine, expire_on_commit=False, autoflush=False
    )
    manager = SimpleNamespace(service=worker)
    runtime._manager = manager

    async def release_and_reload(_delay):
        assert engine.pool.checkedout() == 0
        async with worker.sessions() as db:
            assert await db.scalar(sa.select(UsageAttempt)) is None
        await peer.finish(held.id)
        replacement = copy(worker)
        config = worker.configuration
        profile = config.catalog.profiles[0]
        meter = profile.meters[0].model_copy(update={"rate": "7"})
        updated = profile.model_copy(update={"id": "revised", "meters": (meter,)})
        limits = config.policy.features["paid_speech"].model_copy(
            update={
                "profile_ids": (updated.id,),
                "max_input_units": 2 if tighten else 4,
            }
        )
        replacement.configuration = replace(
            config,
            catalog=config.catalog.model_copy(update={"profiles": (updated,)}),
            policy=config.policy.model_copy(
                update={"features": {"paid_speech": limits}}
            ),
            content_hash="revised",
        )
        manager.service = replacement

    monkeypatch.setattr(speech, "sleep", release_and_reload)
    try:
        async with owned_usage_scope("1", "queued", "input", runtime=runtime):
            if tighten:
                with pytest.raises(ApplicationError) as denied:
                    await speech.synthesize_with_usage(adapter, REQUEST)
                assert denied.value.code == "usage.temporarily_unavailable"
                adapter.synthesize.assert_not_awaited()
            else:
                stream = await speech.synthesize_with_usage(adapter, REQUEST)
                # A subsequent rollback cannot reprice the submitted stream.
                manager.service = worker
                assert [chunk async for chunk in stream.chunks] == [b"test"]
                await stream.aclose()
                adapter.synthesize.assert_awaited_once()
        async with worker.sessions() as db:
            rows = list(await db.scalars(sa.select(UsageAttempt)))
            assert [(a.profile_id, a.settled_micro_usd) for a in rows] == (
                [] if tighten else [("revised", 21000)]
            )
    finally:
        await engine.dispose()


@pytest.mark.parametrize("wait_seconds,cancel", [(0, False), (2, False), (2, True)])
async def test_speech_wait_timeout_and_cancellation_do_not_fund_an_attempt(
    ledger, monkeypatch, wait_seconds, cancel
):
    runtime, adapter = _speech(ledger, monkeypatch, wait_seconds=wait_seconds)
    held = await _block(runtime.service)
    waiting = asyncio.Event()
    elapsed = 0.0

    async def wait(delay):
        nonlocal elapsed
        waiting.set()
        if cancel:
            await asyncio.Event().wait()
        elapsed += delay

    monkeypatch.setattr(speech, "sleep", wait)
    monkeypatch.setattr(speech, "monotonic", lambda: elapsed)
    async with (
        asyncio.timeout(5),
        owned_usage_scope("1", "queued", "input", runtime=runtime),
    ):
        task = asyncio.create_task(speech.synthesize_with_usage(adapter, REQUEST))
        if cancel:
            await waiting.wait()
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        else:
            with pytest.raises(ApplicationError) as denied:
                await task
            assert denied.value.code == "usage.concurrency_limited"
            assert elapsed == pytest.approx(wait_seconds)
    await runtime.service.finish(held.id)
    adapter.synthesize.assert_not_awaited()
    async with runtime.service.sessions() as db:
        assert await db.scalar(sa.select(UsageAttempt)) is None
        assert (await db.scalars(sa.select(UsageOperation.id))).all() == [held.id]
        assert (await db.scalars(sa.select(UsageBucket.meter))).all() == [
            "paid_speech:starts"
        ]


async def test_speech_never_retries_provider_capacity_errors(ledger, monkeypatch):
    runtime, adapter = _speech(ledger, monkeypatch)
    adapter.synthesize.side_effect = usage_error("concurrency_limited")
    async with owned_usage_scope("1", "post-submit", "input", runtime=runtime):
        with pytest.raises(ApplicationError):
            await speech.synthesize_with_usage(adapter, REQUEST)
    adapter.synthesize.assert_awaited_once()
    async with runtime.service.sessions() as db:
        attempt = (await db.scalars(sa.select(UsageAttempt))).one()
        assert attempt.state == "uncertain" and attempt.capacity_held


@pytest.mark.parametrize(
    "mode,dictation_cap,expected",
    [("dictation", 2, 2), ("dictation", 9, 5), ("continuous", 2, 7)],
)
async def test_caption_discovery_reservation_and_pcm_share_the_mode_limit(
    ledger, monkeypatch, mode, dictation_cap, expected
):
    resolver = _caption_resolver("fixture")
    profile = resolver.resolve("1", mode)
    runtime, sessions = configure(
        ledger,
        monkeypatch,
        "realtime_captions",
        profile.provider_id,
        *profile.settings.destination,
        "pcm16_duration_v1",
        ["audio_seconds"],
        protocol="live_session",
        max_input_units=7500,
        dictation_max_seconds=dictation_cap,
    )
    monkeypatch.setattr(capabilities, "get_usage_runtime", lambda: runtime)
    offer = capabilities.caption_capability("1", resolver, mode)
    assert offer.max_seconds == expected
    if mode == "dictation":
        assert (
            capabilities.caption_capability("1", resolver, mode, lookup=True) == offer
        )

    provider = FakeProviderSession()
    adapter = SimpleNamespace(
        provider_id=profile.provider_id, open=AsyncMock(return_value=provider)
    )
    module = RealtimeCaptionModule(
        adapters={profile.provider_id: adapter}, profile_resolver=resolver
    )
    connection = FakeConnection()
    await connection.send_control(
        {
            "type": "session.start",
            "protocol_version": 1,
            "mode": mode,
            "language": "auto",
        }
    )
    async with (
        owned_usage_scope("1", mode, "input", runtime=runtime),
        asyncio.TaskGroup() as group,
    ):
        group.create_task(module.run(connection, user_id="1"))
        ready = await connection.wait_for_json("session.ready")
        assert ready["limits"]["max_seconds"] == expected
        for _ in range(expected):
            await connection.send_audio(bytes(32002))
        ended = await connection.wait_for_json("input.ended")
        assert ended["reason"] == "max_duration"
        await provider.emit(CaptionProviderTerminal())
    assert sum(map(len, provider.incoming_audio)) == expected * 32000
    async with sessions() as db:
        attempt = (await db.scalars(sa.select(UsageAttempt))).one()
        assert attempt.product_units == expected * 1000
        assert attempt.state == "settled"
