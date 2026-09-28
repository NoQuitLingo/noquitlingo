"""Lazy live state response without hydrating oversized chapter content."""

from contextlib import AsyncExitStack
import logging

from app.core.db import open_async_session
from app.services.content.core.managed_byte_response import (
    ManagedStreamingResponse,
    _storage_error,
)
from app.services.content.core.reading_cache_projection import project_reading_state
from app.services.content.reading.epub_prepared_read import prepare_epub_facts
from app.services.content.reading.epub_state_read import read_epub_state_data
from app.services.content.reading.epub_state_inputs import (
    prepare_epub_sentence_window,
    prepare_epub_state_inputs,
)
from app.services.content.reading.epub_collocation_read import (
    read_epub_collocation_snapshot,
)
from app.services.core.managed_storage import StorageError
from app.services.learning.sentence_study_service import sentence_study_service
from app.services.content.reading.managed_epub_read import (
    epub_error,
    recheck_managed_epub_read,
)
from app.services.content_providers.epub.artifact_codec import EpubArtifactCodecError

_CHUNK = 64 * 1024
logger = logging.getLogger(__name__)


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

    async def _optional_collocations(self, inputs, payload):
        if not inputs.facts.collocation_eligible:
            return
        try:
            async with AsyncExitStack() as optional:
                async with prepare_epub_sentence_window(
                    self.files,
                    inputs,
                    anchor_hint=self.collocation_anchor_index,
                    resume_anchor=payload["metadata"].get("resume_anchor"),
                    cache_key_for_chunks=sentence_study_service.get_collocation_cache_key_chunks,
                ) as prepared:
                    snapshot = await read_epub_collocation_snapshot(
                        self.files,
                        prepared,
                        session_factory=self.session_factory,
                        owners=optional,
                    )
                if snapshot is not None:
                    payload["collocation_bootstrap"] = snapshot
                    self.owners.push_async_callback(optional.pop_all().aclose)
        except StorageError as exc:
            if exc.code == "storage.integrity_failed":
                raise
            # Preserve fail-open optional decoration. This is not an empty cache
            # hit, and no partially built snapshot is returned. All optional
            # ownership is released before continuing with mandatory state.
            logger.warning("content.collocation_bootstrap.unavailable")
        except EpubArtifactCodecError:
            raise
        except Exception:
            logger.warning("content.collocation_bootstrap.unavailable")

    async def _bytes(self):
        try:
            if self.include_collocation_bootstrap:
                async with prepare_epub_state_inputs(self.files, self.read) as inputs:
                    payload = await self._state(inputs.facts)
                    await self._optional_collocations(inputs, payload)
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
