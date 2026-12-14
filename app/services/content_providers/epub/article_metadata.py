"""Pure compatibility metadata policy shared by file and managed import paths."""

import re
from app.language_core.material import LANGUAGE_FIELDS

from app.content_contracts.content_schemas import BlockType
from app.services.content_providers.epub.document_parser import (
    normalize_text,
    split_sentence_spans,
)


EPUB_BUNDLE_METADATA_FIELDS = (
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
    "document_spans",
)


def epub_capabilities() -> dict[str, bool]:
    return {
        "has_catalog": True,
        "has_units": True,
        "has_text": True,
        "has_segments": True,
        "has_audio": False,
        "has_images": True,
        "has_timeline": False,
        "has_region_alignment": False,
        "supports_tts_fallback": True,
        "supports_highlight": True,
        "supports_sentence_study": True,
    }


def split_epub_sentences(text):
    normalized = normalize_text(text)
    normalized = re.sub(r"^([A-Z])\s+([A-Z]+)", r"\1\2", normalized)
    return [
        normalized[span.start : span.end] for span in split_sentence_spans(normalized)
    ]


def count_epub_article_sentences(article, *, split_sentences=split_epub_sentences):
    if "block_sentence_count" in article:
        return article["block_sentence_count"]
    blocks = article.get("blocks") or []
    if blocks:
        return sum(
            len(block.sentences or [])
            for block in blocks
            if block.type == BlockType.PARAGRAPH
        )
    return len(split_sentences(article.get("full_text", "")))
