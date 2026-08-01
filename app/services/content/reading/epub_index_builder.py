from typing import Any

from app.services.content.core.content_catalog_service import (
    EPUB_UNIT_INDEX_METADATA_FIELDS,
    EPUB_UNIT_METADATA_FIELDS,
    _build_valid_epub_articles,
    count_article_words,
)


def build_epub_unit_index_entries(provider: Any, filename: str) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    provider_parse_report = (
        provider.get_parse_report(filename)
        if hasattr(provider, "get_parse_report")
        else {}
    )
    for article in _build_valid_epub_articles(
        provider,
        filename,
        include_index_metadata=True,
    ):
        word_count = int(article.get("word_count") or count_article_words(article))
        article_parse_report = article.get("parse_report") or provider_parse_report
        parse_quality_status = article.get("parse_quality_status") or (
            article_parse_report.get("quality_status")
            if isinstance(article_parse_report, dict)
            else None
        )
        detail_json = {
            "filename": filename,
            "article_index": article["index"],
            "sentence_count": article.get("sentence_count", 0),
            "word_count": word_count,
        }
        if parse_quality_status:
            detail_json["epub_parse_quality_status"] = parse_quality_status
        if isinstance(article_parse_report, dict) and article_parse_report:
            detail_json["epub_parse_report"] = article_parse_report
        for field in (*EPUB_UNIT_METADATA_FIELDS, *EPUB_UNIT_INDEX_METADATA_FIELDS):
            if field in article:
                detail_json[field] = article.get(field)
        entry = {
            "source_id": article["source_id"],
            "source_type": "epub",
            "unit_index": article["index"],
            "title": article["title"],
            "preview": article.get("preview"),
            "progress_unit": article["progress_unit"],
            "progress_total": article["progress_total"],
            "word_count": word_count,
            "content_profile": article["content_profile"],
            "capabilities_json": dict(article.get("capabilities") or {}),
            "detail_json": detail_json,
            "status": "active",
        }
        migration_sentence_texts = article.get("_migration_sentence_texts")
        if isinstance(migration_sentence_texts, list):
            entry["_migration_sentence_texts"] = list(migration_sentence_texts)
        entries.append(entry)
    return entries
