from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
from typing import Any

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.config import settings
from app.core.datetime_utils import utc_now
from app.core.db import AsyncSessionLocal
from app.db.upsert import with_for_update_if_supported
from app.models.learning.podcast_review_orm import (
    PodcastReviewClip,
    PodcastReviewClipAsset,
)
from app.services.content.core.resource_paths import content_paths


MAX_UPLOADED_CLIP_BYTES = 16 * 1024 * 1024
MAX_CLIP_DURATION_SECONDS = 30.0
CANONICAL_MIME_TYPE = "audio/mp4"
CANONICAL_EXTENSION = ".m4a"
CANONICAL_SAMPLE_RATE = 32_000
CANONICAL_BIT_RATE = "64k"
CANONICAL_MIN_BIT_RATE = 40_000
CANONICAL_MAX_BIT_RATE = 96_000
_ISO_BMFF_AUDIO_BRANDS = frozenset(
    {"M4A ", "isom", "iso2", "iso3", "iso4", "iso5", "iso6", "mp41", "mp42"}
)


@dataclass(frozen=True, slots=True)
class _UploadedAudioProbe:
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


@dataclass(frozen=True, slots=True)
class _PreparedClipAsset:
    path: Path
    duration_seconds: float
    canonical_direct: bool


class PodcastClipAssetError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def asset_path(relative_path: str) -> Path:
    root = content_paths.podcast_review_assets.resolve()
    candidate = (root / relative_path).resolve()
    try:
        candidate.relative_to(root)
    except ValueError as exc:
        raise PodcastClipAssetError(
            "asset_path_invalid", "Invalid Clip asset path"
        ) from exc
    return candidate


def _resolve_ffmpeg_executable() -> str | None:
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


def _optional_int(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _probe_uploaded_audio(path: Path, ffprobe: str) -> _UploadedAudioProbe:
    try:
        completed = subprocess.run(
            [
                ffprobe,
                "-v",
                "error",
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
            raise ValueError("ffprobe rejected the upload")
        payload = json.loads(completed.stdout or "{}")
        streams = payload.get("streams")
        format_value = payload.get("format")
        if not isinstance(streams, list) or not isinstance(format_value, dict):
            raise ValueError("ffprobe returned an invalid payload")
        audio_streams = [
            stream
            for stream in streams
            if isinstance(stream, dict) and stream.get("codec_type") == "audio"
        ]
        if not audio_streams:
            raise ValueError("upload has no audio stream")
        audio = audio_streams[0]
        duration_value = format_value.get("duration") or audio.get("duration")
        duration = float(duration_value)
        if duration <= 0:
            raise ValueError("upload duration is invalid")
        format_names = frozenset(
            item.strip().lower()
            for item in str(format_value.get("format_name") or "").split(",")
            if item.strip()
        )
    except (
        OSError,
        ValueError,
        TypeError,
        json.JSONDecodeError,
        subprocess.SubprocessError,
    ) as exc:
        raise PodcastClipAssetError(
            "upload_decode_unsupported", "Uploaded Clip audio could not be decoded"
        ) from exc

    stream_bit_rate = _optional_int(audio.get("bit_rate"))
    return _UploadedAudioProbe(
        duration_seconds=duration,
        format_names=format_names,
        stream_count=len(streams),
        audio_stream_count=len(audio_streams),
        video_stream_count=sum(
            isinstance(stream, dict) and stream.get("codec_type") == "video"
            for stream in streams
        ),
        codec_name=(str(audio["codec_name"]) if audio.get("codec_name") else None),
        profile=(str(audio["profile"]) if audio.get("profile") else None),
        sample_rate=_optional_int(audio.get("sample_rate")),
        channels=_optional_int(audio.get("channels")),
        bit_rate=stream_bit_rate or _optional_int(format_value.get("bit_rate")),
    )


def _validate_uploaded_duration(probe: _UploadedAudioProbe) -> None:
    if probe.duration_seconds > MAX_CLIP_DURATION_SECONDS + 0.5:
        raise PodcastClipAssetError(
            "upload_duration_invalid", "Uploaded Clip must be at most 30 seconds"
        )


def _iso_bmff_major_brand(path: Path) -> str | None:
    try:
        with path.open("rb") as source:
            header = source.read(12)
    except OSError:
        return None
    if len(header) < 12 or header[4:8] != b"ftyp":
        return None
    return header[8:12].decode("latin-1")


def _is_canonical_upload(path: Path, probe: _UploadedAudioProbe) -> bool:
    bit_rate = probe.bit_rate
    return (
        "mov" in probe.format_names
        and _iso_bmff_major_brand(path) in _ISO_BMFF_AUDIO_BRANDS
        and probe.stream_count == 1
        and probe.audio_stream_count == 1
        and probe.video_stream_count == 0
        and (probe.codec_name or "").casefold() == "aac"
        and (probe.profile or "").casefold() == "lc"
        and probe.sample_rate == CANONICAL_SAMPLE_RATE
        and probe.channels == 1
        and bit_rate is not None
        and CANONICAL_MIN_BIT_RATE <= bit_rate <= CANONICAL_MAX_BIT_RATE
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
    except (OSError, subprocess.SubprocessError) as exc:
        raise PodcastClipAssetError(
            "upload_decode_unsupported", "Uploaded Clip audio could not be decoded"
        ) from exc
    if completed.returncode != 0:
        raise PodcastClipAssetError(
            "upload_decode_unsupported", "Uploaded Clip audio could not be decoded"
        )


def _resolve_media_tools() -> tuple[str, str]:
    ffmpeg = _resolve_ffmpeg_executable()
    if not ffmpeg:
        raise PodcastClipAssetError(
            "ffmpeg_unavailable", "Podcast Clip normalization is unavailable"
        )
    ffprobe = _resolve_ffprobe_executable(ffmpeg)
    if not ffprobe:
        raise PodcastClipAssetError(
            "ffprobe_unavailable", "Podcast Clip validation is unavailable"
        )
    return ffmpeg, ffprobe


def _normalize_uploaded_m4a(
    source_path: Path,
    destination_path: Path,
    *,
    ffmpeg: str | None = None,
    ffprobe: str | None = None,
    source_probe: _UploadedAudioProbe | None = None,
) -> float:
    """Normalize an already-cut client Clip; never seek or fetch Episode audio."""
    if ffmpeg is None or ffprobe is None:
        ffmpeg, ffprobe = _resolve_media_tools()
    source_probe = source_probe or _probe_uploaded_audio(source_path, ffprobe)
    _validate_uploaded_duration(source_probe)
    command = [
        ffmpeg,
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(source_path),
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
        "-y",
        str(destination_path),
    ]
    try:
        completed = subprocess.run(
            command,
            check=False,
            capture_output=True,
            timeout=60,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        raise PodcastClipAssetError(
            "normalize_failed", "Podcast Clip normalization failed"
        ) from exc
    if completed.returncode != 0 or not destination_path.is_file():
        raise PodcastClipAssetError(
            "upload_decode_unsupported", "Uploaded Clip audio could not be decoded"
        )
    canonical_probe = _probe_uploaded_audio(destination_path, ffprobe)
    _validate_uploaded_duration(canonical_probe)
    return canonical_probe.duration_seconds


def _prepare_uploaded_m4a(
    source_path: Path, destination_path: Path
) -> _PreparedClipAsset:
    ffmpeg, ffprobe = _resolve_media_tools()
    source_probe = _probe_uploaded_audio(source_path, ffprobe)
    _validate_uploaded_duration(source_probe)
    if _is_canonical_upload(source_path, source_probe):
        # Header/stream inspection is not enough: decode every packet before
        # preserving client bytes as the immutable canonical asset.
        _decode_canonical_upload(source_path, ffmpeg)
        return _PreparedClipAsset(
            path=source_path,
            duration_seconds=source_probe.duration_seconds,
            canonical_direct=True,
        )

    duration = _normalize_uploaded_m4a(
        source_path,
        destination_path,
        ffmpeg=ffmpeg,
        ffprobe=ffprobe,
        source_probe=source_probe,
    )
    return _PreparedClipAsset(
        path=destination_path,
        duration_seconds=duration,
        canonical_direct=False,
    )


def _hash_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _hash_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(256 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _install_asset_file(source: Path, destination: Path) -> int:
    destination.parent.mkdir(parents=True, exist_ok=True)
    if not destination.exists():
        source.replace(destination)
    return destination.stat().st_size


async def _mark_upload_failed(*, clip_id: int, user_id: str, code: str) -> None:
    async with AsyncSessionLocal() as db:
        clip = await db.scalar(
            select(PodcastReviewClip).where(
                PodcastReviewClip.id == clip_id,
                PodcastReviewClip.user_id == user_id,
            )
        )
        if clip is None or clip.asset_id is not None:
            return
        clip.status = "upload_failed"
        clip.upload_error = code
        clip.upload_attempts += 1
        await db.commit()


async def _find_reusable_asset(
    db: AsyncSession,
    *,
    user_id: str,
    source_sha256: str,
    canonical_sha256: str,
) -> PodcastReviewClipAsset | None:
    asset = await db.scalar(
        select(PodcastReviewClipAsset).where(
            PodcastReviewClipAsset.owner_user_id == user_id,
            PodcastReviewClipAsset.source_sha256 == source_sha256,
        )
    )
    if asset is not None:
        return asset
    return await db.scalar(
        select(PodcastReviewClipAsset).where(
            PodcastReviewClipAsset.owner_user_id == user_id,
            PodcastReviewClipAsset.sha256 == canonical_sha256,
        )
    )


async def save_uploaded_clip_asset(
    *,
    clip_id: int,
    user_id: str,
    data: bytes,
    declared_source_sha256: str,
) -> bool:
    """Store a client-cut Clip and report whether the upload reused an asset."""
    try:
        if not data or len(data) > MAX_UPLOADED_CLIP_BYTES:
            raise PodcastClipAssetError(
                "upload_size_invalid", "Uploaded Clip is empty or too large"
            )
        source_sha256 = await run_in_threadpool(_hash_bytes, data)
        if declared_source_sha256.lower() != source_sha256:
            raise PodcastClipAssetError(
                "upload_hash_mismatch", "Uploaded Clip hash does not match its payload"
            )
    except PodcastClipAssetError as exc:
        await _mark_upload_failed(clip_id=clip_id, user_id=user_id, code=exc.code)
        raise

    async with AsyncSessionLocal() as db:
        clip = await db.scalar(
            select(PodcastReviewClip)
            .options(selectinload(PodcastReviewClip.asset))
            .where(
                PodcastReviewClip.id == clip_id,
                PodcastReviewClip.user_id == user_id,
            )
        )
        if clip is None:
            raise PodcastClipAssetError("clip_not_found", "Podcast Clip not found")
        if clip.asset is not None:
            if clip.source_sha256 == source_sha256:
                return True
            raise PodcastClipAssetError(
                "upload_conflict", "Podcast Clip already has different audio"
            )
        expected_duration = clip.end_seconds - clip.start_seconds

    content_paths.podcast_review_assets.mkdir(parents=True, exist_ok=True)
    try:
        with tempfile.TemporaryDirectory(
            prefix=".podcast-clip-upload-",
            dir=content_paths.podcast_review_assets.parent,
        ) as temp_dir:
            source_path = Path(temp_dir) / "upload.audio"
            canonical_path = Path(temp_dir) / f"clip{CANONICAL_EXTENSION}"
            await run_in_threadpool(source_path.write_bytes, data)
            prepared = await run_in_threadpool(
                _prepare_uploaded_m4a, source_path, canonical_path
            )
            duration = prepared.duration_seconds
            duration_tolerance = max(1.25, expected_duration * 0.1)
            if abs(duration - expected_duration) > duration_tolerance:
                raise PodcastClipAssetError(
                    "upload_duration_mismatch",
                    "Uploaded Clip duration does not match the selected transcript",
                )
            canonical_sha256 = (
                source_sha256
                if prepared.canonical_direct
                else await run_in_threadpool(_hash_file, prepared.path)
            )
            owner_key = hashlib.sha256(user_id.encode()).hexdigest()[:20]
            relative_path = f"{owner_key}/{canonical_sha256}{CANONICAL_EXTENSION}"
            destination = asset_path(relative_path)
            byte_size = await run_in_threadpool(
                _install_asset_file, prepared.path, destination
            )
    except PodcastClipAssetError as exc:
        await _mark_upload_failed(clip_id=clip_id, user_id=user_id, code=exc.code)
        raise

    async with AsyncSessionLocal() as db:
        clip = await db.scalar(
            with_for_update_if_supported(
                select(PodcastReviewClip)
                .options(selectinload(PodcastReviewClip.asset))
                .where(
                    PodcastReviewClip.id == clip_id,
                    PodcastReviewClip.user_id == user_id,
                ),
                db,
            )
        )
        if clip is None:
            raise PodcastClipAssetError("clip_not_found", "Podcast Clip not found")
        if clip.asset is not None:
            if clip.source_sha256 == source_sha256:
                return True
            raise PodcastClipAssetError(
                "upload_conflict", "Podcast Clip already has different audio"
            )
        asset = await _find_reusable_asset(
            db,
            user_id=user_id,
            source_sha256=source_sha256,
            canonical_sha256=canonical_sha256,
        )
        reused = asset is not None
        if asset is None:
            asset = PodcastReviewClipAsset(
                owner_user_id=user_id,
                sha256=canonical_sha256,
                source_sha256=source_sha256,
                relative_path=relative_path,
                mime_type=CANONICAL_MIME_TYPE,
                byte_size=byte_size,
                duration_seconds=duration,
            )
            db.add(asset)
            try:
                await db.flush()
            except IntegrityError as exc:
                # Another device may finish the same content-addressed upload
                # between our preflight query and insert. Reuse that immutable
                # asset instead of surfacing a transient unique-key failure.
                await db.rollback()
                clip = await db.scalar(
                    with_for_update_if_supported(
                        select(PodcastReviewClip)
                        .options(selectinload(PodcastReviewClip.asset))
                        .where(
                            PodcastReviewClip.id == clip_id,
                            PodcastReviewClip.user_id == user_id,
                        ),
                        db,
                    )
                )
                if clip is None:
                    raise PodcastClipAssetError(
                        "clip_not_found", "Podcast Clip not found"
                    ) from exc
                if clip.asset is not None:
                    if clip.source_sha256 == source_sha256:
                        return True
                    raise PodcastClipAssetError(
                        "upload_conflict",
                        "Podcast Clip already has different audio",
                    ) from exc
                asset = await _find_reusable_asset(
                    db,
                    user_id=user_id,
                    source_sha256=source_sha256,
                    canonical_sha256=canonical_sha256,
                )
                if asset is None:
                    raise PodcastClipAssetError(
                        "upload_conflict",
                        "Podcast Clip asset could not be installed safely",
                    ) from exc
                reused = True
        clip.asset_id = asset.id
        clip.source_sha256 = source_sha256
        clip.status = "ready_new"
        clip.ready_at = utc_now()
        clip.upload_error = None
        clip.upload_attempts += 1
        await db.commit()
        return reused
