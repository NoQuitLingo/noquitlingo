from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from app.services.content.core.content_catalog_service import (
    EPUB_UNIT_INDEX_METADATA_FIELDS,
    EPUB_UNIT_METADATA_FIELDS,
    _build_valid_epub_articles,
    count_article_words,
)
from app.services.core.source_id import parse_source_id


class EpubIndexCandidateError(RuntimeError):
    """Base error for an invalid production EPUB index candidate."""


class EpubIndexSourceIdentityError(EpubIndexCandidateError):
    """The artifact, articles, or entries disagree about source identity."""


@dataclass(frozen=True)
class EpubIndexCandidate:
    """One validated EPUB projection, including diagnostics when entries are empty."""

    source_item_id: str
    article_count: int
    entries: tuple[dict[str, Any], ...]
    parse_quality_status: str | None
    parse_report: Mapping[str, Any]


def _project_epub_unit_index_entries(
    provider: Any,
    filename: str,
    *,
    articles: list[dict[str, Any]],
    provider_parse_report: Mapping[str, Any],
    include_migration_texts: bool = True,
) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    if not articles:
        # A parsed but empty artifact is an invalid candidate, not a missing
        # provider file. Keep its identity/parse report for the import boundary.
        return entries
    for article in _build_valid_epub_articles(
        provider,
        filename,
        include_index_metadata=True,
        articles_payload=articles,
        include_migration_texts=include_migration_texts,
    ):
        word_count = int(article.get("word_count") or count_article_words(article))
        article_parse_report = article.get("parse_report") or provider_parse_report
        parse_quality_status = article.get("parse_quality_status") or (
            article_parse_report.get("quality_status")
            if isinstance(article_parse_report, Mapping)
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
        for field in (*EPUB_UNIT_METADATA_FIELDS, *EPUB_UNIT_INDEX_METADATA_FIELDS):
            # Whole-book diagnostics belong on the candidate and SourceItem.
            # Persisting the same report on every unit amplifies one book-level
            # mapping into thousands of independent JSON objects in the database.
            if field != "epub_parse_report" and field in article:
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


def _artifact_source_item_id(
    provider: Any,
    filename: str,
    articles: list[dict[str, Any]],
) -> str:
    article_source_item_ids = {
        source_item_id
        for article in articles
        if (source_item_id := str(article.get("source_item_id") or "").strip())
    }
    if len(article_source_item_ids) > 1:
        raise EpubIndexSourceIdentityError(
            "EPUB articles came from multiple artifact source items"
        )
    source_item_id = (
        next(iter(article_source_item_ids))
        if article_source_item_ids
        else str(provider.get_book_id(filename) or "").strip()
    )
    if not source_item_id:
        raise EpubIndexSourceIdentityError(
            "EPUB index candidate has no artifact source item id"
        )
    return source_item_id


def build_epub_index_candidate(
    provider: Any, filename: str, *, include_migration_texts: bool = True
) -> EpubIndexCandidate:
    """Build and validate the production EPUB index projection."""

    indexing_loader = getattr(provider, "get_articles_for_indexing", None)
    raw_articles = (
        indexing_loader(filename)
        if callable(indexing_loader)
        else provider.get_articles(filename)
    )
    articles = [article for article in raw_articles if isinstance(article, dict)]
    source_item_id = _artifact_source_item_id(provider, filename, articles)
    provider_parse_report = (
        provider.get_parse_report(filename)
        if hasattr(provider, "get_parse_report")
        else {}
    )
    parse_report = (
        dict(provider_parse_report)
        if isinstance(provider_parse_report, Mapping)
        else {}
    )
    if not parse_report:
        parse_report = next(
            (
                dict(article_parse_report)
                for article in articles
                if isinstance(
                    (article_parse_report := article.get("parse_report")), Mapping
                )
                and article_parse_report
            ),
            {},
        )
    entries = _project_epub_unit_index_entries(
        provider,
        filename,
        articles=articles,
        provider_parse_report=parse_report,
        include_migration_texts=include_migration_texts,
    )
    for entry in entries:
        parsed = parse_source_id(str(entry.get("source_id") or ""))
        if (
            parsed is None
            or parsed.source_type != "epub"
            or parsed.item_id != source_item_id
        ):
            raise EpubIndexSourceIdentityError(
                "EPUB index entry source identity does not match its artifact"
            )

    parse_quality_status = parse_report.get("quality_status")
    if not isinstance(parse_quality_status, str):
        parse_quality_status = next(
            (
                str(article.get("parse_quality_status"))
                for article in articles
                if article.get("parse_quality_status")
            ),
            None,
        )
    return EpubIndexCandidate(
        source_item_id=source_item_id,
        article_count=sum(1 for article in articles if not article.get("is_toc")),
        entries=tuple(entries),
        parse_quality_status=parse_quality_status,
        parse_report=parse_report,
    )


def build_epub_artifact_index_candidate(
    artifact, *, filename: str, include_migration_texts: bool = False
) -> EpubIndexCandidate:
    """Project the already parsed artifact; no provider, discovery, or second parse."""
    from app.services.content_providers.epub.artifact import project_artifact_articles
    from app.services.content_providers.epub.article_metadata import (
        count_epub_article_sentences,
        split_epub_sentences,
    )

    class ArtifactView:
        # The existing index projection also serves legacy file providers. Supply
        # only its pure metadata operations, never construct a file provider/store.
        get_block_sentence_count = staticmethod(count_epub_article_sentences)
        split_sentences = staticmethod(split_epub_sentences)

        def get_articles(self, _):
            return project_artifact_articles(artifact, for_indexing=True)

        def get_book_id(self, _):
            return artifact.source_item_id

        def get_parse_report(self, _):
            return artifact.parse_report

    return build_epub_index_candidate(
        ArtifactView(), filename, include_migration_texts=include_migration_texts
    )


def build_epub_unit_index_entries(provider: Any, filename: str) -> list[dict[str, Any]]:
    """Compatibility wrapper for callers that only consume projected entries."""

    return list(build_epub_index_candidate(provider, filename).entries)
