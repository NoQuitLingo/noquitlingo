"""Contracts for the authenticated Nginx podcast slice cache."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import re
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.content.podcast.podcast_service import podcast_service
from app.services.content.podcast.podcast_audio_policy import (
    assert_secure_podcast_audio_url,
)
from app.services.content.podcast.podcast_upstream import (
    BROWSER_USER_AGENT,
    content_type_for_audio_url,
    get_header,
    is_identity_content_encoding,
    normalize_podcast_audio_url,
    send_upstream_request_with_retry,
    upstream_host,
)


PODCAST_SLICE_BYTES = 1024 * 1024
PODCAST_SLICE_CACHE_CONTROL = "public, max-age=604800, immutable"
PODCAST_DEVICE_CACHE_TAG_HEADER = "X-NoQuitLingo-Podcast-Device-Cache-Tag"
_STREAM_CHUNK_BYTES = 65536

logger = logging.getLogger(__name__)

_FIXED_BYTE_RANGE_RE = re.compile(r"^bytes=(\d+)-(\d+)$", re.IGNORECASE)
_CONTENT_RANGE_RE = re.compile(
    r"^bytes\s+(\d+)-(\d+)/(\d+|\*)$",
    re.IGNORECASE,
)
_VOLATILE_MEDIA_QUERY_KEYS = frozenset(
    {
        "access_token",
        "expires",
        "key-pair-id",
        "policy",
        "signature",
        "token",
        "x-amz-credential",
        "x-amz-date",
        "x-amz-expires",
        "x-amz-security-token",
        "x-amz-signature",
    }
)


class PodcastSliceRangeError(ValueError):
    def __init__(self, message: str, *, status_code: int) -> None:
        super().__init__(message)
        self.status_code = status_code


class PodcastSliceUpstreamError(ValueError):
    pass


@dataclass(frozen=True)
class PodcastByteRange:
    start: int
    end: int

    @property
    def length(self) -> int:
        return self.end - self.start + 1

    @property
    def header_value(self) -> str:
        return f"bytes={self.start}-{self.end}"


@dataclass(frozen=True)
class ValidatedPodcastSlice:
    start: int
    end: int
    total: int

    @property
    def length(self) -> int:
        return self.end - self.start + 1

    @property
    def content_range(self) -> str:
        return f"bytes {self.start}-{self.end}/{self.total}"


@dataclass(frozen=True)
class PodcastMediaIdentity:
    """Database-owned enclosure identity shared by auth and media planes."""

    episode_id: int
    upstream_audio_url: str
    enclosure_length: int | None
    revision: str


@dataclass
class PodcastSliceStream:
    """A validated upstream slice whose resources close with its iterator."""

    identity: PodcastMediaIdentity
    requested: PodcastByteRange
    validated: ValidatedPodcastSlice
    content_type: str
    client: httpx.AsyncClient = field(repr=False)
    upstream_response: httpx.Response = field(repr=False)
    _closed: bool = field(default=False, init=False, repr=False)

    async def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        await self.upstream_response.aclose()
        await self.client.aclose()

    async def iter_bytes(self) -> AsyncIterator[bytes]:
        remaining = self.validated.length
        downstream_cancelled = False
        try:
            async for chunk in self.upstream_response.aiter_raw(
                chunk_size=_STREAM_CHUNK_BYTES
            ):
                if not chunk:
                    continue
                if len(chunk) > remaining:
                    raise RuntimeError(
                        "Upstream podcast slice exceeded declared length"
                    )
                remaining -= len(chunk)
                yield chunk
            if remaining != 0:
                raise RuntimeError(
                    "Upstream podcast slice ended before declared length"
                )
        except asyncio.CancelledError:
            downstream_cancelled = True
            raise
        finally:
            logger.info(
                "Podcast slice stream closed: episode_id=%s upstream_host=%s "
                "requested_range=%s downstream_cancelled=%s remaining_bytes=%s",
                self.identity.episode_id,
                upstream_host(self.identity.upstream_audio_url),
                self.requested.header_value,
                str(downstream_cancelled).lower(),
                remaining,
            )
            await self.close()


def podcast_device_cache_tag(response: httpx.Response) -> str | None:
    """Opt an authorized app into private byte reuse, not HTTP response caching.

    Callers still send the public no-store header. Do not turn the internal
    gateway's URL/length revision into a byte validator: a publisher can replace
    a file in place without changing its URL or size.
    """
    if response.status_code != 206:
        return None
    etag = (get_header(response.headers, "ETag") or "").strip()
    logical_url = response.extensions.get("podcast_logical_media_url")
    if not logical_url or not re.fullmatch(r'"[\x21\x23-\x7e]+"', etag):
        return None
    directives = (get_header(response.headers, "Cache-Control") or "").lower()
    if any(
        part.split("=", 1)[0].strip() == "no-store" for part in directives.split(",")
    ):
        return None
    vary = (get_header(response.headers, "Vary") or "").lower()
    if any(part.strip() not in {"", "accept-encoding"} for part in vary.split(",")):
        return None
    return hashlib.sha256(f"{logical_url}\0{etag}".encode()).hexdigest()


def canonical_media_identity_url(audio_url: str) -> str:
    """Remove rotating credentials without merging distinct media resources."""

    parts = urlsplit(audio_url)
    stable_query = sorted(
        (key, value)
        for key, value in parse_qsl(parts.query, keep_blank_values=True)
        if key.lower() not in _VOLATILE_MEDIA_QUERY_KEYS
    )
    return urlunsplit(
        (
            parts.scheme.lower(),
            parts.netloc.lower(),
            parts.path,
            urlencode(stable_query),
            "",
        )
    )


def build_media_revision(
    episode_id: int,
    audio_url: str,
    *,
    enclosure_length: int | None = None,
) -> str:
    stable_length = enclosure_length if enclosure_length is not None else "unknown"
    identity = (
        f"{episode_id}\0{canonical_media_identity_url(audio_url)}\0{stable_length}"
    )
    return hashlib.sha256(identity.encode("utf-8")).hexdigest()[:16]


async def resolve_podcast_media_identity(
    db: AsyncSession,
    episode_id: int,
) -> PodcastMediaIdentity | None:
    """Resolve and normalize all inputs that own a slice-cache namespace."""

    source = await podcast_service.get_episode_media_source(db, episode_id)
    if source is None:
        return None
    assert_secure_podcast_audio_url(source.audio_url)
    upstream_audio_url = normalize_podcast_audio_url(source.audio_url)
    assert_secure_podcast_audio_url(upstream_audio_url)
    return PodcastMediaIdentity(
        episode_id=episode_id,
        upstream_audio_url=upstream_audio_url,
        enclosure_length=source.file_size,
        revision=build_media_revision(
            episode_id,
            upstream_audio_url,
            enclosure_length=source.file_size,
        ),
    )


def parse_podcast_slice_range(range_header: str | None) -> PodcastByteRange:
    match = _FIXED_BYTE_RANGE_RE.fullmatch((range_header or "").strip())
    if not match:
        raise PodcastSliceRangeError(
            "A bounded single byte range is required",
            status_code=400,
        )

    start = int(match.group(1))
    end = int(match.group(2))
    if end < start:
        raise PodcastSliceRangeError("Invalid byte range", status_code=400)

    parsed = PodcastByteRange(start=start, end=end)
    if parsed.length > PODCAST_SLICE_BYTES:
        raise PodcastSliceRangeError(
            "Podcast media range exceeds the slice limit",
            status_code=416,
        )
    return parsed


def validate_podcast_slice_response(
    *,
    requested: PodcastByteRange,
    status_code: int,
    content_range: str | None,
    content_length: str | None,
    content_encoding: str | None = None,
    require_content_length: bool = True,
) -> ValidatedPodcastSlice:
    if status_code != 206:
        raise PodcastSliceUpstreamError(
            f"Upstream ignored fixed Range with status {status_code}"
        )
    if not is_identity_content_encoding(content_encoding):
        raise PodcastSliceUpstreamError(
            "Upstream encoded a byte-range response despite identity encoding"
        )

    match = _CONTENT_RANGE_RE.fullmatch((content_range or "").strip())
    if not match or match.group(3) == "*":
        raise PodcastSliceUpstreamError("Upstream returned an invalid Content-Range")

    start = int(match.group(1))
    end = int(match.group(2))
    total = int(match.group(3))
    if total <= requested.start:
        raise PodcastSliceUpstreamError(
            "Upstream Content-Range total is smaller than the requested range"
        )
    expected_end = min(requested.end, total - 1)
    if start != requested.start or end != expected_end:
        raise PodcastSliceUpstreamError(
            "Upstream Content-Range does not match the requested slice"
        )

    validated = ValidatedPodcastSlice(start=start, end=end, total=total)
    if content_length is None:
        if not require_content_length:
            return validated
        raise PodcastSliceUpstreamError(
            "Upstream did not return Content-Length for the fixed slice"
        )
    try:
        declared_length = int(content_length)
    except ValueError as exc:
        raise PodcastSliceUpstreamError(
            "Upstream returned an invalid Content-Length"
        ) from exc
    if declared_length != validated.length:
        raise PodcastSliceUpstreamError(
            "Upstream Content-Length does not match Content-Range"
        )
    return validated


async def open_podcast_slice(
    *,
    identity: PodcastMediaIdentity,
    requested: PodcastByteRange,
) -> PodcastSliceStream:
    """Open and validate one fixed upstream Range before exposing its body."""

    client, upstream_response = await send_upstream_request_with_retry(
        method="GET",
        audio_url=identity.upstream_audio_url,
        headers={
            "Accept-Encoding": "identity",
            "User-Agent": BROWSER_USER_AGENT,
            "Range": requested.header_value,
        },
        episode_id=identity.episode_id,
        require_secure_audio=True,
    )
    try:
        validated = validate_podcast_slice_response(
            requested=requested,
            status_code=upstream_response.status_code,
            content_range=get_header(upstream_response.headers, "Content-Range"),
            content_length=get_header(upstream_response.headers, "Content-Length"),
            content_encoding=get_header(upstream_response.headers, "Content-Encoding"),
        )
    except PodcastSliceUpstreamError:
        await upstream_response.aclose()
        await client.aclose()
        logger.warning(
            "Podcast slice validation failed: episode_id=%s upstream_host=%s "
            "requested_range=%s error_class=PodcastSliceUpstreamError",
            identity.episode_id,
            upstream_host(identity.upstream_audio_url),
            requested.header_value,
        )
        raise

    content_type = get_header(upstream_response.headers, "Content-Type") or (
        content_type_for_audio_url(identity.upstream_audio_url)
    )
    return PodcastSliceStream(
        identity=identity,
        requested=requested,
        validated=validated,
        content_type=content_type,
        client=client,
        upstream_response=upstream_response,
    )
