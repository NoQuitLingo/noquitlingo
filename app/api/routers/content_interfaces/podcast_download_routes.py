"""Podcast audio proxy.

Two-branch architecture (v2 — May 2026):

1. Cache hit → serve from local ``.bin`` file (instant, full seek support).
2. Cache miss → passthrough to upstream CDN (0ms startup) +
   background download to disk (independent, never blocks playback).

The previous v1 architecture (single prefetch connection + reader Condition
locks) was replaced because long-running TCP connections to CDNs degrade
over time, causing playback stalls when the prefetch slowed down."""

import asyncio
import logging
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, Cookie, Depends, HTTPException, Query, Request
from fastapi.responses import Response, StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.security.auth_deps import (
    get_current_user_id_with_access_or_refresh,
    oauth2_scheme,
)
from app.config import settings
from app.core.db import get_db
from app.services.content.core.resource_paths import content_paths
from app.services.content.podcast_playback_token_service import (
    create_podcast_playback_token,
    verify_podcast_playback_token,
)
from app.services.content.podcast.podcast_file_store import podcast_file_store
from app.services.content.podcast.podcast_service import podcast_service
from app.services.content.podcast.podcast_upstream import (
    BROWSER_USER_AGENT,
    CONTENT_RANGE_TOTAL_RE,
    PODCAST_EXPOSED_HEADERS,
    content_type_for_audio_url,
    get_header,
    normalize_podcast_audio_url,
    send_upstream_request_with_retry,
    upstream_host,
)
from app.services.core.auth import get_user_by_id

router = APIRouter()
logger = logging.getLogger(__name__)

_STREAM_CHUNK_BYTES = 65536
_BIN_SUFFIX = ".bin"
_META_SUFFIX = ".meta"


async def get_podcast_download_user_id(
    episode_id: int,
    authorization_token: Optional[str] = Depends(oauth2_scheme),
    token_query: Optional[str] = Query(None, alias="token"),
    access_token_query: Optional[str] = Query(None, alias="access_token"),
    media_token: Optional[str] = Query(None, alias="media_token"),
    refresh_token_cookie: Optional[str] = Cookie(None, alias="refresh_token"),
    db: AsyncSession = Depends(get_db),
) -> str:
    if media_token:
        token_user_id = verify_podcast_playback_token(
            media_token,
            episode_id=episode_id,
        )
        if token_user_id is not None:
            user = await get_user_by_id(db, token_user_id)
            if user and user.is_active:
                return str(user.id)

    return await get_current_user_id_with_access_or_refresh(
        token=authorization_token,
        token_query=token_query,
        access_token_query=access_token_query,
        refresh_token_cookie=refresh_token_cookie,
        db=db,
    )


def _parse_client_range(header: str | None) -> tuple[int | None, int | None]:
    """Parse a ``bytes=START-END?`` request header. Returns (start, end_inclusive).

    Unparseable or unsupported forms (multi-range, suffix-only) return
    (None, None) and the route treats it as no Range.
    """
    if not header:
        return None, None
    value = header.strip().lower()
    if not value.startswith("bytes="):
        return None, None
    spec = value[len("bytes=") :]
    if "," in spec:
        return None, None
    parts = spec.split("-", 1)
    if len(parts) != 2:
        return None, None
    start_str, end_str = parts[0].strip(), parts[1].strip()
    if not start_str:
        return None, None
    try:
        start = int(start_str)
    except ValueError:
        return None, None
    end: int | None = None
    if end_str:
        try:
            end = int(end_str)
        except ValueError:
            return None, None
        if end < start:
            return None, None
    return start, end


def _bin_path(episode_id: int) -> Path:
    return content_paths.podcast_proxy_cache / f"{episode_id}{_BIN_SUFFIX}"


def _meta_path(episode_id: int) -> Path:
    return content_paths.podcast_proxy_cache / f"{episode_id}{_BIN_SUFFIX}{_META_SUFFIX}"


def _read_meta_content_type(episode_id: int) -> str | None:
    p = _meta_path(episode_id)
    try:
        return p.read_text().strip() or None
    except (FileNotFoundError, OSError):
        return None


# ------------------------------------------------------------------ HEAD


@router.head("/episode/{episode_id}/download")
async def download_episode_head(
    episode_id: int,
    user_id: str = Depends(get_podcast_download_user_id),
    db: AsyncSession = Depends(get_db),
):
    _ = user_id

    audio_url = await podcast_service.get_episode_audio_url(db, episode_id)
    if not audio_url:
        raise HTTPException(status_code=404, detail="Episode not found")
    upstream_audio_url = normalize_podcast_audio_url(audio_url)

    client, head_response = await send_upstream_request_with_retry(
        method="GET",
        audio_url=upstream_audio_url,
        headers={"User-Agent": BROWSER_USER_AGENT, "Range": "bytes=0-0"},
        episode_id=episode_id,
    )
    try:
        if head_response.status_code >= 400:
            raise HTTPException(
                status_code=502,
                detail="Upstream podcast audio temporarily unavailable",
            )

        if head_response.status_code == 206:
            content_range = get_header(head_response.headers, "Content-Range")
            if not content_range:
                raise HTTPException(
                    status_code=502,
                    detail="Upstream podcast audio metadata unavailable",
                )
            match = CONTENT_RANGE_TOTAL_RE.match(content_range.strip())
            if not match or match.group(1) == "*":
                raise HTTPException(
                    status_code=502,
                    detail="Upstream podcast audio metadata unavailable",
                )
            content_length = match.group(1)
        else:
            content_length = get_header(head_response.headers, "Content-Length")
        if not content_length:
            raise HTTPException(
                status_code=502,
                detail="Upstream podcast audio metadata unavailable",
            )

        content_type = get_header(head_response.headers, "Content-Type") or (
            content_type_for_audio_url(upstream_audio_url)
        )

        response_headers = {
            "Content-Length": content_length,
            "Content-Type": content_type,
            "Accept-Ranges": get_header(head_response.headers, "Accept-Ranges")
            or "bytes",
            "Access-Control-Expose-Headers": PODCAST_EXPOSED_HEADERS,
        }
        content_range = get_header(head_response.headers, "Content-Range")
        if content_range:
            response_headers["Content-Range"] = content_range
    finally:
        await head_response.aclose()
        await client.aclose()

    return Response(
        content=b"",
        status_code=200,
        headers=response_headers,
    )


@router.get("/episode/{episode_id}/playback-token")
async def get_podcast_playback_token(
    episode_id: int,
    user_id: str = Depends(get_current_user_id_with_access_or_refresh),
    db: AsyncSession = Depends(get_db),
):
    audio_url = await podcast_service.get_episode_audio_url(db, episode_id)
    if not audio_url:
        raise HTTPException(status_code=404, detail="Episode not found")

    media_token, _expires_at = create_podcast_playback_token(
        user_id=user_id,
        episode_id=episode_id,
    )
    return {
        "media_token": media_token,
        "expires_in": settings.PODCAST_PLAYBACK_TOKEN_EXPIRE_MINUTES * 60,
    }


# --------------------------------------------------------------- PASSTHROUGH


async def _passthrough_response(
    *,
    episode_id: int,
    upstream_audio_url: str,
    client_range_header: str | None,
) -> StreamingResponse:
    """Stream from upstream with transparent reconnect on drop.

    When the upstream TCP connection drops mid-stream, this
    reconnects from the last byte position and continues yielding,
    so the client sees one uninterrupted stream.

    Used when no local cache file exists (first play or cache miss).
    """
    client_start, _ = _parse_client_range(client_range_header)
    seek_base = client_start if client_start is not None else 0
    host = upstream_host(upstream_audio_url)
    _MAX_RECONNECT_ATTEMPTS = 5

    # Open first connection to resolve headers for the response.
    first_client, first_upstream = await send_upstream_request_with_retry(
        method="GET",
        audio_url=upstream_audio_url,
        headers={
            "User-Agent": BROWSER_USER_AGENT,
            "Range": client_range_header or "bytes=0-",
        },
        episode_id=episode_id,
    )
    upstream_content_type = get_header(first_upstream.headers, "Content-Type")
    upstream_content_range = get_header(first_upstream.headers, "Content-Range")
    upstream_content_length = get_header(first_upstream.headers, "Content-Length")

    response_status = first_upstream.status_code
    response_headers: dict[str, str] = {
        "Content-Disposition": f'attachment; filename="episode_{episode_id}.mp3"',
        "Accept-Ranges": "bytes",
        "Access-Control-Expose-Headers": PODCAST_EXPOSED_HEADERS,
        "Content-Type": upstream_content_type
        or content_type_for_audio_url(upstream_audio_url),
        "X-Accel-Buffering": "no",
    }

    total_size: int | None = None
    if first_upstream.status_code == 206:
        if client_range_header:
            if upstream_content_range:
                response_headers["Content-Range"] = upstream_content_range
            if upstream_content_length:
                response_headers["Content-Length"] = upstream_content_length
        else:
            response_status = 200
            if upstream_content_range:
                match = CONTENT_RANGE_TOTAL_RE.match(
                    upstream_content_range.strip()
                )
                if match and match.group(1) != "*":
                    total = match.group(1)
                    response_headers["Content-Length"] = total
                    total_size = int(total)
    elif upstream_content_length:
        response_headers["Content-Length"] = upstream_content_length

    async def iter_response() -> AsyncIterator[bytes]:
        current_client = first_client
        current_upstream = first_upstream
        bytes_yielded = 0
        reconnect_attempts = 0

        while True:
            try:
                async for chunk in current_upstream.aiter_bytes(
                    chunk_size=_STREAM_CHUNK_BYTES
                ):
                    bytes_yielded += len(chunk)
                    yield chunk
                # Stream ended naturally — upstream sent EOF.
                return
            except asyncio.CancelledError:
                logger.info(
                    "Podcast downstream disconnected: episode_id=%s host=%s",
                    episode_id,
                    host,
                )
                raise
            except Exception as exc:
                logger.warning(
                    "Podcast upstream dropped (reconnecting):"
                    " episode_id=%s host=%s position=%s error=%s",
                    episode_id,
                    host,
                    seek_base + bytes_yielded,
                    type(exc).__name__,
                )
            finally:
                await current_upstream.aclose()
                await current_client.aclose()

            # Check if background download caught up — if so, stop
            # passthrough and let the client reconnect to cache-hit.
            if podcast_file_store.is_complete(episode_id):
                logger.info(
                    "Podcast background download complete during"
                    " passthrough, yielding to cache: episode_id=%s",
                    episode_id,
                )
                return

            # Reconnect from last byte position.
            reconnect_attempts += 1
            if reconnect_attempts > _MAX_RECONNECT_ATTEMPTS:
                logger.warning(
                    "Podcast passthrough reconnect exhausted:"
                    " episode_id=%s host=%s attempts=%s",
                    episode_id,
                    host,
                    reconnect_attempts,
                )
                return

            next_start = seek_base + bytes_yielded
            try:
                current_client, current_upstream = (
                    await send_upstream_request_with_retry(
                        method="GET",
                        audio_url=upstream_audio_url,
                        headers={
                            "User-Agent": BROWSER_USER_AGENT,
                            "Range": f"bytes={next_start}-",
                        },
                        episode_id=episode_id,
                    )
                )
                logger.info(
                    "Podcast passthrough reconnected: episode_id=%s"
                    " position=%s attempt=%s",
                    episode_id,
                    next_start,
                    reconnect_attempts,
                )
            except Exception as exc:
                logger.warning(
                    "Podcast passthrough reconnect failed:"
                    " episode_id=%s host=%s position=%s error=%s",
                    episode_id,
                    host,
                    next_start,
                    type(exc).__name__,
                )
                return

    return StreamingResponse(
        iter_response(),
        status_code=response_status,
        headers=response_headers,
        media_type=response_headers["Content-Type"],
    )


# ----------------------------------------------------------- LOCAL FILE SERVE


def _serve_from_cache(
    *,
    episode_id: int,
    client_range_header: str | None,
) -> StreamingResponse:
    """Stream a complete cache file to the client.

    Supports Range requests (seek) on the local file.
    """
    file_path = _bin_path(episode_id)
    file_size = file_path.stat().st_size
    content_type = (
        _read_meta_content_type(episode_id)
        or content_type_for_audio_url("")
    )

    client_start, client_end = _parse_client_range(client_range_header)

    if client_start is not None:
        start = client_start
        end = client_end if client_end is not None else file_size - 1

        if start >= file_size:
            raise HTTPException(
                status_code=416, detail="Range not satisfiable"
            )

        content_length = end - start + 1
        headers = {
            "Content-Disposition": f'attachment; filename="episode_{episode_id}.mp3"',
            "Accept-Ranges": "bytes",
            "Access-Control-Expose-Headers": PODCAST_EXPOSED_HEADERS,
            "Content-Type": content_type,
            "Content-Range": f"bytes {start}-{end}/{file_size}",
            "Content-Length": str(content_length),
        }

        async def iter_range() -> AsyncIterator[bytes]:
            try:
                with file_path.open("rb") as fp:
                    fp.seek(start)
                    remaining = content_length
                    while remaining > 0:
                        chunk_size = min(_STREAM_CHUNK_BYTES, remaining)
                        chunk = fp.read(chunk_size)
                        if not chunk:
                            break
                        remaining -= len(chunk)
                        yield chunk
            except asyncio.CancelledError:
                logger.info(
                    "Podcast downstream disconnected (cache-range):"
                    " episode_id=%s",
                    episode_id,
                )
                raise

        return StreamingResponse(
            iter_range(),
            status_code=206,
            headers=headers,
            media_type=content_type,
        )

    # Full file, no Range header.
    headers = {
        "Content-Disposition": f'attachment; filename="episode_{episode_id}.mp3"',
        "Accept-Ranges": "bytes",
        "Access-Control-Expose-Headers": PODCAST_EXPOSED_HEADERS,
        "Content-Type": content_type,
        "Content-Length": str(file_size),
    }

    async def iter_full() -> AsyncIterator[bytes]:
        try:
            with file_path.open("rb") as fp:
                while True:
                    chunk = fp.read(_STREAM_CHUNK_BYTES)
                    if not chunk:
                        break
                    yield chunk
        except asyncio.CancelledError:
            logger.info(
                "Podcast downstream disconnected (cache-full):"
                " episode_id=%s",
                episode_id,
            )
            raise

    return StreamingResponse(
        iter_full(),
        status_code=200,
        headers=headers,
        media_type=content_type,
    )


# ----------------------------------------------------------------- GET


@router.get("/episode/{episode_id}/download")
async def download_episode(
    episode_id: int,
    request: Request,
    user_id: str = Depends(get_podcast_download_user_id),
    db: AsyncSession = Depends(get_db),
):
    _ = user_id

    audio_url = await podcast_service.get_episode_audio_url(db, episode_id)
    if not audio_url:
        raise HTTPException(status_code=404, detail="Episode not found")
    upstream_audio_url = normalize_podcast_audio_url(audio_url)

    client_range_header = request.headers.get("range")

    # Branch 1: cache hit — serve from local disk.
    if podcast_file_store.is_complete(episode_id):
        logger.info(
            "Podcast cache hit: episode_id=%s",
            episode_id,
        )
        return _serve_from_cache(
            episode_id=episode_id,
            client_range_header=client_range_header,
        )

    # Branch 2: cache miss — passthrough for instant playback,
    #           kick off background download for next time.
    logger.info(
        "Podcast cache miss (passthrough): episode_id=%s",
        episode_id,
    )
    # Fire-and-forget background download.
    asyncio.create_task(
        podcast_file_store.need_download(episode_id, upstream_audio_url),
        name=f"pcast-need-dl-{episode_id}",
    )
    return await _passthrough_response(
        episode_id=episode_id,
        upstream_audio_url=upstream_audio_url,
        client_range_header=client_range_header,
    )
