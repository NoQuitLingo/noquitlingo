# ruff: noqa: F811 -- reuse the real SQLite/PostgreSQL fixture
"""Media submission contracts, independent of live credentials and prices."""

import asyncio
import io
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock
import wave

import httpx
import pytest
import sqlalchemy as sa

from app.models.usage.orm import UsageAttempt, UsageBucket
from app.models.usage.pricing import PriceCatalog, UsagePolicy
from app.services.core.observability import ApplicationError
from app.services.usage import live, media, speech
from app.services.usage.runtime import UsageRuntime, owned_usage_scope
from app.services.voice.realtime_caption.models import (
    CaptionProviderTerminal,
    FunAsrCaptionSettings,
)
from app.services.voice.shared.profiles import ProviderSessionMetadata
from app.services.voice.speech_synthesis.base import (
    SynthesisRequest,
    VoiceSelection,
    SynthesisControls,
)
from app.services.voice.speech_synthesis.providers.deepgram import (
    DeepgramSpeechSynthesisAdapter,
)
from app.services.voice.speech_synthesis.providers.kitten import (
    KittenSpeechSynthesisAdapter,
)
from tests.helpers.usage import text_profile
from tests.integration.test_usage_ledger import ledger  # noqa: F401

pytestmark = [pytest.mark.integration, pytest.mark.asyncio(loop_scope="session")]


def configure(
    ledger,
    monkeypatch,
    feature,
    provider,
    endpoint,
    model,
    contract,
    meters,
    *,
    protocol,
    unit="milliseconds",
    **limits,
):
    service, sessions, _ = ledger
    profile = text_profile()
    profile.update(
        id="media",
        feature=feature,
        usage_contract=contract,
        billing_entity="session" if protocol == "live_session" else "task",
    )
    profile["binding"].update(
        provider=provider,
        endpoint=endpoint,
        requested_model=model,
        returned_models=[model],
        protocol=protocol,
    )
    if feature == "interactive_speech":
        profile["billing_entity"] = "utterance"
    if provider == "gemini":
        profile["binding"]["allowed_options"] = {"context_window_tokens": ["1000"]}
    profile["meters"] = [
        {
            "name": name,
            "unit": "tokens"
            if name.endswith("_tokens")
            else "seconds"
            if name.endswith("seconds")
            else "characters"
            if name == "billable_characters"
            else name,
            "rate": "1",
            "per_units": 1000,
            "quantity_kind": "decimal" if name.endswith("seconds") else "integer",
            "quantity_increment": "0.001" if name.endswith("seconds") else "1",
            "minimum_quantity": "0",
        }
        for name in meters
    ]
    catalog = PriceCatalog.model_validate_json(
        json.dumps({"version": "test", "profiles": [profile]})
    )
    policy = UsagePolicy.model_validate_json(
        json.dumps(
            {
                "version": "test",
                "budgets": {
                    f"{s}_{p}_usd": "100"
                    for s in ("user", "global")
                    for p in ("daily", "monthly")
                },
                "features": {
                    feature: {
                        "profile_ids": ["media"],
                        "unit": unit,
                        "daily": 100000,
                        "monthly": 1000000,
                        "starts_per_minute": 10,
                        "max_input_units": 10000,
                        "max_output_units": 100000,
                        "max_duration_seconds": 10,
                        "max_attempts_per_operation": 4,
                        **limits,
                    }
                },
            }
        )
    )
    service.configuration = type(service.configuration)(
        catalog, service.configuration.fx, policy, "media-test"
    )
    service.enabled_features = frozenset([feature])
    runtime = UsageRuntime(
        SimpleNamespace(
            USAGE_ENFORCEMENT="on",
            USAGE_PROVIDER_ACCOUNT_REF="test",
            TRANSCRIPTION_REMOTE_URL="http://127.0.0.1:9191/api/transcribe",
            TRANSCRIPTION_REMOTE_API_KEY="synthetic",
        )
    )
    runtime._service = service
    for module in (live, media, speech):
        monkeypatch.setattr(module, "get_usage_runtime", lambda: runtime)
    return runtime, sessions


class ByteStream(httpx.AsyncByteStream):
    async def __aiter__(self):
        yield b"fake-mp3"


@pytest.mark.parametrize(
    ("adapter_type", "provider", "endpoint", "model", "voice"),
    [
        (
            DeepgramSpeechSynthesisAdapter,
            "deepgram",
            "https://api.deepgram.com/v1/speak",
            "test-voice",
            "test-voice",
        ),
        (
            KittenSpeechSynthesisAdapter,
            "kitten",
            "https://api.kittenml.com/v1/audio/speech",
            "kitten-tts-2-nano",
            "eleanor_en",
        ),
    ],
    ids=["deepgram", "kitten"],
)
async def test_synthesis_owns_stream_then_replay_cannot_resubmit(
    ledger, monkeypatch, adapter_type, provider, endpoint, model, voice
):
    runtime, sessions = configure(
        ledger,
        monkeypatch,
        "paid_speech",
        provider,
        endpoint,
        model,
        "tts_unicode_v1",
        ["billable_characters"],
        protocol="speech_synthesis",
        unit="characters",
    )
    calls = []

    async def upstream(request):
        calls.append(request)
        return httpx.Response(
            200, headers={"Content-Type": "audio/mpeg"}, stream=ByteStream()
        )

    adapter = adapter_type(
        api_key="synthetic",
        default_voice_id=voice,
        timeout_seconds=3,
        client_factory=lambda: httpx.AsyncClient(
            transport=httpx.MockTransport(upstream)
        ),
    )
    request = SynthesisRequest("Hello你", None, VoiceSelection(), SynthesisControls())
    async with owned_usage_scope("1", "speech", "input", runtime=runtime):
        stream = await speech.synthesize_with_usage(adapter, request)
        async with sessions() as db:
            row = await db.scalar(sa.select(UsageAttempt))
            assert row.state == "submission_started" and row.capacity_held
        assert b"".join([c async for c in stream.chunks]) == b"fake-mp3"
        await stream.aclose()
    async with owned_usage_scope("1", "speech", "input", runtime=runtime):
        with pytest.raises(ApplicationError):
            await speech.synthesize_with_usage(adapter, request)
    async with sessions() as db:
        row = await db.scalar(sa.select(UsageAttempt))
        assert (row.state, row.capacity_held, row.settled_micro_usd) == (
            "settled",
            False,
            6000,
        )
        assert row.observed_quantities == {"billable_characters": 6}
    assert len(calls) == 1
    await adapter.aclose()


async def test_caption_duration_is_server_pcm_and_terminal_releases_capacity(
    ledger, monkeypatch
):
    runtime, sessions = configure(
        ledger,
        monkeypatch,
        "realtime_captions",
        "fun_asr",
        "wss://dashscope.aliyuncs.com/api-ws/v1/inference",
        "test-asr",
        "pcm16_duration_v1",
        ["audio_seconds"],
        protocol="live_session",
    )

    async def events():
        yield CaptionProviderTerminal()

    source = SimpleNamespace(
        send_audio=AsyncMock(),
        finish_input=AsyncMock(),
        close=AsyncMock(),
        events=events,
    )
    adapter = SimpleNamespace(
        provider_id="fun_asr", open=AsyncMock(return_value=source)
    )
    settings = FunAsrCaptionSettings("synthetic", "test-asr", "pcm", 16000, None)
    async with owned_usage_scope("1", "caption", "input", runtime=runtime):
        session = await live.open_metered_session(
            "realtime_captions",
            adapter,
            settings,
            ProviderSessionMetadata("s", "t", "1", "p", "test"),
        )
        await session.send_audio(b"\0" * 40000)
        assert len([e async for e in session.events()]) == 1
        await session.close()
        await session.close()
    async with sessions() as db:
        row = await db.scalar(sa.select(UsageAttempt))
        assert row.observed_quantities == {"audio_seconds": "1.25"}
        assert row.settled_micro_usd == 1250 and not row.capacity_held
        bucket = await db.scalar(
            sa.select(UsageBucket).where(UsageBucket.meter == "realtime_captions:daily")
        )
        assert (bucket.used, bucket.reserved) == (1250, 0)
    assert source.close.await_count == 1


async def test_interactive_speech_reserves_all_text_and_preserves_limit_error(
    ledger, monkeypatch
):
    from app.services.voice.speech_synthesis.interactive.models import (
        QwenTTSRealtimeSettings,
        QwenRegion,
        CancellationSignal,
    )

    runtime, sessions = configure(
        ledger,
        monkeypatch,
        "interactive_speech",
        "qwen_tts_realtime",
        "wss://dashscope.aliyuncs.com/api-ws/v1/realtime",
        "test-tts",
        "interactive_unicode_v1",
        ["billable_characters"],
        protocol="live_session",
        unit="characters",
        max_input_units=5,
    )
    accepted = []

    async def utterance(request, chunks, cancellation):
        async for text in chunks:
            accepted.append(text)
            yield b"\0\0"

    source = SimpleNamespace(stream_utterance=utterance, close=AsyncMock())
    adapter = SimpleNamespace(
        provider_id="qwen_tts_realtime", open=AsyncMock(return_value=source)
    )
    settings = QwenTTSRealtimeSettings(QwenRegion.CHINA, None, "test-tts", "voice")

    async def text():
        yield "hello"
        yield "!"

    async with owned_usage_scope("1", "interactive", "input", runtime=runtime):
        session = await live.open_metered_session(
            "interactive_speech", adapter, settings, None
        )
        with pytest.raises(live.UsageVoiceError) as failure:
            _ = [
                chunk
                async for chunk in session.stream_utterance(
                    None, text(), CancellationSignal.create()
                )
            ]
        assert failure.value.as_protocol_dict()["code"] == "usage.quota_exhausted"
        await session.close()
    assert accepted == ["hello"]
    async with sessions() as db:
        row = await db.scalar(sa.select(UsageAttempt))
        assert row.state == "uncertain" and row.capacity_held


@pytest.fixture
def short_audio(tmp_path):
    path = tmp_path / "audio.wav"
    with wave.open(str(path), "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(16000)
        wav.writeframes(b"\0" * 40000)
    return path


async def test_verified_audio_worker_stores_job_reference_and_ignores_asr_duration(
    ledger, monkeypatch, short_audio
):
    from app.services.transcription import AudioInput
    from app.services.transcription.remote import RemoteTranscriptionEngine

    runtime, sessions = configure(
        ledger,
        monkeypatch,
        "audio_transcription",
        "worker",
        "http://127.0.0.1:9191/api/transcribe",
        "transcription-worker-v1",
        "verified_audio_duration_v1",
        ["audio_seconds"],
        protocol="file_transcription",
    )
    requests = []

    def upstream(request):
        requests.append(request)
        if request.method == "POST":
            return httpx.Response(200, json={"job_id": "fake-task"})
        return httpx.Response(
            200,
            json={
                "status": "completed",
                "result": {"segments": [], "full_text": "hello", "duration": 0.01},
            },
        )

    original_client = httpx.Client
    monkeypatch.setattr(
        httpx,
        "Client",
        lambda **kwargs: original_client(transport=httpx.MockTransport(upstream)),
    )
    engine = RemoteTranscriptionEngine(
        "http://127.0.0.1:9191/api/transcribe", api_key="synthetic"
    )
    async with owned_usage_scope("1", "asr", "input", runtime=runtime):
        result = await asyncio.to_thread(
            media.metered_transcribe_sync, engine, AudioInput.from_file(short_audio)
        )
    assert result.full_text == "hello" and len(requests) == 2
    async with sessions() as db:
        row = await db.scalar(sa.select(UsageAttempt))
        assert row.observed_quantities == {"audio_seconds": "1.25"}
        assert row.product_units == 1250 and row.provider_request_id == "fake-task"
        assert row.settled_micro_usd == 1250


async def test_aliyun_attempt_recovers_only_with_its_original_endpoint_and_account(
    ledger, monkeypatch, short_audio
):
    from app.config import settings
    from app.services.content.podcast import podcast_transcription_service as podcast
    from app.services.transcription import (
        AudioInput,
        TranscriptionError,
        get_default_engine,
    )
    from app.services.usage.recovery import reconcile_once

    base_url = "https://test-workspace.ap-southeast-1.maas.aliyuncs.com/api/v1"
    submit_url = f"{base_url}/services/audio/asr/transcription"
    runtime, sessions = configure(
        ledger,
        monkeypatch,
        "audio_transcription",
        "aliyun_official",
        submit_url,
        "fun-asr",
        "verified_audio_duration_v1",
        ["audio_seconds"],
        protocol="file_transcription",
    )
    runtime.settings.TRANSCRIPTION_ALIYUN_BASE_URL = base_url
    runtime.settings.TRANSCRIPTION_STAGING_PUBLIC_BASE_URL = "https://app.invalid"
    monkeypatch.setattr(settings, "TRANSCRIPTION_ALIYUN_BASE_URL", base_url)
    monkeypatch.setattr(
        podcast,
        "stage_mobile_transcription_upload",
        AsyncMock(
            return_value=SimpleNamespace(audio_url="https://app.invalid/audio.wav")
        ),
    )

    engine = get_default_engine(provider="aliyun_official", api_key="synthetic")

    def accepted_but_result_lost(_audio, *, on_submitted):
        on_submitted("saved-aliyun-task")
        raise TranscriptionError("result lost", engine=engine.name)

    monkeypatch.setattr(engine, "transcribe", accepted_but_result_lost)
    async with owned_usage_scope("1", "aliyun-lost-task", "input", runtime=runtime):
        with pytest.raises(TranscriptionError, match="result lost"):
            await asyncio.to_thread(
                media.metered_transcribe_sync, engine, AudioInput.from_file(short_audio)
            )

    async with sessions() as db:
        row = await db.scalar(sa.select(UsageAttempt))
        assert row.state == "uncertain" and row.capacity_held
        assert row.price_snapshot["profile"]["binding"]["endpoint"] == submit_url

    requests = []

    def upstream(request):
        requests.append(
            (request.method, str(request.url), request.headers["Authorization"])
        )
        return httpx.Response(200, json={"output": {"task_status": "SUCCEEDED"}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
        runtime.settings.TRANSCRIPTION_ALIYUN_BASE_URL = (
            "https://dashscope.aliyuncs.com/api/v1"
        )
        assert await reconcile_once(runtime, client=client) == 0
        runtime.settings.TRANSCRIPTION_ALIYUN_BASE_URL = base_url
        runtime.settings.USAGE_PROVIDER_ACCOUNT_REF = "different-account"
        assert await reconcile_once(runtime, client=client) == 0
        assert requests == []

        runtime.settings.USAGE_PROVIDER_ACCOUNT_REF = "test"
        assert await reconcile_once(runtime, client=client) == 1

    assert requests == [
        ("GET", f"{base_url}/tasks/saved-aliyun-task", "Bearer synthetic")
    ]
    async with sessions() as db:
        row = await db.scalar(sa.select(UsageAttempt))
        assert row.state == "settled" and row.settled_micro_usd == 1250
        assert not row.capacity_held


async def test_ocr_dimensions_and_pages_funded_before_actual_submission(
    ledger, monkeypatch
):
    from PIL import Image
    from app.services.content.ocr.paddle_vl_official_api import (
        PaddleOcrVlOfficialApiProvider,
    )

    runtime, sessions = configure(
        ledger,
        monkeypatch,
        "ocr",
        "paddle_official",
        "https://paddleocr.aistudio-app.com/api/v2/ocr/jobs",
        "PaddleOCR-VL-1.6",
        "ocr_page_v1",
        ["pages"],
        protocol="ocr_page",
        unit="pages",
        max_input_units=100,
    )
    output = io.BytesIO()
    Image.new("RGB", (10, 10)).save(output, format="PNG")
    provider = PaddleOcrVlOfficialApiProvider(api_token="synthetic")

    async def scan(*args, usage_submission=None, **kwargs):
        await usage_submission.provider_reference("ocr-task")
        return SimpleNamespace(regions=[])

    provider.scan_image = AsyncMock(side_effect=scan)
    async with owned_usage_scope("1", "ocr", "input", runtime=runtime):
        await media.scan_with_usage(provider, output.getvalue(), "image/png")
    async with sessions() as db:
        row = await db.scalar(sa.select(UsageAttempt))
        assert row.observed_quantities == {"pages": 1}
        assert row.settled_micro_usd == 1000 and row.provider_request_id == "ocr-task"
    assert provider.scan_image.await_count == 1
    runtime.service.enabled_features = frozenset()
    async with owned_usage_scope("1", "ocr-disabled", "input", runtime=runtime):
        with pytest.raises(ApplicationError):
            await media.scan_with_usage(provider, output.getvalue(), "image/png")
    assert provider.scan_image.await_count == 1


async def test_live_conversation_repeated_snapshots_once_per_response(
    ledger, monkeypatch
):
    from app.services.voice.realtime_conversation.models import (
        ConversationUsage,
        ConversationResponseTerminal,
        GeminiConversationSettings,
    )

    names = [
        "text_input_tokens",
        "audio_input_tokens",
        "text_output_tokens",
        "audio_output_tokens",
    ]
    runtime, sessions = configure(
        ledger,
        monkeypatch,
        "realtime_conversation",
        "gemini",
        "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
        "test-live",
        "gemini_live_bounded_v1",
        names,
        protocol="live_session",
        max_output_units=10,
    )
    quantities = dict(zip(names, [2, 3, 0, 5]))

    async def events():
        for _ in range(2):
            yield ConversationUsage(quantities)
            yield ConversationUsage(quantities)
            yield ConversationResponseTerminal("completed")

    source = SimpleNamespace(send_audio=AsyncMock(), close=AsyncMock(), events=events)
    adapter = SimpleNamespace(provider_id="gemini", open=AsyncMock(return_value=source))
    async with owned_usage_scope("1", "live", "input", runtime=runtime):
        session = await live.open_metered_session(
            "realtime_conversation",
            adapter,
            GeminiConversationSettings("test-live", "voice", "system"),
            None,
        )
        await session.send_audio(b"\0" * 32000)
        assert len([event async for event in session.events()]) == 2
        await session.close()
    assert adapter.open.call_args.args[0].max_output_tokens == 10
    async with sessions() as db:
        row = await db.scalar(sa.select(UsageAttempt))
        assert row.observed_quantities == {
            key: value * 2 for key, value in quantities.items()
        }
        assert row.settled_micro_usd == 20000 and not row.capacity_held


async def test_legacy_hosted_routes_close_before_route_or_provider(monkeypatch):
    from app.services.usage import runtime as runtime_module

    runtime = SimpleNamespace(hosted=True)
    monkeypatch.setattr(runtime_module, "get_usage_runtime", lambda: runtime)
    endpoint = AsyncMock()
    middleware = runtime_module.UsageContextMiddleware(endpoint)
    sent = []

    async def send(message):
        sent.append(message)

    await middleware(
        {"type": "websocket", "path": "/api/voice-lab/deepgram/voice-agent"},
        AsyncMock(),
        send,
    )
    assert sent[0]["type"] == "websocket.close" and sent[0]["code"] == 1008
    sent.clear()
    await middleware({"type": "http", "path": "/api/voice-lab/stt"}, AsyncMock(), send)
    assert sent[0]["status"] == 503
    assert b"usage.temporarily_unavailable" in sent[1]["body"]
    endpoint.assert_not_awaited()


async def test_recovery_polls_saved_job_without_another_submission(ledger, monkeypatch):
    from datetime import timedelta
    from app.services.usage.recovery import reconcile_once
    from app.services.usage.submission import admitted_attempt
    from tests.helpers.usage import TEST_NOW

    runtime, sessions = configure(
        ledger,
        monkeypatch,
        "audio_transcription",
        "worker",
        "http://127.0.0.1:9191/api/transcribe",
        "transcription-worker-v1",
        "verified_audio_duration_v1",
        ["audio_seconds"],
        protocol="file_transcription",
    )
    async with owned_usage_scope("1", "lost-task", "input", runtime=runtime):
        async with admitted_attempt(
            "audio_transcription",
            provider="worker",
            endpoint="http://127.0.0.1:9191/api/transcribe",
            protocol="file_transcription",
            model="transcription-worker-v1",
            quantities={"audio_seconds": "1.25"},
            product_units=1250,
            runtime=runtime,
        ) as attempt:
            await attempt.provider_reference("saved-task")
    requests = []

    async def upstream(request):
        requests.append(request)
        return httpx.Response(200, json={"status": "completed"})

    runtime.service.clock = lambda: TEST_NOW + timedelta(minutes=5)
    async with httpx.AsyncClient(transport=httpx.MockTransport(upstream)) as client:
        assert await reconcile_once(runtime, client=client) == 1
        assert await reconcile_once(runtime, client=client) == 0
    assert [request.method for request in requests] == ["GET"]
    async with sessions() as db:
        row = await db.scalar(sa.select(UsageAttempt))
        assert (
            row.state == "settled"
            and row.settled_micro_usd == 1250
            and not row.capacity_held
        )
