from __future__ import annotations

import hashlib
import logging
import os
import tempfile
import time
from io import BytesIO
from pathlib import Path
from typing import Literal
from urllib.parse import urljoin, urlsplit

import httpx
from fastapi.concurrency import run_in_threadpool
from PIL import Image, ImageOps
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.services.content.core.resource_paths import content_paths
from app.services.content.podcast.podcast_outbound import (
    open_pinned_podcast_stream,
)
from app.services.content.podcast.url_policy import (
    UnsafePodcastUrlError,
    validate_podcast_url,
)


logger = logging.getLogger(__name__)

PODCAST_ARTWORK_THUMB_MAX_SIZE = (320, 320)
PODCAST_ARTWORK_LARGE_MAX_SIZE = (768, 768)
PODCAST_ARTWORK_VARIANT_SIZES = {
    "thumb": PODCAST_ARTWORK_THUMB_MAX_SIZE,
    "large": PODCAST_ARTWORK_LARGE_MAX_SIZE,
}
PODCAST_ARTWORK_MAX_BYTES = 10 * 1024 * 1024
PODCAST_ARTWORK_CACHE_CONTROL = "public, max-age=604800, stale-while-revalidate=86400"
PODCAST_ARTWORK_FAILURE_TTL_SECONDS = 15 * 60
_ALLOWED_OUTPUT_MIME = "image/webp"
_ARTWORK_REDIRECT_CODES = frozenset({301, 302, 303, 307, 308})
_ARTWORK_MAX_REDIRECTS = 3


async def get_podcast_artwork_asset(
    db: AsyncSession,
    *,
    scope: Literal["feed", "episode"],
    scope_id: int,
    variant: str = "thumb",
) -> tuple[bytes, str] | None:
    if variant not in PODCAST_ARTWORK_VARIANT_SIZES:
        return None
    try:
        source_url = await _resolve_artwork_url(db, scope=scope, scope_id=scope_id)
    finally:
        # Remote download and image generation must not occupy a pooled DB connection.
        await db.rollback()
    if not source_url:
        return None
    return await get_or_create_podcast_artwork_variant(source_url, variant=variant)


async def get_cached_podcast_artwork_asset(
    db: AsyncSession,
    *,
    scope: Literal["feed", "episode"],
    scope_id: int,
    variant: str = "thumb",
) -> tuple[bytes, str] | None:
    """Read only an already-generated asset without touching the network."""

    if variant not in PODCAST_ARTWORK_VARIANT_SIZES:
        return None
    try:
        source_url = await _resolve_artwork_url(db, scope=scope, scope_id=scope_id)
    finally:
        await db.rollback()
    if not source_url:
        return None
    return _read_cached_podcast_artwork_variant(source_url, variant=variant)


async def get_or_create_podcast_artwork_thumbnail(
    source_url: str,
) -> tuple[bytes, str] | None:
    return await get_or_create_podcast_artwork_variant(source_url, variant="thumb")


async def get_or_create_podcast_artwork_variant(
    source_url: str,
    *,
    variant: str = "thumb",
) -> tuple[bytes, str] | None:
    max_size = PODCAST_ARTWORK_VARIANT_SIZES.get(variant)
    if max_size is None:
        return None
    try:
        # This rejects malformed schemes, credentials, and private literal IPs
        # before cache lookup. The actual download performs DNS validation and
        # pins the approved address to the TCP connection.
        validate_podcast_url(source_url)
    except UnsafePodcastUrlError:
        return None
    asset_path = _podcast_artwork_cache_path(source_url, variant=variant)
    cached = _read_cached_podcast_artwork_variant(source_url, variant=variant)
    if cached is not None:
        return cached
    failure_path = _podcast_artwork_failure_path(asset_path)
    if _has_recent_generation_failure(failure_path):
        return None
    try:
        image_data, _mime = await download_artwork_bytes(source_url)
        variant_data = await run_in_threadpool(
            _build_variant_bytes,
            image_data,
            max_size=max_size,
        )
    except Exception as exc:
        logger.warning(
            "Podcast artwork generation failed: origin=%s error_type=%s",
            _origin_hostname(source_url),
            type(exc).__name__,
        )
        _record_generation_failure(failure_path)
        return None
    asset_path.parent.mkdir(parents=True, exist_ok=True)
    if not asset_path.is_file():
        _write_artwork_atomically(asset_path, variant_data)
    _clear_generation_failure(failure_path)
    cached = _read_cached_podcast_artwork_variant(source_url, variant=variant)
    return cached or (variant_data, _ALLOWED_OUTPUT_MIME)


def _write_artwork_atomically(asset_path: Path, data: bytes) -> None:
    """Publish a complete variant so readers never observe a partial file."""

    temporary_path: str | None = None
    try:
        file_descriptor, temporary_path = tempfile.mkstemp(
            prefix=f".{asset_path.name}.",
            suffix=".tmp",
            dir=asset_path.parent,
        )
        with os.fdopen(file_descriptor, "wb") as file_obj:
            file_obj.write(data)
            file_obj.flush()
            os.fsync(file_obj.fileno())
        os.replace(temporary_path, asset_path)
        temporary_path = None
    finally:
        if temporary_path is not None:
            try:
                os.unlink(temporary_path)
            except FileNotFoundError:
                pass


def _read_cached_podcast_artwork_variant(
    source_url: str,
    *,
    variant: str,
) -> tuple[bytes, str] | None:
    if variant not in PODCAST_ARTWORK_VARIANT_SIZES:
        return None
    asset_path = _podcast_artwork_cache_path(source_url, variant=variant)
    if not asset_path.is_file():
        return None
    try:
        return asset_path.read_bytes(), _ALLOWED_OUTPUT_MIME
    except OSError as exc:
        logger.warning(
            "Podcast artwork cache read failed: source_host=%s error_type=%s",
            _origin_hostname(source_url),
            type(exc).__name__,
        )
        return None


def _origin_hostname(url: str) -> str:
    try:
        return urlsplit(url).hostname or "unknown"
    except ValueError:
        return "unknown"


async def download_artwork_bytes(source_url: str) -> tuple[bytes, str]:
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36",
        "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
    }
    proxy_url = settings.PROXY_URL or None
    try:
        return await _download_artwork_bytes_once(
            source_url,
            proxy_url=proxy_url,
            headers=headers,
        )
    except httpx.TransportError as exc:
        if proxy_url is None:
            raise
        logger.warning(
            "Podcast artwork proxy transport failed; retrying direct: origin=%s error_type=%s",
            _origin_hostname(source_url),
            type(exc).__name__,
        )
        return await _download_artwork_bytes_once(
            source_url,
            proxy_url=None,
            headers=headers,
        )


async def _download_artwork_bytes_once(
    source_url: str,
    *,
    proxy_url: str | None,
    headers: dict[str, str],
) -> tuple[bytes, str]:
    async with httpx.AsyncClient(
        timeout=10.0,
        follow_redirects=False,
        proxy=proxy_url,
        verify=settings.OUTBOUND_SSL_VERIFY,
        headers=headers,
        trust_env=False,
        http2=False,
    ) as client:
        current_url = source_url
        for redirect_count in range(_ARTWORK_MAX_REDIRECTS + 1):
            async with open_pinned_podcast_stream(
                client,
                "GET",
                current_url,
                headers=headers,
                allow_private_feed=False,
                proxy_url=proxy_url,
            ) as pinned:
                response = pinned.response
                if response.status_code in _ARTWORK_REDIRECT_CODES:
                    location = response.headers.get("location")
                    if not location:
                        raise ValueError("Artwork redirect omitted Location")
                    if redirect_count >= _ARTWORK_MAX_REDIRECTS:
                        raise ValueError("Artwork origin redirected too often")
                    current_url = urljoin(pinned.logical_url, location)
                    continue

                response.raise_for_status()
                content_type = (
                    response.headers.get("content-type", "")
                    .split(";", 1)[0]
                    .strip()
                    .lower()
                )
                if content_type and not content_type.startswith("image/"):
                    raise ValueError("Artwork response is not an image")
                declared_length = response.headers.get("content-length")
                if declared_length:
                    try:
                        declared_bytes = int(declared_length)
                    except ValueError:
                        declared_bytes = None
                    if (
                        declared_bytes is not None
                        and declared_bytes > PODCAST_ARTWORK_MAX_BYTES
                    ):
                        raise ValueError("Artwork response is too large")

                chunks: list[bytes] = []
                downloaded = 0
                async for chunk in response.aiter_bytes(chunk_size=64 * 1024):
                    if not chunk:
                        continue
                    downloaded += len(chunk)
                    if downloaded > PODCAST_ARTWORK_MAX_BYTES:
                        raise ValueError("Artwork response is too large")
                    chunks.append(chunk)
                data = b"".join(chunks)
                if not data:
                    raise ValueError("Artwork response was empty")
                return data, content_type or "image/jpeg"

    raise ValueError("Artwork origin redirected too often")


async def _resolve_artwork_url(
    db: AsyncSession,
    *,
    scope: Literal["feed", "episode"],
    scope_id: int,
) -> str | None:
    if scope == "feed":
        result = await db.execute(
            select(PodcastFeed.image_url).where(PodcastFeed.id == scope_id)
        )
        value = result.scalar_one_or_none()
        return value if isinstance(value, str) and value.strip() else None

    result = await db.execute(
        select(PodcastEpisode.image_url).where(PodcastEpisode.id == scope_id)
    )
    value = result.scalar_one_or_none()
    return value if isinstance(value, str) and value.strip() else None


async def get_episode_artwork_fallback_feed_id(
    db: AsyncSession,
    episode_id: int,
) -> int | None:
    result = await db.execute(
        select(PodcastFeed.id, PodcastFeed.image_url)
        .join(PodcastEpisode, PodcastEpisode.feed_id == PodcastFeed.id)
        .where(PodcastEpisode.id == episode_id)
    )
    row = result.first()
    if row is None:
        return None
    feed_id, image_url = row
    if not isinstance(image_url, str) or not image_url.strip():
        return None
    return int(feed_id)


def _podcast_artwork_cache_path(source_url: str, *, variant: str = "thumb") -> Path:
    url_hash = hashlib.sha256(source_url.encode("utf-8")).hexdigest()
    return (
        content_paths.cover_cache
        / "podcast"
        / url_hash[:2]
        / f"{url_hash}-{variant}.webp"
    )


def _podcast_artwork_failure_path(asset_path: Path) -> Path:
    return asset_path.with_suffix(".failed")


def _has_recent_generation_failure(failure_path: Path) -> bool:
    if not failure_path.is_file():
        return False
    age_seconds = time.time() - failure_path.stat().st_mtime
    if age_seconds <= PODCAST_ARTWORK_FAILURE_TTL_SECONDS:
        return True
    failure_path.unlink(missing_ok=True)
    return False


def _record_generation_failure(failure_path: Path) -> None:
    failure_path.parent.mkdir(parents=True, exist_ok=True)
    failure_path.write_text(str(int(time.time())), encoding="utf-8")


def _clear_generation_failure(failure_path: Path) -> None:
    failure_path.unlink(missing_ok=True)


def _build_thumbnail_bytes(image_data: bytes) -> bytes:
    return _build_variant_bytes(image_data, max_size=PODCAST_ARTWORK_THUMB_MAX_SIZE)


def _build_variant_bytes(image_data: bytes, *, max_size: tuple[int, int]) -> bytes:
    if len(image_data) > PODCAST_ARTWORK_MAX_BYTES:
        raise ValueError("Artwork image is too large")
    with Image.open(BytesIO(image_data)) as image:
        normalized = ImageOps.exif_transpose(image)
        normalized.thumbnail(max_size)
        if normalized.mode not in {"RGB", "RGBA"}:
            normalized = normalized.convert("RGB")
        output = BytesIO()
        normalized.save(output, format="WEBP", quality=82, method=4)
        return output.getvalue()
