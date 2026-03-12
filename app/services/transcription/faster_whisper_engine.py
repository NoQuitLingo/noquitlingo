"""
faster-whisper transcription engine implementation.

Uses SYSTRAN/faster-whisper for local CPU/GPU speech recognition.
https://github.com/SYSTRAN/faster-whisper
"""

from __future__ import annotations

import logging
import math
from pathlib import Path
from typing import Any

from app.config import settings

from .base import BaseTranscriptionEngine, TranscriptionError
from .schemas import AudioInput, TranscriptionResult, TranscriptionSegment

logger = logging.getLogger(__name__)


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
                word_timestamps=False,
            )

            language = getattr(info, "language", None)
            parsed = []
            for seg in raw_segments:
                text = (seg.text or "").strip()
                if not text:
                    continue
                parsed.append(
                    TranscriptionSegment(
                        start_time=max(0.0, float(seg.start)),
                        end_time=max(0.0, float(seg.end)),
                        text=text,
                        language=language,
                        confidence=(
                            max(0.0, min(1.0, math.exp(float(seg.avg_logprob))))
                            if getattr(seg, "avg_logprob", None) is not None
                            else None
                        ),
                    )
                )

            return parsed, language
        except Exception as exc:
            raise TranscriptionError(
                f"faster-whisper transcription failed: {exc}",
                engine=self.name,
                cause=exc,
            )
