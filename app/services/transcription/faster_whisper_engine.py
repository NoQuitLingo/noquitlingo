"""
faster-whisper transcription engine implementation.

Uses SYSTRAN/faster-whisper for local CPU/GPU speech recognition.
https://github.com/SYSTRAN/faster-whisper
"""

from __future__ import annotations

import logging
import math
import re
import shutil
import subprocess
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from app.config import settings
from app.models.content.transcript_timing import timed_spans_from_words
from app.services.core.observability import log_event

from .base import (
    BaseTranscriptionEngine,
    TranscriptionError,
    transcription_reuse_fingerprint,
)
from .schemas import AudioInput, TranscriptionResult, TranscriptionSegment
from .utils import FFMPEG_FORMATS

logger = logging.getLogger(__name__)

_SENTENCE_END_RE = re.compile(r"[.!?][\"')\]]?$")
_SPACE_BEFORE_PUNCT_RE = re.compile(r"\s+([,.;:!?%])")
_SPACE_AFTER_OPEN_RE = re.compile(r"([([{])\s+")
_FFMPEG_RECOVERY_REQUIRED_CODE = "ffmpeg_required_for_audio_recovery"
_AUDIO_RECOVERY_FAILED_CODE = "audio_recovery_failed"
_DECODE_DURATION_ABSOLUTE_TOLERANCE_SECONDS = 30.0
_DECODE_DURATION_RELATIVE_TOLERANCE = 0.05
_FFMPEG_RECOVERY_REQUIRED_MESSAGE = (
    "This audio contains decode errors that PyAV cannot recover from. "
    "Install FFmpeg, restart LumoraLingo, and retry transcription "
    "(Windows: winget install --id Gyan.FFmpeg -e; "
    "Ubuntu/Debian: sudo apt install ffmpeg; macOS: brew install ffmpeg)."
)


def _resolve_ffmpeg_executable() -> str | None:
    configured = settings.TRANSCRIPTION_FFMPEG_PATH.strip().strip('"')
    if configured:
        expanded = str(Path(configured).expanduser())
        resolved = shutil.which(expanded)
        if resolved:
            return resolved
        if Path(expanded).is_file():
            return expanded
        log_event(logger, "transcription.ffmpeg.unavailable", level=logging.WARNING)

    return shutil.which("ffmpeg")


def _ffmpeg_reports_decode_errors(audio_path: Path, ffmpeg: str) -> bool:
    """Scan compressed audio so recoverable packet errors cannot truncate PyAV."""

    result = subprocess.run(
        [
            ffmpeg,
            "-hide_banner",
            "-nostdin",
            "-v",
            "error",
            "-xerror",
            "-i",
            str(audio_path),
            "-map",
            "0:a:0",
            "-vn",
            "-f",
            "null",
            "-",
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
        check=False,
    )
    return result.returncode != 0


def _pyav_reports_decode_errors(audio_path: Path) -> bool:
    """Decode without buffering so missing system FFmpeg cannot hide truncation."""

    try:
        import av
    except ImportError as exc:
        raise TranscriptionError(
            "PyAV is unavailable. Install the local ASR dependencies.",
            engine="faster-whisper",
            cause=exc,
            code="audio_decoder_unavailable",
        ) from exc

    decoded_duration = 0.0
    expected_duration: float | None = None
    try:
        with av.open(str(audio_path), mode="r", metadata_errors="ignore") as container:
            if container.duration is not None:
                expected_duration = float(container.duration / av.time_base)
            for frame in container.decode(audio=0):
                sample_rate = int(frame.sample_rate or 0)
                if sample_rate > 0:
                    decoded_duration += float(frame.samples) / sample_rate
    except av.error.FFmpegError as exc:
        log_event(
            logger,
            "transcription.whisper.decode_failed",
            level=logging.WARNING,
            fields={"exception_class": type(exc).__name__},
        )
        return True

    if expected_duration is None or expected_duration <= 0:
        return False

    tolerance = max(
        _DECODE_DURATION_ABSOLUTE_TOLERANCE_SECONDS,
        expected_duration * _DECODE_DURATION_RELATIVE_TOLERANCE,
    )
    if decoded_duration + tolerance < expected_duration:
        log_event(
            logger,
            "transcription.whisper.decode_incomplete",
            level=logging.WARNING,
            fields={
                "decoded_seconds": decoded_duration,
                "expected_seconds": expected_duration,
            },
        )
        return True

    return False


def _raise_ffmpeg_recovery_required() -> None:
    raise TranscriptionError(
        _FFMPEG_RECOVERY_REQUIRED_MESSAGE,
        engine="faster-whisper",
        code=_FFMPEG_RECOVERY_REQUIRED_CODE,
    )


@contextmanager
def _prepare_faster_whisper_input(audio_path: Path) -> Iterator[Path]:
    """Validate compressed audio and recover malformed packets when possible.

    A system FFmpeg validates and normalizes only affected media. Without it,
    a low-memory PyAV preflight lets healthy files continue while malformed
    files fail explicitly instead of producing a silently truncated transcript.
    """

    if audio_path.suffix.lower() not in FFMPEG_FORMATS:
        yield audio_path
        return

    ffmpeg = _resolve_ffmpeg_executable()
    if not ffmpeg:
        if _pyav_reports_decode_errors(audio_path):
            _raise_ffmpeg_recovery_required()
        yield audio_path
        return

    try:
        has_decode_errors = _ffmpeg_reports_decode_errors(audio_path, ffmpeg)
    except OSError as exc:
        log_event(
            logger,
            "transcription.ffmpeg.validation_failed",
            level=logging.WARNING,
            fields={"exception_class": type(exc).__name__},
        )
        if _pyav_reports_decode_errors(audio_path):
            _raise_ffmpeg_recovery_required()
        yield audio_path
        return

    if not has_decode_errors:
        yield audio_path
        return

    log_event(logger, "transcription.whisper.normalizing_audio", level=logging.WARNING)
    with tempfile.TemporaryDirectory(prefix="lumoralingo-faster-whisper-") as temp_dir:
        normalized_path = Path(temp_dir) / "normalized.wav"
        try:
            result = subprocess.run(
                [
                    ffmpeg,
                    "-hide_banner",
                    "-nostdin",
                    "-v",
                    "error",
                    "-y",
                    "-err_detect",
                    "ignore_err",
                    "-i",
                    str(audio_path),
                    "-map",
                    "0:a:0",
                    "-vn",
                    "-ac",
                    "1",
                    "-ar",
                    "16000",
                    "-c:a",
                    "pcm_s16le",
                    str(normalized_path),
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
                check=False,
            )
        except OSError as exc:
            raise TranscriptionError(
                f"Failed to normalize damaged audio: {exc}",
                engine="faster-whisper",
                cause=exc,
                code=_AUDIO_RECOVERY_FAILED_CODE,
            ) from exc

        if (
            result.returncode != 0
            or not normalized_path.is_file()
            or normalized_path.stat().st_size <= 44
        ):
            detail = (result.stderr or "").strip().splitlines()
            message = detail[-1] if detail else "ffmpeg did not produce audio"
            raise TranscriptionError(
                f"Failed to normalize damaged audio: {message}",
                engine="faster-whisper",
                code=_AUDIO_RECOVERY_FAILED_CODE,
            )

        yield normalized_path


class FasterWhisperEngine(BaseTranscriptionEngine):
    """Local transcription engine backed by faster-whisper."""

    def __init__(self):
        self._model: Any = None
        self._model_loaded = False

    @property
    def name(self) -> str:
        return f"faster-whisper-{settings.FASTER_WHISPER_MODEL}"

    word_alignment_languages = frozenset({"en"})

    @property
    def default_recognition_language(self) -> str:
        return (
            "en" if settings.FASTER_WHISPER_MODEL.casefold().endswith(".en") else "auto"
        )

    def get_supported_languages(self) -> list[str]:
        # Only the English recognition + timing profile is qualified for now.
        return ["en"]

    @property
    def reuse_fingerprint(self) -> str:
        return transcription_reuse_fingerprint(
            "faster-whisper-timed-text-v2",
            self.default_recognition_language,
            settings.FASTER_WHISPER_MODEL,
            settings.FASTER_WHISPER_COMPUTE_TYPE,
            settings.FASTER_WHISPER_BEAM_SIZE,
            settings.FASTER_WHISPER_VAD_FILTER,
        )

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
            log_event(logger, "transcription.whisper.model_loaded")
        except ImportError as exc:
            raise TranscriptionError(
                "faster-whisper package not installed. Install with: "
                "uv sync --extra local-asr-faster-whisper",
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
        requested = self.recognition_language(audio)
        audio_path = audio.to_local_path()
        log_event(logger, "transcription.whisper.started")

        with _prepare_faster_whisper_input(audio_path) as prepared_audio_path:
            self._load_model()
            segments, language = self._transcribe_single(prepared_audio_path, requested)
        total_duration = segments[-1].end_time if segments else 0.0

        full_text = " ".join(seg.text for seg in segments).strip()
        return TranscriptionResult(
            segments=segments,
            full_text=full_text,
            duration=total_duration,
            language=language,
        )

    def _transcribe_single(
        self, audio_path: Path, requested: str = "auto"
    ) -> tuple[list[TranscriptionSegment], str | None]:
        try:
            raw_segments, info = self._model.transcribe(
                str(audio_path),
                beam_size=settings.FASTER_WHISPER_BEAM_SIZE,
                language=None if requested == "auto" else requested,
                vad_filter=settings.FASTER_WHISPER_VAD_FILTER,
                word_timestamps=True,
            )

            # Whisper echoes a forced language even if it did not detect one.
            language = getattr(info, "language", None) if requested == "auto" else None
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
            # Faster Whisper's Word.word values retain tokenizer spacing. Joining
            # them verbatim reconstructs compounds and punctuation; stripping each
            # token and injecting spaces turns `self-centered` into `self -centered`.
            text = _normalize_word_text(
                "".join(getattr(word, "word", "") or "" for word in current_words)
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
                    timed_spans=timed_spans_from_words(
                        text,
                        (
                            (
                                getattr(word, "word", "") or "",
                                round(
                                    max(0.0, float(getattr(word, "start", 0.0))) * 1000
                                ),
                                round(
                                    max(0.0, float(getattr(word, "end", 0.0))) * 1000
                                ),
                            )
                            for word in current_words
                            if math.isfinite(float(getattr(word, "start", 0.0)))
                            and math.isfinite(float(getattr(word, "end", 0.0)))
                        ),
                    ),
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
