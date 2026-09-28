"""Pure compatibility metadata policy shared by file and managed import paths."""

import re

from app.models.content.content_schemas import BlockType
from app.services.content_providers.epub.document_parser import (
    normalize_text,
    split_sentence_spans,
)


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
