"""Shared helpers for fetching podcast audio from upstream CDNs.

Used by the direct-development download fallback and the bounded Nginx slice
data plane. It lives at the service layer so both paths share one timeout,
retry, normalization, and safe-logging contract.
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
from typing import Tuple
from urllib.parse import (
    parse_qsl,
    unquote,
    urlencode,
    urljoin,
    urlsplit,
    urlunsplit,
)

import httpx
from fastapi import HTTPException

from app.config import settings
from app.services.content.podcast.podcast_audio_policy import (
    assert_secure_podcast_audio_url,
)
from app.services.content.podcast.podcast_http_client import (
    create_podcast_http_client,
)
from app.services.content.podcast.podcast_outbound import (
    send_pinned_podcast_request,
)
from app.services.content.podcast.url_policy import UnsafePodcastUrlError

logger = logging.getLogger(__name__)

# Standard User-Agent to avoid blocking by CDNs (Cloudflare, etc.).
# `podcast_common.py` re-exports it for legacy callers.
BROWSER_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36"
)

PODCAST_MEDIA_TIMEOUT = httpx.Timeout(
    connect=10.0,
    read=20.0,
    write=10.0,
    pool=5.0,
)
PODCAST_FIRST_BYTE_DEADLINE_SECONDS = 30.0
PODCAST_RETRY_DELAYS: Tuple[float, ...] = (0.25,)
PODCAST_RETRYABLE_STATUS_CODES = {429, 502, 503, 504}
PODCAST_EXPOSED_HEADERS = "Content-Length, Content-Range, Accept-Ranges"
_AUDIO_REDIRECT_CODES = frozenset({301, 302, 303, 307, 308})
_LEGACY_AUDIO_MAX_REDIRECTS = 5
_SECURE_PODCAST_AUDIO_MAX_REDIRECTS = 10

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


class _UpstreamTraceTimings:
    """Collect TCP connect timing from httpcore without logging request URLs."""

    def __init__(self) -> None:
        self._connect_started_at: float | None = None
        self.connect_latency_ms: int | None = None

    async def __call__(self, event_name: str, _event_info: dict) -> None:
        if event_name.endswith(("connect_tcp.started", "connect_unix_socket.started")):
            self._connect_started_at = time.monotonic()
            return
        if event_name.endswith(
            ("connect_tcp.complete", "connect_unix_socket.complete")
        ):
            if self._connect_started_at is not None:
                self.connect_latency_ms = int(
                    (time.monotonic() - self._connect_started_at) * 1000
                )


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


def is_identity_content_encoding(value: str | None) -> bool:
    """Return whether byte offsets and body bytes share the same representation."""

    return not value or value.strip().lower() == "identity"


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


def _extract_embedded_url(path: str, marker: str) -> str | None:
    """Extract a real CDN URL embedded in a redirect-service path.

    Returns None if no actionable URL could be extracted.
    """
    decoded = unquote(path)
    marker_index = decoded.find(marker)
    if marker_index < 0:
        return None
    target = decoded[marker_index + len(marker) :]
    if not target:
        return None
    for scheme in ("https://", "http://"):
        nested_index = target.find(scheme)
        if nested_index >= 0:
            return target[nested_index:]
    return f"https://{target}"


def _extract_after_first_segment(path: str) -> str | None:
    """Extract the real URL after an ID/slug in the first path segment.

    Used by: pfx.vpixl.com, pdrl.fm, play.podtrac.com, media.blubrry.com,
    podtrac.com (non-redirect paths), clrtpod.com.
    """
    decoded = unquote(path)
    idx = decoded.find("/", 1)  # skip leading /
    if idx < 0:
        return None
    target = decoded[idx + 1 :]
    if not target:
        return None
    for scheme in ("https://", "http://"):
        nested_index = target.find(scheme)
        if nested_index >= 0:
            return target[nested_index:]
    return f"https://{target}"


_PODTRAC_REDIRECT_MARKERS = (
    "/redirect.mp3/",
    "/redirect.mp/",
    "/pts/redirect.mp3/",
    "/pts/redirect.mp/",
)


def normalize_podcast_audio_url(audio_url: str) -> str:
    """Extract the real CDN URL from tracking/redirect wrappers.

    Many podcast tracking services encode the real CDN URL in the path.
    Normalizing avoids HTTP round-trips through the tracking host and
    prevents timeouts when that host is unreachable.
    """
    try:
        parsed = urlsplit(audio_url)
    except ValueError:
        return audio_url

    host = (parsed.hostname or "").lower()

    # --- Directly embedded in path ---
    if host == "anchor.fm":
        extracted = _extract_embedded_url(parsed.path, "/https://")
        if extracted is None:
            extracted = _extract_embedded_url(parsed.path, "/http://")
        if extracted is not None:
            return normalize_podcast_audio_url(extracted)

    if host in ("dts.podtrac.com", "www.podtrac.com", "podtrac.com"):
        for marker in _PODTRAC_REDIRECT_MARKERS:
            extracted = _extract_embedded_url(parsed.path, marker)
            if extracted is not None:
                return normalize_podcast_audio_url(extracted)

    if host == "play.podtrac.com":
        extracted = _extract_after_first_segment(parsed.path)
        if extracted is not None:
            return normalize_podcast_audio_url(extracted)

    if host == "pdst.fm":
        extracted = _extract_embedded_url(parsed.path, "/e/")
        if extracted is not None:
            return normalize_podcast_audio_url(extracted)

    if host == "chtbl.com":
        match = re.search(r"^/track/\w+/", parsed.path)
        if match:
            extracted = _extract_embedded_url(parsed.path, match.group(0))
            if extracted is not None:
                return normalize_podcast_audio_url(extracted)

    if host == "prfx.byspotify.com":
        match = _SPOTIFY_MEGAPHONE_MEDIA_RE.search(unquote(parsed.path))
        if match:
            extracted_host, filename = match.groups()
            return normalize_podcast_audio_url(
                f"https://{extracted_host.lower()}/{filename}"
            )
        extracted = _extract_embedded_url(parsed.path, "/e/")
        if extracted is not None:
            return normalize_podcast_audio_url(extracted)

    # --- First-segment-is-ID pattern ---
    if host in ("pfx.vpixl.com", "pdrl.fm", "media.blubrry.com", "p.podderapp.com"):
        extracted = _extract_after_first_segment(parsed.path)
        if extracted is not None:
            return normalize_podcast_audio_url(extracted)

    # --- Specific markers ---
    if host == "mgln.ai":
        match = re.search(r"^/e/\d+/", parsed.path)
        if match:
            extracted = _extract_embedded_url(parsed.path, match.group(0))
            if extracted is not None:
                return normalize_podcast_audio_url(extracted)

    if host == "pscrb.fm":
        extracted = _extract_embedded_url(parsed.path, "/rss/p/")
        if extracted is not None:
            return normalize_podcast_audio_url(extracted)

    if host == "claritaspod.com":
        extracted = _extract_embedded_url(parsed.path, "/measure/")
        if extracted is not None:
            return normalize_podcast_audio_url(extracted)

    if host == "tracking.swap.fm":
        match = re.search(r"^/track/[^/]+/", parsed.path)
        if match:
            extracted = _extract_embedded_url(parsed.path, match.group(0))
            if extracted is not None:
                return normalize_podcast_audio_url(extracted)

    if host == "clrtpod.com":
        extracted = _extract_embedded_url(parsed.path, "/m/")
        if extracted is not None:
            return normalize_podcast_audio_url(extracted)

    return audio_url


def should_bypass_proxy_for_audio_url(audio_url: str) -> bool:
    try:
        host = (urlsplit(audio_url).hostname or "").lower()
    except ValueError:
        return False
    return host in _PROXY_BYPASS_HOSTS


def proxy_for_audio_url(audio_url: str) -> str | None:
    if should_bypass_proxy_for_audio_url(audio_url):
        return None
    return settings.PROXY_URL or None


def build_upstream_client(audio_url: str) -> httpx.AsyncClient:
    return create_podcast_http_client(
        timeout=PODCAST_MEDIA_TIMEOUT,
        proxy_url=proxy_for_audio_url(audio_url),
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
    logger.warning(
        "Podcast upstream retry: episode_id=%s upstream_host=%s "
        "requested_range=%s upstream_attempt=%s/%s connect_latency_ms=-1 "
        "first_byte_latency_ms=%s error_class=%s%s",
        episode_id,
        upstream_host(audio_url),
        range_value,
        attempt,
        attempts,
        elapsed_ms,
        error_type or "UpstreamStatus",
        status_part,
    )


async def send_upstream_request_with_retry(
    *,
    method: str,
    audio_url: str,
    headers: dict[str, str],
    episode_id: int,
    require_secure_audio: bool = False,
) -> tuple[httpx.AsyncClient, httpx.Response]:
    if require_secure_audio:
        assert_secure_podcast_audio_url(audio_url)
    # The HTTPS-only Podcast relay opts in; legacy callers include audiobooks.
    max_redirects = (
        _SECURE_PODCAST_AUDIO_MAX_REDIRECTS
        if require_secure_audio
        else _LEGACY_AUDIO_MAX_REDIRECTS
    )
    attempts = len(PODCAST_RETRY_DELAYS) + 1
    range_header = headers.get("Range")
    first_byte_deadline = time.monotonic() + PODCAST_FIRST_BYTE_DEADLINE_SECONDS

    for attempt_index in range(attempts):
        attempt = attempt_index + 1
        remaining_first_byte_seconds = first_byte_deadline - time.monotonic()
        if remaining_first_byte_seconds <= 0:
            raise HTTPException(
                status_code=504,
                detail=upstream_error_detail(504),
            )

        client = build_upstream_client(audio_url)
        client_proxy_url = proxy_for_audio_url(audio_url)
        current_url = audio_url
        trace_timings = _UpstreamTraceTimings()
        started_at = time.monotonic()
        try:
            for redirect_count in range(max_redirects + 1):
                if require_secure_audio:
                    assert_secure_podcast_audio_url(current_url)
                remaining_first_byte_seconds = first_byte_deadline - time.monotonic()
                if remaining_first_byte_seconds <= 0:
                    raise TimeoutError
                proxy_url = proxy_for_audio_url(current_url)
                if proxy_url != client_proxy_url:
                    await client.aclose()
                    client = build_upstream_client(current_url)
                    client_proxy_url = proxy_url
                pinned = await asyncio.wait_for(
                    send_pinned_podcast_request(
                        client,
                        method,
                        current_url,
                        headers=headers,
                        proxy_url=proxy_url,
                        trusted_dns_cidrs=settings.PODCAST_TRUSTED_DNS_CIDRS,
                        request_extensions={"trace": trace_timings},
                    ),
                    timeout=remaining_first_byte_seconds,
                )
                response = pinned.response
                if response.status_code not in _AUDIO_REDIRECT_CODES:
                    # A validator belongs to the logical resource, not the IP used
                    # by the pinned transport. Never expose this URL in a header.
                    response.extensions["podcast_logical_media_url"] = (
                        pinned.logical_url
                    )
                    break

                location = get_header(response.headers, "Location")
                await response.aclose()
                if not location:
                    raise HTTPException(
                        status_code=502,
                        detail="Upstream podcast audio redirect omitted Location",
                    )
                if redirect_count >= max_redirects:
                    raise HTTPException(
                        status_code=502,
                        detail="Upstream podcast audio redirected too often",
                    )
                current_url = urljoin(pinned.logical_url, location)
            else:
                raise HTTPException(
                    status_code=502,
                    detail="Upstream podcast audio redirected too often",
                )
        except TimeoutError as exc:
            elapsed_ms = int((time.monotonic() - started_at) * 1000)
            await client.aclose()
            _log_upstream_retry(
                episode_id=episode_id,
                audio_url=audio_url,
                range_header=range_header,
                attempt=attempt,
                attempts=attempts,
                elapsed_ms=elapsed_ms,
                error_type="FirstByteDeadlineExceeded",
            )
            raise HTTPException(
                status_code=504,
                detail=upstream_error_detail(504),
            ) from exc
        except UnsafePodcastUrlError as exc:
            await client.aclose()
            raise HTTPException(
                status_code=502,
                detail="Upstream podcast audio URL is not allowed",
            ) from exc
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
            remaining_first_byte_seconds = first_byte_deadline - time.monotonic()
            if remaining_first_byte_seconds <= 0:
                raise HTTPException(
                    status_code=504,
                    detail=upstream_error_detail(504),
                ) from exc
            await asyncio.sleep(
                min(
                    PODCAST_RETRY_DELAYS[attempt_index],
                    remaining_first_byte_seconds,
                )
            )
            continue
        except HTTPException:
            await client.aclose()
            raise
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
            remaining_first_byte_seconds = first_byte_deadline - time.monotonic()
            if remaining_first_byte_seconds <= 0:
                raise HTTPException(
                    status_code=504,
                    detail=upstream_error_detail(504),
                )
            await asyncio.sleep(
                min(
                    PODCAST_RETRY_DELAYS[attempt_index],
                    remaining_first_byte_seconds,
                )
            )
            continue

        first_byte_latency_ms = int((time.monotonic() - started_at) * 1000)
        logger.info(
            "Podcast upstream response: episode_id=%s upstream_host=%s "
            "requested_range=%s upstream_attempt=%s/%s connect_latency_ms=%s "
            "first_byte_latency_ms=%s status_code=%s error_class=none",
            episode_id,
            upstream_host(audio_url),
            range_header or "none",
            attempt,
            attempts,
            trace_timings.connect_latency_ms
            if trace_timings.connect_latency_ms is not None
            else -1,
            first_byte_latency_ms,
            response.status_code,
        )
        return client, response

    raise HTTPException(
        status_code=502,
        detail="Upstream podcast audio temporarily unavailable",
    )
