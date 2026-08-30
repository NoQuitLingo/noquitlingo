from __future__ import annotations

import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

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


def _probe_duration(path: Path, ffprobe: str) -> float:
    try:
        completed = subprocess.run(
            [
                ffprobe,
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "json",
                str(path),
            ],
            check=False,
            capture_output=True,
            timeout=30,
            text=True,
        )
        payload = json.loads(completed.stdout or "{}")
        duration = float(payload.get("format", {}).get("duration"))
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
    if completed.returncode != 0 or duration <= 0:
        raise PodcastClipAssetError(
            "upload_decode_unsupported", "Uploaded Clip audio could not be decoded"
        )
    return duration


def _normalize_uploaded_m4a(source_path: Path, destination_path: Path) -> float:
    """Normalize an already-cut client Clip; never seek or fetch Episode audio."""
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
    source_duration = _probe_duration(source_path, ffprobe)
    if source_duration > MAX_CLIP_DURATION_SECONDS + 0.5:
        raise PodcastClipAssetError(
            "upload_duration_invalid", "Uploaded Clip must be at most 30 seconds"
        )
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
    canonical_duration = _probe_duration(destination_path, ffprobe)
    if canonical_duration > MAX_CLIP_DURATION_SECONDS + 0.5:
        raise PodcastClipAssetError(
            "upload_duration_invalid", "Uploaded Clip must be at most 30 seconds"
        )
    return canonical_duration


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
    if not data or len(data) > MAX_UPLOADED_CLIP_BYTES:
        raise PodcastClipAssetError(
            "upload_size_invalid", "Uploaded Clip is empty or too large"
        )
    source_sha256 = await run_in_threadpool(_hash_bytes, data)
    if declared_source_sha256.lower() != source_sha256:
        raise PodcastClipAssetError(
            "upload_hash_mismatch", "Uploaded Clip hash does not match its payload"
        )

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
            duration = await run_in_threadpool(
                _normalize_uploaded_m4a, source_path, canonical_path
            )
            duration_tolerance = max(1.25, expected_duration * 0.1)
            if abs(duration - expected_duration) > duration_tolerance:
                raise PodcastClipAssetError(
                    "upload_duration_mismatch",
                    "Uploaded Clip duration does not match the selected transcript",
                )
            canonical_sha256 = await run_in_threadpool(_hash_file, canonical_path)
            owner_key = hashlib.sha256(user_id.encode()).hexdigest()[:20]
            relative_path = f"{owner_key}/{canonical_sha256}{CANONICAL_EXTENSION}"
            destination = asset_path(relative_path)
            byte_size = await run_in_threadpool(
                _install_asset_file, canonical_path, destination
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
