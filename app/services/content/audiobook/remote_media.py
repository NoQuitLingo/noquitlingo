"""Shared remote-audio probing and Range passthrough primitives."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from dataclasses import dataclass
import hashlib
import logging
import os
from pathlib import Path
import tempfile

from fastapi import HTTPException
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response, StreamingResponse

from app.services.content.podcast.podcast_slice_proxy import (
    canonical_media_identity_url,
)
from app.services.content.podcast.podcast_upstream import (
    BROWSER_USER_AGENT,
    CONTENT_RANGE_TOTAL_RE,
    PODCAST_EXPOSED_HEADERS,
    content_type_for_audio_url,
    get_header,
    is_identity_content_encoding,
    normalize_podcast_audio_url,
    send_upstream_request_with_retry,
    upstream_host,
)

logger = logging.getLogger(__name__)
_STREAM_CHUNK_BYTES = 65536


class RemoteMediaChangedError(RuntimeError):
    pass


class RemoteMediaTooLargeError(RuntimeError):
    pass


@dataclass(frozen=True, slots=True)
class DownloadedRemoteAudio:
    path: Path
    sha256: str
    byte_size: int
    content_type: str


@dataclass(frozen=True, slots=True)
class RemoteAudioProbe:
    upstream_url: str
    media_revision: str
    content_length: int | None
    content_type: str
    etag: str | None
    last_modified: str | None


def _logging_id(resource_id: str) -> int:
    return int.from_bytes(
        hashlib.sha256(resource_id.encode("utf-8")).digest()[:4], "big"
    )


def _content_length(status_code: int, headers: object) -> int | None:
    if not hasattr(headers, "get"):
        return None
    if status_code == 206:
        match = CONTENT_RANGE_TOTAL_RE.match(
            (get_header(headers, "Content-Range") or "").strip()
        )
        if match and match.group(1) != "*":
            return int(match.group(1))
    raw = get_header(headers, "Content-Length")
    try:
        value = int(raw) if raw is not None else None
    except ValueError:
        return None
    return value if value is not None and value >= 0 else None


def _media_revision(
    *,
    normalized_url: str,
    etag: str | None,
    last_modified: str | None,
    length: int | None,
) -> str:
    identity = "\0".join(
        (
            canonical_media_identity_url(normalized_url),
            etag or "",
            last_modified or "",
            str(length) if length is not None else "unknown",
        )
    )
    return hashlib.sha256(identity.encode("utf-8")).hexdigest()


async def probe_remote_audio(
    *, upstream_url: str, resource_id: str
) -> RemoteAudioProbe:
    normalized_url = normalize_podcast_audio_url(upstream_url)
    client, response = await send_upstream_request_with_retry(
        method="GET",
        audio_url=normalized_url,
        headers={
            "Accept-Encoding": "identity",
            "User-Agent": BROWSER_USER_AGENT,
            "Range": "bytes=0-0",
        },
        episode_id=_logging_id(resource_id),
    )
    try:
        if response.status_code >= 400:
            raise HTTPException(502, "Upstream audiobook audio is unavailable")
        if not is_identity_content_encoding(
            get_header(response.headers, "Content-Encoding")
        ):
            raise HTTPException(
                502, "Upstream audiobook audio returned an encoded byte range"
            )
        length = _content_length(response.status_code, response.headers)
        content_type = get_header(response.headers, "Content-Type") or (
            content_type_for_audio_url(normalized_url)
        )
        etag = get_header(response.headers, "ETag")
        last_modified = get_header(response.headers, "Last-Modified")
        revision = _media_revision(
            normalized_url=normalized_url,
            etag=etag,
            last_modified=last_modified,
            length=length,
        )
        return RemoteAudioProbe(
            upstream_url=normalized_url,
            media_revision=revision,
            content_length=length,
            content_type=content_type,
            etag=etag,
            last_modified=last_modified,
        )
    finally:
        await response.aclose()
        await client.aclose()


async def download_remote_audio(
    *,
    upstream_url: str,
    resource_id: str,
    expected_revision: str,
    destination: Path,
    max_bytes: int = 2 * 1024 * 1024 * 1024,
) -> DownloadedRemoteAudio:
    normalized_url = normalize_podcast_audio_url(upstream_url)
    destination = destination.resolve()
    destination.parent.mkdir(parents=True, exist_ok=True)
    # A prior interrupted staging file has no trustworthy completion proof.
    # Never promote it merely because it is non-empty.
    await run_in_threadpool(destination.unlink, missing_ok=True)

    client, response = await send_upstream_request_with_retry(
        method="GET",
        audio_url=normalized_url,
        headers={
            "Accept-Encoding": "identity",
            "User-Agent": BROWSER_USER_AGENT,
        },
        episode_id=_logging_id(resource_id),
    )
    temporary_name: str | None = None
    stream = None
    try:
        response.raise_for_status()
        if not is_identity_content_encoding(
            get_header(response.headers, "Content-Encoding")
        ):
            raise HTTPException(
                502, "Upstream audiobook audio returned an encoded response"
            )
        length = _content_length(response.status_code, response.headers)
        if length is not None and length > max_bytes:
            raise RemoteMediaTooLargeError("Audiobook chapter exceeds the size limit")
        observed_revision = _media_revision(
            normalized_url=normalized_url,
            etag=get_header(response.headers, "ETag"),
            last_modified=get_header(response.headers, "Last-Modified"),
            length=length,
        )
        if observed_revision != expected_revision:
            raise RemoteMediaChangedError("Audiobook chapter changed before download")
        descriptor, temporary_name = tempfile.mkstemp(
            prefix=f".{destination.name}.", suffix=".tmp", dir=destination.parent
        )
        stream = os.fdopen(descriptor, "wb")
        digest = hashlib.sha256()
        received = 0
        async for chunk in response.aiter_raw(chunk_size=_STREAM_CHUNK_BYTES):
            if not chunk:
                continue
            received += len(chunk)
            digest.update(chunk)
            if received > max_bytes:
                raise RemoteMediaTooLargeError(
                    "Audiobook chapter exceeds the size limit"
                )
            await run_in_threadpool(stream.write, chunk)
        if length is not None and received != length:
            raise RuntimeError("Audiobook chapter download was incomplete")
        await run_in_threadpool(stream.flush)
        await run_in_threadpool(os.fsync, stream.fileno())
        stream.close()
        stream = None
        os.replace(temporary_name, destination)
        temporary_name = None
        return DownloadedRemoteAudio(
            path=destination,
            sha256=digest.hexdigest(),
            byte_size=received,
            content_type=(
                get_header(response.headers, "Content-Type")
                or content_type_for_audio_url(normalized_url)
            ),
        )
    finally:
        if stream is not None:
            stream.close()
        if temporary_name is not None:
            try:
                os.unlink(temporary_name)
            except FileNotFoundError:
                pass
        await response.aclose()
        await client.aclose()


async def remote_audio_passthrough_response(
    *,
    upstream_url: str,
    resource_id: str,
    client_range_header: str | None,
    filename: str,
    media_revision: str,
    as_attachment: bool = False,
) -> Response:
    normalized_url = normalize_podcast_audio_url(upstream_url)
    client, upstream = await send_upstream_request_with_retry(
        method="GET",
        audio_url=normalized_url,
        headers={
            "Accept-Encoding": "identity",
            "User-Agent": BROWSER_USER_AGENT,
            "Range": client_range_header or "bytes=0-",
        },
        episode_id=_logging_id(resource_id),
    )
    if not is_identity_content_encoding(
        get_header(upstream.headers, "Content-Encoding")
    ):
        await upstream.aclose()
        await client.aclose()
        raise HTTPException(
            status_code=502,
            detail="Upstream audiobook audio returned an encoded byte range",
        )

    content_range = get_header(upstream.headers, "Content-Range")
    content_length = get_header(upstream.headers, "Content-Length")
    response_status = upstream.status_code
    if response_status == 416:
        headers = {
            "Accept-Ranges": "bytes",
            "Access-Control-Expose-Headers": (
                f"{PODCAST_EXPOSED_HEADERS}, X-Media-Revision"
            ),
            "Cache-Control": "private, no-store",
            "X-Media-Revision": media_revision,
        }
        if content_range:
            headers["Content-Range"] = content_range
        await upstream.aclose()
        await client.aclose()
        return Response(status_code=416, headers=headers)
    if response_status >= 400:
        await upstream.aclose()
        await client.aclose()
        raise HTTPException(502, "Upstream audiobook audio is unavailable")
    headers: dict[str, str] = {
        "Content-Disposition": (
            f'attachment; filename="{filename}"'
            if as_attachment
            else f'inline; filename="{filename}"'
        ),
        "Accept-Ranges": "bytes",
        "Access-Control-Expose-Headers": f"{PODCAST_EXPOSED_HEADERS}, X-Media-Revision",
        "Cache-Control": "private, no-store",
        "Content-Type": get_header(upstream.headers, "Content-Type")
        or content_type_for_audio_url(normalized_url),
        "X-Accel-Buffering": "no",
        "X-Media-Revision": media_revision,
    }
    if response_status == 206:
        if client_range_header:
            if content_range:
                headers["Content-Range"] = content_range
            if content_length:
                headers["Content-Length"] = content_length
        else:
            response_status = 200
            if content_range:
                match = CONTENT_RANGE_TOTAL_RE.match(content_range.strip())
                if match and match.group(1) != "*":
                    headers["Content-Length"] = match.group(1)
    elif content_length:
        headers["Content-Length"] = content_length

    async def stream() -> AsyncIterator[bytes]:
        cancelled = False
        try:
            async for chunk in upstream.aiter_raw(chunk_size=_STREAM_CHUNK_BYTES):
                yield chunk
        except asyncio.CancelledError:
            cancelled = True
            raise
        finally:
            logger.info(
                "Audiobook upstream closed: resource_id=%s host=%s downstream_cancelled=%s",
                resource_id,
                upstream_host(normalized_url),
                str(cancelled).lower(),
            )
            await upstream.aclose()
            await client.aclose()

    return StreamingResponse(
        stream(),
        status_code=response_status,
        headers=headers,
        media_type=headers["Content-Type"],
    )
