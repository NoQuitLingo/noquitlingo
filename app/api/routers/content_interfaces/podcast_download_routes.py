"""Podcast audio proxy.

Single transparent passthrough to upstream CDN, fronted by a per-episode
read-ahead disk cache (see `podcast_proxy_cache_service`). The cache
collapses many concurrent Range requests into one sustained upstream
fetch, which kills the per-Range SOCKS5+CloudFront handshake latency
that previously starved mobile players' buffers.

Production probes (2026-05) that motivated the architecture:
- Internal 128KB segmentation does not improve throughput; the per-segment
  SOCKS5 handshake actually hurts FBT.
- CloudFront returns 403 to direct connections from CN; Megaphone direct is
  available and ~1.5x faster than via the configured SOCKS5 proxy.
- CloudFront via SOCKS5 with no Range header timed out in 3/3 probes; with a
  Range header it works. Always set Range upstream.
"""

import asyncio
import logging
from collections.abc import AsyncIterator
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
from app.services.content.podcast_playback_token_service import (
    create_podcast_playback_token,
    verify_podcast_playback_token,
)
from app.services.content.podcast_proxy_cache_service import (
    podcast_proxy_cache,
)
from app.services.content.podcast_service import podcast_service
from app.services.content.podcast_upstream import (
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
    """Parse a `bytes=START-END?` request header. Returns (start, end_inclusive).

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
        return None, None  # suffix range bytes=-N: not supported in cache path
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


async def _passthrough_response(
    *,
    episode_id: int,
    upstream_audio_url: str,
    client_range_header: str | None,
) -> StreamingResponse:
    """Stream directly from upstream without touching the cache.

    Used when the cache refuses admission (budget exhausted) or when the
    client seeks past the contiguous cached prefix.
    """
    upstream_headers = {
        "User-Agent": BROWSER_USER_AGENT,
        "Range": client_range_header or "bytes=0-",
    }

    client, upstream = await send_upstream_request_with_retry(
        method="GET",
        audio_url=upstream_audio_url,
        headers=upstream_headers,
        episode_id=episode_id,
    )

    upstream_status = upstream.status_code
    upstream_content_type = get_header(upstream.headers, "Content-Type")
    upstream_content_range = get_header(upstream.headers, "Content-Range")
    upstream_content_length = get_header(upstream.headers, "Content-Length")

    response_status = upstream_status
    response_headers: dict[str, str] = {
        "Content-Disposition": f'attachment; filename="episode_{episode_id}.mp3"',
        "Accept-Ranges": "bytes",
        "Access-Control-Expose-Headers": PODCAST_EXPOSED_HEADERS,
        "Content-Type": upstream_content_type
        or content_type_for_audio_url(upstream_audio_url),
        "X-Accel-Buffering": "no",
    }

    if upstream_status == 206:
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
                    response_headers["Content-Length"] = match.group(1)
    elif upstream_content_length:
        response_headers["Content-Length"] = upstream_content_length

    async def iter_response() -> AsyncIterator[bytes]:
        try:
            async for chunk in upstream.aiter_bytes(chunk_size=65536):
                yield chunk
        except asyncio.CancelledError:
            logger.info(
                "Podcast downstream disconnected: episode_id=%s host=%s",
                episode_id,
                upstream_host(upstream_audio_url),
            )
            raise
        except Exception as exc:
            logger.warning(
                "Podcast upstream error during streaming: "
                "episode_id=%s host=%s error=%s",
                episode_id,
                upstream_host(upstream_audio_url),
                type(exc).__name__,
            )
        finally:
            await upstream.aclose()
            await client.aclose()

    return StreamingResponse(
        iter_response(),
        status_code=response_status,
        headers=response_headers,
        media_type=response_headers["Content-Type"],
    )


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
    client_start, client_end = _parse_client_range(client_range_header)

    reader = await podcast_proxy_cache.acquire(
        episode_id=episode_id, upstream_url=upstream_audio_url
    )
    if reader is None:
        return await _passthrough_response(
            episode_id=episode_id,
            upstream_audio_url=upstream_audio_url,
            client_range_header=client_range_header,
        )

    cache = reader.cache
    metadata_ok = await cache.wait_for_metadata()
    if not metadata_ok or cache.total_size is None:
        await reader.close()
        return await _passthrough_response(
            episode_id=episode_id,
            upstream_audio_url=upstream_audio_url,
            client_range_header=client_range_header,
        )

    total_size = cache.total_size
    start = client_start if client_start is not None else 0
    end = client_end if client_end is not None else total_size - 1
    if start >= total_size:
        await reader.close()
        # Unsatisfiable per RFC 7233, but match existing route which would
        # have just bubbled upstream — pass through and let upstream answer.
        return await _passthrough_response(
            episode_id=episode_id,
            upstream_audio_url=upstream_audio_url,
            client_range_header=client_range_header,
        )

    if cache.should_passthrough_seek(start):
        await reader.close()
        logger.info(
            "Podcast seek bypassed cache: episode_id=%s start=%s downloaded=%s",
            episode_id,
            start,
            cache.downloaded_bytes,
        )
        return await _passthrough_response(
            episode_id=episode_id,
            upstream_audio_url=upstream_audio_url,
            client_range_header=client_range_header,
        )

    content_length = end - start + 1
    response_status = 206 if client_range_header else 200
    response_headers: dict[str, str] = {
        "Content-Disposition": f'attachment; filename="episode_{episode_id}.mp3"',
        "Accept-Ranges": "bytes",
        "Access-Control-Expose-Headers": PODCAST_EXPOSED_HEADERS,
        "Content-Type": cache.content_type
        or content_type_for_audio_url(upstream_audio_url),
        "X-Accel-Buffering": "no",
        "Content-Length": str(content_length),
    }
    if client_range_header:
        response_headers["Content-Range"] = f"bytes {start}-{end}/{total_size}"

    async def iter_cached() -> AsyncIterator[bytes]:
        try:
            async for chunk in cache.iter_range(start, end):
                yield chunk
        except asyncio.CancelledError:
            logger.info(
                "Podcast downstream disconnected (cache): episode_id=%s",
                episode_id,
            )
            raise
        except Exception as exc:
            logger.warning(
                "Podcast cache read error: episode_id=%s error=%s",
                episode_id,
                type(exc).__name__,
            )
        finally:
            await reader.close()

    return StreamingResponse(
        iter_cached(),
        status_code=response_status,
        headers=response_headers,
        media_type=response_headers["Content-Type"],
    )
