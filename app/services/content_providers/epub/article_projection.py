"""Compose content-only EPUB wire data from verified, workspace-owned spans.

All inputs, intermediate JSON and scratch handles stay in one blocking owner.
No account state, SQL, provider discovery or HTTP lifetime belongs here. Legacy
text-only classification can use the exact revision-bound indexed sentence count;
that is the index owner's existing parser result, not the flat wire count (zero
when there are no blocks). The caller must supply it for that case.
"""

from contextlib import closing
from dataclasses import dataclass
import json

from app.services.content_providers.epub.article_metadata import (
    EPUB_BUNDLE_METADATA_FIELDS,
    epub_capabilities,
)
from app.services.content_providers.epub.artifact_codec import (
    EpubArtifactCodecError,
    canonical_json_bytes,
)
from app.services.content_providers.epub.block_projection import project_article_blocks
from app.services.content_providers.epub.manifest_spans import (
    bind_article_descriptor,
    validate_manifest,
)
from app.services.content_providers.epub.package_spans import validate_package
from app.services.content_providers.epub.span_json import (
    EncodedJson,
    JsonWriter,
    Object,
    Ref,
)
from app.services.content_providers.epub.toc_projection import project_toc
from app.services.core.source_id import EPUB_UNIT_MODEL_VERSION, build_epub_source_id


def _invalid():
    return EpubArtifactCodecError("invalid managed EPUB article projection")


def _small(index, span):
    if span.size > 16 * 1024 or span.kind in {"array", "object"}:
        raise _invalid()
    try:
        return json.loads(b"".join(index.raw_chunks(span)))
    except ValueError:
        raise _invalid() from None


def _equals(value, expected):
    if not isinstance(value, Ref):
        return value == expected
    encoded = canonical_json_bytes(expected)
    return (
        value.span.size == len(encoded)
        and b"".join(value.index.raw_chunks(value.span)) == encoded
    )


def _truthy(index, span):
    if span is None or span.kind == "null":
        return False
    if span.kind in {"array", "object"}:
        return bool(index.child_count(span))
    if span.kind == "string":
        return span.size > 2
    # Only nonzero canonical integers can exceed the finite-float repr bound.
    return span.size > 32 or bool(_small(index, span))


def _sentence_threshold(index, span):
    if span.kind not in {"number", "bool"}:
        raise _invalid()
    if span.size <= 32:
        return _small(index, span) >= 3
    with closing(index.raw_chunks(span)) as chunks:
        return not next(chunks).startswith(b"-")


def _profile(index, *, classification_sentence_count):
    declared = index.field(index.root, "content_profile")
    if _truthy(index, declared):
        return Ref(index, declared)
    raw_images = index.field(index.root, "raw_images")
    if raw_images is not None and raw_images.kind not in {"array", "object", "string"}:
        # The provider evaluates len(raw_images), even when prose wins.
        raise _invalid()
    count = index.field(index.root, "block_sentence_count")
    if count is not None:
        prose = _sentence_threshold(index, count)
    else:
        blocks = index.field(index.root, "blocks")
        if blocks is not None and blocks.kind == "array" and index.child_count(blocks):
            count = 0
            with closing(index.children(blocks)) as entries:
                for block in entries:
                    if block.kind != "object":
                        raise _invalid()
                    kind = index.field(block, "type")
                    if kind is None or not _equals(Ref(index, kind), "paragraph"):
                        continue
                    sentences = index.field(block, "sentences")
                    if sentences is not None:
                        if sentences.kind != "array":
                            raise _invalid()
                        count += index.child_count(sentences)
            prose = count >= 3
        else:
            # This is count_epub_article_sentences' normalized full-text fallback,
            # already persisted by the same index build. It must not be replaced
            # by the zero block/wire sentence count or an arbitrary preview scan.
            if (
                type(classification_sentence_count) is not int
                or classification_sentence_count < 0
            ):
                raise _invalid()
            prose = classification_sentence_count >= 3
    return (
        "prose" if prose else "image_pages" if _truthy(index, raw_images) else "mixed"
    )


@dataclass(frozen=True)
class ArticleFacts:
    source_id: str
    core_revision: str
    sentence_count: int
    progress_total: int
    page_progress: bool


def project_article(
    directory,
    package,
    article,
    *,
    filename: str,
    chapter_index: int,
    artifact_key: str,
    source_id: str,
    requested_source_id: str,
    core: bool,
    output: JsonWriter,
    blocks: JsonWriter,
    sentences: JsonWriter | None,
    toc: JsonWriter,
    path_scratch,
    maximum_path_bytes: int,
    classification_sentence_count: int | None = None,
) -> ArticleFacts:
    """Write a complete core or undecorated bundle and return only small facts.

    Indexes have already validated canonical syntax. This operation performs
    whole-context semantic validation and selected-article binding before final
    composition. Any exception leaves only caller-owned partial files. Nothing
    may be delivered until this call and the caller's final admission succeed.
    All intermediate writers must target distinct, readable private handles.
    """
    manifest = validate_manifest(directory)
    context = validate_package(package)
    bind_article_descriptor(
        directory,
        manifest,
        article,
        chapter_index=chapter_index,
        artifact_key=artifact_key,
    )
    title = article.field(article.root, "title")  # Binding required a string title.
    full_text = article.field(article.root, "full_text")
    if full_text is None or full_text.kind not in (
        {"string"} if core else {"string", "null"}
    ):
        raise _invalid()
    version = article.field(article.root, "unit_model_version")
    version_number = _small(article, version) if version is not None else None
    canonical_id = build_epub_source_id(
        manifest.source_item_id,
        chapter_index,
        unit_model_version=int(version_number or EPUB_UNIT_MODEL_VERSION),
    )
    if canonical_id != source_id:
        raise _invalid()
    profile = _profile(
        article, classification_sentence_count=classification_sentence_count
    )
    fixed_layout = _equals(profile, "fixed_layout")
    progress = article.field(article.root, "progress_unit")
    progress = (
        Ref(article, progress)
        if _truthy(article, progress)
        else ("page" if fixed_layout or _equals(profile, "image_pages") else "sentence")
    )
    page_progress = _equals(progress, "page")
    facts = project_article_blocks(
        article,
        bundle_id=canonical_id,
        progress_unit="page" if page_progress else "sentence",
        blocks=blocks,
        sentences=sentences,
        core=core,
    )
    project_toc(
        directory,
        manifest,
        package,
        context,
        output=toc,
        path_scratch=path_scratch,
        maximum_path_bytes=maximum_path_bytes,
    )
    capabilities = epub_capabilities()
    capabilities["supports_sentence_study"] = _equals(profile, "prose")

    def metadata():
        yield from (
            ("filename", filename),
            ("source_item_id", manifest.source_item_id),
            ("chapter_index", chapter_index),
            ("total_chapters", manifest.article_count),
            ("content_profile", profile),
            ("progress_unit", progress),
            ("toc", EncodedJson(toc.destination, toc.size)),
            ("capabilities", capabilities),
            ("has_stable_anchors", True),
            ("anchor_version", 1),
            ("artifact_key", artifact_key),
        )
        for name in (
            "artifact_schema_version",
            "parser_schema_version",
            "document_schema_version",
            "index_schema_version",
        ):
            span = article.field(article.root, name)
            yield name, Ref(article, span) if span is not None else None
        for name in EPUB_BUNDLE_METADATA_FIELDS:
            span = article.field(article.root, name)
            if span is not None:
                yield name, Ref(article, span)

    def payload():
        if core:
            yield "requested_source_id", requested_source_id
        yield "id", canonical_id
        yield "source_type", "epub"
        if core:
            yield "core_revision", artifact_key
        yield "title", Ref(article, title)
        yield "full_text", Ref(article, full_text)
        yield "sentence_count", facts.sentence_count
        yield "blocks", EncodedJson(blocks.destination, blocks.size)
        if sentences is not None:
            yield "sentences", EncodedJson(sentences.destination, sentences.size)
        yield "metadata", Object(metadata())
        if not core:
            yield "highlights", []
            yield "study_highlights", []

    output.value(Object(payload()))
    return ArticleFacts(
        canonical_id,
        artifact_key,
        facts.sentence_count,
        facts.progress_total(
            progress_unit="page" if page_progress else "sentence",
            content_profile="fixed_layout" if fixed_layout else "other",
        ),
        page_progress,
    )
