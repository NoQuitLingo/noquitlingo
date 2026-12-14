"""Pure one-article EPUB bundle projection over decoded, admitted inputs."""

from collections.abc import Mapping
from typing import Any
from app.language_core.material import restrict_learning

from app.models.content.content_schemas import (
    BlockType,
    ContentBlock,
    ContentBundle,
    SourceType,
)
from app.services.content.core.content_catalog_service import (
    build_article_capabilities,
    get_article_progress_unit,
)
from app.services.content_providers.epub.article_metadata import (
    EPUB_BUNDLE_METADATA_FIELDS,
    count_epub_article_sentences,
    epub_capabilities,
)
from app.services.content_providers.epub.logical_units import classify_content_profile
from app.services.core.source_id import EPUB_UNIT_MODEL_VERSION, build_epub_source_id


def assign_epub_stable_anchors(
    blocks: list[ContentBlock],
    bundle_id: str,
    progress_unit: str = "sentence",
) -> list[ContentBlock]:
    """Assign anchors in place; bundle projection supplies deep-copied blocks."""
    page_index = 0
    for block_index, block in enumerate(blocks):
        block.block_id = f"b{block_index}"
        block.anchor_id = f"{bundle_id}#{block.block_id}"
        if progress_unit == "page" and block.type == BlockType.IMAGE:
            block.page_index = page_index
            page_index += 1
    return blocks


def project_epub_bundle(
    article: Mapping[str, Any],
    *,
    filename: str,
    source_item_id: str,
    chapter_index: int,
    total_chapters: int,
    toc: list[dict[str, Any]],
    classification_sentence_count: int | None = None,
) -> ContentBundle:
    """Project a decoded article without file access or provider discovery.

    TOC and source identity are already resolved by the caller. Optional pinned
    sentence-count evidence replaces only the legacy full-text classification
    fallback, never declared counts, nonempty blocks, or wire sentence contents.
    """
    if not isinstance(chapter_index, int):
        raise TypeError("Chapter index must be an integer")
    if chapter_index < 0 or chapter_index >= total_chapters:
        raise IndexError(
            f"Chapter index {chapter_index} out of range (Total: {total_chapters})"
        )

    content_profile = article.get("content_profile")
    if not content_profile:
        if (
            classification_sentence_count is not None
            and "block_sentence_count" not in article
            and not article.get("blocks")
        ):
            if (
                type(classification_sentence_count) is not int
                or classification_sentence_count < 0
            ):
                raise ValueError("Classification sentence count must be nonnegative")
            sentence_count = classification_sentence_count
        else:
            sentence_count = count_epub_article_sentences(article)
        content_profile = classify_content_profile(
            sentence_count=sentence_count,
            image_count=len(article.get("raw_images", [])),
        )
    progress_unit = article.get("progress_unit") or get_article_progress_unit(
        content_profile
    )
    capabilities = epub_capabilities()
    capabilities.update(build_article_capabilities(content_profile))

    bundle_id = build_epub_source_id(
        source_item_id,
        chapter_index,
        unit_model_version=int(
            article.get("unit_model_version") or EPUB_UNIT_MODEL_VERSION
        ),
    )
    blocks = assign_epub_stable_anchors(
        [block.model_copy(deep=True) for block in article.get("blocks") or []],
        bundle_id,
        progress_unit,
    )
    metadata = {
        "filename": filename,
        "source_item_id": source_item_id,
        "chapter_index": chapter_index,
        "total_chapters": total_chapters,
        "content_profile": content_profile,
        "progress_unit": progress_unit,
        "toc": toc,
        "capabilities": capabilities,
        "has_stable_anchors": True,
        "anchor_version": 1,
        "artifact_key": article.get("artifact_key"),
        "artifact_schema_version": article.get("artifact_schema_version"),
        "parser_schema_version": article.get("parser_schema_version"),
        "document_schema_version": article.get("document_schema_version"),
        "index_schema_version": article.get("index_schema_version"),
    }
    for field in EPUB_BUNDLE_METADATA_FIELDS:
        if field in article:
            metadata[field] = article.get(field)

    return ContentBundle(
        id=bundle_id,
        source_type=SourceType.EPUB,
        title=article["title"],
        full_text=article["full_text"],
        blocks=blocks,
        language=metadata.get("content_language") or "und",
        metadata=restrict_learning(metadata),
    )
