from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import logging
import socket
import time
from io import BytesIO
from pathlib import Path
from typing import Literal
from urllib.parse import urlparse

import httpx
from PIL import Image, ImageOps
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.services.content.core.resource_paths import content_paths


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
_PROXY_FAKE_IP_NETWORK = ipaddress.ip_network("198.18.0.0/15")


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
    # SSRF validation resolves DNS synchronously; resolver stalls must not block the API loop.
    if not await asyncio.to_thread(_is_allowed_artwork_url, source_url):
        return None
    asset_path = _podcast_artwork_cache_path(source_url, variant=variant)
    if asset_path.is_file():
        return asset_path.read_bytes(), _ALLOWED_OUTPUT_MIME
    failure_path = _podcast_artwork_failure_path(asset_path)
    if _has_recent_generation_failure(failure_path):
        return None
    try:
        image_data, _mime = await download_artwork_bytes(source_url)
        variant_data = _build_variant_bytes(image_data, max_size=max_size)
    except Exception as exc:
        logger.warning(
            "Podcast artwork generation failed for %s: %r",
            source_url,
            exc,
        )
        _record_generation_failure(failure_path)
        return None
    asset_path.parent.mkdir(parents=True, exist_ok=True)
    if not asset_path.is_file():
        asset_path.write_bytes(variant_data)
    _clear_generation_failure(failure_path)
    return asset_path.read_bytes(), _ALLOWED_OUTPUT_MIME


async def download_artwork_bytes(source_url: str) -> tuple[bytes, str]:
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36"
    }
    proxy = settings.PROXY_URL if settings.PROXY_URL else None
    try:
        response = await _request_artwork_response(
            source_url,
            proxy=proxy,
            headers=headers,
        )
    except httpx.TransportError as exc:
        if proxy is None:
            raise
        logger.warning(
            "Podcast artwork proxy transport failed for %s; retrying direct: %r",
            source_url,
            exc,
        )
        response = await _request_artwork_response(
            source_url,
            proxy=None,
            headers=headers,
            trust_env=False,
        )

    final_url = str(response.url)
    if final_url != source_url and not await asyncio.to_thread(
        _is_allowed_artwork_url, final_url
    ):
        raise ValueError("Artwork redirect target is not allowed")
    content_type = response.headers.get("content-type", "").split(";", 1)[0].lower()
    if content_type and not content_type.startswith("image/"):
        raise ValueError("Artwork response is not an image")
    data = response.content
    if not data or len(data) > PODCAST_ARTWORK_MAX_BYTES:
        raise ValueError("Artwork response is too large")
    return data, content_type or "image/jpeg"


async def _request_artwork_response(
    source_url: str,
    *,
    proxy: str | None,
    headers: dict[str, str],
    trust_env: bool = True,
) -> httpx.Response:
    async with httpx.AsyncClient(
        timeout=10.0,
        follow_redirects=True,
        max_redirects=3,
        proxy=proxy,
        verify=settings.OUTBOUND_SSL_VERIFY,
        headers=headers,
        trust_env=trust_env,
    ) as client:
        response = await client.get(source_url)
        response.raise_for_status()
        return response


async def _resolve_artwork_url(
    db: AsyncSession,
    *,
    scope: Literal["feed", "episode"],
    scope_id: int,
) -> str | None:
    if scope == "feed":
        result = await db.execute(select(PodcastFeed.image_url).where(PodcastFeed.id == scope_id))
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
    return content_paths.cover_cache / "podcast" / url_hash[:2] / f"{url_hash}-{variant}.webp"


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


def _is_allowed_artwork_url(source_url: str) -> bool:
    parsed = urlparse(source_url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return False
    host = parsed.hostname.strip().lower()
    if host in {"localhost", "localhost.localdomain"}:
        return False
    if _is_private_host(host):
        return False
    return True


def _is_private_host(host: str) -> bool:
    try:
        return _is_private_ip(ipaddress.ip_address(host), allow_proxy_fake_ip=False)
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(host, None, proto=socket.IPPROTO_TCP)
    except OSError:
        return False
    return any(
        _is_private_ip(
            ipaddress.ip_address(info[4][0]),
            allow_proxy_fake_ip=True,
        )
        for info in infos
    )


def _is_private_ip(
    address: ipaddress._BaseAddress,
    *,
    allow_proxy_fake_ip: bool,
) -> bool:
    # Some local proxies resolve public domains into 198.18/15 fake IPs.
    # Keep literal 198.18.x.x URLs blocked, but allow domain resolutions.
    if allow_proxy_fake_ip and address in _PROXY_FAKE_IP_NETWORK:
        return False
    return any(
        [
            address.is_private,
            address.is_loopback,
            address.is_link_local,
            address.is_multicast,
            address.is_reserved,
            address.is_unspecified,
        ]
    )
