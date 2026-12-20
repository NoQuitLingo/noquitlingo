"""
Aliyun Bailian official transcription engine.

Uses DashScope official async file transcription API.
"""

from __future__ import annotations

import asyncio
from typing import Any

from app.config import settings
from app.models.content.transcript_timing import (
    TranscriptTimedSpan,
    timed_spans_from_words,
)

from . import fun_asr_file
from .base import BaseTranscriptionEngine, TranscriptionError
from .schemas import AudioInput, TranscriptionResult, TranscriptionSegment


def project_aliyun_word_times(
    value: Any, text: str, *, end_ms: int | None = None
) -> list[TranscriptTimedSpan] | None:
    """Aliyun file ASR and short-audio Fun-ASR-Flash use the same word shape."""
    if not isinstance(value, list) or len(value) > len(text) * 2:
        return None
    words: list[tuple[str, int, int]] = []
    for item in value:
        if not isinstance(item, dict) or not isinstance(item.get("text"), str):
            return None
        start, end = item.get("begin_time"), item.get("end_time")
        if type(start) is not int or type(end) is not int or item.get("fixed") is False:
            return None
        words.append((item["text"], start, end))
    return timed_spans_from_words(text, words, end_ms=end_ms)


class AliyunBailianTranscriptionEngine(BaseTranscriptionEngine):
    """Aliyun official transcription engine (DashScope async file API)."""

    supports_url_input = True

    def __init__(self, *, api_key: str, model: str, base_url: str):
        if model != fun_asr_file.MODEL:
            raise ValueError("Unsupported Aliyun file model")
        self.api_key = api_key
        self.model = model
        self._base_url = base_url

    @property
    def submission_endpoint(self) -> str:
        return f"{self._base_url}{fun_asr_file.ALIYUN_FILE_TRANSCRIPTION_PATH}"

    @property
    def name(self) -> str:
        return f"aliyun-bailian[{self.model}]"

    def transcribe(
        self, audio: AudioInput, *, on_submitted=None
    ) -> TranscriptionResult:
        self.recognition_language(audio)
        if not self.api_key:
            raise TranscriptionError("Aliyun API key is required", engine=self.name)

        source_url = (audio.source_url or "").strip()
        if not source_url:
            raise TranscriptionError(
                "Aliyun file transcription requires a public audio URL.",
                engine=self.name,
            )

        async def submitted(task_id: str) -> None:
            if on_submitted is not None:
                on_submitted(task_id)

        async def run() -> dict:
            task, _ = await fun_asr_file.submit_and_wait(
                self._base_url,
                self.api_key,
                source_url,
                on_submitted=submitted,
                single_track=False,
            )
            return await fun_asr_file.read_result(
                task, proxy=settings.PROXY_URL.strip() or None
            )

        # This synchronous interface runs on the transcription worker thread.
        try:
            return self.parse_transcription_payload(asyncio.run(run()))
        except TranscriptionError:
            raise
        except Exception:
            raise TranscriptionError(
                "Aliyun transcription failed", engine=self.name
            ) from None

    def is_available(self) -> bool:
        return bool(self.api_key)

    @staticmethod
    def parse_transcription_payload(payload: dict[str, Any]) -> TranscriptionResult:
        transcripts = payload.get("transcripts")
        properties = payload.get("properties", {})
        if not isinstance(transcripts, list) or not isinstance(properties, dict):
            raise TranscriptionError(
                "Invalid Fun-ASR transcript", engine=fun_asr_file.MODEL
            )

        segments: list[TranscriptionSegment] = []
        fallback_texts: list[str] = []

        for transcript in transcripts:
            if not isinstance(transcript, dict):
                raise TranscriptionError(
                    "Invalid Fun-ASR transcript", engine=fun_asr_file.MODEL
                )

            transcript_text = transcript.get("text")
            if isinstance(transcript_text, str) and transcript_text.strip():
                fallback_texts.append(transcript_text.strip())

            sentences = transcript.get("sentences", [])
            if not isinstance(sentences, list):
                raise TranscriptionError(
                    "Invalid Fun-ASR sentences", engine=fun_asr_file.MODEL
                )

            for sentence in sentences:
                if not isinstance(sentence, dict) or not isinstance(
                    sentence.get("text"), str
                ):
                    raise TranscriptionError(
                        "Invalid Fun-ASR sentence", engine=fun_asr_file.MODEL
                    )
                text = sentence["text"].strip()
                if not text:
                    continue
                begin_ms = sentence.get("begin_time")
                end_ms = sentence.get("end_time")
                if not (
                    type(begin_ms) is int
                    and type(end_ms) is int
                    and 0 <= begin_ms < end_ms <= 2**53 - 1
                ):
                    raise TranscriptionError(
                        "Invalid Fun-ASR sentence timing", engine=fun_asr_file.MODEL
                    )
                start_time = begin_ms / 1000.0
                end_time = end_ms / 1000.0
                segments.append(
                    TranscriptionSegment(
                        start_time=start_time,
                        end_time=end_time,
                        text=text,
                        timed_spans=project_aliyun_word_times(
                            sentence.get("words"), text, end_ms=end_ms
                        ),
                    )
                )

        duration_ms = properties.get(
            "original_duration_in_milliseconds", properties.get("original_duration", 0)
        )
        if type(duration_ms) is not int or not 0 <= duration_ms <= 2**53 - 1:
            raise TranscriptionError(
                "Invalid Fun-ASR recording duration", engine=fun_asr_file.MODEL
            )
        duration = max(
            duration_ms / 1000.0,
            max((segment.end_time for segment in segments), default=0.0),
        )

        # With no sentence timestamps, only the recording's actual bounds
        # are known. Never derive word times or invent a duration from text.
        if not segments and fallback_texts and duration_ms:
            segments = [
                TranscriptionSegment(
                    start_time=0.0,
                    end_time=duration,
                    text=" ".join(fallback_texts),
                )
            ]

        full_text = " ".join(segment.text for segment in segments).strip()
        if not full_text:
            raise TranscriptionError(
                "Missing timed Fun-ASR transcript", engine=fun_asr_file.MODEL
            )

        return TranscriptionResult(
            segments=segments,
            full_text=full_text,
            duration=duration,
            language=None,
        )
