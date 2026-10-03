"""Detached chapter selection and binding for optional ticket delivery.

No account admission lives here. The App delivery owner supplies fresh SQL fences;
content bindings describe immutable inputs, never a completed response's ETag.
"""

from dataclasses import dataclass
import hashlib

from pydantic import ValidationError

from app.models.content.content_delivery_schemas import (
    ChapterCoreProjectionControls,
    ChapterCoreSelection,
)
from app.services.content.core.canonical_json_stream import canonical_json_bytes
from app.services.content.reading.epub_delivery_context import (
    core_context_key,
)
from app.services.content.reading.epub_delivery_projection import (
    EpubCoreProjectionError,
)
from app.services.content.reading.managed_epub_read import EpubRead, epub_error

REPRESENTATION = "packed-gzip-chapter-core-v1"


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
