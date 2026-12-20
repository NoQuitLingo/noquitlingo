import asyncio
import base64
from dataclasses import asdict
from io import BytesIO
import json
from unittest.mock import AsyncMock
import wave

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient, MockTransport, Response
import pytest
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.deps.auth import get_current_user_id
from app.api.routers.content_interfaces import podcast_alignment_routes as routes
from app.asr_config import parse_asr_profiles
from app.config import Settings
from app.models.content.podcast_alignment_schemas import PodcastAlignmentRequest
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.models.core.ai_consent_schemas import AiConsentUpdate
from app.models.core.preferences_orm import UserPreference
from app.services.content.podcast.alignment import TimedText, estimate_alignment
from app.services.content.podcast import alignment_service, clip_asr
from app.services.content.podcast.alignment_service import (
    AlignmentBusy,
    PodcastAlignmentService,
)
from app.services.core import ai_consent
from app.services.voice.realtime_caption.models import CaptionWord
from app.services.voice.realtime_caption.providers import fun_asr
from app.services.voice.realtime_caption.providers.fun_asr_words import (
    project_final_words,
)
from app.services.voice.shared.errors import ProviderProtocolError, VoiceError
from tests.voice.captions._upstream import FunAsrUpstream


FLASH_URL = "https://fixture.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation"
TEXT = "Today we explore how careful listening helps people learn unfamiliar words."
WORDS = TEXT.split()
REFERENCE = [
    TimedText(" ".join(WORDS[:6]), 100, 105.5),
    TimedText(" ".join(WORDS[6:]), 106, 110.5),
]


def recognized(shift=0):
    return [TimedText(word, i + shift, i + shift + 0.5) for i, word in enumerate(WORDS)]


def test_alignment_uses_words_and_maps_playback_speed():
    result = estimate_alignment(REFERENCE, recognized(), media_start=137)
    assert result.status == "matched"
    assert result.offset_seconds == 37
    fast = [
        TimedText(w.text, w.start_time / 1.5, w.end_time / 1.5) for w in recognized()
    ]
    assert (
        estimate_alignment(
            REFERENCE, fast, media_start=77, media_seconds_per_audio_second=1.5
        ).offset_seconds
        == -23
    )


def test_overlapping_repetitions_remain_ambiguous():
    phrase = "we enjoy learning new words every single day"
    reference = [TimedText(phrase, 100 + i * 4, 104 + i * 4) for i in range(3)]
    observed = [
        TimedText(word, i * 0.5, (i + 1) * 0.5)
        for i, word in enumerate((phrase + " " + phrase).split())
    ]
    assert (
        estimate_alignment(reference, observed, media_start=137).status
        == "ambiguous_text"
    )


def test_crossing_ad_and_duplicate_passages_never_return_an_offset():
    crossing = [
        TimedText(
            w.text,
            w.start_time + (8 if i >= 6 else 0),
            w.end_time + (8 if i >= 6 else 0),
        )
        for i, w in enumerate(recognized())
    ]
    result = estimate_alignment(REFERENCE, crossing, media_start=100)
    assert result.status == "inconsistent_timing"
    assert result.offset_seconds is None
    duplicate = REFERENCE + [
        TimedText(s.text, s.start_time + 60, s.end_time + 60) for s in REFERENCE
    ]
    assert (
        estimate_alignment(duplicate, recognized(), media_start=100).status
        == "ambiguous_text"
    )


@pytest.mark.parametrize(
    "observed,status",
    [
        ([], "insufficient_speech"),
        (
            [
                TimedText(
                    "This unrelated advertisement describes a wonderful holiday in another country tomorrow",
                    0,
                    10,
                )
            ],
            "no_match",
        ),
    ],
)
def test_unusable_speech_is_not_a_correction(observed, status):
    assert estimate_alignment(REFERENCE, observed, media_start=100).status == status


def test_fun_native_words_keep_contractions_and_digits_but_reject_mismatch():
    raw = [
        {"text": word, "begin_time": i * 100, "end_time": (i + 1) * 100}
        for i, word in enumerate(["they", "re", "2", "0", "2", "8"])
    ]
    assert project_final_words({"text": "they're 2028.", "words": raw}) == (
        CaptionWord("they're", 0, 0.2),
        CaptionWord("2028.", 0.2, 0.6),
    )
    with pytest.raises(ProviderProtocolError):
        project_final_words({"text": "they're 2029.", "words": raw})
    raw[1]["begin_time"] = -1
    with pytest.raises(ProviderProtocolError):
        project_final_words({"text": "they're 2028.", "words": raw})


def payload(**overrides):
    return dict(
        transcript_revision="r1",
        pcm_base64=base64.b64encode(b"\0" * 480_000).decode(),
        media_start_seconds=137,
        media_end_seconds=152,
        **overrides,
    )


def config(*, hosted=False, **overrides):
    return Settings(
        _env_file=None,
        USAGE_ENFORCEMENT="on" if hosted else "self_hosted",
        PROXY_URL="",
        ASR_PROFILES=parse_asr_profiles(
            {
                "ASR_TIMED_PROVIDER": "aliyun",
                "ASR_TIMED_WORKSPACE_HOST": "timed.ap-southeast-1.maas.aliyuncs.com",
                "ASR_TIMED_API_KEY": "test-alignment",
                "ASR_TIMED_FEATURES": "live_cc,podcast_alignment",
                "ASR_SHORT_PROVIDER": "aliyun",
                "ASR_SHORT_WORKSPACE_HOST": "fixture.cn-beijing.maas.aliyuncs.com",
                "ASR_SHORT_API_KEY": "test-flash",
                "ASR_SHORT_FEATURES": "clip",
                **overrides,
            }
        ),
        REALTIME_CAPTION_USE_PROXY=False,
        TRANSCRIPTION_FFMPEG_PATH="",
    )


@pytest.mark.parametrize(
    "overrides",
    [
        {"ASR_SHORT_WORKSPACE_HOST": ""},
        {"ASR_SHORT_WORKSPACE_HOST": "fixture.cn-beijing.maas.aliyuncs.com.invalid"},
        {"ASR_SHORT_API_KEY": ""},
        {"hosted": True},
        {"ASR_SHORT_CLIP_MODEL": "unsupported"},
    ],
    ids=["missing-endpoint", "untrusted-endpoint", "missing-key", "hosted", "model"],
)
def test_unavailable_clip_never_uses_the_configured_alignment_recognizer(overrides):
    service = PodcastAlignmentService(config=config(**overrides))
    assert service.alignment_destination() is not None
    assert not service.available()
    with (
        pytest.raises(VoiceError, match="not enabled"),
        service.admission("u", clip=True),
    ):
        pytest.fail("Clip should not fall back to the timestamp alignment provider")


@pytest.mark.parametrize(
    "overrides",
    [
        {"ASR_TIMED_FEATURES": "podcast_alignment"},
        {"ASR_TIMED_FEATURES": "live_cc"},
        {
            "ASR_TIMED_FEATURES": "live_cc",
            "ASR_LOCAL_PROVIDER": "voxtral",
            "ASR_LOCAL_ENDPOINT": "ws://localhost:8001/captions",
            "ASR_LOCAL_FEATURES": "podcast_alignment",
        },
    ],
    ids=["missing-live-disclosure", "missing-timed-route", "text-only"],
)
def test_alignment_requires_both_disclosed_live_cc_and_timed_words(overrides):
    service = PodcastAlignmentService(config=config(**overrides))
    assert service.alignment_destination() is None
    assert service.available()
    with pytest.raises(VoiceError, match="not enabled"), service.admission("u"):
        pytest.fail("Alignment must not use the Live CC or Clip route")


@pytest.mark.asyncio
@pytest.mark.parametrize("timing", [True, False], ids=["word-times", "text-only"])
async def test_recognizer_uses_final_native_times_and_always_closes(
    monkeypatch, timing
):
    consent = AsyncMock()
    monkeypatch.setattr(alignment_service, "require_live_consent", consent)
    endpoint = "wss://timed.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/inference"
    sentence = {"text": TEXT, "sentence_end": True}
    if timing:
        sentence["words"] = [
            {"text": w, "begin_time": i * 1000, "end_time": i * 1000 + 500}
            for i, w in enumerate(WORDS)
        ]
    socket = FunAsrUpstream(sentence)
    connect = AsyncMock(return_value=socket)
    monkeypatch.setattr(fun_asr, "FixedEndpointConnect", connect)
    settings = config()
    service = PodcastAlignmentService(config=settings)
    profile = service.alignment_profile()
    # A later configuration cannot redirect a prepared window or substitute a key.
    settings.ASR_PROFILES = config(ASR_TIMED_API_KEY="rotated").ASR_PROFILES
    pcm = b"\x01\x00" * 240_000
    if timing:
        assert await service._recognize(pcm, 15, profile) == recognized()
    else:
        with pytest.raises(ProviderProtocolError):
            await service._recognize(pcm, 15, profile)
    connect.assert_awaited_once()
    assert connect.await_args.args == (endpoint,)
    assert connect.await_args.kwargs["additional_headers"] == {
        "Authorization": "Bearer test-alignment"
    }
    assert consent.await_args.kwargs["destination"] == (endpoint, "fun-asr-realtime")
    assert json.loads(socket.sent[0])["payload"]["model"] == "fun-asr-realtime"
    frames = socket.sent[1:-1]
    assert socket.closed and len(frames) == 150
    assert b"".join(frames) == pcm


@pytest.mark.asyncio
async def test_provider_wait_releases_sql_and_revision_change_refuses_result(
    tmp_path, monkeypatch
):
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'alignment.db'}",
        pool_size=1,
        max_overflow=0,
        pool_timeout=0.25,
    )
    factory = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        for table in (PodcastFeed.__table__, PodcastEpisode.__table__):
            await connection.run_sync(table.create)
    async with factory() as db:
        db.add(PodcastFeed(id=1, rss_url="https://example.test/feed", title="Feed"))
        db.add(
            PodcastEpisode(
                id=1,
                feed_id=1,
                guid="test",
                title="Test",
                audio_url="https://example.test/audio",
                transcript_revision="r1",
                transcript_segments=[asdict(s) for s in REFERENCE],
            )
        )
        await db.commit()
    service = PodcastAlignmentService(config=config())
    entered, release = asyncio.Event(), asyncio.Event()

    async def recognize(*_args):
        entered.set()
        await release.wait()
        return recognized()

    monkeypatch.setattr(service, "_recognize", recognize)
    request = PodcastAlignmentRequest(**payload())
    task = asyncio.create_task(
        service.align(
            user_id="u", episode_id=1, request=request, session_factory=factory
        )
    )
    try:
        await asyncio.wait_for(entered.wait(), 2)
        assert engine.pool.checkedout() == 0
        with pytest.raises(AlignmentBusy):
            await service.align(
                user_id="u", episode_id=1, request=request, session_factory=factory
            )
        async with factory() as db:
            assert await db.scalar(text("SELECT 1")) == 1
            await db.execute(
                update(PodcastEpisode)
                .where(PodcastEpisode.id == 1)
                .values(transcript_revision="r2")
            )
            await db.commit()
        release.set()
        result = await task
        assert result.status == "transcript_changed"
        assert result.offset_seconds is None
        assert not service._active_users
        current = request.model_copy(update={"transcript_revision": "r2"})
        matched = await service.align(
            user_id="u", episode_id=1, request=current, session_factory=factory
        )
        assert matched.status == "matched"
        assert matched.offset_seconds == 37
        # Cancellation must release admission, even during a provider wait.
        entered.clear()
        release.clear()
        task = asyncio.create_task(
            service.align(
                user_id="u", episode_id=1, request=current, session_factory=factory
            )
        )
        await asyncio.wait_for(entered.wait(), 2)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert not service._active_users
        async with factory() as db:
            assert await db.scalar(select(PodcastEpisode.transcript_segments)) == [
                asdict(s) for s in REFERENCE
            ]
    finally:
        release.set()
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        await engine.dispose()


@pytest.mark.asyncio
async def test_recent_transcription_preserves_text_without_existing_subtitles(
    tmp_path, monkeypatch
):
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'recent.db'}", pool_size=1, max_overflow=0
    )
    factory = async_sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(
        ai_consent,
        "current_disclosures",
        lambda: {
            "clip": ai_consent.Disclosure(
                "reviewed", ("Test",), ((FLASH_URL, "fun-asr-flash-2026-06-15"),)
            )
        },
    )
    async with engine.begin() as connection:
        for table in (
            PodcastFeed.__table__,
            PodcastEpisode.__table__,
            UserPreference.__table__,
        ):
            await connection.run_sync(table.create)
    async with factory() as db:
        db.add(PodcastFeed(id=1, rss_url="https://example.test/feed", title="Feed"))
        db.add(
            PodcastEpisode(
                id=1,
                feed_id=1,
                guid="recent",
                title="Recent",
                audio_url="https://example.test/audio",
            )
        )
        await db.commit()
        await ai_consent.update_ai_consent(
            db,
            "u",
            AiConsentUpdate(
                feature="clip", enabled=True, disclosure_version="reviewed"
            ),
        )

    received = []
    lines = [
        ("I'd listen again.", "I'd listen", 120, 500, "again", 560, 890),
        ("I'd listen again. Wouldn't you?", "Wouldn't", 1200, 1480, "you", 1500, 1800),
    ]

    def upstream(request):
        assert engine.pool.checkedout() == 0
        assert str(request.url) == FLASH_URL
        assert request.headers["Authorization"] == "Bearer test-flash"
        assert request.headers["X-DashScope-SSE"] == "enable"
        body = json.loads(request.content)
        assert body["model"] == "fun-asr-flash-2026-06-15"
        audio = body["input"]["messages"][0]["content"][0]["input_audio"]["data"]
        with wave.open(BytesIO(base64.b64decode(audio.split(",", 1)[1]))) as wav:
            assert (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) == (
                16000,
                1,
                2,
            )
            received.append(wav.readframes(wav.getnframes()))
        events = []
        for i, (transcript, first, start, end, last, last_start, last_end) in enumerate(
            lines, 1
        ):
            output = {
                "text": transcript,
                "sentence": {
                    "sentence_id": i,
                    "sentence_end": True,
                    "words": [
                        {
                            "text": first,
                            "begin_time": start,
                            "end_time": end,
                            "fixed": True,
                        },
                        {
                            "text": last,
                            "begin_time": last_start,
                            "end_time": last_end,
                            "fixed": True,
                        },
                    ],
                },
            }
            events.append(
                "event: result\r\ndata:" + json.dumps({"output": output}) + "\r\n\r\n"
            )
        return Response(
            200, headers={"Content-Type": "text/event-stream"}, text="".join(events)
        )

    monkeypatch.setattr(
        clip_asr, "_client", lambda _: AsyncClient(transport=MockTransport(upstream))
    )
    prepared_pcm = b"\x01\x02" * 240_000

    async def restore_tempo(pcm, *, media_duration, capture_stage, ffmpeg):
        assert (
            len(pcm) == 320_000
            and media_duration == 15
            and capture_stage == "post_speed"
        )
        return prepared_pcm

    monkeypatch.setattr(alignment_service, "prepare_recent_audio", restore_tempo)
    service = PodcastAlignmentService(config=config())
    monkeypatch.setattr(routes, "podcast_alignment_service", service)
    app = FastAPI()
    app.include_router(routes.router, prefix="/api/podcast")
    app.dependency_overrides[get_current_user_id] = lambda: "u"
    app.dependency_overrides[routes.get_async_session_factory] = lambda: factory
    request = payload()
    request.pop("transcript_revision")
    path = "/api/podcast/episode/1/transcribe-recent"
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            with service.admission("u", clip=True):
                assert (await client.post(path, json=request)).status_code == 429
            response = await client.post(path, json=request)
            assert response.status_code == 200
            assert response.headers["cache-control"] == "private, no-store"
            assert response.json() == {
                "content_language": "und",
                "text": "I'd listen again. Wouldn't you?",
                "media_start_seconds": 137,
                "media_end_seconds": 152,
            }
            assert len(received) == 1 and not service._active_users
            prepared = await client.post(
                path,
                json={
                    **request,
                    "prepare_audio": True,
                    "pcm_base64": base64.b64encode(b"\x00" * 320_000).decode(),
                    "capture_stage": "post_speed",
                    "capture_playback_rate": 1.5,
                },
            )
            assert prepared.status_code == 200
            audio = prepared.json()["prepared_audio"]
            assert base64.b64decode(audio["pcm_base64"]) == received[1] == prepared_pcm
            assert audio["duration_seconds"] == 15
            assert prepared.json()["text"] == response.json()["text"]
            assert prepared.json()["timed_spans"] == [
                {"text_start": 0, "text_end": 10, "start_ms": 120, "end_ms": 500},
                {"text_start": 11, "text_end": 16, "start_ms": 560, "end_ms": 890},
                {"text_start": 18, "text_end": 26, "start_ms": 1200, "end_ms": 1480},
                {"text_start": 27, "text_end": 30, "start_ms": 1500, "end_ms": 1800},
            ]
            assert (
                await client.post(path, json={**request, "audio_url": "private"})
            ).status_code == 400
            assert (
                await client.post(path, json={**request, "media_end_seconds": 167})
            ).status_code == 400
            assert (
                await client.post(path.replace("/1/", "/999/"), json=request)
            ).status_code == 404
            invalid = await client.post(path, json={"pcm_base64": "private-audio"})
            assert invalid.status_code == 400 and "private-audio" not in invalid.text
            monkeypatch.setattr(routes, "MAX_BODY_BYTES", 100)
            too_large = await client.post(path, content=b"x" * 101)
            assert too_large.status_code == 413
        async with factory() as db:
            row = (
                await db.execute(
                    select(
                        PodcastEpisode.transcript_segments,
                        PodcastEpisode.transcript_revision,
                    )
                )
            ).one()
            assert not row.transcript_segments
            assert row.transcript_revision == "missing"
    finally:
        await engine.dispose()
