"""Server HTTP delivery of an already admitted immutable managed object.

Every caller must admit live domain ownership for *every* request, including
HEAD/conditional requests, and close its database session before this boundary.
A descriptor and its validator are not reusable access grants. This module
neither authorizes nor discovers replacement revisions, and never materializes,
hashes or caches source bytes.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Awaitable
from contextlib import ExitStack
from dataclasses import dataclass
import hashlib
import json
import re
from typing import TypeVar

import anyio
from starlette.requests import ClientDisconnect
from starlette.responses import Response, StreamingResponse
from starlette.types import Receive, Scope, Send

from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import (
    MAX_OBJECT_BYTES,
    ObjectReceipt,
    StorageError,
)
from app.services.core.observability import ApplicationError
from app.services.core.storage_read_cache import StorageReadCache
from app.services.core.storage_work import drain_task

_CHUNK_BYTES = 64 * 1024
_MAX_CONDITIONAL_BYTES = 8192
_RANGE = re.compile(r"(?i:bytes)=([0-9]*)-([0-9]*)")
_ENTITY_TAG = r'(?:W/)?"[\x21\x23-\x7e\x80-\xff]*"'
_ETAG_LIST = re.compile(rf"{_ENTITY_TAG}(?:[ \t]*,[ \t]*{_ENTITY_TAG})*")
_PRIVATE_HEADERS = {
    "Cache-Control": "private, no-store",
    "Content-Encoding": "identity",
    "X-Content-Type-Options": "nosniff",
}
T = TypeVar("T")


@dataclass(frozen=True)
class ManagedByteRead:
    """Immutable byte metadata copied after the caller's live domain admission.

    ``validator`` is the domain-owned representation/revision identity, including
    byte and media-type identity as needed; it is not authorization or a provider
    validator. Only its digest becomes the HTTP ETag. No domain ORM/publication
    object or live database session belongs in this value.
    """

    object_id: str
    size_bytes: int
    sha256: str
    media_type: str
    validator: tuple[str | int, ...]


@dataclass(frozen=True)
class ManagedBytePlan:
    """HTTP metadata, not an access grant or a receipt check.

    Bounds are inclusive for a single range and None for whole objects/304.
    HEAD retains GET's selected length and bounds but has no body; an empty GET
    still has a body. Each plan owns its headers, including the final media type.
    """

    status_code: int
    headers: dict[str, str]
    start: int | None
    end: int | None
    length: int
    has_body: bool


def _error(code: str, status: int, message: str, *, retryable: bool = False):
    return ApplicationError(
        code=code,
        status_code=status,
        safe_message=message,
        retryable=retryable,
        headers=_PRIVATE_HEADERS,
    )


def _integrity_error() -> ApplicationError:
    return _error(
        "content.resource.integrity.failed",
        502,
        "This content could not be read safely. Reload it and try again.",
    )


def _storage_error(exc: Exception) -> ApplicationError:
    # Never interpolate a provider error, receipt or object identity into HTTP.
    if isinstance(exc, ApplicationError):
        return exc
    if isinstance(exc, StorageError):
        if exc.code in {
            "storage.integrity_failed",
            "storage.object_changed",
            "storage.source_changed",
            "storage.invalid_reference",
            "storage.location_mismatch",
        }:
            return _integrity_error()
        if exc.code in {"storage.not_found", "storage.not_ready"}:
            return _error(
                "content.resource.unavailable", 404, "This content is not available."
            )
    return _error(
        "content.resource.unavailable",
        503,
        "This content is unavailable. Try again shortly.",
        retryable=True,
    )


def _check_method(method: str) -> None:
    if method not in {"GET", "HEAD"}:
        raise ApplicationError(
            code="content.method.not.allowed",
            status_code=405,
            safe_message="Use GET or HEAD to read this content.",
            headers={**_PRIVATE_HEADERS, "Allow": "GET, HEAD"},
        )


def _check_metadata(admitted: ManagedByteRead) -> None:
    if (
        type(admitted.size_bytes) is not int
        or not 0 <= admitted.size_bytes <= MAX_OBJECT_BYTES
        or not isinstance(admitted.sha256, str)
        or not re.fullmatch(r"[0-9a-f]{64}", admitted.sha256)
    ):
        raise _integrity_error()


def _check_receipt(admitted: ManagedByteRead, receipt: ObjectReceipt) -> None:
    # Media type is domain-owned: globally deduplicated bytes may have been
    # published first under another domain's content type.
    if (receipt.size_bytes, receipt.sha256) != (
        admitted.size_bytes,
        admitted.sha256,
    ):
        raise _integrity_error()


def _etag(admitted: ManagedByteRead) -> str:
    # Hash only the small immutable identity, never the source or requested range.
    # The caller binds the domain revision so replacements cannot validate an old
    # response, even when the managed bytes happen to be shared.
    digest = hashlib.sha256(
        json.dumps(admitted.validator, ensure_ascii=True, separators=(",", ":")).encode(
            "ascii"
        )
    ).hexdigest()
    return f'"{digest}"'


def _not_modified(value: str | None, etag: str) -> bool:
    if value is None or len(value) > _MAX_CONDITIONAL_BYTES:
        return False
    value = value.strip(" \t")
    if value == "*":
        return True
    if not _ETAG_LIST.fullmatch(value):
        return False
    return any(
        match.group().removeprefix("W/") == etag
        for match in re.finditer(_ENTITY_TAG, value)
    )


def _range(value: str, size: int) -> tuple[int, int]:
    # Deliberate single-range policy: malformed, unsupported units and multipart
    # requests are all 416. Bound decimal parsing, and reject signs/Unicode digits.
    match = _RANGE.fullmatch(value.strip(" \t")) if len(value) <= 1024 else None
    if match is not None and size:
        first, last = match.groups()
        if first:
            start = int(first)
            end = int(last) if last else size - 1
            if start <= end and start < size:
                return start, min(end, size - 1)
        elif last and int(last) > 0:
            return max(0, size - int(last)), size - 1
    raise ApplicationError(
        code="content.range.not.satisfiable",
        status_code=416,
        safe_message="The requested content byte range is not available.",
        safe_params={"size_bytes": size},
        headers={
            **_PRIVATE_HEADERS,
            "Accept-Ranges": "bytes",
            "Content-Range": f"bytes */{size}",
        },
    )


def plan_managed_object_response(
    admitted: ManagedByteRead,
    *,
    method: str,
    range_header: str | None = None,
    if_none_match: str | None = None,
    if_range: str | None = None,
) -> ManagedBytePlan:
    """Pure GET/HEAD, conditional and single-range metadata planning.

    No storage, authorization or leases run here. Before honoring any result
    (including 304 or a range error), callers must perform live authorization
    and check the current receipt. A descriptor/plan is not a reusable grant.
    Method and immutable size/hash validation precede conditional evaluation.
    """
    _check_method(method)
    _check_metadata(admitted)
    etag = _etag(admitted)
    headers = {**_PRIVATE_HEADERS, "Accept-Ranges": "bytes", "ETag": etag}
    if _not_modified(if_none_match, etag):
        return ManagedBytePlan(304, headers, None, None, 0, False)
    start = end = None
    length = admitted.size_bytes
    status = 200
    if range_header is not None and (if_range is None or if_range.strip(" \t") == etag):
        start, end = _range(range_header, admitted.size_bytes)
        length = end - start + 1
        status = 206
        headers["Content-Range"] = f"bytes {start}-{end}/{admitted.size_bytes}"
    headers["Content-Length"] = str(length)
    # Let Starlette own its media-type/charset rules, without reading any bytes.
    content_type = Response(media_type=admitted.media_type).headers.get("content-type")
    if content_type is not None:
        headers["Content-Type"] = content_type
    return ManagedBytePlan(status, headers, start, end, length, method == "GET")


async def _finish(operation: Awaitable[T]) -> T:
    # AnyIO level cancellation (middleware) and repeated Task.cancel() must not
    # interrupt stream exit, or release a lease before blocking IO has drained.
    with anyio.CancelScope(shield=True):
        task = asyncio.ensure_future(operation)
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            try:
                await drain_task(task)
            except Exception:
                pass
            raise


async def managed_object_iterator(
    files: ManagedFiles,
    admitted: ManagedByteRead,
    *,
    start: int | None,
    end: int | None,
    length: int,
) -> AsyncIterator[bytes]:
    """Lazy, receipt-checked byte stream; the response owner must drain ``aclose``.

    Reuse for diskless whole-object fallback without constructing a second HTTP
    response. Bounds/length come from the freshly admitted immutable object.
    The caller must admit live domain ownership and close SQL before iteration.
    """
    context = files.stream(admitted.object_id, start=start, end=end)
    try:
        stream = await context.__aenter__()
        try:
            _check_receipt(admitted, stream.receipt)
            if stream.length != length:
                raise _integrity_error()
            remaining = length
            while remaining:
                chunk = await stream.read(min(_CHUNK_BYTES, remaining))
                if not isinstance(chunk, bytes) or not 0 < len(chunk) <= min(
                    _CHUNK_BYTES, remaining
                ):
                    raise _integrity_error()
                remaining -= len(chunk)
                if not remaining and await stream.read(1):
                    raise _integrity_error()
                yield chunk
            if length == 0 and await stream.read(1):
                raise _integrity_error()
        finally:
            await _finish(context.__aexit__(None, None, None))
    except Exception as exc:
        raise _storage_error(exc) from None


class ManagedStreamingResponse(StreamingResponse):
    """Single-use lazy body; drain ``aclose`` after final send or any ASGI exit.

    The iterator must acquire its resources lazily and own their teardown in
    ``aclose``. Construction alone must never acquire bytes or workspace leases.
    """

    def __init__(
        self,
        content: AsyncIterator[bytes],
        *,
        buffer_budget: StorageReadCache | None = None,
        **kwargs,
    ):
        super().__init__(content, **kwargs)
        self.body_iterator = content
        self.buffer_budget = buffer_budget

    async def stream_response(self, send: Send) -> None:
        buffers = ExitStack()
        try:
            if self.buffer_budget is not None:
                # First sent chunk, current yield and pending provider read. Keep
                # this charge through final send, not just the iterator's EOF.
                try:
                    buffers.enter_context(self.buffer_budget.reserve(3 * _CHUNK_BYTES))
                except StorageError as exc:
                    raise _storage_error(exc) from None
            # Acquisition, receipt validation and first read precede headers so
            # ordinary open failures still have the safe ApplicationError shape.
            first = await anext(self.body_iterator, b"")
            await send(
                {
                    "type": "http.response.start",
                    "status": self.status_code,
                    "headers": self.raw_headers,
                }
            )
            if first:
                await send(
                    {"type": "http.response.body", "body": first, "more_body": True}
                )
            async for chunk in self.body_iterator:
                await send(
                    {"type": "http.response.body", "body": chunk, "more_body": True}
                )
            await send({"type": "http.response.body", "body": b"", "more_body": False})
        finally:
            # A failed send leaves an async generator suspended at yield. Merely
            # canceling the response or awaiting a background task does not close it.
            # Drop held chunks before a body owner releases its RAM reservation;
            # its remaining file/workspace teardown may still block in a worker.
            first = chunk = b""
            try:
                await _finish(self.body_iterator.aclose())
            finally:
                buffers.close()

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        # Listen even on ASGI 2.4: a disconnect can arrive while an upstream read
        # is blocked, before the next send could report an OSError. Own asyncio
        # tasks rather than level-canceling blocking-worker drain in a task group.
        streaming = asyncio.create_task(self.stream_response(send))
        disconnected = asyncio.create_task(self.listen_for_disconnect(receive))

        async def stop() -> None:
            for task in (streaming, disconnected):
                if not task.done():
                    task.cancel()
            await asyncio.gather(streaming, disconnected, return_exceptions=True)

        try:
            done, _ = await asyncio.wait(
                (streaming, disconnected), return_when=asyncio.FIRST_COMPLETED
            )
            if streaming in done:
                try:
                    streaming.result()
                except OSError:
                    raise ClientDisconnect() from None
            else:
                disconnected.result()
        finally:
            await _finish(stop())
        if self.background is not None:
            await self.background()


async def managed_object_response(
    admitted: ManagedByteRead,
    files: ManagedFiles,
    *,
    method: str,
    range_header: str | None = None,
    if_none_match: str | None = None,
    if_range: str | None = None,
) -> Response:
    """Build a single-use GET/HEAD response after live admission and DB closure.

    HEAD mirrors GET's selected whole/single-range headers without opening bytes.
    If-None-Match uses weak comparison and precedes Range. If-Range accepts only
    this representation's strong ETag; dates/weak/unknown tags select a whole 200
    (there is no authoritative Last-Modified). A 304 omits Content-Length/Range.
    Invalid or multi-ranges raise a safe 416. No provider location is exposed.

    Only metadata leases run here. GET opens exactly one stream when ASGI starts,
    reads at most 64 KiB at a time, and aborts on a late read/integrity failure;
    after headers it cannot replace a partial body with a JSON error or fallback.
    """
    _check_method(method)
    _check_metadata(admitted)
    try:
        async with files.lease(admitted.object_id) as receipt:
            _check_receipt(admitted, receipt)
    except Exception as exc:
        raise _storage_error(exc) from None

    # Invalid metadata/method must fail before leasing; conditional/range results
    # must wait for a live receipt, even though the planner itself is pure.
    plan = plan_managed_object_response(
        admitted,
        method=method,
        range_header=range_header,
        if_none_match=if_none_match,
        if_range=if_range,
    )
    if not plan.has_body:
        return Response(status_code=plan.status_code, headers=plan.headers)
    return ManagedStreamingResponse(
        managed_object_iterator(
            files, admitted, start=plan.start, end=plan.end, length=plan.length
        ),
        buffer_budget=files.read_cache,
        status_code=plan.status_code,
        headers=plan.headers,
    )
