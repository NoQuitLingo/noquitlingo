"""Shared helpers for fetching podcast audio from upstream CDNs.

Used by both the `/episode/{id}/download` route and the read-ahead disk
cache service. Lives at the service layer so cache and router can both
import from it without violating the "service must not import routers"
boundary in CLAUDE.md.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
from typing import Tuple
from urllib.parse import parse_qsl, unquote, urlencode, urlsplit, urlunsplit

import httpx
from fastapi import HTTPException

from app.config import settings

logger = logging.getLogger(__name__)

# Standard User-Agent to avoid blocking by CDNs (Cloudflare, etc.). Defined
# here so the cache service can import without crossing into router code;
# `podcast_common.py` re-exports for legacy callers.
BROWSER_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36"
)

PODCAST_MEDIA_TIMEOUT = httpx.Timeout(
    connect=5.0,
    read=30.0,
    write=10.0,
    pool=5.0,
)
PODCAST_RETRY_DELAYS: Tuple[float, ...] = (0.25, 0.75)
PODCAST_RETRYABLE_STATUS_CODES = {429, 502, 503, 504}
PODCAST_EXPOSED_HEADERS = "Content-Length, Content-Range, Accept-Ranges"

CONTENT_RANGE_TOTAL_RE = re.compile(r"^bytes\s+\d+-\d+/(\d+|\*)$", re.IGNORECASE)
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


def redact_url_for_log(url: str) -> str:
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


def get_header(headers, name: str) -> str | None:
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


def upstream_host(audio_url: str) -> str:
    try:
        return urlsplit(audio_url).hostname or "unknown"
    except ValueError:
        return "unknown"


def content_type_for_audio_url(audio_url: str) -> str:
    parsed = urlsplit(audio_url)
    suffix_source = parsed.path.lower() or audio_url.split("?", 1)[0].lower()
    if suffix_source.endswith(".m4a"):
        return "audio/mp4"
    if suffix_source.endswith(".ogg"):
        return "audio/ogg"
    return "audio/mpeg"


def normalize_podcast_audio_url(audio_url: str) -> str:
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


def should_bypass_proxy_for_audio_url(audio_url: str) -> bool:
    try:
        host = (urlsplit(audio_url).hostname or "").lower()
    except ValueError:
        return False
    return host in _PROXY_BYPASS_HOSTS


def build_upstream_client(audio_url: str) -> httpx.AsyncClient:
    proxy = (
        None
        if should_bypass_proxy_for_audio_url(audio_url)
        else (settings.PROXY_URL or None)
    )
    return httpx.AsyncClient(
        timeout=PODCAST_MEDIA_TIMEOUT,
        follow_redirects=True,
        proxy=proxy,
        verify=settings.OUTBOUND_SSL_VERIFY,
    )


def upstream_error_status(exc: BaseException) -> int:
    if isinstance(exc, httpx.TimeoutException):
        return 504
    return 502


def upstream_error_detail(status_code: int) -> str:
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
        upstream_host(audio_url),
        range_value,
        attempt,
        attempts,
        elapsed_ms,
        status_part,
        error_part,
    )


async def send_upstream_request_with_retry(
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
        client = build_upstream_client(audio_url)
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
                status_code = upstream_error_status(exc)
                raise HTTPException(
                    status_code=status_code,
                    detail=upstream_error_detail(status_code),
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
                    detail=upstream_error_detail(status_code),
                )
            await asyncio.sleep(PODCAST_RETRY_DELAYS[attempt_index])
            continue

        return client, response

    raise HTTPException(
        status_code=502,
        detail="Upstream podcast audio temporarily unavailable",
    )
