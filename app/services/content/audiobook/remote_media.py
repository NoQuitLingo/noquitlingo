"""Safe streaming relay and bounded temporary audio for file-only ASR engines."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from dataclasses import dataclass
import hashlib
import logging
import os
from pathlib import Path
import tempfile

import anyio
from fastapi import HTTPException
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response, StreamingResponse
from starlette.background import BackgroundTask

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


class RemoteMediaTooLargeError(RuntimeError):
    pass


@dataclass(frozen=True, slots=True)
class DownloadedRemoteAudio:
    path: Path
    byte_size: int
    content_type: str


def _logging_id(resource_id: str) -> int:
    return int.from_bytes(hashlib.sha256(resource_id.encode()).digest()[:4], "big")


def _content_length(headers: object) -> int | None:
    raw = get_header(headers, "Content-Length")
    if raw is None:
        return None
    try:
        value = int(raw)
    except (ValueError, TypeError):
        raise ValueError("Invalid upstream audio length") from None
    if value < 0:
        raise ValueError("Invalid upstream audio length")
    return value


async def download_remote_audio(
    *,
    upstream_url: str,
    resource_id: str,
    destination: Path,
    max_bytes: int = 2 * 1024 * 1024 * 1024,
) -> DownloadedRemoteAudio:
    normalized_url = normalize_podcast_audio_url(upstream_url)
    destination = destination.resolve()
    destination.parent.mkdir(parents=True, exist_ok=True)
    await run_in_threadpool(destination.unlink, missing_ok=True)
    client, response = await send_upstream_request_with_retry(
        method="GET",
        audio_url=normalized_url,
        headers={"Accept-Encoding": "identity", "User-Agent": BROWSER_USER_AGENT},
        episode_id=_logging_id(resource_id),
    )
    temporary_name = None
    stream = None
    try:
        # A partial response is not a completed chapter; do not promote it.
        if response.status_code != 200 or not is_identity_content_encoding(
            get_header(response.headers, "Content-Encoding")
        ):
            raise HTTPException(502, "Upstream audiobook audio is unavailable")
        length = _content_length(response.headers)
        if length is not None and length > max_bytes:
            raise RemoteMediaTooLargeError("Audiobook chapter exceeds the size limit")
        descriptor, temporary_name = tempfile.mkstemp(
            prefix=f".{destination.name}.", suffix=".tmp", dir=destination.parent
        )
        stream = os.fdopen(descriptor, "wb")
        received = 0
        async for chunk in response.aiter_raw(chunk_size=_STREAM_CHUNK_BYTES):
            if not chunk:
                continue
            received += len(chunk)
            if received > max_bytes:
                raise RemoteMediaTooLargeError(
                    "Audiobook chapter exceeds the size limit"
                )
            await run_in_threadpool(stream.write, chunk)
        if received <= 0 or (length is not None and received != length):
            raise RuntimeError("Audiobook chapter download was incomplete")
        await run_in_threadpool(stream.flush)
        await run_in_threadpool(os.fsync, stream.fileno())
        stream.close()
        stream = None
        os.replace(temporary_name, destination)
        temporary_name = None
        return DownloadedRemoteAudio(
            path=destination,
            byte_size=received,
            content_type=get_header(response.headers, "Content-Type")
            or content_type_for_audio_url(normalized_url),
        )
    finally:
        if stream is not None:
            stream.close()
        if temporary_name is not None:
            Path(temporary_name).unlink(missing_ok=True)
        with anyio.CancelScope(shield=True):
            try:
                await response.aclose()
            finally:
                await client.aclose()


async def remote_audio_passthrough_response(
    *,
    upstream_url: str,
    resource_id: str,
    client_range_header: str | None,
    filename: str,
    media_revision: str,
    as_attachment: bool = False,
    method: str = "GET",
) -> Response:
    normalized_url = normalize_podcast_audio_url(upstream_url)
    method = method.upper()
    if method not in {"GET", "HEAD"}:
        raise ValueError("Unsupported audio relay method")
    request_headers = {"Accept-Encoding": "identity", "User-Agent": BROWSER_USER_AGENT}
    if client_range_header:
        request_headers["Range"] = client_range_header
    client, upstream = await send_upstream_request_with_retry(
        method=method,
        audio_url=normalized_url,
        headers=request_headers,
        episode_id=_logging_id(resource_id),
    )
    head_probe = False
    if method == "HEAD" and upstream.status_code in {405, 501}:
        try:
            await upstream.aclose()
        finally:
            await client.aclose()
        client, upstream = await send_upstream_request_with_retry(
            method="GET",
            audio_url=normalized_url,
            headers={**request_headers, "Range": client_range_header or "bytes=0-0"},
            episode_id=_logging_id(resource_id),
        )
        head_probe = not client_range_header
    closed = False

    async def close_upstream() -> None:
        nonlocal closed
        if closed:
            return
        closed = True
        with anyio.CancelScope(shield=True):
            try:
                await upstream.aclose()
            finally:
                await client.aclose()

    try:
        status = upstream.status_code
        headers = {
            "Accept-Ranges": "bytes",
            "Access-Control-Expose-Headers": f"{PODCAST_EXPOSED_HEADERS}, X-Source-Revision",
            "Cache-Control": "private, no-store",
            "X-Source-Revision": media_revision,
            "X-Accel-Buffering": "no",
            # Preserve byte ranges/lengths and prevent app compression middleware
            # from buffering or transforming the publisher's identity stream.
            "Content-Encoding": "identity",
        }
        for name in ("Content-Range", "Content-Length", "Content-Type"):
            value = get_header(upstream.headers, name)
            if value is not None:
                headers[name] = value
        if status == 416:
            await close_upstream()
            # Do not forward the publisher's error body or its length.
            headers.pop("Content-Length", None)
            return Response(status_code=416, headers=headers)
        if status not in {200, 206} or not is_identity_content_encoding(
            get_header(upstream.headers, "Content-Encoding")
        ):
            raise HTTPException(502, "Upstream audiobook audio is unavailable")
        disposition = "attachment" if as_attachment else "inline"
        headers["Content-Disposition"] = f'{disposition}; filename="{filename}"'
        headers.setdefault("Content-Type", content_type_for_audio_url(normalized_url))
        if method == "HEAD":
            if head_probe and status == 206:
                match = CONTENT_RANGE_TOTAL_RE.match(headers.get("Content-Range", ""))
                if match is None or match.group(1) == "*":
                    raise HTTPException(502, "Upstream audiobook length is unavailable")
                headers["Content-Length"] = match.group(1)
                headers.pop("Content-Range", None)
                status = 200
            await close_upstream()
            return Response(content=b"", status_code=status, headers=headers)

        async def stream() -> AsyncIterator[bytes]:
            cancelled = False
            try:
                async for chunk in upstream.aiter_raw():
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
                await close_upstream()

        return StreamingResponse(
            stream(),
            status_code=status,
            headers=headers,
            background=BackgroundTask(close_upstream),
        )
    except BaseException:
        await close_upstream()
        raise
