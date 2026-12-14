"""Pure canonical EPUB-to-index projection shared by workers and read routes."""

from collections.abc import Sequence
from app.language_core import count_words
from app.language_core.material import LANGUAGE_FIELDS, restrict_learning
from app.services.content_providers.epub.scratch import DiskText
from app.services.core.source_id import (
    EPUB_UNIT_MODEL_VERSION,
    build_epub_source_id as build_versioned_epub_source_id,
)

EPUB_UNIT_METADATA_FIELDS = (
    *LANGUAGE_FIELDS,
    "unit_model_version",
    "href",
    "document_path",
    "spine_index",
    "physical_article_index",
    "toc_href",
    "start_fragment",
    "end_fragment",
    "split_strategy",
    "physical_sentence_start",
    "physical_sentence_end",
    "physical_sentence_count",
    "logical_sentence_start",
    "logical_sentence_end",
    "fallback_strategy",
    "source_file_title",
    "epub_parse_quality_status",
    "epub_parse_report",
    "document_spans",
)


EPUB_UNIT_INDEX_METADATA_FIELDS = (
    "artifact_key",
    "artifact_schema_version",
    "parser_schema_version",
    "document_schema_version",
    "index_schema_version",
    "sentence_anchor_digest",
    "previous_unit_model_version",
    "previous_sentence_anchor_map",
    "previous_sentence_anchor_pairs",
)


_EPUB_INTERNAL_SPAN_FIELDS = {
    "sentence_anchor_digest",
    "physical_document_sentence_anchor_digest",
    "physical_document_sentence_count",
    "previous_unit_model_version",
    "previous_sentence_anchor_map",
    "previous_sentence_anchor_pairs",
}


def count_article_words(article: dict, full_text: str | DiskText | None = None) -> int:
    value = full_text if full_text is not None else article.get("full_text") or ""
    if isinstance(value, DiskText) and any(part.strip() for part in value.value):
        # Scratch text parts are complete blocks joined by spaces, never
        # arbitrary byte chunks, so word boundaries cannot cross records.
        return sum(count_words(part) for part in value.value)
    text = str(value)
    if not text.strip():
        sentences: list[str] = []
        for block in article.get("blocks") or []:
            if isinstance(block, dict):
                sentences.extend(str(item) for item in block.get("sentences") or [])
        text = " ".join(sentences)
    return count_words(text)


def get_article_content_profile(article: dict, sentence_count: int) -> str:
    profile = article.get("content_profile")
    if profile in {"prose", "image_pages", "fixed_layout", "mixed"}:
        return profile

    has_images = bool(article.get("raw_images")) or any(
        str(block.get("type", "")) == "image"
        for block in article.get("blocks", [])
        if isinstance(block, dict)
    )
    if sentence_count >= 3:
        return "prose"
    if has_images:
        return "image_pages"
    return "mixed"


def get_article_progress_unit(content_profile: str) -> str:
    if content_profile == "image_pages":
        return "page"
    if content_profile == "fixed_layout":
        return "page"
    return "sentence"


def normalize_article_progress_unit(article: dict, content_profile: str) -> str:
    progress_unit = article.get("progress_unit") or get_article_progress_unit(
        content_profile
    )
    return "page" if progress_unit == "region" else progress_unit


def get_article_progress_total(
    article: dict, sentence_count: int, progress_unit: str | None = None
) -> int:
    if progress_unit == "sentence" or not progress_unit:
        return max(int(sentence_count or 0), 0)

    page_indexes = [
        int(block.get("page_index"))
        for block in article.get("blocks", [])
        if isinstance(block, dict)
        and block.get("page_index") is not None
        and str(block.get("page_index")).lstrip("-").isdigit()
    ]
    raw_images = article.get("raw_images")
    raw_image_count = len(raw_images) if isinstance(raw_images, list) else 0
    block_image_count = sum(
        1
        for block in article.get("blocks", [])
        if isinstance(block, dict) and str(block.get("type", "")) == "image"
    )
    dense_page_count = max(page_indexes) + 1 if page_indexes else 0
    image_page_count = max(dense_page_count, raw_image_count, block_image_count)
    if image_page_count > 0:
        return image_page_count
    if article.get("content_profile") == "fixed_layout":
        return 1
    return 0


def build_article_capabilities(content_profile: str) -> dict[str, bool]:
    supports_sentence_study = content_profile == "prose"
    return {
        "supports_sentence_study": supports_sentence_study,
    }


def should_include_article_unit(sentence_count: int, content_profile: str) -> bool:
    if sentence_count >= 3:
        return True
    return content_profile in {"image_pages", "fixed_layout"}


def build_article_preview(provider, article: dict, full_text: str) -> str:
    cached_preview = article.get("preview_sentence")
    if isinstance(cached_preview, str) and cached_preview.strip():
        return cached_preview

    full_text = str(full_text)
    preview_sentences = provider.split_sentences(full_text)
    return preview_sentences[0] if preview_sentences else full_text[:200] + "..."


def build_epub_source_id(source_item_id: str, article_index: int, article: dict) -> str:
    return build_versioned_epub_source_id(
        source_item_id,
        article_index,
        unit_model_version=int(
            article.get("unit_model_version") or EPUB_UNIT_MODEL_VERSION
        ),
    )


def _article_migration_sentence_texts(article: dict) -> list[str]:
    sentences: list[str] = []
    blocks = article.get("blocks")
    if not isinstance(blocks, Sequence) or isinstance(blocks, (str, bytes)):
        return sentences
    for block in blocks:
        block_sentences = (
            block.get("sentences")
            if isinstance(block, dict)
            else getattr(block, "sentences", None)
        )
        if not isinstance(block_sentences, list):
            continue
        sentences.extend(
            sentence.strip()
            for sentence in block_sentences
            if isinstance(sentence, str) and sentence.strip()
        )
    return sentences


def _build_valid_epub_articles(
    provider,
    filename: str,
    *,
    include_index_metadata: bool = False,
    articles_payload: list[dict] | None = None,
    include_migration_texts: bool = True,
) -> list[dict]:
    if articles_payload is None:
        articles_payload = provider.get_articles(filename)
    if not articles_payload:
        from fastapi import HTTPException

        raise HTTPException(status_code=404, detail=f"EPUB not found: {filename}")
    artifact_source_item_ids = {
        str(article.get("source_item_id") or "")
        for article in articles_payload
        if isinstance(article, dict) and article.get("source_item_id")
    }
    if len(artifact_source_item_ids) > 1:
        raise RuntimeError("EPUB articles came from multiple artifact source items")
    source_item_id = (
        next(iter(artifact_source_item_ids))
        if artifact_source_item_ids
        else provider.get_book_id(filename) or filename
    )

    valid_articles: list[dict] = []
    for idx, article in enumerate(articles_payload):
        if article.get("is_toc"):
            continue
        sentence_count = provider.get_block_sentence_count(article)
        content_profile = get_article_content_profile(article, sentence_count)
        progress_unit = normalize_article_progress_unit(article, content_profile)
        progress_total = get_article_progress_total(
            article, sentence_count, progress_unit
        )
        if not should_include_article_unit(sentence_count, content_profile):
            continue

        full_text = article.get("full_text", "")
        preview = build_article_preview(provider, article, full_text)
        word_count = count_article_words(article, full_text)

        payload = {
            "index": idx,
            "title": article.get("title", f"Chapter {idx + 1}"),
            "preview": preview,
            "source_id": build_epub_source_id(source_item_id, idx, article),
            "sentence_count": sentence_count,
            "word_count": word_count,
            "progress_total": progress_total,
            "content_profile": content_profile,
            "progress_unit": progress_unit,
            "capabilities": restrict_learning(
                {
                    "content_language": article.get("content_language"),
                    "capabilities": build_article_capabilities(content_profile),
                }
            )["capabilities"],
        }
        parse_report = article.get("parse_report")
        parse_quality_status = article.get("parse_quality_status")
        if parse_quality_status:
            payload["epub_parse_quality_status"] = parse_quality_status
        if isinstance(parse_report, dict) and parse_report:
            payload["epub_parse_report"] = parse_report
        for field in EPUB_UNIT_METADATA_FIELDS:
            if field in article:
                value = article.get(field)
                if (
                    field == "document_spans"
                    and not include_index_metadata
                    and isinstance(value, list)
                ):
                    value = [
                        {
                            key: item
                            for key, item in span.items()
                            if key not in _EPUB_INTERNAL_SPAN_FIELDS
                        }
                        for span in value
                        if isinstance(span, dict)
                    ]
                payload[field] = value
        if include_index_metadata:
            for field in EPUB_UNIT_INDEX_METADATA_FIELDS:
                if field in article:
                    payload[field] = article.get(field)
            if include_migration_texts:
                migration_sentence_texts = _article_migration_sentence_texts(article)
                if len(migration_sentence_texts) == sentence_count:
                    payload["_migration_sentence_texts"] = migration_sentence_texts
            # The final candidate crosses IPC and is persisted as JSON. This
            # includes anchors nested in document_spans, not just top-level maps.
            from app.services.content_providers.epub.artifact_codec import _json_value

            # Keep the already-materialized book report shared. Recursively
            # copying it here multiplies all document diagnostics by unit count.
            payload = {
                key: value if key == "epub_parse_report" else _json_value(value)
                for key, value in payload.items()
            }
        valid_articles.append(payload)
    return valid_articles
