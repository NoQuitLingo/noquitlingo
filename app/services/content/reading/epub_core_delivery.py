"""Detached chapter selection and owned context transport for optional delivery.

No account admission lives here. The App delivery owner supplies fresh SQL fences;
content bindings describe immutable inputs, never a completed response's ETag.
"""

from contextlib import AsyncExitStack
from dataclasses import dataclass
import hashlib

from pydantic import ValidationError

from app.models.content.content_delivery_schemas import (
    ChapterCoreProjectionControls,
    ChapterCoreSelection,
)
from app.services.content.core.canonical_json_stream import canonical_json_bytes
from app.services.content.core.reader_sql_snapshot import discard_reader_failure_frames
from app.services.content.reading.epub_delivery_context import (
    core_context_key,
    read_core_context,
)
from app.services.content.reading.epub_delivery_projection import (
    EpubCoreProjectionError,
)
from app.services.content.reading.managed_epub_read import EpubRead, epub_error
from app.services.core.managed_byte_response import (
    ManagedStreamingResponse,
    _storage_error,
)

REPRESENTATION = "packed-gzip-chapter-core-v1"
_CHUNK = 64 * 1024


@dataclass(frozen=True, repr=False)
class ChapterAdmission:
    read: EpubRead
    selection: ChapterCoreSelection
    controls: ChapterCoreProjectionControls
    context_key: str
    binding: str


def chapter_admission(
    read: EpubRead,
    *,
    deployment_id: str,
    requested_source_id: str,
    include_sentences: bool,
) -> ChapterAdmission:
    """Build an output-varying binding from a freshly admitted canonical snapshot."""
    if (
        read.chapter.resource.key != f"chapters/{read.indexed.chapter_index}"
        or read.chapter.resource.role != "chapter"
        or read.package.resource.key != "package"
        or read.package.resource.role != "package"
        or read.directory.resource.key != "resources"
        or read.directory.resource.role != "resource_manifest"
        or any(
            row.resource.media_type != "application/json"
            for row in (read.chapter, read.package, read.directory)
        )
    ):
        raise EpubCoreProjectionError()
    # Server fallback remains usable after edge delivery is disabled, when no
    # delivery settings are required. The public binding is deployment-neutral;
    # the internal shared-cache key remains explicitly deployment-scoped.
    context_binding = core_context_key(read, deployment_id="epub-core-binding-v1")
    context_key = (
        core_context_key(read, deployment_id=deployment_id)
        if deployment_id
        else context_binding
    )
    try:
        controls = ChapterCoreProjectionControls(
            artifact_key=read.chapter.revision,
            item_id=read.chapter.item_id,
            filename=read.indexed.filename,
            chapter_index=read.indexed.chapter_index,
            source_id=read.source_id,
            requested_source_id=requested_source_id,
            classification_sentence_count=read.indexed.classification_sentence_count,
            include_sentences=include_sentences,
        )
        selection = ChapterCoreSelection(
            item_id=read.chapter.item_id,
            variant="core-sentences" if include_sentences else "core",
            revision=read.chapter.revision,
            source_id=read.source_id,
            requested_source_id=requested_source_id,
        )
    except ValidationError:
        # This is an optional portable profile, not a supported-book limit.
        raise EpubCoreProjectionError(profile=True) from None
    identity = {
        "representation": REPRESENTATION,
        "context_binding": context_binding,
        "controls": controls.model_dump(mode="json"),
        "chapter": {
            "publication_id": read.chapter.publication_id,
            "object_size": read.chapter.object_size,
            "object_sha256": read.chapter.object_sha256,
            "resource": read.chapter.resource.model_dump(mode="json"),
        },
    }
    binding = hashlib.sha256(canonical_json_bytes(identity)).hexdigest()
    return ChapterAdmission(read, selection, controls, context_key, binding)


def projection_error(exc: EpubCoreProjectionError):
    # A profile refusal allows one independent server read. Corrupt input never
    # masquerades as this finite response or invites repair/fallback.
    return epub_error(exc.code, 422 if exc.profile else 502)


class _ContextBody:
    def __init__(self, files, admitted, deployment_id, recheck):
        self.files, self.admitted = files, admitted
        self.deployment_id, self.recheck = deployment_id, recheck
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
        finally:
            self.response = self.recheck = None

    async def _bytes(self):
        context = None
        try:
            context = await self.owners.enter_async_context(
                read_core_context(
                    self.files,
                    self.admitted.read,
                    deployment_id=self.deployment_id,
                )
            )
            # Includes current account epoch and exact maps/controls, on hits too.
            # Its short SQL phase completes before any response bytes are emitted.
            await self.recheck()
            self.response.headers["Content-Length"] = str(len(context.body))
            self.response.headers["ETag"] = f'"{context.sha256}"'
            self.response.headers["X-Lumora-Context-Key"] = self.admitted.context_key
            self.response.headers["X-Lumora-Context-Sha256"] = context.sha256
            for offset in range(0, len(context.body), _CHUNK):
                yield context.body[offset : offset + _CHUNK]
        except EpubCoreProjectionError as exc:
            discard_reader_failure_frames(exc)
            raise projection_error(exc) from None
        except Exception as exc:
            discard_reader_failure_frames(exc)
            raise _storage_error(exc) from None
        finally:
            context = None


def chapter_context_response(files, admitted, *, deployment_id, recheck):
    """Lazy context lease through last send/disconnect, not a detached Response copy."""
    body = _ContextBody(files, admitted, deployment_id, recheck)
    response = ManagedStreamingResponse(
        body,
        buffer_budget=files.read_cache,
        media_type="application/json",
        headers={
            "Cache-Control": "private, no-store",
            "Content-Encoding": "identity",
            "X-Content-Type-Options": "nosniff",
        },
    )
    body.response = response
    return response
