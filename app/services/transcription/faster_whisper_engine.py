"""
faster-whisper transcription engine implementation.

Uses SYSTRAN/faster-whisper for local CPU/GPU speech recognition.
https://github.com/SYSTRAN/faster-whisper
"""

from __future__ import annotations

import logging
import math
import re
from pathlib import Path
from typing import Any

from app.config import settings

from .base import BaseTranscriptionEngine, TranscriptionError
from .schemas import AudioInput, TranscriptionResult, TranscriptionSegment

logger = logging.getLogger(__name__)

_SENTENCE_END_RE = re.compile(r"[.!?][\"')\]]?$")
_SPACE_BEFORE_PUNCT_RE = re.compile(r"\s+([,.;:!?%])")
_SPACE_AFTER_OPEN_RE = re.compile(r"([([{])\s+")


class FasterWhisperEngine(BaseTranscriptionEngine):
    """Local transcription engine backed by faster-whisper."""

    def __init__(self):
        self._model: Any = None
        self._model_loaded = False

    @property
    def name(self) -> str:
        return f"faster-whisper-{settings.FASTER_WHISPER_MODEL}"

    def _load_model(self) -> None:
        if self._model_loaded:
            return

        try:
            from faster_whisper import WhisperModel

            self._model = WhisperModel(
                settings.FASTER_WHISPER_MODEL,
                device=settings.FASTER_WHISPER_DEVICE,
                compute_type=settings.FASTER_WHISPER_COMPUTE_TYPE,
            )
            self._model_loaded = True
            logger.info(
                "Loaded faster-whisper model=%s device=%s compute_type=%s",
                settings.FASTER_WHISPER_MODEL,
                settings.FASTER_WHISPER_DEVICE,
                settings.FASTER_WHISPER_COMPUTE_TYPE,
            )
        except ImportError as exc:
            raise TranscriptionError(
                "faster-whisper package not installed. Install with: pip install .[local-asr]",
                engine=self.name,
                cause=exc,
            )
        except Exception as exc:
            raise TranscriptionError(
                f"Failed to load faster-whisper model: {exc}",
                engine=self.name,
                cause=exc,
            )

    def is_available(self) -> bool:
        try:
            import faster_whisper  # noqa: F401

            return True
        except ImportError:
            return False

    def transcribe(self, audio: AudioInput) -> TranscriptionResult:
        self._load_model()

        audio_path = audio.to_local_path()
        logger.info(
            "Transcribing with faster-whisper: %s",
            audio_path,
        )

        segments, language = self._transcribe_single(audio_path)
        total_duration = segments[-1].end_time if segments else 0.0

        full_text = " ".join(seg.text for seg in segments).strip()
        return TranscriptionResult(
            segments=segments,
            full_text=full_text,
            duration=total_duration,
            language=language,
        )

    def _transcribe_single(
        self, audio_path: Path
    ) -> tuple[list[TranscriptionSegment], str | None]:
        try:
            raw_segments, info = self._model.transcribe(
                str(audio_path),
                beam_size=settings.FASTER_WHISPER_BEAM_SIZE,
                language=None,
                vad_filter=settings.FASTER_WHISPER_VAD_FILTER,
                word_timestamps=True,
            )

            language = getattr(info, "language", None)
            return self._parse_raw_segments(raw_segments, language), language
        except Exception as exc:
            raise TranscriptionError(
                f"faster-whisper transcription failed: {exc}",
                engine=self.name,
                cause=exc,
            )

    @staticmethod
    def _parse_raw_segments(
        raw_segments: Any, language: str | None
    ) -> list[TranscriptionSegment]:
        parsed: list[TranscriptionSegment] = []
        current_words: list[Any] = []
        current_confidences: list[float] = []
        saw_word_timestamps = False
        max_sentence_duration = 12.0

        def flush_current() -> None:
            if not current_words:
                return
            text = _normalize_word_text(
                " ".join(
                    (getattr(word, "word", "") or "").strip() for word in current_words
                )
            )
            if not text:
                current_words.clear()
                current_confidences.clear()
                return
            confidence = (
                sum(current_confidences) / len(current_confidences)
                if current_confidences
                else None
            )
            parsed.append(
                TranscriptionSegment(
                    start_time=max(0.0, float(getattr(current_words[0], "start", 0.0))),
                    end_time=max(0.0, float(getattr(current_words[-1], "end", 0.0))),
                    text=text,
                    language=language,
                    confidence=confidence,
                )
            )
            current_words.clear()
            current_confidences.clear()

        fallback_segments = []
        for seg in raw_segments:
            words = getattr(seg, "words", None) or []
            text = (getattr(seg, "text", "") or "").strip()
            if text:
                fallback_segments.append(seg)

            for word in words:
                word_text = (getattr(word, "word", "") or "").strip()
                if not word_text:
                    continue
                saw_word_timestamps = True
                current_words.append(word)
                probability = getattr(word, "probability", None)
                if probability is not None:
                    current_confidences.append(max(0.0, min(1.0, float(probability))))

                duration = float(getattr(word, "end", 0.0)) - float(
                    getattr(current_words[0], "start", 0.0)
                )
                if (
                    _SENTENCE_END_RE.search(word_text)
                    or duration >= max_sentence_duration
                ):
                    flush_current()

        flush_current()

        if saw_word_timestamps:
            return parsed

        return [
            TranscriptionSegment(
                start_time=max(0.0, float(seg.start)),
                end_time=max(0.0, float(seg.end)),
                text=(seg.text or "").strip(),
                language=language,
                confidence=(
                    max(0.0, min(1.0, math.exp(float(seg.avg_logprob))))
                    if getattr(seg, "avg_logprob", None) is not None
                    else None
                ),
            )
            for seg in fallback_segments
        ]


def _normalize_word_text(text: str) -> str:
    text = _SPACE_BEFORE_PUNCT_RE.sub(r"\1", text.strip())
    return _SPACE_AFTER_OPEN_RE.sub(r"\1", text)
