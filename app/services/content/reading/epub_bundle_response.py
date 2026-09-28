"""Private, file-backed EPUB bundles with independently admitted account state.

Only immutable raw fragments cross account SQL phases. Complete validation and
live re-admission precede headers; personal JSON never enters the shared cache.
"""

from contextlib import AsyncExitStack, aclosing
import logging

from app.core.db import open_async_session
from app.services.content.core.bundle_decorations import project_bundle_decorations
from app.services.content.core.managed_byte_response import (
    ManagedStreamingResponse,
    _storage_error,
)
from app.services.content.reading.epub_collocation_read import (
    attach_epub_collocation_snapshot,
)
from app.services.content.reading.epub_prepared_read import (
    EpubOutputAdmissionError,
    prepare_epub_bundle_from_inputs,
    read_prepared_content,
)
from app.services.content.reading.epub_state_inputs import prepare_epub_state_inputs
from app.services.content.reading.epub_state_read import read_epub_state_data
from app.services.content.reading.epub_wordbook_read import (
    optional_epub_wordbook_highlights,
)
from app.services.content.reading.managed_epub_read import (
    epub_error,
    recheck_managed_epub_read,
)
from app.services.content_providers.epub.artifact_codec import EpubArtifactCodecError

_CHUNK = 64 * 1024
logger = logging.getLogger(__name__)


class _BundleBody:
    def __init__(
        self,
        files,
        read,
        *,
        include_sentences,
        include_collocation_bootstrap,
        collocation_anchor_index,
        book_code,
        min_sequence,
        max_sequence,
        session_factory,
        user_id,
    ):
        self.files, self.read = files, read
        self.include_sentences = include_sentences
        self.include_collocation_bootstrap = include_collocation_bootstrap
        self.collocation_anchor_index = collocation_anchor_index
        self.book_code = book_code
        self.min_sequence, self.max_sequence = min_sequence, max_sequence
        self.session_factory, self.user_id = session_factory, user_id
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
            self.response = None

    async def _prepare(self):
        async with prepare_epub_state_inputs(self.files, self.read) as inputs:
            payload = await read_epub_state_data(
                self.files,
                self.read,
                inputs.facts,
                user_id=self.user_id,
                session_factory=self.session_factory,
                owners=self.owners,
            )
            wordbook = await self.owners.enter_async_context(AsyncExitStack())
            highlights = (
                await optional_epub_wordbook_highlights(
                    self.files,
                    inputs,
                    book_code=self.book_code,
                    user_id=self.user_id,
                    session_factory=self.session_factory,
                    min_sequence=self.min_sequence,
                    max_sequence=self.max_sequence,
                    owners=wordbook,
                )
                if self.book_code
                else []
            )
            if not highlights:
                await wordbook.aclose()
            optional = await self.owners.enter_async_context(AsyncExitStack())
            if self.include_collocation_bootstrap:
                await attach_epub_collocation_snapshot(
                    self.files,
                    inputs,
                    payload,
                    session_factory=self.session_factory,
                    owners=optional,
                    anchor_hint=self.collocation_anchor_index,
                )
            while True:
                decorations, size = await self.files.work.run(
                    project_bundle_decorations, payload, highlights=highlights
                )
                try:
                    return await self.owners.enter_async_context(
                        prepare_epub_bundle_from_inputs(
                            self.files,
                            self.read,
                            inputs,
                            include_sentences=self.include_sentences,
                            decorations=decorations,
                            decoration_bytes=size,
                        )
                    )
                except EpubOutputAdmissionError:
                    if "collocation_bootstrap" not in payload and not highlights:
                        raise
                # Admission failed BEFORE projection. Retire each optional
                # layer at most once (collocations before wordbook highlights).
                # No provider reread, projection/integrity retry or fallback.
                del decorations
                if "collocation_bootstrap" in payload:
                    payload.pop("collocation_bootstrap")
                    await optional.aclose()
                    logger.warning("content.collocation_bootstrap.unavailable")
                else:
                    highlights = []
                    await wordbook.aclose()
                    logger.warning("content.highlight_identification.unavailable")

    async def _bytes(self):
        try:
            # Mandatory final-send buffers win over optional cache snapshots.
            self.owners.enter_context(self.files.read_cache.reserve(3 * _CHUNK))
            content = await self._prepare()
            async with open_async_session(self.session_factory) as db:
                await recheck_managed_epub_read(
                    db, user_id=self.user_id, read=self.read
                )
            self.response.headers["Content-Length"] = str(content.size)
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


def epub_bundle_response(
    files,
    read,
    *,
    include_sentences,
    session_factory,
    user_id,
    include_collocation_bootstrap=False,
    collocation_anchor_index=None,
    book_code=None,
    min_sequence=None,
    max_sequence=None,
):
    """Lazy transport after initial SQL admission, including optional wordbook text.

    Bundle IDs and anchors remain canonical even when the request used an alias.
    Account/snapshot/output reservations survive final send and every ASGI exit.
    Unlike content-only core there is no ETag or conditional personal response.
    """
    body = _BundleBody(
        files,
        read,
        include_sentences=include_sentences,
        include_collocation_bootstrap=include_collocation_bootstrap,
        collocation_anchor_index=collocation_anchor_index,
        book_code=book_code,
        min_sequence=min_sequence,
        max_sequence=max_sequence,
        session_factory=session_factory,
        user_id=user_id,
    )
    response = ManagedStreamingResponse(
        body,
        media_type="application/json",
        headers={
            "Cache-Control": "private, no-store",
            "Content-Encoding": "identity",
            "Vary": "Authorization, Accept-Encoding",
            "X-Content-Type-Options": "nosniff",
        },
    )
    body.response = response
    return response
