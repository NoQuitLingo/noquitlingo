"""
Aliyun Bailian official transcription engine.

Uses DashScope official async file transcription API.
"""

from __future__ import annotations

import logging
from typing import Any, Optional

import httpx

from app.config import settings
from app.models.content.transcript_timing import (
    TranscriptTimedSpan,
    timed_spans_from_words,
)

from .base import BaseTranscriptionEngine, TranscriptionError
from .schemas import AudioInput, TranscriptionResult, TranscriptionSegment

logger = logging.getLogger(__name__)
ALIYUN_FILE_TRANSCRIPTION_PATH = "/services/audio/asr/transcription"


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

    def __init__(self, api_key: str, model: Optional[str] = None):
        self.api_key = (api_key or "").strip()
        self.model = (model or "fun-asr").strip() or "fun-asr"
        self._base_url = settings.TRANSCRIPTION_ALIYUN_BASE_URL

    @property
    def submission_endpoint(self) -> str:
        return f"{self._base_url}{ALIYUN_FILE_TRANSCRIPTION_PATH}"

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
            local_path = audio.to_local_path()
            raise TranscriptionError(
                (
                    "Aliyun official async transcription requires a public audio URL. "
                    f"Got local file: {local_path}"
                ),
                engine=self.name,
            )

        try:
            import dashscope
        except ImportError as exc:
            raise TranscriptionError(
                "dashscope dependency missing. Please install project dependencies.",
                engine=self.name,
                cause=exc,
            )

        try:
            task_response = dashscope.audio.asr.Transcription.async_call(
                model=self.model,
                file_urls=[source_url],
                api_key=self.api_key,
                base_address=self._base_url,
            )
            task_id = self._extract_task_id(task_response)
            if on_submitted is not None:
                on_submitted(task_id)

            wait_response = dashscope.audio.asr.Transcription.wait(
                task=task_id,
                api_key=self.api_key,
                base_address=self._base_url,
            )
            transcription_url = self._extract_transcription_url(wait_response)

            payload = self._download_transcription_payload(transcription_url)
            return self.parse_transcription_payload(payload)
        except TranscriptionError:
            raise
        except Exception as exc:
            raise TranscriptionError(
                f"Aliyun transcription failed: {exc}",
                engine=self.name,
                cause=exc,
            )

    def is_available(self) -> bool:
        return bool(self.api_key)

    @staticmethod
    def parse_transcription_payload(payload: dict[str, Any]) -> TranscriptionResult:
        transcripts = payload.get("transcripts") or []
        properties = payload.get("properties") or {}

        segments: list[TranscriptionSegment] = []
        fallback_texts: list[str] = []

        for transcript in transcripts:
            if not isinstance(transcript, dict):
                continue

            transcript_text = str(transcript.get("text") or "").strip()
            if transcript_text:
                fallback_texts.append(transcript_text)

            sentences = transcript.get("sentences") or []
            if not isinstance(sentences, list):
                continue

            for sentence in sentences:
                if not isinstance(sentence, dict):
                    continue
                text = str(sentence.get("text") or "").strip()
                if not text:
                    continue
                begin_ms = float(sentence.get("begin_time") or 0.0)
                end_ms = float(sentence.get("end_time") or begin_ms)
                start_time = max(0.0, begin_ms / 1000.0)
                end_time = max(start_time, end_ms / 1000.0)
                segments.append(
                    TranscriptionSegment(
                        start_time=start_time,
                        end_time=end_time,
                        text=text,
                        timed_spans=project_aliyun_word_times(
                            sentence.get("words"), text, end_ms=round(end_ms)
                        ),
                    )
                )

        duration_ms = float(
            properties.get("original_duration_in_milliseconds")
            or properties.get("original_duration")
            or 0.0
        )
        duration = max(
            duration_ms / 1000.0,
            max((segment.end_time for segment in segments), default=0.0),
        )

        if not segments and fallback_texts:
            merged_text = " ".join(t for t in fallback_texts if t).strip()
            if merged_text:
                segments = [
                    TranscriptionSegment(
                        start_time=0.0,
                        end_time=duration,
                        text=merged_text,
                    )
                ]

        full_text = " ".join(segment.text for segment in segments).strip()
        if not full_text:
            full_text = " ".join(t for t in fallback_texts if t).strip()

        return TranscriptionResult(
            segments=segments,
            full_text=full_text,
            duration=duration,
            language=None,
        )

    def _extract_task_id(self, task_response: Any) -> str:
        output = self._to_dict(getattr(task_response, "output", None))
        task_id = str(output.get("task_id") or "").strip()
        if not task_id and isinstance(task_response, dict):
            task_id = str(task_response.get("task_id") or "").strip()
        if not task_id:
            raise TranscriptionError(
                "Aliyun async response missing task_id", engine=self.name
            )
        return task_id

    def _extract_transcription_url(self, wait_response: Any) -> str:
        output = self._to_dict(getattr(wait_response, "output", None))
        results = output.get("results")
        if not isinstance(results, list) and isinstance(wait_response, dict):
            results = wait_response.get("results")

        transcription_url = ""
        if isinstance(results, list) and results:
            first = results[0]
            if isinstance(first, dict):
                transcription_url = str(first.get("transcription_url") or "").strip()

        if not transcription_url:
            raise TranscriptionError(
                "Aliyun response missing transcription_url", engine=self.name
            )
        return transcription_url

    def _download_transcription_payload(self, transcription_url: str) -> dict[str, Any]:
        proxies = settings.PROXY_URL if settings.PROXY_URL else None
        with httpx.Client(
            timeout=120.0,
            follow_redirects=True,
            proxy=proxies,
            verify=settings.OUTBOUND_SSL_VERIFY,
        ) as client:
            response = client.get(transcription_url)
            response.raise_for_status()
            payload = response.json()
        if not isinstance(payload, dict):
            raise TranscriptionError(
                "Aliyun transcription payload is not JSON object", engine=self.name
            )
        return payload

    @staticmethod
    def _to_dict(value: Any) -> dict[str, Any]:
        if isinstance(value, dict):
            return value
        if value is None:
            return {}
        if hasattr(value, "to_dict"):
            maybe = value.to_dict()
            if isinstance(maybe, dict):
                return maybe
        if hasattr(value, "__dict__"):
            maybe = dict(value.__dict__)
            if isinstance(maybe, dict):
                return maybe
        return {}
