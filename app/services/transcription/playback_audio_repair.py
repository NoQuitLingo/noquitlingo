"""Persistent playback-safe audio repair for Desktop transcription jobs.

The Desktop player and ASR must consume the same media timeline.  This module
probes compressed local audio, stages a clean MP3 when decode errors or a stale
container duration are detected, and commits that sibling only after ASR
succeeds.
"""

from __future__ import annotations

import logging
import os
import shutil
import subprocess
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator
from uuid import uuid4

from app.config import settings

from .base import TranscriptionError
from .utils import FFMPEG_FORMATS

logger = logging.getLogger(__name__)

_DURATION_MISMATCH_TOLERANCE_SECONDS = 0.5
_AUDIO_RECOVERY_FAILED_CODE = "audio_recovery_failed"
_FFMPEG_PLAYBACK_REPAIR_REQUIRED_CODE = "ffmpeg_required_for_playback_repair"
_FFMPEG_PLAYBACK_REPAIR_REQUIRED_MESSAGE = (
    "This compressed audio has an inconsistent playback timeline or decode "
    "errors and requires FFmpeg to repair. Install FFmpeg on the machine that "
    "owns this local audio, restart NoQuitLingo, and retry transcription "
    "(Windows: winget install --id Gyan.FFmpeg -e; "
    "Ubuntu/Debian: sudo apt install ffmpeg; macOS: brew install ffmpeg)."
)
_REPAIRED_AUDIO_BITRATE = "128k"


@dataclass(frozen=True)
class AudioTimelineProbe:
    """Declared and actually decoded durations for one audio asset."""

    declared_duration_seconds: float | None
    decoded_duration_seconds: float | None
    decode_errors: bool

    @property
    def duration_mismatch(self) -> bool:
        declared = self.declared_duration_seconds
        decoded = self.decoded_duration_seconds
        if declared is None or decoded is None or declared <= 0 or decoded <= 0:
            return False
        return abs(declared - decoded) > _DURATION_MISMATCH_TOLERANCE_SECONDS

    @property
    def needs_repair(self) -> bool:
        return self.decode_errors or self.duration_mismatch

    @property
    def reason(self) -> str | None:
        if self.decode_errors and self.duration_mismatch:
            return "decode_error_and_duration_mismatch"
        if self.decode_errors:
            return "decode_error"
        if self.duration_mismatch:
            return "duration_mismatch"
        return None


@dataclass(frozen=True)
class PlaybackAudioRepair:
    """Committed repaired asset metadata returned to the Desktop renderer."""

    source_path: str
    repaired_path: str
    source_duration_seconds: float
    repaired_duration_seconds: float
    reason: str
    source_size_bytes: int
    repaired_size_bytes: int

    def to_dict(self) -> dict[str, object]:
        return {
            "source_path": self.source_path,
            "repaired_path": self.repaired_path,
            "source_duration_seconds": self.source_duration_seconds,
            "repaired_duration_seconds": self.repaired_duration_seconds,
            "reason": self.reason,
            "source_size_bytes": self.source_size_bytes,
            "repaired_size_bytes": self.repaired_size_bytes,
        }


class PreparedPersistentPlaybackAudio:
    """A source path or staged repair that can be committed after successful ASR."""

    def __init__(
        self,
        *,
        source_path: Path,
        audio_path: Path,
        final_path: Path | None = None,
        repair: PlaybackAudioRepair | None = None,
    ) -> None:
        self.source_path = source_path
        self.audio_path = audio_path
        self._final_path = final_path
        self._repair = repair
        self._committed = False

    def commit(self) -> PlaybackAudioRepair | None:
        if self._repair is None or self._final_path is None:
            return None
        if not self._committed:
            os.replace(self.audio_path, self._final_path)
            self._committed = True
        return self._repair

    def cleanup(self) -> None:
        if self._committed or self.audio_path == self.source_path:
            return
        self.audio_path.unlink(missing_ok=True)


def _resolve_ffmpeg_executable() -> str | None:
    configured = settings.TRANSCRIPTION_FFMPEG_PATH.strip().strip('"')
    if configured:
        expanded = str(Path(configured).expanduser())
        resolved = shutil.which(expanded)
        if resolved:
            return resolved
        if Path(expanded).is_file():
            return expanded
        logger.warning(
            "Configured TRANSCRIPTION_FFMPEG_PATH is unavailable: %s", configured
        )
    return shutil.which("ffmpeg")


def _read_declared_duration_seconds(audio_path: Path) -> float | None:
    try:
        import av

        with av.open(str(audio_path), mode="r", metadata_errors="ignore") as container:
            if container.duration is None:
                return None
            duration = float(container.duration / av.time_base)
            return duration if duration > 0 else None
    except Exception as exc:
        logger.warning(
            "Could not read declared audio duration: path=%s error=%s",
            audio_path,
            exc,
        )
        return None


def probe_audio_timeline_with_pyav(audio_path: Path) -> AudioTimelineProbe:
    """Fully decode with PyAV when no system FFmpeg executable is available."""

    try:
        import av
    except ImportError as exc:
        raise TranscriptionError(
            _FFMPEG_PLAYBACK_REPAIR_REQUIRED_MESSAGE,
            engine="audio-repair",
            cause=exc,
            code=_FFMPEG_PLAYBACK_REPAIR_REQUIRED_CODE,
        ) from exc

    declared_duration: float | None = None
    decoded_duration = 0.0
    try:
        with av.open(str(audio_path), mode="r", metadata_errors="ignore") as container:
            if container.duration is not None:
                duration = float(container.duration / av.time_base)
                declared_duration = duration if duration > 0 else None
            for frame in container.decode(audio=0):
                sample_rate = int(frame.sample_rate or 0)
                if sample_rate > 0:
                    decoded_duration += float(frame.samples) / sample_rate
    except av.error.FFmpegError as exc:
        logger.warning(
            "PyAV detected compressed audio requiring playback repair: path=%s error=%s",
            audio_path,
            exc,
        )
        return AudioTimelineProbe(
            declared_duration_seconds=declared_duration,
            decoded_duration_seconds=decoded_duration or None,
            decode_errors=True,
        )

    return AudioTimelineProbe(
        declared_duration_seconds=declared_duration,
        decoded_duration_seconds=decoded_duration or None,
        decode_errors=decoded_duration <= 0,
    )


def _parse_decoded_duration(progress_output: str) -> float | None:
    decoded_duration: float | None = None
    for line in progress_output.splitlines():
        key, separator, value = line.partition("=")
        if not separator or key.strip() not in {"out_time_us", "out_time_ms"}:
            continue
        try:
            raw_value = float(value.strip())
        except ValueError:
            continue
        # FFmpeg documents out_time_us; out_time_ms is retained as a legacy
        # alias but carries the same microsecond value in supported builds.
        seconds = raw_value / 1_000_000
        if seconds >= 0:
            decoded_duration = max(decoded_duration or 0.0, seconds)
    return decoded_duration


def probe_audio_timeline(audio_path: Path, ffmpeg: str) -> AudioTimelineProbe:
    """Decode without buffering and compare the media header to decoded time."""

    declared_duration = _read_declared_duration_seconds(audio_path)
    command = [
        ffmpeg,
        "-hide_banner",
        "-nostdin",
        "-nostats",
        "-v",
        "error",
        "-err_detect",
        "ignore_err",
        "-progress",
        "pipe:1",
        "-i",
        str(audio_path),
        "-map",
        "0:a:0",
        "-vn",
        "-f",
        "null",
        "-",
    ]
    try:
        result = subprocess.run(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            check=False,
        )
    except OSError as exc:
        raise TranscriptionError(
            f"Failed to inspect compressed audio: {exc}",
            engine="audio-repair",
            cause=exc,
            code=_AUDIO_RECOVERY_FAILED_CODE,
        ) from exc

    decoded_duration = _parse_decoded_duration(result.stdout or "")
    decode_errors = result.returncode != 0 or bool((result.stderr or "").strip())
    return AudioTimelineProbe(
        declared_duration_seconds=declared_duration,
        decoded_duration_seconds=decoded_duration,
        decode_errors=decode_errors,
    )


def _repaired_destination(source_path: Path) -> Path:
    return source_path.with_name(f"{source_path.stem}.noquitlingo-repaired.mp3")


def _raise_repair_failure(message: str) -> None:
    raise TranscriptionError(
        message,
        engine="audio-repair",
        code=_AUDIO_RECOVERY_FAILED_CODE,
    )


def _raise_ffmpeg_playback_repair_required(
    source_path: Path,
    probe: AudioTimelineProbe,
) -> None:
    logger.warning(
        "Playback repair requires system FFmpeg: path=%s reason=%s declared_seconds=%s decoded_seconds=%s",
        source_path,
        probe.reason,
        probe.declared_duration_seconds,
        probe.decoded_duration_seconds,
    )
    raise TranscriptionError(
        _FFMPEG_PLAYBACK_REPAIR_REQUIRED_MESSAGE,
        engine="audio-repair",
        code=_FFMPEG_PLAYBACK_REPAIR_REQUIRED_CODE,
    )


@contextmanager
def prepare_persistent_playback_audio(
    source_path: Path | str,
    *,
    ffmpeg: str | None = None,
) -> Iterator[PreparedPersistentPlaybackAudio]:
    """Yield source audio or a validated staged repair.

    The staged sibling is removed unless the caller invokes ``commit`` after
    successful ASR.  The original file is never overwritten.
    """

    source = Path(source_path)
    if source.suffix.lower() not in FFMPEG_FORMATS:
        prepared = PreparedPersistentPlaybackAudio(
            source_path=source,
            audio_path=source,
        )
        yield prepared
        return

    resolved_ffmpeg = ffmpeg or _resolve_ffmpeg_executable()
    if not resolved_ffmpeg:
        source_probe = probe_audio_timeline_with_pyav(source)
        if source_probe.needs_repair:
            _raise_ffmpeg_playback_repair_required(source, source_probe)
        prepared = PreparedPersistentPlaybackAudio(
            source_path=source,
            audio_path=source,
        )
        yield prepared
        return

    source_probe = probe_audio_timeline(source, resolved_ffmpeg)
    if not source_probe.needs_repair:
        prepared = PreparedPersistentPlaybackAudio(
            source_path=source,
            audio_path=source,
        )
        yield prepared
        return

    reason = source_probe.reason or "decode_error"
    final_path = _repaired_destination(source)
    staged_path = final_path.with_name(
        f"{final_path.stem}.{uuid4().hex}.tmp{final_path.suffix}"
    )
    command = [
        resolved_ffmpeg,
        "-hide_banner",
        "-nostdin",
        "-v",
        "error",
        "-y",
        "-err_detect",
        "ignore_err",
        "-i",
        str(source),
        "-map",
        "0:a:0",
        "-vn",
        "-map_metadata",
        "0",
        "-c:a",
        "libmp3lame",
        "-b:a",
        _REPAIRED_AUDIO_BITRATE,
        "-write_xing",
        "1",
        str(staged_path),
    ]

    prepared: PreparedPersistentPlaybackAudio | None = None
    try:
        try:
            result = subprocess.run(
                command,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
                check=False,
            )
        except OSError as exc:
            raise TranscriptionError(
                f"Failed to create repaired playback audio: {exc}",
                engine="audio-repair",
                cause=exc,
                code=_AUDIO_RECOVERY_FAILED_CODE,
            ) from exc

        if (
            result.returncode != 0
            or not staged_path.is_file()
            or staged_path.stat().st_size <= 0
        ):
            details = (result.stderr or "").strip().splitlines()
            detail = details[-1] if details else "ffmpeg did not produce audio"
            _raise_repair_failure(f"Failed to create repaired playback audio: {detail}")

        repaired_probe = probe_audio_timeline(staged_path, resolved_ffmpeg)
        repaired_duration = (
            repaired_probe.decoded_duration_seconds
            or repaired_probe.declared_duration_seconds
        )
        if (
            repaired_probe.needs_repair
            or not repaired_duration
            or repaired_duration <= 0
        ):
            _raise_repair_failure("Repaired playback audio failed timeline validation.")

        source_duration = (
            source_probe.declared_duration_seconds
            or source_probe.decoded_duration_seconds
            or repaired_duration
        )
        repair = PlaybackAudioRepair(
            source_path=str(source),
            repaired_path=str(final_path),
            source_duration_seconds=source_duration,
            repaired_duration_seconds=repaired_duration,
            reason=reason,
            source_size_bytes=source.stat().st_size,
            repaired_size_bytes=staged_path.stat().st_size,
        )
        prepared = PreparedPersistentPlaybackAudio(
            source_path=source,
            audio_path=staged_path,
            final_path=final_path,
            repair=repair,
        )
        logger.warning(
            "Staged playback-safe audio repair: source=%s repaired=%s reason=%s declared_seconds=%s decoded_seconds=%s",
            source,
            final_path,
            reason,
            source_probe.declared_duration_seconds,
            source_probe.decoded_duration_seconds,
        )
        yield prepared
    finally:
        if prepared is not None:
            prepared.cleanup()
        else:
            staged_path.unlink(missing_ok=True)
