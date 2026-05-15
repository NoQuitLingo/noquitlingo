from typing import Any

from app.services.content.content_catalog_service import _build_valid_epub_articles


def build_epub_unit_index_entries(provider: Any, filename: str) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    for article in _build_valid_epub_articles(provider, filename):
        entries.append(
            {
                "source_id": article["source_id"],
                "source_type": "epub",
                "unit_index": article["index"],
                "title": article["title"],
                "preview": article.get("preview"),
                "progress_unit": article["progress_unit"],
                "progress_total": article["progress_total"],
                "content_profile": article["content_profile"],
                "capabilities_json": dict(article.get("capabilities") or {}),
                "detail_json": {
                    "filename": filename,
                    "article_index": article["index"],
                    "sentence_count": article.get("sentence_count", 0),
                },
                "status": "active",
            }
        )
    return entries
