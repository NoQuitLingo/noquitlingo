"""Lazy live state response without hydrating oversized chapter content."""

from contextlib import AsyncExitStack

from app.core.db import open_async_session
from app.services.content.core.managed_byte_response import (
    ManagedStreamingResponse,
    _storage_error,
)
from app.services.content.core.reading_cache_projection import project_reading_state
from app.services.content.reading.epub_prepared_read import prepare_epub_facts
from app.services.content.reading.epub_state_read import read_epub_state_data
from app.services.content.reading.epub_state_inputs import prepare_epub_state_inputs
from app.services.content.reading.epub_collocation_read import (
    attach_epub_collocation_snapshot,
)
from app.services.content.reading.managed_epub_read import (
    epub_error,
    recheck_managed_epub_read,
)
from app.services.content_providers.epub.artifact_codec import EpubArtifactCodecError

_CHUNK = 64 * 1024


def _serialize(payload, requested_source_id):
    return (
        project_reading_state(payload, requested_source_id)
        .model_dump_json(exclude_none=True)
        .encode("utf-8")
    )


class _StateBody:
    def __init__(
        self,
        files,
        read,
        requested_source_id,
        user_id,
        session_factory,
        include_collocation_bootstrap,
        collocation_anchor_index,
    ):
        self.files, self.read = files, read
        self.requested_source_id = requested_source_id
        self.user_id, self.session_factory = user_id, session_factory
        self.include_collocation_bootstrap = include_collocation_bootstrap
        self.collocation_anchor_index = collocation_anchor_index
        self.owners = AsyncExitStack()
        self.response = None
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

    async def _state(self, facts):
        return await read_epub_state_data(
            self.files,
            self.read,
            facts,
            user_id=self.user_id,
            session_factory=self.session_factory,
            owners=self.owners,
        )

    async def _bytes(self):
        try:
            if self.include_collocation_bootstrap:
                async with prepare_epub_state_inputs(self.files, self.read) as inputs:
                    payload = await self._state(inputs.facts)
                    await attach_epub_collocation_snapshot(
                        self.files,
                        inputs,
                        payload,
                        session_factory=self.session_factory,
                        owners=self.owners,
                        anchor_hint=self.collocation_anchor_index,
                    )
            else:
                facts = await prepare_epub_facts(self.files, self.read)
                payload = await self._state(facts)
            body = await self.files.work.run(
                _serialize, payload, self.requested_source_id
            )
            del payload
            # No state, including its navigation/metadata, precedes this exact
            # recheck. Request-body and SQL reservations survive the final send.
            async with open_async_session(self.session_factory) as db:
                await recheck_managed_epub_read(
                    db, user_id=self.user_id, read=self.read
                )
            self.response.headers["Content-Length"] = str(len(body))
            for offset in range(0, len(body), _CHUNK):
                yield body[offset : offset + _CHUNK]
        except EpubArtifactCodecError:
            raise epub_error("content.resource.integrity.failed", 502) from None
        except Exception as exc:
            raise _storage_error(exc) from None


def epub_state_response(
    files,
    read,
    *,
    requested_source_id,
    user_id,
    session_factory,
    include_collocation_bootstrap=False,
    collocation_anchor_index=None,
):
    """The router closes initial admission before returning this lazy response.

    Optional selected-text work shares the same verified input files. Nonempty
    cache hits still require admitted tokenizer memory; pressure omits only the
    optional snapshot, not mandatory state or the chapter itself.
    """
    body = _StateBody(
        files,
        read,
        requested_source_id,
        user_id,
        session_factory,
        include_collocation_bootstrap,
        collocation_anchor_index,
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
