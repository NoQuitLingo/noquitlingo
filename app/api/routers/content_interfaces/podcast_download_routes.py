"""Podcast audio proxy.

Single transparent passthrough to upstream CDN. Production probes (2026-05) showed:
- Internal 128KB segmentation does not improve throughput; the per-segment
  SOCKS5 handshake actually hurts FBT.
- CloudFront returns 403 to direct connections from CN; Megaphone direct is
  available and ~1.5x faster than via the configured SOCKS5 proxy.
- CloudFront via SOCKS5 with no Range header timed out in 3/3 probes; with a
  Range header it works. Always set Range upstream.
"""

import asyncio
import logging
import re
import time
from collections.abc import AsyncIterator
from urllib.parse import parse_qsl, unquote, urlencode, urlsplit, urlunsplit

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response, StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id_with_access_or_refresh
from app.config import settings
from app.core.db import get_db
from app.services.content.podcast_service import podcast_service

from .podcast_common import BROWSER_USER_AGENT

router = APIRouter()
logger = logging.getLogger(__name__)

PODCAST_MEDIA_TIMEOUT = httpx.Timeout(
    connect=5.0,
    read=30.0,
    write=10.0,
    pool=5.0,
)
PODCAST_RETRY_DELAYS = (0.25, 0.75)
PODCAST_RETRYABLE_STATUS_CODES = {429, 502, 503, 504}
PODCAST_EXPOSED_HEADERS = "Content-Length, Content-Range, Accept-Ranges"

_CONTENT_RANGE_TOTAL_RE = re.compile(r"^bytes\s+\d+-\d+/(\d+|\*)$", re.IGNORECASE)
_SPOTIFY_MEGAPHONE_MEDIA_RE = re.compile(
    r"/(traffic\.megaphone\.fm)/([^/?#]+\.mp3)(?:$|[/?#])",
    re.IGNORECASE,
)
_PROXY_BYPASS_HOSTS = frozenset(
    {
        "traffic.megaphone.fm",
        "dcs.megaphone.fm",
        "dcs-cached.megaphone.fm",
    }
)
_RETRYABLE_UPSTREAM_EXCEPTIONS = tuple(
    exc
    for exc in (
        httpx.ConnectError,
        httpx.ConnectTimeout,
        httpx.ReadTimeout,
        httpx.RemoteProtocolError,
        getattr(httpx, "ProxyError", None),
    )
    if exc is not None
)
_SENSITIVE_QUERY_KEYS = {
    "access_token",
    "expires",
    "key-pair-id",
    "policy",
    "refresh_token",
    "signature",
    "token",
    "x-amz-credential",
    "x-amz-date",
    "x-amz-expires",
    "x-amz-security-token",
    "x-amz-signature",
}


def _redact_url_for_log(url: str) -> str:
    try:
        parts = urlsplit(url)
    except ValueError:
        return "<invalid-url>"

    if not parts.query:
        return url

    redacted_query = []
    for key, value in parse_qsl(parts.query, keep_blank_values=True):
        if key.lower() in _SENSITIVE_QUERY_KEYS:
            redacted_query.append((key, "<redacted>"))
        else:
            redacted_query.append((key, value))
    return urlunsplit(
        (parts.scheme, parts.netloc, parts.path, urlencode(redacted_query), "")
    )


def _get_header(headers, name: str) -> str | None:
    value = headers.get(name)
    if value is not None:
        return value
    lower = name.lower()
    value = headers.get(lower)
    if value is not None:
        return value
    for key, header_value in headers.items():
        if key.lower() == lower:
            return header_value
    return None


def _upstream_host(audio_url: str) -> str:
    try:
        return urlsplit(audio_url).hostname or "unknown"
    except ValueError:
        return "unknown"


def _content_type_for_audio_url(audio_url: str) -> str:
    parsed = urlsplit(audio_url)
    suffix_source = parsed.path.lower() or audio_url.split("?", 1)[0].lower()
    if suffix_source.endswith(".m4a"):
        return "audio/mp4"
    if suffix_source.endswith(".ogg"):
        return "audio/ogg"
    return "audio/mpeg"


def _normalize_podcast_audio_url(audio_url: str) -> str:
    """Extract the real CDN URL from tracking wrappers.

    Anchor encodes the real URL in the path (no HTTP redirect available).
    Spotify's prfx.byspotify.com does redirect, but normalizing saves one
    or two SOCKS5 round-trips that matter in the CN -> US link.
    """
    try:
        parsed = urlsplit(audio_url)
    except ValueError:
        return audio_url

    host = (parsed.hostname or "").lower()
    if host == "anchor.fm":
        decoded_path = unquote(parsed.path)
        for scheme in ("https://", "http://"):
            marker = f"/{scheme}"
            marker_index = decoded_path.find(marker)
            if marker_index >= 0:
                return decoded_path[marker_index + 1 :]

    if host == "prfx.byspotify.com":
        match = _SPOTIFY_MEGAPHONE_MEDIA_RE.search(unquote(parsed.path))
        if match:
            host, filename = match.groups()
            return f"https://{host.lower()}/{filename}"

    return audio_url


def _should_bypass_proxy_for_audio_url(audio_url: str) -> bool:
    try:
        host = (urlsplit(audio_url).hostname or "").lower()
    except ValueError:
        return False
    return host in _PROXY_BYPASS_HOSTS


def _build_upstream_client(audio_url: str) -> httpx.AsyncClient:
    proxy = (
        None
        if _should_bypass_proxy_for_audio_url(audio_url)
        else (settings.PROXY_URL or None)
    )
    return httpx.AsyncClient(
        timeout=PODCAST_MEDIA_TIMEOUT,
        follow_redirects=True,
        proxy=proxy,
        verify=settings.OUTBOUND_SSL_VERIFY,
    )


def _upstream_error_status(exc: BaseException) -> int:
    if isinstance(exc, httpx.TimeoutException):
        return 504
    return 502


def _upstream_error_detail(status_code: int) -> str:
    if status_code == 504:
        return "Upstream podcast audio timed out"
    return "Upstream podcast audio temporarily unavailable"


def _log_upstream_retry(
    *,
    episode_id: int,
    audio_url: str,
    range_header: str | None,
    attempt: int,
    attempts: int,
    elapsed_ms: int,
    error_type: str | None = None,
    status_code: int | None = None,
):
    range_value = range_header if range_header else "none"
    if len(range_value) > 96:
        range_value = f"{range_value[:93]}..."
    status_part = f" status={status_code}" if status_code is not None else ""
    error_part = f" error_type={error_type}" if error_type is not None else ""
    logger.warning(
        "Podcast upstream retry: episode_id=%s host=%s range=%s "
        "attempt=%s/%s elapsed_ms=%s%s%s",
        episode_id,
        _upstream_host(audio_url),
        range_value,
        attempt,
        attempts,
        elapsed_ms,
        status_part,
        error_part,
    )


async def _send_upstream_request_with_retry(
    *,
    method: str,
    audio_url: str,
    headers: dict[str, str],
    episode_id: int,
) -> tuple[httpx.AsyncClient, httpx.Response]:
    attempts = len(PODCAST_RETRY_DELAYS) + 1
    range_header = headers.get("Range")

    for attempt_index in range(attempts):
        attempt = attempt_index + 1
        client = _build_upstream_client(audio_url)
        req = client.build_request(method, audio_url, headers=headers)
        started_at = time.monotonic()
        try:
            response = await client.send(req, stream=True)
        except _RETRYABLE_UPSTREAM_EXCEPTIONS as exc:
            elapsed_ms = int((time.monotonic() - started_at) * 1000)
            await client.aclose()
            _log_upstream_retry(
                episode_id=episode_id,
                audio_url=audio_url,
                range_header=range_header,
                attempt=attempt,
                attempts=attempts,
                elapsed_ms=elapsed_ms,
                error_type=type(exc).__name__,
            )
            if attempt == attempts:
                status_code = _upstream_error_status(exc)
                raise HTTPException(
                    status_code=status_code,
                    detail=_upstream_error_detail(status_code),
                ) from exc
            await asyncio.sleep(PODCAST_RETRY_DELAYS[attempt_index])
            continue
        except Exception:
            await client.aclose()
            raise

        if response.status_code in PODCAST_RETRYABLE_STATUS_CODES:
            elapsed_ms = int((time.monotonic() - started_at) * 1000)
            _log_upstream_retry(
                episode_id=episode_id,
                audio_url=audio_url,
                range_header=range_header,
                attempt=attempt,
                attempts=attempts,
                elapsed_ms=elapsed_ms,
                status_code=response.status_code,
            )
            await response.aclose()
            await client.aclose()
            if attempt == attempts:
                status_code = 504 if response.status_code == 504 else 502
                raise HTTPException(
                    status_code=status_code,
                    detail=_upstream_error_detail(status_code),
                )
            await asyncio.sleep(PODCAST_RETRY_DELAYS[attempt_index])
            continue

        return client, response

    raise HTTPException(
        status_code=502,
        detail="Upstream podcast audio temporarily unavailable",
    )


@router.head("/episode/{episode_id}/download")
async def download_episode_head(
    episode_id: int,
    user_id: str = Depends(get_current_user_id_with_access_or_refresh),
    db: AsyncSession = Depends(get_db),
):
    _ = user_id

    audio_url = await podcast_service.get_episode_audio_url(db, episode_id)
    if not audio_url:
        raise HTTPException(status_code=404, detail="Episode not found")
    upstream_audio_url = _normalize_podcast_audio_url(audio_url)

    client, head_response = await _send_upstream_request_with_retry(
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
            content_range = _get_header(head_response.headers, "Content-Range")
            if not content_range:
                raise HTTPException(
                    status_code=502,
                    detail="Upstream podcast audio metadata unavailable",
                )
            match = _CONTENT_RANGE_TOTAL_RE.match(content_range.strip())
            if not match or match.group(1) == "*":
                raise HTTPException(
                    status_code=502,
                    detail="Upstream podcast audio metadata unavailable",
                )
            content_length = match.group(1)
        else:
            content_length = _get_header(head_response.headers, "Content-Length")
        if not content_length:
            raise HTTPException(
                status_code=502,
                detail="Upstream podcast audio metadata unavailable",
            )

        content_type = _get_header(head_response.headers, "Content-Type") or (
            _content_type_for_audio_url(upstream_audio_url)
        )

        response_headers = {
            "Content-Length": content_length,
            "Content-Type": content_type,
            "Accept-Ranges": _get_header(head_response.headers, "Accept-Ranges")
            or "bytes",
            "Access-Control-Expose-Headers": PODCAST_EXPOSED_HEADERS,
        }
        content_range = _get_header(head_response.headers, "Content-Range")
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


@router.get("/episode/{episode_id}/download")
async def download_episode(
    episode_id: int,
    request: Request,
    user_id: str = Depends(get_current_user_id_with_access_or_refresh),
    db: AsyncSession = Depends(get_db),
):
    _ = user_id

    audio_url = await podcast_service.get_episode_audio_url(db, episode_id)
    if not audio_url:
        raise HTTPException(status_code=404, detail="Episode not found")
    upstream_audio_url = _normalize_podcast_audio_url(audio_url)

    client_range = request.headers.get("range")
    upstream_headers = {
        "User-Agent": BROWSER_USER_AGENT,
        # SOCKS5 + CloudFront refuses no-Range requests (probed 100% timeout);
        # always send a Range upstream and downgrade response if client didn't ask.
        "Range": client_range or "bytes=0-",
    }

    client, upstream = await _send_upstream_request_with_retry(
        method="GET",
        audio_url=upstream_audio_url,
        headers=upstream_headers,
        episode_id=episode_id,
    )

    upstream_status = upstream.status_code
    upstream_content_type = _get_header(upstream.headers, "Content-Type")
    upstream_content_range = _get_header(upstream.headers, "Content-Range")
    upstream_content_length = _get_header(upstream.headers, "Content-Length")

    response_status = upstream_status
    response_headers: dict[str, str] = {
        "Content-Disposition": f'attachment; filename="episode_{episode_id}.mp3"',
        "Accept-Ranges": "bytes",
        "Access-Control-Expose-Headers": PODCAST_EXPOSED_HEADERS,
        "Content-Type": upstream_content_type
        or _content_type_for_audio_url(upstream_audio_url),
        "X-Accel-Buffering": "no",
    }

    if upstream_status == 206:
        if client_range:
            if upstream_content_range:
                response_headers["Content-Range"] = upstream_content_range
            if upstream_content_length:
                response_headers["Content-Length"] = upstream_content_length
        else:
            # Client asked for the full file; downgrade upstream 206 -> 200.
            response_status = 200
            if upstream_content_range:
                match = _CONTENT_RANGE_TOTAL_RE.match(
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
                _upstream_host(upstream_audio_url),
            )
            raise
        except Exception as exc:
            logger.warning(
                "Podcast upstream error during streaming: "
                "episode_id=%s host=%s error=%s",
                episode_id,
                _upstream_host(upstream_audio_url),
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
