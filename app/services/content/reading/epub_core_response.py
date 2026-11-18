"""Lazy, file-backed Reading core responses with post-preparation live admission."""

from contextlib import AsyncExitStack, aclosing

from app.core.db import open_async_session
from app.services.content.core.local_retention import (
    chapter_content_key,
    local_retention_headers,
)
from app.services.content.core.managed_byte_response import (
    ManagedStreamingResponse,
    _not_modified,
    _storage_error,
)
from app.services.content.core.managed_resource_read import decoded_size
from app.services.content.reading.epub_prepared_read import (
    prepare_epub_content,
    read_prepared_content,
)
from app.services.content.reading.managed_epub_read import (
    epub_error,
    recheck_managed_epub_read,
)
from app.services.content_providers.epub.artifact_codec import EpubArtifactCodecError

_CHUNK = 64 * 1024
_SMALL_PROJECTION_BYTES = 1024 * 1024
_HEADERS = {
    "Cache-Control": "private, no-store",
    "Vary": "Authorization, Accept-Encoding",
    # Do not move compression of giant output onto GZipMiddleware's event loop.
    # The validator describes decoded JSON; clients may always receive identity.
    "Content-Encoding": "identity",
    "X-Content-Type-Options": "nosniff",
}


def needs_prepared_core(read) -> bool:
    """Only choose a transport lane, never reject a valid logical unit by size."""
    return (
        sum(
            decoded_size(resource)
            for resource in (read.directory, read.package, read.chapter)
        )
        > _SMALL_PROJECTION_BYTES
    )


class _CoreBody:
    def __init__(
        self,
        files,
        read,
        *,
        requested_source_id,
        include_sentences,
        if_none_match,
        session_factory,
        user_id,
        recheck=None,
    ):
        self.files, self.read = files, read
        self.requested_source_id = requested_source_id
        self.include_sentences, self.if_none_match = include_sentences, if_none_match
        self.session_factory, self.user_id = session_factory, user_id
        self.recheck = recheck
        self.response = None
        self.owners = AsyncExitStack()
        self.iterator = self._bytes()

    def __aiter__(self):
        return self

    async def __anext__(self):
        return await anext(self.iterator)

    async def aclose(self):
        try:
            try:
                await self.iterator.aclose()
            finally:
                await self.owners.aclose()
        except Exception as exc:
            raise _storage_error(exc) from None
        finally:
            self.response = self.recheck = None

    async def _bytes(self):
        try:
            content = await self.owners.enter_async_context(
                prepare_epub_content(
                    self.files,
                    self.read,
                    requested_source_id=self.requested_source_id,
                    core=True,
                    include_sentences=self.include_sentences,
                )
            )
            # Preparation may outlive entry withdrawal, unit replacement or
            # publication activation. This exact snapshot is never a cached grant.
            if self.recheck is not None:
                # Delivery fallback also fences account epoch and output-varying
                # selection fields. Its callback owns the complete short SQL phase.
                await self.recheck()
            else:
                async with open_async_session(self.session_factory) as db:
                    await recheck_managed_epub_read(
                        db, user_id=self.user_id, read=self.read
                    )
            etag = f'W/"reading-core-v1-{content.sha256}"'
            response = self.response
            response.headers["ETag"] = etag
            response.headers.update(
                local_retention_headers(
                    key=chapter_content_key(
                        self.requested_source_id, self.include_sentences
                    ),
                    revision=self.read.chapter.revision,
                )
            )
            # ManagedStreamingResponse requests our first item BEFORE it emits
            # headers. Status/length are finalized here, not during construction.
            if _not_modified(self.if_none_match, etag.removeprefix("W/")):
                response.status_code = 304
                del response.headers["Content-Type"]
                return
            response.headers["Content-Length"] = str(content.size)
            self.owners.enter_context(self.files.read_cache.reserve(3 * _CHUNK))
            async with aclosing(
                read_prepared_content(
                    self.files, content, self.owners, chunk_size=_CHUNK
                )
            ) as chunks:
                async for chunk in chunks:
                    yield chunk
        except EpubArtifactCodecError:
            raise epub_error("content.resource.integrity.failed", 502) from None
        except Exception as exc:
            raise _storage_error(exc) from None


def epub_core_response(
    files,
    read,
    *,
    requested_source_id,
    include_sentences,
    if_none_match,
    session_factory,
    user_id,
    recheck=None,
):
    """Construct without acquiring IO/RAM/disk; retain output through final send.

    The router must close its initial admission session before returning this
    response. Disconnect/cancellation while preparing is drained by the shared
    ASGI owner, as are first/late read errors and failed final sends. A 304 still
    validates the complete representation and live permission after file work.
    """
    body = _CoreBody(
        files,
        read,
        requested_source_id=requested_source_id,
        include_sentences=include_sentences,
        if_none_match=if_none_match,
        session_factory=session_factory,
        user_id=user_id,
        recheck=recheck,
    )
    response = ManagedStreamingResponse(
        body, headers=_HEADERS, media_type="application/json"
    )
    body.response = response
    return response
