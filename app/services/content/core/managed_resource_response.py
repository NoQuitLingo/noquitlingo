"""Bounded HTTP delivery after live resource admission and database closure.

Whole objects remain diskless. Decoded members use one temporary, verified file,
never a source materialization or retained decoded file. Callers may opt small
resources into the shared compressed-byte cache instead. No body ownership is
acquired until ASGI starts; the shared response owner drains every send/cancel exit.
"""

from collections.abc import AsyncIterator
from contextlib import AsyncExitStack
import logging
import re

from starlette.responses import Response

from app.models.content.content_publication_schemas import WholeObjectDelivery
from app.services.content.core.content_publications import ContentResourceRead
from app.services.content.core.managed_byte_response import (
    ManagedStreamingResponse,
    _PRIVATE_HEADERS,
    _check_receipt,
    _etag,
    _finish,
    _integrity_error,
    _not_modified,
    _storage_error,
    managed_byte_iterator,
    managed_byte_response,
)
from app.services.content.core.managed_resource_read import (
    _span,
    read_resource_bytes,
    write_resource,
)
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import MAX_OBJECT_BYTES, StorageError
from app.services.core.observability import ApplicationError, log_event
from app.services.core.storage_diagnostics import storage_failure_fields

_CHUNK = 64 * 1024
_SMALL_BYTES = 1024 * 1024
logger = logging.getLogger(__name__)


def _response_error(exc, phase):
    log_event(
        logger,
        "content.resource.read_failed",
        level=logging.ERROR,
        fields={"phase": phase, **storage_failure_fields(exc)},
    )
    return _storage_error(exc)


class _ResourceBody:
    """Keep owners past iterator EOF, until the response's final send drains.

    A generator's ``finally`` alone would release its workspace before the final
    HTTP body send. The shared ASGI lifetime instead calls our ``aclose`` even on
    first-read failure, disconnect, or a failed send with a suspended generator.
    """

    def __init__(
        self,
        admitted: ContentResourceRead,
        files: ManagedFiles,
        size: int,
        *,
        cache_small: bool = False,
    ):
        self.admitted, self.files, self.size = admitted, files, size
        self.cache_small = cache_small
        self._owners = AsyncExitStack()
        self._iterator = self._bytes()

    def __aiter__(self):
        return self

    async def __anext__(self) -> bytes:
        return await anext(self._iterator)

    async def aclose(self) -> None:
        try:
            try:
                await self._iterator.aclose()
            finally:
                await self._owners.aclose()
        except Exception as exc:
            raise _response_error(exc, "cleanup") from None

    async def _bytes(self) -> AsyncIterator[bytes]:
        files, admitted = self.files, self.admitted
        phase = "lease"
        try:
            if not self.cache_small and files.workspaces is None:
                raise StorageError("storage.workspace_unconfigured")
            # Recheck the immutable receipt when streaming actually starts. A
            # managed lease closes its SQL session before yielding metadata.
            receipt = await self._owners.enter_async_context(
                files.lease(admitted.resource.object_id)
            )
            _check_receipt(admitted, receipt)
            if self.cache_small:
                phase = "cached_member"
                context = read_resource_bytes(files, admitted, maximum=self.size)
                try:
                    payload = await self._owners.enter_async_context(context)
                except StorageError as exc:
                    if exc.code != "storage.busy":
                        raise
                    # A failed __aenter__ is not registered in the exit stack.
                    # Drain it before selecting a fallback, never after a yield.
                    await _finish(context.__aexit__(None, None, None))
                else:
                    # The existing decoder reservation covers the payload and
                    # bounded HTTP slices. Retain its context past iterator EOF.
                    for start in range(0, self.size, _CHUNK):
                        yield payload[start : start + _CHUNK]
                    return
            if isinstance(admitted.resource.delivery, WholeObjectDelivery):
                phase = "whole_object"
                self._owners.enter_context(files.read_cache.reserve(3 * _CHUNK))
                fallback = managed_byte_iterator(
                    files, admitted, start=None, end=None, length=self.size
                )
                self._owners.push_async_callback(fallback.aclose)
                async for chunk in fallback:
                    yield chunk
                return
            if files.workspaces is None:
                raise StorageError("storage.workspace_unconfigured")
            phase = "workspace"
            workspace = await self._owners.enter_async_context(
                # ProcessWorkspace requires a positive ceiling, even for an
                # empty ZIP member; reserve one byte conservatively in that case.
                files.workspaces.acquire(max(1, self.size))
            )
            path = workspace.root / "decoded"
            phase = "member_spool"
            if (
                await write_resource(files, admitted, path, maximum=self.size)
                != self.size
            ):
                raise _integrity_error()
            # Decoder admission has ended. Account the first chunk retained by
            # the response, the previous yield, and the next worker read. There
            # is no buffered file IO or read-ahead outside these bounded chunks.
            phase = "member_read"
            self._owners.enter_context(files.read_cache.reserve(3 * _CHUNK))
            source = await self._owners.enter_async_context(
                files.work.resource(
                    path.open, "rb", buffering=0, close=lambda value: value.close()
                )
            )
            remaining = self.size
            while remaining:
                chunk = await files.work.run(source.read, min(_CHUNK, remaining))
                if not isinstance(chunk, bytes) or not 0 < len(chunk) <= min(
                    _CHUNK, remaining
                ):
                    raise _integrity_error()
                remaining -= len(chunk)
                if not remaining and await files.work.run(source.read, 1):
                    raise _integrity_error()
                yield chunk
            if self.size == 0 and await files.work.run(source.read, 1):
                raise _integrity_error()
        except Exception as exc:
            raise _response_error(exc, phase) from None


async def managed_resource_response(
    admitted: ContentResourceRead,
    files: ManagedFiles,
    *,
    method: str,
    maximum: int,
    if_none_match: str | None = None,
    cache_small: bool = False,
) -> Response:
    """Build a single-use decoded GET/HEAD response from a fresh admitted map.

    Callers close SQL before this boundary. HEAD/304 only validate metadata;
    unstarted GET responses own no disk, file, provider body or RAM reservation.
    Whole objects delegate to the diskless byte response. Members have no Range
    contract: one mapped stream is fully decoded/validated before headers, then
    read in worker chunks with file/workspace ownership through the final send.
    With cache_small=True, outputs <=1 MiB first try the existing admitted byte
    reader and retain that lease through final send. Only storage.busy before
    yielding data selects the spool (or diskless whole-object) fallback. Provider
    and integrity failures never retry. Capacity failures remain safe/retryable.
    """
    if method not in {"GET", "HEAD"}:
        raise ApplicationError(
            code="content.method.not.allowed",
            status_code=405,
            safe_message="Use GET or HEAD to read this content.",
            headers={**_PRIVATE_HEADERS, "Allow": "GET, HEAD"},
        )
    if (
        type(maximum) is not int
        or maximum < 0
        or type(admitted.object_size) is not int
        or not 0 <= admitted.object_size <= MAX_OBJECT_BYTES
        or not isinstance(admitted.object_sha256, str)
        or not re.fullmatch(r"[0-9a-f]{64}", admitted.object_sha256)
    ):
        raise _integrity_error()
    try:
        size, _, _ = _span(admitted, maximum)
    except Exception as exc:
        raise _response_error(exc, "metadata") from None
    whole = isinstance(admitted.resource.delivery, WholeObjectDelivery)
    cache_small = cache_small and size <= _SMALL_BYTES
    if whole and not cache_small:
        return await managed_byte_response(
            admitted, files, method=method, if_none_match=if_none_match
        )
    try:
        async with files.lease(admitted.resource.object_id) as receipt:
            _check_receipt(admitted, receipt)
    except Exception as exc:
        raise _response_error(exc, "metadata_lease") from None

    etag = _etag(admitted)
    headers = {**_PRIVATE_HEADERS, "ETag": etag}
    if whole:
        headers["Accept-Ranges"] = "bytes"
    if _not_modified(if_none_match, etag):
        return Response(status_code=304, headers=headers)
    headers["Content-Length"] = str(size)
    if method == "HEAD":
        return Response(headers=headers, media_type=admitted.resource.media_type)
    return ManagedStreamingResponse(
        _ResourceBody(admitted, files, size, cache_small=cache_small),
        headers=headers,
        media_type=admitted.resource.media_type,
    )
