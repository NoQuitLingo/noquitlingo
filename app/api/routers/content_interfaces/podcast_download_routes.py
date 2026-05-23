import asyncio
import logging
import re
import time
from collections.abc import AsyncIterator
from urllib.parse import parse_qsl, unquote, urlencode, urlsplit, urlunsplit

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response, StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id_with_access_or_refresh
from app.config import settings
from app.core.db import get_db
from app.models.content.podcast_orm import PodcastEpisode
from app.services.content.podcast_service import podcast_service

from .podcast_common import BROWSER_USER_AGENT

router = APIRouter()
logger = logging.getLogger(__name__)

PODCAST_MEDIA_TIMEOUT = httpx.Timeout(
    connect=10.0,
    read=45.0,
    write=10.0,
    pool=5.0,
)
PODCAST_STREAM_SEGMENT_TIMEOUT = httpx.Timeout(
    connect=4.0,
    read=45.0,
    write=10.0,
    pool=5.0,
)
PODCAST_RETRY_DELAYS = (0.25, 0.75)
PODCAST_RETRYABLE_STATUS_CODES = {429, 502, 503, 504}
PODCAST_EXPOSED_HEADERS = "Content-Length, Content-Range, Accept-Ranges"
PODCAST_INTERNAL_SEGMENT_SIZE = 128 * 1024
PODCAST_FINAL_URL_CACHE_TTL_SECONDS = 600
_CONTENT_RANGE_RE = re.compile(r"^bytes\s+(\d+)-(\d+)/(\d+|\*)$", re.IGNORECASE)
_CONTENT_RANGE_TOTAL_RE = re.compile(r"^bytes\s+\d+-\d+/(\d+|\*)$", re.IGNORECASE)
_OPEN_ENDED_RANGE_RE = re.compile(r"^bytes=(\d+)-\s*$", re.IGNORECASE)
_SPOTIFY_MEGAPHONE_MEDIA_RE = re.compile(
    r"/(traffic\.megaphone\.fm)/"
    r"([^/?#]+\.mp3)(?:$|[/?#])",
    re.IGNORECASE,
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
_FINAL_URL_CACHE: dict[str, tuple[str, float]] = {}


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
    value = headers.get(name.lower())
    if value is not None:
        return value
    for key, header_value in headers.items():
        if key.lower() == name.lower():
            return header_value
    return None


def _content_type_for_audio_url(audio_url: str) -> str:
    parsed = urlsplit(audio_url)
    suffix_source = parsed.path.lower() or audio_url.split("?", 1)[0].lower()
    if suffix_source.endswith(".m4a"):
        return "audio/mp4"
    if suffix_source.endswith(".ogg"):
        return "audio/ogg"
    return "audio/mpeg"


def _parse_content_range(content_range: str | None) -> tuple[int, int, int] | None:
    if not content_range:
        return None
    match = _CONTENT_RANGE_RE.match(content_range.strip())
    if not match or match.group(3) == "*":
        return None
    return int(match.group(1)), int(match.group(2)), int(match.group(3))


def _parse_open_ended_range_start(range_header: str | None) -> int | None:
    if not range_header:
        return None
    match = _OPEN_ENDED_RANGE_RE.match(range_header.strip())
    if not match:
        return None
    return int(match.group(1))


async def _get_episode_file_size(db: AsyncSession, episode_id: int) -> int | None:
    result = await db.execute(
        select(PodcastEpisode.file_size).where(PodcastEpisode.id == episode_id)
    )
    file_size = result.scalar_one_or_none()
    if not file_size or file_size <= 0:
        return None
    return int(file_size)


def _is_cacheable_final_url(url: str) -> bool:
    try:
        host = (urlsplit(url).hostname or "").lower()
    except ValueError:
        return False
    return host.endswith(".megaphone.fm")


def _get_cached_final_url(audio_url: str) -> str | None:
    cached = _FINAL_URL_CACHE.get(audio_url)
    if cached is None:
        return None
    final_url, expires_at = cached
    if expires_at <= time.monotonic():
        _FINAL_URL_CACHE.pop(audio_url, None)
        return None
    return final_url


def _cache_final_url_from_response(
    audio_url: str, response: httpx.Response
) -> str | None:
    if response.status_code >= 400:
        return None
    final_url_obj = getattr(response, "url", None)
    if final_url_obj is None:
        return None
    final_url = str(final_url_obj)
    if not _is_cacheable_final_url(final_url):
        return None
    _FINAL_URL_CACHE[audio_url] = (
        final_url,
        time.monotonic() + PODCAST_FINAL_URL_CACHE_TTL_SECONDS,
    )
    return final_url


def _upstream_host(audio_url: str) -> str:
    try:
        return urlsplit(audio_url).hostname or "unknown"
    except ValueError:
        return "unknown"


def _normalize_podcast_audio_url(audio_url: str) -> str:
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

    if host != "prfx.byspotify.com":
        return audio_url

    match = _SPOTIFY_MEGAPHONE_MEDIA_RE.search(unquote(parsed.path))
    if not match:
        return audio_url

    host, filename = match.groups()
    return f"https://{host.lower()}/{filename}"


def _metadata_content_length(response: httpx.Response) -> str | None:
    content_range = _get_header(response.headers, "Content-Range")
    if response.status_code == 206:
        if not content_range:
            return None
        match = _CONTENT_RANGE_TOTAL_RE.match(content_range.strip())
        if not match or match.group(1) == "*":
            return None
        return match.group(1)
    return _get_header(response.headers, "Content-Length")


def _upstream_error_status(exc: BaseException) -> int:
    if isinstance(exc, httpx.TimeoutException):
        return 504
    return 502


def _upstream_error_detail(status_code: int) -> str:
    if status_code == 504:
        return "Upstream podcast audio timed out"
    return "Upstream podcast audio temporarily unavailable"


def _should_bypass_proxy_for_audio_url(audio_url: str) -> bool:
    try:
        host = (urlsplit(audio_url).hostname or "").lower()
    except ValueError:
        return False
    return host in {
        "traffic.megaphone.fm",
        "dcs.megaphone.fm",
        "dcs-cached.megaphone.fm",
    }


def _build_upstream_client(timeout: httpx.Timeout, audio_url: str) -> httpx.AsyncClient:
    proxies = None
    if not _should_bypass_proxy_for_audio_url(audio_url):
        proxies = settings.PROXY_URL if settings.PROXY_URL else None
    return httpx.AsyncClient(
        timeout=timeout,
        follow_redirects=True,
        proxy=proxies,
        verify=settings.OUTBOUND_SSL_VERIFY,
    )


def _log_upstream_retry(
    *,
    episode_id: int,
    audio_url: str,
    purpose: str,
    range_header: str | None,
    attempt: int,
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
        "Podcast upstream retry before headers: episode_id=%s host=%s purpose=%s "
        "range=%s attempt=%s/%s elapsed_ms=%s%s%s",
        episode_id,
        _upstream_host(audio_url),
        purpose,
        range_value,
        attempt,
        len(PODCAST_RETRY_DELAYS) + 1,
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
    purpose: str,
    timeout: httpx.Timeout = PODCAST_MEDIA_TIMEOUT,
) -> tuple[httpx.AsyncClient, httpx.Response]:
    attempts = len(PODCAST_RETRY_DELAYS) + 1
    range_header = headers.get("Range")

    for attempt_index in range(attempts):
        attempt = attempt_index + 1
        client = _build_upstream_client(timeout, audio_url)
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
                purpose=purpose,
                range_header=range_header,
                attempt=attempt,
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
                purpose=purpose,
                range_header=range_header,
                attempt=attempt,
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


async def _iter_segmented_upstream_response(
    *,
    episode_id: int,
    upstream_audio_url: str,
    headers_to_upstream: dict[str, str],
    start_byte: int,
    known_total_size: int | None,
    require_partial_response: bool,
) -> AsyncIterator[bytes]:
    next_start = start_byte
    total_size = known_total_size
    request_url = _get_cached_final_url(upstream_audio_url) or upstream_audio_url
    try:
        while True:
            if total_size is not None and next_start >= total_size:
                return

            end = next_start + PODCAST_INTERNAL_SEGMENT_SIZE - 1
            if total_size is not None:
                end = min(end, total_size - 1)
            segment_headers = {
                **headers_to_upstream,
                "Range": f"bytes={next_start}-{end}",
            }
            client = None
            upstream_response = None
            try:
                client, upstream_response = await _send_upstream_request_with_retry(
                    method="GET",
                    audio_url=request_url,
                    headers=segment_headers,
                    episode_id=episode_id,
                    purpose="stream",
                    timeout=PODCAST_STREAM_SEGMENT_TIMEOUT,
                )
                if upstream_response.status_code >= 400:
                    logger.warning(
                        "Podcast upstream failed after response headers: "
                        "episode_id=%s host=%s status=%s",
                        episode_id,
                        _upstream_host(request_url),
                        upstream_response.status_code,
                    )
                    return

                cached_final_url = _cache_final_url_from_response(
                    upstream_audio_url, upstream_response
                )
                if cached_final_url:
                    request_url = cached_final_url

                if upstream_response.status_code != 206:
                    if require_partial_response:
                        logger.warning(
                            "Podcast upstream ignored partial range: "
                            "episode_id=%s host=%s status=%s",
                            episode_id,
                            _upstream_host(request_url),
                            upstream_response.status_code,
                        )
                        return
                    async for chunk in upstream_response.aiter_bytes(chunk_size=65536):
                        yield chunk
                    return

                parsed_range = _parse_content_range(
                    _get_header(upstream_response.headers, "Content-Range")
                )
                if parsed_range is None:
                    if require_partial_response:
                        logger.warning(
                            "Podcast upstream partial response missing range: "
                            "episode_id=%s host=%s",
                            episode_id,
                            _upstream_host(request_url),
                        )
                        return
                    async for chunk in upstream_response.aiter_bytes(chunk_size=65536):
                        yield chunk
                    return

                range_start, range_end, upstream_total_size = parsed_range
                if range_start != next_start:
                    logger.warning(
                        "Podcast upstream returned unexpected range: "
                        "episode_id=%s host=%s expected_start=%s actual_start=%s",
                        episode_id,
                        _upstream_host(request_url),
                        next_start,
                        range_start,
                    )
                    return

                if total_size is None:
                    total_size = upstream_total_size

                async for chunk in upstream_response.aiter_bytes(chunk_size=65536):
                    yield chunk
                next_start = range_end + 1
            finally:
                if upstream_response is not None:
                    await upstream_response.aclose()
                if client is not None:
                    await client.aclose()
    except asyncio.CancelledError:
        logger.info(
            "Podcast downstream disconnected: episode_id=%s host=%s",
            episode_id,
            _upstream_host(upstream_audio_url),
        )
        raise
    except HTTPException as exc:
        logger.warning(
            "Podcast upstream unavailable after response headers: "
            "episode_id=%s host=%s status=%s error=%s",
            episode_id,
            _upstream_host(upstream_audio_url),
            exc.status_code,
            exc.detail,
        )
        return
    except Exception as exc:
        logger.warning(
            "Podcast upstream error after response headers: "
            "episode_id=%s host=%s error=%s",
            episode_id,
            _upstream_host(upstream_audio_url),
            type(exc).__name__,
            exc_info=True,
        )
        return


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
        purpose="metadata",
    )
    try:
        if head_response.status_code >= 400:
            raise HTTPException(
                status_code=502,
                detail="Upstream podcast audio temporarily unavailable",
            )

        content_length = _metadata_content_length(head_response)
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

    range_header = request.headers.get("range")
    headers_to_upstream = {"User-Agent": BROWSER_USER_AGENT}
    if range_header:
        headers_to_upstream["Range"] = range_header
        range_start = _parse_open_ended_range_start(range_header)
        file_size = (
            await _get_episode_file_size(db, episode_id)
            if range_start is not None
            else None
        )
        if range_start is not None and file_size is not None and range_start < file_size:
            response_headers = {
                "Content-Disposition": f'attachment; filename="episode_{episode_id}.mp3"',
                "Accept-Ranges": "bytes",
                "Access-Control-Expose-Headers": PODCAST_EXPOSED_HEADERS,
                "Content-Type": _content_type_for_audio_url(upstream_audio_url),
                "Content-Range": f"bytes {range_start}-{file_size - 1}/{file_size}",
                "Content-Length": str(file_size - range_start),
                "X-Accel-Buffering": "no",
            }
            return StreamingResponse(
                _iter_segmented_upstream_response(
                    episode_id=episode_id,
                    upstream_audio_url=upstream_audio_url,
                    headers_to_upstream=headers_to_upstream,
                    start_byte=range_start,
                    known_total_size=file_size,
                    require_partial_response=True,
                ),
                status_code=206,
                headers=response_headers,
                media_type=response_headers["Content-Type"],
            )
    else:
        response_headers = {
            "Content-Disposition": f'attachment; filename="episode_{episode_id}.mp3"',
            "Accept-Ranges": "bytes",
            "Access-Control-Expose-Headers": PODCAST_EXPOSED_HEADERS,
            "Content-Type": _content_type_for_audio_url(upstream_audio_url),
            "X-Accel-Buffering": "no",
        }

        return StreamingResponse(
            _iter_segmented_upstream_response(
                episode_id=episode_id,
                upstream_audio_url=upstream_audio_url,
                headers_to_upstream=headers_to_upstream,
                start_byte=0,
                known_total_size=None,
                require_partial_response=False,
            ),
            status_code=200,
            headers=response_headers,
            media_type=response_headers["Content-Type"],
        )

    client, upstream_response = await _send_upstream_request_with_retry(
        method="GET",
        audio_url=upstream_audio_url,
        headers=headers_to_upstream,
        episode_id=episode_id,
        purpose="stream",
    )

    async def iter_response():
        try:
            async for chunk in upstream_response.aiter_bytes(chunk_size=65536):
                yield chunk
        except asyncio.CancelledError:
            logger.info(
                "Podcast downstream disconnected: episode_id=%s host=%s",
                episode_id,
                _upstream_host(upstream_audio_url),
            )
            raise
        finally:
            await upstream_response.aclose()
            await client.aclose()

    response_headers = {
        "Content-Disposition": f'attachment; filename="episode_{episode_id}.mp3"',
        "Accept-Ranges": _get_header(upstream_response.headers, "Accept-Ranges")
        or "bytes",
        "Access-Control-Expose-Headers": PODCAST_EXPOSED_HEADERS,
    }

    for key in ["Content-Length", "Content-Range", "Content-Type"]:
        value = _get_header(upstream_response.headers, key)
        if value:
            response_headers[key] = value

    if "Content-Type" not in response_headers:
        response_headers["Content-Type"] = _content_type_for_audio_url(
            upstream_audio_url
        )

    return StreamingResponse(
        iter_response(),
        status_code=upstream_response.status_code,
        headers=response_headers,
        media_type=response_headers["Content-Type"],
    )
