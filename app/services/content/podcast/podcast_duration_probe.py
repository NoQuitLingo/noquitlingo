"""Validate public publisher enclosures and estimate duration when needed."""

import asyncio
from contextlib import asynccontextmanager
import io
import math
import socket
from urllib.parse import urljoin, urlsplit

import httpx
from mutagen import MutagenError
from mutagen.mp3 import MPEGFrame, MPEGInfo
from mutagen.mp3._util import VBRIHeader, VBRIHeaderError, XingHeader, XingHeaderError

from app.services.content.podcast.podcast_http_client import create_podcast_http_client
from app.services.content.podcast.podcast_outbound import send_pinned_podcast_request
from app.services.content.podcast.podcast_slice_proxy import (
    PodcastByteRange,
    PodcastSliceUpstreamError,
    validate_podcast_slice_response,
)
from app.services.content.podcast.url_policy import (
    UnsafePodcastUrlError,
    resolve_podcast_url,
    validate_podcast_url,
)

_BLOCK_BYTES = 32 * 1024
_MAX_REDIRECTS = 3
_PROBE_TIMEOUT = 15


class PodcastDurationUnavailable(ValueError):
    def __init__(self, reason: str, *, transient: bool = False):
        super().__init__(reason)
        self.reason = reason
        self.transient = transient


def _require_https(url: str) -> str:
    validated = validate_podcast_url(url).value
    if urlsplit(validated).scheme != "https":
        raise UnsafePodcastUrlError("Publisher enclosure must use HTTPS")
    return validated


@asynccontextmanager
async def _bounded_publisher_probe():
    try:
        async with asyncio.timeout(_PROBE_TIMEOUT):
            yield
    except UnsafePodcastUrlError as exc:
        cause = exc.__cause__
        if isinstance(cause, socket.gaierror) and cause.errno == socket.EAI_AGAIN:
            raise PodcastDurationUnavailable(
                "dns_unavailable", transient=True
            ) from None
        raise PodcastDurationUnavailable("source_not_public_https") from None
    except (TimeoutError, httpx.TransportError):
        raise PodcastDurationUnavailable(
            "publisher_unreachable", transient=True
        ) from None
    except PodcastDurationUnavailable:
        raise
    except (MutagenError, PodcastSliceUpstreamError, ValueError):
        raise PodcastDurationUnavailable("unsupported_range_or_audio") from None


async def validate_public_publisher_enclosure(url: str) -> str:
    """Check public HTTPS without fetching publisher audio."""
    async with _bounded_publisher_probe():
        return (await resolve_podcast_url(_require_https(url))).validated.value


async def publisher_audio_milliseconds(
    url: str, rss_duration_seconds: int | None
) -> int:
    """Use the publisher hint before opening any media response."""
    async with _bounded_publisher_probe():
        url = _require_https(url)
        if type(rss_duration_seconds) is int and rss_duration_seconds > 0:
            await resolve_podcast_url(url)
            return rss_duration_seconds * 1000
        return await _probe_mp3(url)


def _id3_end(block: bytes) -> int:
    if len(block) < 10 or not block.startswith(b"ID3"):
        return 0
    length = 0
    for part in block[6:10]:
        if part & 128:
            raise PodcastDurationUnavailable("invalid_id3_size")
        length = (length << 7) | part
    footer = 10 if block[3] == 4 and block[5] & 0x10 else 0
    return 10 + length + footer


def _read_mp3_frames(block: bytes) -> tuple[MPEGInfo, int | None]:
    reader = io.BytesIO(block)
    info = MPEGInfo(reader)
    if info.sketchy or info.layer != 3 or info.bitrate <= 0:
        raise PodcastDurationUnavailable("no_mp3_sync")
    # Use Mutagen's Xing/Info and VBRI parsers, not the fallback length it
    # computes from the size of this in-memory sample.
    for header, error in ((XingHeader, XingHeaderError), (VBRIHeader, VBRIHeaderError)):
        reader.seek(info.frame_offset + header.get_offset(info))
        try:
            tag = header(reader)
        except error:
            continue
        if tag.frames > 0 and math.isfinite(info.length) and info.length > 0:
            return info, tag.bytes

    signature = (info.bitrate, info.sample_rate, info.layer)
    reader.seek(info.frame_offset)
    for _ in range(4):
        frame = MPEGFrame(reader)
        if (frame.bitrate, frame.sample_rate, frame.layer) != signature:
            raise PodcastDurationUnavailable("variable_bitrate_without_frame_count")
    return info, None


async def _probe_mp3(url: str) -> int:
    # At most four ranges (start, optional post-ID3, middle, tail), at most
    # three redirects in all. No inherited credentials, proxy trust or retries.
    total = transferred = redirects = 0
    etag: str | None = None
    async with create_podcast_http_client(timeout=5, proxy_url=None) as client:

        async def read_range(start: int, length: int = _BLOCK_BYTES) -> bytes:
            nonlocal url, total, transferred, redirects, etag
            request = PodcastByteRange(start, start + length - 1)
            headers = {"Range": request.header_value, "Accept-Encoding": "identity"}
            if etag:
                headers["If-Match"] = etag
            while True:
                _require_https(url)
                pinned = await send_pinned_podcast_request(
                    client, "GET", url, headers=headers, max_targets=1
                )
                response = pinned.response
                try:
                    if response.status_code in {301, 302, 303, 307, 308}:
                        location = response.headers.get("Location")
                        if not location or total or redirects >= _MAX_REDIRECTS:
                            raise PodcastDurationUnavailable("range_redirect_invalid")
                        redirects += 1
                        url = urljoin(pinned.logical_url, location)
                        continue
                    if response.status_code in {408, 502, 503, 504}:
                        raise PodcastDurationUnavailable(
                            "publisher_unreachable", transient=True
                        )
                    part = validate_podcast_slice_response(
                        requested=request,
                        status_code=response.status_code,
                        content_range=response.headers.get("Content-Range"),
                        content_length=response.headers.get("Content-Length"),
                        content_encoding=response.headers.get("Content-Encoding"),
                        require_content_length=False,
                    )
                    current_etag = response.headers.get("ETag")
                    if (total and part.total != total) or (
                        etag and etag != current_etag
                    ):
                        raise PodcastDurationUnavailable("audio_changed_during_probe")
                    if transferred + part.length >= part.total:
                        raise PodcastDurationUnavailable("range_would_read_whole_file")
                    total = part.total
                    if (
                        current_etag
                        and current_etag.startswith('"')
                        and len(current_etag) <= 256
                    ):
                        etag = current_etag
                    data = bytearray()
                    async for chunk in response.aiter_raw():
                        if len(data) + len(chunk) > part.length:
                            raise PodcastDurationUnavailable("range_body_too_long")
                        data.extend(chunk)
                    if len(data) != part.length:
                        raise PodcastDurationUnavailable("range_body_truncated")
                    transferred += len(data)
                    return bytes(data)
                finally:
                    await response.aclose()

        leading = await read_range(0)
        start = _id3_end(leading)
        if start >= total:
            raise PodcastDurationUnavailable("invalid_id3_size")
        block = (
            await read_range(start)
            if start and start + 4096 > len(leading)
            else leading[start:]
        )
        info, tag_bytes = _read_mp3_frames(block)
        first_frame = start + info.frame_offset
        audio_bytes = total - first_frame
        if tag_bytes is not None:
            if tag_bytes > 0 and abs(audio_bytes - tag_bytes) > max(
                1024, tag_bytes // 50
            ):
                raise PodcastDurationUnavailable("mp3_tag_size_mismatch")
            return math.ceil(info.length * 1000)

        # Consistency sampling is not proof the unsampled audio is CBR.
        length = min(_BLOCK_BYTES, audio_bytes // 5)
        if length < 4096:
            raise PodcastDurationUnavailable("too_little_audio_to_sample")
        middle = await read_range(first_frame + audio_bytes // 2, length)
        tail = await read_range(total - length, length)
        for sample in (middle, tail):
            sample_info, tagged = _read_mp3_frames(sample)
            if tagged is not None or (sample_info.bitrate, sample_info.sample_rate) != (
                info.bitrate,
                info.sample_rate,
            ):
                raise PodcastDurationUnavailable("variable_bitrate_without_frame_count")
        if tail[-128:-125] == b"TAG":
            audio_bytes -= 128
        return (audio_bytes * 8000 + info.bitrate - 1) // info.bitrate
