"""Pure-file preparation of already-cut Podcast review audio.

The caller owns admission, source-hash comparison, the workspace, and cleanup.
Run ``prepare_clip`` only in the fresh-process supervisor with that workspace's
RSS/deadline limits. No episode fetching, cutting, persistence, or publication
belongs here. Canonical uploads retain their original path and exact bytes.
"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import math
from pathlib import Path
import shutil
import subprocess
import tempfile
from typing import BinaryIO

from app.services.core.managed_storage import FileIdentity

MAX_UPLOADED_CLIP_BYTES = 16 * 1024 * 1024
MAX_CLIP_DURATION_SECONDS = 30.0
CANONICAL_SAMPLE_RATE = 32_000
CANONICAL_BIT_RATE = "64k"
CANONICAL_MIN_BIT_RATE = 40_000
CANONICAL_MAX_BIT_RATE = 96_000
_CHUNK_BYTES = 64 * 1024
# Uploads are standalone, already-cut media, never playlists or instructions to
# open other inputs. Protocol restrictions alone still permit local-file reads
# by HLS/DASH/concat demuxers. Apply the same container gate before every probe
# and decode; do not depend on a synthetic upload filename preventing detection.
_INPUT_FORMATS = (
    "mov,matroska,webm,wav,mp3,ogg,flac,aac,aiff,asf,amr,au,caf,"
    "ac3,eac3,dts,ape,mpc,mpc8,wv"
)
_ISO_BMFF_AUDIO_BRANDS = frozenset(
    {"M4A ", "isom", "iso2", "iso3", "iso4", "iso5", "iso6", "mp41", "mp42"}
)
_ERROR_CODES = frozenset(
    {
        "upload_size_invalid",
        "upload_decode_unsupported",
        "upload_duration_invalid",
        "upload_duration_mismatch",
        "ffmpeg_unavailable",
        "ffprobe_unavailable",
        "normalize_failed",
        "destination_exists",
        "clip_io_failed",
    }
)


class ClipPreparationError(RuntimeError):
    """Pickle-safe finite code only; never transport native exception text."""

    def __init__(self, code: str):
        if code not in _ERROR_CODES:
            raise ValueError("Unknown Clip preparation error code")
        super().__init__(code)
        self.code = code


@dataclass(frozen=True, slots=True)
class PreparedClipAudio:
    path: Path
    identity: FileIdentity
    duration_seconds: float
    canonical_direct: bool


@dataclass(frozen=True, slots=True)
class _AudioProbe:
    duration_seconds: float
    format_names: frozenset[str]
    stream_count: int
    audio_stream_count: int
    video_stream_count: int
    codec_name: str | None
    profile: str | None
    sample_rate: int | None
    channels: int | None
    bit_rate: int | None


def _copy_and_hash(source: BinaryIO, output: BinaryIO | None = None) -> FileIdentity:
    digest = hashlib.sha256()
    size = 0
    while chunk := source.read(min(_CHUNK_BYTES, MAX_UPLOADED_CLIP_BYTES + 1 - size)):
        size += len(chunk)
        if size > MAX_UPLOADED_CLIP_BYTES:
            raise ClipPreparationError("upload_size_invalid")
        if output is not None:
            output.write(chunk)
        digest.update(chunk)
    if size == 0:
        raise ClipPreparationError("upload_size_invalid")
    return FileIdentity(size_bytes=size, sha256=digest.hexdigest())


def _require_unused_destination(destination: Path) -> None:
    # lstat also rejects dangling symlinks and consistently classifies existing
    # directories on Windows; the exclusive open still fences later creation.
    try:
        destination.lstat()
    except FileNotFoundError:
        return
    raise ClipPreparationError("destination_exists")


def stage_clip(source: BinaryIO, destination: Path) -> FileIdentity:
    """Rewind and exclusively stage exact uploaded bytes, in <=64 KiB reads.

    The caller compares this identity with the declared source SHA before native
    work. Failed staging may leave a partial file inside the owned workspace.
    """
    try:
        source.seek(0)
        _require_unused_destination(destination)
        with destination.open("xb") as output:
            return _copy_and_hash(source, output)
    except FileExistsError:
        raise ClipPreparationError("destination_exists") from None
    except (OSError, ValueError):
        raise ClipPreparationError("clip_io_failed") from None


def _check_file_size(path: Path) -> None:
    if not 0 < path.stat().st_size <= MAX_UPLOADED_CLIP_BYTES:
        raise ClipPreparationError("upload_size_invalid")


def _resolve_ffmpeg_executable() -> str | None:
    # Preserve configured-tool precedence without loading app settings on staging.
    from app.config import settings

    configured = settings.TRANSCRIPTION_FFMPEG_PATH.strip().strip('"')
    if configured and Path(configured).is_file():
        return configured
    return shutil.which("ffmpeg")


def _resolve_ffprobe_executable(ffmpeg: str) -> str | None:
    sibling_name = "ffprobe.exe" if Path(ffmpeg).suffix.lower() == ".exe" else "ffprobe"
    sibling = Path(ffmpeg).with_name(sibling_name)
    if sibling.is_file():
        return str(sibling)
    return shutil.which("ffprobe")


def _resolve_media_tools() -> tuple[str, str]:
    ffmpeg = _resolve_ffmpeg_executable()
    if not ffmpeg:
        raise ClipPreparationError("ffmpeg_unavailable")
    ffprobe = _resolve_ffprobe_executable(ffmpeg)
    if not ffprobe:
        raise ClipPreparationError("ffprobe_unavailable")
    return ffmpeg, ffprobe


def _optional_int(value: object) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError, OverflowError):
        return None


def _positive_duration(value: object, *, error_code: str) -> float:
    try:
        duration = float(value)
        if isinstance(value, bool) or not math.isfinite(duration) or duration <= 0:
            raise ValueError
        return duration
    except (TypeError, ValueError, OverflowError):
        raise ClipPreparationError(error_code) from None


def _probe_audio(path: Path, ffprobe: str) -> _AudioProbe:
    try:
        completed = subprocess.run(
            [
                ffprobe,
                "-v",
                "error",
                "-protocol_whitelist",
                "file,pipe",
                "-format_whitelist",
                _INPUT_FORMATS,
                "-show_entries",
                (
                    "format=format_name,duration,bit_rate:"
                    "stream=codec_type,codec_name,profile,sample_rate,channels,"
                    "bit_rate,duration"
                ),
                "-of",
                "json",
                str(path),
            ],
            check=False,
            capture_output=True,
            timeout=30,
            text=True,
        )
        if completed.returncode != 0:
            raise ValueError
        payload = json.loads(completed.stdout)
        if not isinstance(payload, dict):
            raise ValueError
        streams = payload.get("streams")
        format_value = payload.get("format")
        if (
            not isinstance(streams, list)
            or not all(isinstance(stream, dict) for stream in streams)
            or not isinstance(format_value, dict)
        ):
            raise ValueError
        audio_streams = [
            stream for stream in streams if stream.get("codec_type") == "audio"
        ]
        if not audio_streams:
            raise ValueError
        audio = audio_streams[0]
        duration_value = format_value.get("duration")
        if duration_value is None:
            duration_value = audio.get("duration")
        duration = _positive_duration(
            duration_value, error_code="upload_decode_unsupported"
        )
        format_name = format_value.get("format_name")
        if not isinstance(format_name, str):
            raise ValueError
        format_names = frozenset(
            item.strip().lower() for item in format_name.split(",") if item.strip()
        )
        if not format_names:
            raise ValueError
    except (OSError, ValueError, TypeError, subprocess.SubprocessError):
        raise ClipPreparationError("upload_decode_unsupported") from None

    return _AudioProbe(
        duration_seconds=duration,
        format_names=format_names,
        stream_count=len(streams),
        audio_stream_count=len(audio_streams),
        video_stream_count=sum(
            stream.get("codec_type") == "video" for stream in streams
        ),
        codec_name=(str(audio["codec_name"]) if audio.get("codec_name") else None),
        profile=(str(audio["profile"]) if audio.get("profile") else None),
        sample_rate=_optional_int(audio.get("sample_rate")),
        channels=_optional_int(audio.get("channels")),
        bit_rate=_optional_int(audio.get("bit_rate"))
        or _optional_int(format_value.get("bit_rate")),
    )


def _validate_duration(
    duration: float, *, expected_duration: float | None = None
) -> None:
    if duration > MAX_CLIP_DURATION_SECONDS + 0.5:
        raise ClipPreparationError("upload_duration_invalid")
    if expected_duration is not None and abs(duration - expected_duration) > max(
        1.25, expected_duration * 0.1
    ):
        raise ClipPreparationError("upload_duration_mismatch")


def _has_canonical_shape(path: Path, probe: _AudioProbe) -> bool:
    with path.open("rb") as source:
        header = source.read(12)
    return (
        len(header) == 12
        and header[4:8] == b"ftyp"
        and header[8:12].decode("latin-1") in _ISO_BMFF_AUDIO_BRANDS
        and "mov" in probe.format_names
        and probe.stream_count == 1
        and probe.audio_stream_count == 1
        and probe.video_stream_count == 0
        and (probe.codec_name or "").casefold() == "aac"
        and (probe.profile or "").casefold() == "lc"
        and probe.sample_rate == CANONICAL_SAMPLE_RATE
        and probe.channels == 1
    )


def _decode_canonical_upload(path: Path, ffmpeg: str) -> None:
    try:
        completed = subprocess.run(
            [
                ffmpeg,
                "-nostdin",
                "-hide_banner",
                "-loglevel",
                "error",
                "-xerror",
                "-protocol_whitelist",
                "file,pipe",
                "-format_whitelist",
                _INPUT_FORMATS,
                "-i",
                str(path),
                "-map",
                "0:a:0",
                "-vn",
                "-f",
                "null",
                "-",
            ],
            check=False,
            capture_output=True,
            timeout=60,
        )
    except (OSError, subprocess.SubprocessError):
        raise ClipPreparationError("upload_decode_unsupported") from None
    if completed.returncode != 0:
        raise ClipPreparationError("upload_decode_unsupported")


def _normalize_audio(source: Path, destination: Path, ffmpeg: str) -> None:
    """Transcode a complete, already-cut upload; never seek or limit its time."""
    try:
        completed = subprocess.run(
            [
                ffmpeg,
                "-nostdin",
                "-hide_banner",
                "-loglevel",
                "error",
                "-protocol_whitelist",
                "file,pipe",
                "-format_whitelist",
                _INPUT_FORMATS,
                "-i",
                str(source),
                "-map",
                "0:a:0",
                "-vn",
                "-ac",
                "1",
                "-ar",
                str(CANONICAL_SAMPLE_RATE),
                "-c:a",
                "aac",
                "-profile:a",
                "aac_low",
                "-b:a",
                CANONICAL_BIT_RATE,
                "-movflags",
                "+faststart",
                "-n",
                str(destination),
            ],
            check=False,
            capture_output=True,
            timeout=60,
        )
    except (OSError, subprocess.SubprocessError):
        raise ClipPreparationError("normalize_failed") from None
    if completed.returncode != 0 or not destination.is_file():
        raise ClipPreparationError("upload_decode_unsupported")


def validate_retained_clip(path: Path, *, expected_duration: float) -> FileIdentity:
    """Verify already-normalized retained bytes without ever rewriting them.

    The offline migration owns the stable, bounded snapshot and runs this in its
    fresh worker. Quiet canonical AAC may undershoot the encoder target; the
    upload-only direct-reuse bitrate band is not a retained-data validity rule.
    Identity/duration metadata comparison and link activation stay with the
    migration owner. No alternate output or normalization fallback is permitted.
    """
    expected_duration = _positive_duration(
        expected_duration, error_code="upload_duration_invalid"
    )
    _validate_duration(expected_duration)
    try:
        _check_file_size(path)
        ffmpeg, ffprobe = _resolve_media_tools()
        probe = _probe_audio(path, ffprobe)
        _validate_duration(probe.duration_seconds, expected_duration=expected_duration)
        if not _has_canonical_shape(path, probe):
            raise ClipPreparationError("upload_decode_unsupported")
        _decode_canonical_upload(path, ffmpeg)
        with path.open("rb") as source:
            return _copy_and_hash(source)
    except (OSError, ValueError):
        raise ClipPreparationError("clip_io_failed") from None


def prepare_clip(
    source_path: Path, destination_path: Path, *, expected_duration: float
) -> PreparedClipAudio:
    """Validate owned audio paths and return a small immutable native result.

    Canonical input is decoded in full and returned unchanged. Other input is
    normalized in a private workspace subdirectory and copied create-only to the
    destination. FFmpeg never opens a caller's preexisting destination for write.
    """
    expected_duration = _positive_duration(
        expected_duration, error_code="upload_duration_invalid"
    )
    try:
        _check_file_size(source_path)
        _require_unused_destination(destination_path)
        ffmpeg, ffprobe = _resolve_media_tools()
        source_probe = _probe_audio(source_path, ffprobe)
        _validate_duration(source_probe.duration_seconds)
        if (
            _has_canonical_shape(source_path, source_probe)
            and source_probe.bit_rate is not None
            and CANONICAL_MIN_BIT_RATE
            <= source_probe.bit_rate
            <= CANONICAL_MAX_BIT_RATE
        ):
            _validate_duration(
                source_probe.duration_seconds, expected_duration=expected_duration
            )
            # Header/stream metadata is insufficient: decode every packet before
            # treating the exact uploaded bytes as the immutable canonical asset.
            _decode_canonical_upload(source_path, ffmpeg)
            with source_path.open("rb") as source:
                identity = _copy_and_hash(source)
            return PreparedClipAudio(
                source_path, identity, source_probe.duration_seconds, True
            )

        # A distinct private candidate keeps both FFmpeg and final installation
        # create-only, including a destination created while the encoder runs.
        with tempfile.TemporaryDirectory(
            prefix=".podcast-clip-", dir=destination_path.parent
        ) as workspace:
            candidate = Path(workspace) / "clip.m4a"
            _normalize_audio(source_path, candidate, ffmpeg)
            _check_file_size(candidate)
            output_probe = _probe_audio(candidate, ffprobe)
            _validate_duration(
                output_probe.duration_seconds, expected_duration=expected_duration
            )
            # AAC's target rate can undershoot for silence; the 40–96 kbps band
            # gates direct reuse only, not a correctly normalized quiet clip.
            if not _has_canonical_shape(candidate, output_probe):
                raise ClipPreparationError("normalize_failed")
            with candidate.open("rb") as source:
                identity = stage_clip(source, destination_path)
        return PreparedClipAudio(
            destination_path, identity, output_probe.duration_seconds, False
        )
    except (OSError, ValueError):
        raise ClipPreparationError("clip_io_failed") from None
