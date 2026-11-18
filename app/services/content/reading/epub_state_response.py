"""Lazy live state response without hydrating oversized chapter content."""

from contextlib import AsyncExitStack, aclosing

from app.core.db import open_async_session
from app.services.content.core.managed_byte_response import (
    ManagedStreamingResponse,
    _storage_error,
)
from app.services.content.core.reading_cache_projection import project_reading_state
from app.services.content.core.canonical_json_stream import canonical_json_bytes
from app.services.content.reading.epub_prepared_read import (
    PreparedEpubContent,
    prepare_epub_facts,
    read_prepared_content,
)
from app.services.content.reading.epub_state_read import read_epub_state_data
from app.services.content.reading.epub_study_projection import study_json_fields
from app.services.content.core.reader_sql_snapshot import discard_reader_failure_frames
from app.services.content_providers.epub.span_json import JsonWriter, Object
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


def _envelope(payload, requested_source_id):
    model = project_reading_state(payload, requested_source_id)
    value = model.model_dump(mode="json", exclude_none=True)
    return value, len(canonical_json_bytes(value))


def _write_state(path, envelope, study, facts, maximum):
    with (
        study_json_fields(study, reading_state=True) as fields,
        path.open("xb", buffering=0) as output,
    ):
        writer = JsonWriter(output, maximum=maximum)
        writer.value(Object({**envelope, **fields}.items()))
    return PreparedEpubContent(path, writer.size, writer.digest.hexdigest(), facts)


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

    async def _state(self, facts, owners):
        state = await read_epub_state_data(
            self.files,
            self.read,
            facts,
            user_id=self.user_id,
            session_factory=self.session_factory,
            owners=owners,
        )
        # Optional collocations must not spend the mandatory encoder allowance.
        owners.enter_context(
            self.files.read_cache.reserve(state.study.sizing.working_bytes)
        )
        return state

    async def _prepare(self):
        state = envelope = None
        async with AsyncExitStack() as account:
            try:
                if self.include_collocation_bootstrap:
                    async with prepare_epub_state_inputs(
                        self.files, self.read
                    ) as inputs:
                        facts = inputs.facts
                        state = await self._state(facts, account)
                        await attach_epub_collocation_snapshot(
                            self.files,
                            inputs,
                            state.payload,
                            session_factory=self.session_factory,
                            owners=account,
                            anchor_hint=self.collocation_anchor_index,
                        )
                else:
                    facts = await prepare_epub_facts(self.files, self.read)
                    state = await self._state(facts, account)
                envelope, size = await self.files.work.run(
                    _envelope, state.payload, self.requested_source_id
                )
                maximum = size + state.study.sizing.output_bytes
                workspace = await self.owners.enter_async_context(
                    self.files.workspaces.acquire(maximum)
                )
                return await self.files.work.run(
                    _write_state,
                    workspace.root / "state.json",
                    envelope,
                    state.study,
                    facts,
                    maximum,
                )
            except BaseException as exc:
                state = envelope = None
                discard_reader_failure_frames(exc)
                raise
            finally:
                state = envelope = None

    async def _bytes(self):
        try:
            body = await self._prepare()
            # Account/input owners have retired before transport admission; a
            # facts-sized budget need not also hold idle send buffers while parsing.
            self.owners.enter_context(self.files.read_cache.reserve(3 * _CHUNK))
            # Only the completed private JSON and send buffers survive. No state
            # precedes this exact live publication/account recheck.
            async with open_async_session(self.session_factory) as db:
                await recheck_managed_epub_read(
                    db, user_id=self.user_id, read=self.read
                )
            self.response.headers["Content-Length"] = str(body.size)
            async with aclosing(
                read_prepared_content(self.files, body, self.owners, chunk_size=_CHUNK)
            ) as chunks:
                async for chunk in chunks:
                    yield chunk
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
