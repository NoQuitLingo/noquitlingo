import base64
import math
import struct
from types import SimpleNamespace
from unittest.mock import AsyncMock

from pydantic import ValidationError
import pytest

from app.models.content.podcast_alignment_schemas import (
    PodcastRecentTranscriptionRequest,
)
from app.models.content.podcast_recent_schemas import PodcastRecentQuestionRequest
from app.services.content.podcast.recent_audio import (
    prepare_recent_audio,
    resolve_tempo_tool,
)
from app.services.content.podcast import recent_questions
from tests.test_contextual_lookup_service_unit import AsyncStream, chunk


def test_capture_clock_contract_distinguishes_native_from_rendered_pcm():
    payload = dict(
        pcm_base64=base64.b64encode(bytes(480_000)).decode(),
        media_start_seconds=10,
        media_end_seconds=25,
        prepare_audio=True,
        capture_stage="pre_speed",
        capture_playback_rate=1.5,
    )
    assert PodcastRecentTranscriptionRequest(**payload).capture_stage == "pre_speed"
    with pytest.raises(ValidationError):
        PodcastRecentTranscriptionRequest(**{**payload, "capture_stage": "post_speed"})
    with pytest.raises(ValidationError):
        PodcastRecentTranscriptionRequest(**{**payload, "capture_stage": None})


@pytest.mark.asyncio
async def test_native_pcm_passes_unchanged_without_tempo_tool():
    pcm = b"\x01\x02" * 240_000
    assert (
        await prepare_recent_audio(
            pcm, media_duration=15, capture_stage="pre_speed", ffmpeg=None
        )
        is pcm
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("rate", [1.5, 2, 3])
async def test_restore_tempo_preserves_pitch_and_media_duration(rate):
    ffmpeg = resolve_tempo_tool("")
    if not ffmpeg:
        pytest.skip("FFmpeg not installed")
    # An independently generated 440Hz waveform stands for post-speed PCM.
    samples = [
        round(10_000 * math.sin(2 * math.pi * 440 * i / 16_000))
        for i in range(round(15 / rate * 16_000))
    ]
    pcm = struct.pack(f"<{len(samples)}h", *samples)
    restored = await prepare_recent_audio(
        pcm, media_duration=15, capture_stage="post_speed", ffmpeg=ffmpeg
    )
    values = struct.unpack(f"<{len(restored) // 2}h", restored)
    seconds = len(values) / 16_000
    positive_crossings = sum(a <= 0 < b for a, b in zip(values, values[1:]))
    assert seconds == pytest.approx(15, abs=0.35)
    assert positive_crossings / seconds == pytest.approx(440, abs=5)


@pytest.mark.asyncio
async def test_segment_question_has_its_own_context_and_bounded_history(monkeypatch):
    request = PodcastRecentQuestionRequest(
        capture_id="capture-1",
        start_seconds=30,
        end_seconds=45,
        transcript="A complete segment. " * 20,
        learning_language="en",
        explanation_locale="zh-CN",
        question="Explain the main idea.",
    )
    llm = SimpleNamespace(
        model_name="fake",
        create_primary_chat_completion=AsyncMock(
            return_value=AsyncStream([chunk("The main idea is...")])
        ),
    )
    monkeypatch.setattr(recent_questions, "llm_service", llm)
    events = [
        event
        async for event in recent_questions.stream_segment_question(
            request, title="Episode"
        )
    ]
    assert events == [
        {"type": "chunk", "content": "The main idea is..."},
        {"type": "done"},
    ]
    messages = llm.create_primary_chat_completion.await_args.kwargs["messages"]
    assert request.transcript in messages[1]["content"]
    assert "not the rest of the episode" in messages[0]["content"]
    assert messages[-1]["content"] == request.question
    with pytest.raises(ValidationError):
        PodcastRecentQuestionRequest(
            **{
                **request.model_dump(),
                "history": [{"role": "user", "content": "unfinished"}],
            }
        )
