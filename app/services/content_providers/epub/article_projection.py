"""Compose EPUB wire data from verified, workspace-owned content spans.

All inputs, intermediate JSON and scratch handles stay in one blocking owner.
Only bundle output accepts caller-validated, separately admitted decorations;
core stays content-only. No account loading, SQL, provider discovery or HTTP
lifetime belongs here. Legacy text-only classification can use the exact
revision-bound indexed sentence count: the index owner's existing parser result,
not the flat wire count (zero when there are no blocks). The caller must supply
it for that case.
"""

from collections.abc import Mapping
from contextlib import closing
from dataclasses import dataclass
import json
from typing import Any
from app.language_core.material import restrict_learning
from app.language_core import resolve_language_context

from app.services.content.core.bundle_decorations import (
    BUNDLE_DECORATION_FIELDS,
    RESUME_METADATA_FIELDS,
)
from app.services.content_providers.epub.article_metadata import (
    EPUB_BUNDLE_METADATA_FIELDS,
    epub_capabilities,
)
from app.services.content_providers.epub.artifact_codec import (
    EpubArtifactCodecError,
    canonical_json_bytes,
)
from app.services.content_providers.epub.block_projection import (
    BlockFacts,
    inspect_article_blocks,
    project_article_blocks,
)
from app.services.content_providers.epub.fragment_index import JsonSpan
from app.services.content_providers.epub.image_projection import project_image_url_spans
from app.services.content_providers.epub.manifest_spans import (
    ManifestSpans,
    bind_article_descriptor,
    validate_manifest,
)
from app.services.content_providers.epub.package_spans import (
    PackageSpans,
    validate_package,
)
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
    collocation_eligible: bool
    content_language: str = "und"


def _normalized_control(value):
    """Match str(value or '').strip().lower() against small reader keywords.

    Non-string JSON values cannot spell one of those keywords. A huge whitespace
    suffix is tracked by a flag, never retained as a pending string.
    """
    if not isinstance(value, Ref):
        return value.strip().lower()
    if value.span.kind != "string":
        return None
    text = ""
    trailing = False
    with closing(value.index.string_chunks(value.span)) as chunks:
        for chunk in chunks:
            for char in chunk.lower():
                if char.isspace():
                    trailing = trailing or bool(text)
                elif trailing or len(text) == len("fixed_layout"):
                    return None
                else:
                    text += char
    return text


@dataclass(frozen=True)
class _ArticleInput:
    manifest: ManifestSpans
    package: PackageSpans
    title: JsonSpan
    full_text: JsonSpan
    source_id: str
    profile: str | Ref
    progress: str | Ref
    content_language: str

    @property
    def page_progress(self):
        return _equals(self.progress, "page")

    def facts(self, blocks: BlockFacts) -> ArticleFacts:
        return ArticleFacts(
            self.source_id,
            self.manifest.artifact_key,
            blocks.sentence_count,
            blocks.progress_total(
                progress_unit="page" if self.page_progress else "sentence",
                content_profile="fixed_layout"
                if _equals(self.profile, "fixed_layout")
                else "other",
            ),
            self.page_progress,
            resolve_language_context(self.content_language).learning_language
            is not None
            and _normalized_control(self.progress) not in {"page", "region"}
            and _normalized_control(self.profile)
            not in {"image_pages", "fixed_layout"},
            self.content_language,
        )


def _admit_article(
    directory,
    package,
    article,
    *,
    chapter_index,
    artifact_key,
    source_id,
    core,
    classification_sentence_count,
):
    manifest = validate_manifest(directory)
    context = validate_package(package)
    bind_article_descriptor(
        directory,
        manifest,
        article,
        chapter_index=chapter_index,
        artifact_key=artifact_key,
    )
    title = article.field(article.root, "title")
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
    progress = article.field(article.root, "progress_unit")
    progress = (
        Ref(article, progress)
        if _truthy(article, progress)
        else (
            "page"
            if _equals(profile, "fixed_layout") or _equals(profile, "image_pages")
            else "sentence"
        )
    )
    span = article.field(article.root, "content_language")
    language = _small(article, span) if span is not None else "und"
    if not isinstance(language, str):
        raise _invalid()
    return _ArticleInput(
        manifest, context, title, full_text, canonical_id, profile, progress, language
    )


def inspect_article(
    directory,
    package,
    article,
    *,
    chapter_index,
    artifact_key,
    source_id,
    classification_sentence_count=None,
) -> ArticleFacts:
    """Validate the bundle contract and count state facts, without output/TOC work.

    Complete canonical/context validation and exact descriptor binding still run.
    State uses authoritative indexed neighbors, so no rendered TOC is needed.
    """
    admitted = _admit_article(
        directory,
        package,
        article,
        chapter_index=chapter_index,
        artifact_key=artifact_key,
        source_id=source_id,
        core=False,
        classification_sentence_count=classification_sentence_count,
    )
    blocks = inspect_article_blocks(
        article,
        bundle_id=admitted.source_id,
        progress_unit="page" if admitted.page_progress else "sentence",
    )
    return admitted.facts(blocks)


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
    managed_item_id: int | None = None,
    decorations: Mapping[str, Any] | None = None,
) -> ArticleFacts:
    """Write a complete core or bundle and return only small facts.

    Indexes have already validated canonical syntax. This operation performs
    whole-context semantic validation and selected-article binding before final
    composition. Any exception leaves only caller-owned partial files. Nothing
    may be delivered until this call and the caller's final admission succeed.
    All intermediate writers must target distinct, readable private handles.
    Decorations must come from project_bundle_decorations; their input, normalized
    values and encoding remain covered by the caller's account reservation.
    """
    if core and decorations is not None:
        raise ValueError("core projection does not accept bundle decorations")
    decorations = {} if decorations is None else decorations
    if not isinstance(decorations, Mapping) or any(
        name not in BUNDLE_DECORATION_FIELDS and name != "metadata"
        for name in decorations
    ):
        raise ValueError("unexpected bundle decoration fields")
    resume_metadata = decorations.get("metadata", {})
    if not isinstance(resume_metadata, Mapping) or any(
        name not in RESUME_METADATA_FIELDS for name in resume_metadata
    ):
        raise ValueError("unexpected bundle decoration metadata")

    admitted = _admit_article(
        directory,
        package,
        article,
        chapter_index=chapter_index,
        artifact_key=artifact_key,
        source_id=source_id,
        core=core,
        classification_sentence_count=classification_sentence_count,
    )
    manifest, context = admitted.manifest, admitted.package
    title, full_text = admitted.title, admitted.full_text
    profile, progress = admitted.profile, admitted.progress
    canonical_id, page_progress = admitted.source_id, admitted.page_progress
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
    capabilities = restrict_learning(
        {"content_language": admitted.content_language, "capabilities": capabilities}
    )["capabilities"]
    image_urls = (
        project_image_url_spans(directory, manifest, article, item_id=managed_item_id)
        if managed_item_id is not None
        else None
    )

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
        if image_urls is not None:
            yield "image_delivery_urls", image_urls
        yield from resume_metadata.items()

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
            for name in BUNDLE_DECORATION_FIELDS:
                if name in decorations:
                    yield name, decorations[name]
                elif name in {"highlights", "study_highlights"}:
                    yield name, []

    output.value(Object(payload()))
    return admitted.facts(facts)
