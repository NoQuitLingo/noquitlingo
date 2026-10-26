from typing import Optional
from collections.abc import Sequence
import re

from fastapi import HTTPException
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.content_schemas import SourceType
from app.services.content_providers.epub.scratch import DiskText
from app.models.orm import (
    ContentProgress,
    SentenceReviewItem,
    SentenceLearningRecord,
)
from app.services.core.source_id import (
    EPUB_UNIT_MODEL_VERSION,
    build_epub_source_id as build_versioned_epub_source_id,
)
from app.services.learning.review_projection_service import (
    project_review_items_for_user,
)
from app.services.learning.progress_activity import progress_activity_at
from app.services.learning.sentence_study_projection import (
    latest_study_observation_clause,
)


EPUB_UNIT_METADATA_FIELDS = (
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

_WORD_RE = re.compile(r"[A-Za-z]+(?:['-][A-Za-z]+)?")


def count_article_words(article: dict, full_text: str | DiskText | None = None) -> int:
    value = full_text if full_text is not None else article.get("full_text") or ""
    if isinstance(value, DiskText) and any(part.strip() for part in value.value):
        # Scratch text parts are complete blocks joined by spaces, never
        # arbitrary byte chunks, so word boundaries cannot cross records.
        return sum(1 for part in value.value for _ in _WORD_RE.finditer(part))
    text = str(value)
    if not text.strip():
        sentences: list[str] = []
        for block in article.get("blocks") or []:
            if isinstance(block, dict):
                sentences.extend(str(item) for item in block.get("sentences") or [])
        text = " ".join(sentences)
    return sum(1 for _ in _WORD_RE.finditer(text))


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


def build_content_progress_payload(progress_row, progress_total: int) -> dict:
    total = max(int(progress_total or 0), 0)
    if not progress_row:
        return {"anchor": None, "current_index": 0, "total": total, "updated_at": None}

    anchor_index = max(int(getattr(progress_row, "anchor_index", 0) or 0), 0)
    current_index = min(anchor_index + 1, total) if total > 0 else 0
    updated_at = progress_activity_at(progress_row)
    return {
        "anchor": {
            "kind": getattr(progress_row, "anchor_kind", "sentence"),
            "index": anchor_index,
        },
        "current_index": current_index,
        "total": total,
        "updated_at": updated_at.isoformat() if updated_at else None,
    }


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
            "capabilities": build_article_capabilities(content_profile),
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


def _prepare_epub_articles(filename: str | None):
    from app.services.content_providers.epub_provider import EpubProvider

    provider = EpubProvider()
    if not filename:
        books = provider.list_books()
        if not books:
            return None, [], []
        filename = books[0].get("id") or books[0]["filename"]
    return (
        filename,
        _build_valid_epub_articles(provider, filename),
        provider.get_toc(filename),
    )


async def list_epub_articles_with_status(
    filename: Optional[str],
    user_id: str,
    db: AsyncSession,
) -> dict:
    """Read-route adapter; the caller releases earlier DB reads before file work."""
    try:
        filename, valid_articles, toc = await run_in_threadpool(
            _prepare_epub_articles, filename
        )
        if not valid_articles:
            return {
                "filename": filename,
                "total_articles": 0,
                "articles": [],
                "toc": toc,
            }

        source_ids = [article["source_id"] for article in valid_articles]

        study_stats_result = await db.execute(
            select(
                SentenceLearningRecord.source_id,
                func.count(SentenceLearningRecord.id).label("studied_count"),
                func.count(SentenceLearningRecord.id)
                .filter(SentenceLearningRecord.initial_response == "clear")
                .label("clear_count"),
                func.count(SentenceLearningRecord.id)
                .filter(SentenceLearningRecord.initial_response == "unclear")
                .label("unclear_count"),
                func.max(SentenceLearningRecord.sentence_index).label("max_index"),
                func.max(SentenceLearningRecord.updated_at).label("last_studied_at"),
            )
            .where(SentenceLearningRecord.user_id == user_id)
            .where(SentenceLearningRecord.source_id.in_(source_ids))
            .where(latest_study_observation_clause())
            .group_by(SentenceLearningRecord.source_id)
        )
        study_stats = {
            row.source_id: {
                "studied_count": row.studied_count or 0,
                "clear_count": row.clear_count or 0,
                "unclear_count": row.unclear_count or 0,
                "max_index": row.max_index,
                "last_studied_at": row.last_studied_at,
            }
            for row in study_stats_result.fetchall()
        }

        progress_rows_result = await db.execute(
            select(
                ContentProgress.source_id,
                ContentProgress.anchor_kind,
                ContentProgress.anchor_index,
                ContentProgress.last_activity_at,
            )
            .where(ContentProgress.user_id == user_id)
            .where(ContentProgress.source_type == SourceType.EPUB.value)
            .where(ContentProgress.source_id.in_(source_ids))
        )
        anchor_progress = {
            row.source_id: row for row in progress_rows_result.fetchall()
        }

        for article in valid_articles:
            source_id = article["source_id"]
            total_sentences = article["sentence_count"]
            progress_total = max(
                int(article.get("progress_total") or total_sentences or 0),
                0,
            )

            study = study_stats.get(
                source_id,
                {
                    "studied_count": 0,
                    "clear_count": 0,
                    "unclear_count": 0,
                    "max_index": None,
                    "last_studied_at": None,
                },
            )

            current_index = (
                (study["max_index"] + 1) if study["max_index"] is not None else 0
            )
            studied_count = study["studied_count"]
            progress_row = anchor_progress.get(source_id)
            content_progress = build_content_progress_payload(
                progress_row,
                progress_total,
            )
            progress_current = int(content_progress["current_index"])

            if progress_total > 0 and progress_current >= progress_total:
                status = "completed"
            elif progress_current > 0:
                status = "in_progress"
            else:
                status = "not_started"

            article["last_studied_at"] = (
                study["last_studied_at"].isoformat()
                if study["last_studied_at"]
                else None
            )
            article["study_progress"] = {
                "current_index": current_index,
                "total": total_sentences,
                "studied_count": studied_count,
                "clear_count": study["clear_count"],
                "unclear_count": study["unclear_count"],
            }
            article["content_progress"] = content_progress
            article["status"] = status

        return {
            "filename": filename,
            "total_articles": len(valid_articles),
            "toc": toc,
            "articles": valid_articles,
        }
    except HTTPException:
        raise
    except Exception as exc:
        import traceback

        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(exc))


async def get_article_status(
    filename: str,
    user_id: str,
    db: AsyncSession,
) -> dict:
    try:
        from app.services.content_providers.epub_provider import EpubProvider

        provider = EpubProvider()
        articles_payload = provider.get_articles(filename)
        if not articles_payload:
            raise HTTPException(status_code=404, detail=f"EPUB not found: {filename}")

        valid_articles = []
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
            source_id = f"epub:{filename}:{idx}"
            valid_articles.append(
                {
                    "index": idx,
                    "title": article.get("title", f"Chapter {idx + 1}"),
                    "source_id": source_id,
                    "sentence_count": sentence_count,
                    "progress_total": progress_total,
                    "content_profile": content_profile,
                    "progress_unit": progress_unit,
                    "capabilities": build_article_capabilities(content_profile),
                }
            )

        if not valid_articles:
            return {"filename": filename, "user_id": user_id, "articles": []}

        source_ids = [article["source_id"] for article in valid_articles]

        study_stats_result = await db.execute(
            select(
                SentenceLearningRecord.source_id,
                func.count(SentenceLearningRecord.id).label("studied_count"),
                func.count(SentenceLearningRecord.id)
                .filter(SentenceLearningRecord.initial_response == "clear")
                .label("clear_count"),
                func.count(SentenceLearningRecord.id)
                .filter(SentenceLearningRecord.initial_response == "unclear")
                .label("unclear_count"),
                func.max(SentenceLearningRecord.sentence_index).label("max_index"),
                func.max(SentenceLearningRecord.updated_at).label("last_studied_at"),
            )
            .where(SentenceLearningRecord.user_id == user_id)
            .where(SentenceLearningRecord.source_id.in_(source_ids))
            .where(latest_study_observation_clause())
            .group_by(SentenceLearningRecord.source_id)
        )
        study_stats = {
            row.source_id: {
                "studied_count": row.studied_count or 0,
                "clear_count": row.clear_count or 0,
                "unclear_count": row.unclear_count or 0,
                "max_index": row.max_index,
                "last_studied_at": row.last_studied_at,
            }
            for row in study_stats_result.fetchall()
        }

        progress_rows_result = await db.execute(
            select(
                ContentProgress.source_id,
                ContentProgress.anchor_kind,
                ContentProgress.anchor_index,
                ContentProgress.last_activity_at,
            )
            .where(ContentProgress.user_id == user_id)
            .where(ContentProgress.source_type == SourceType.EPUB.value)
            .where(ContentProgress.source_id.in_(source_ids))
        )
        anchor_progress = {
            row.source_id: row for row in progress_rows_result.fetchall()
        }

        review_items_result = await db.execute(
            select(SentenceReviewItem)
            .where(SentenceReviewItem.user_id == user_id)
            .where(SentenceReviewItem.source_id.in_(source_ids))
        )
        projected_review_items = await project_review_items_for_user(
            db,
            user_id,
            review_items_result.scalars().all(),
        )
        review_stats: dict[str, int] = {}
        for review_item, projection in projected_review_items:
            if not projection.queue_eligible:
                continue
            review_stats[review_item.source_id] = (
                review_stats.get(review_item.source_id, 0) + 1
            )

        articles = []
        for article in valid_articles:
            source_id = article["source_id"]
            total_sentences = article["sentence_count"]

            study = study_stats.get(
                source_id,
                {
                    "studied_count": 0,
                    "clear_count": 0,
                    "unclear_count": 0,
                    "max_index": None,
                    "last_studied_at": None,
                },
            )
            review_count = review_stats.get(source_id, 0)
            progress_total = max(
                int(article.get("progress_total") or total_sentences or 0),
                0,
            )
            progress_row = anchor_progress.get(source_id)
            content_progress = build_content_progress_payload(
                progress_row,
                progress_total,
            )
            progress_current = int(content_progress["current_index"])

            current_index = (
                (study["max_index"] + 1) if study["max_index"] is not None else 0
            )
            studied_count = study["studied_count"]

            if progress_total > 0 and progress_current >= progress_total:
                status = "completed"
            elif progress_current > 0:
                status = "in_progress"
            else:
                status = "not_started"

            articles.append(
                {
                    "index": article["index"],
                    "title": article["title"],
                    "source_id": source_id,
                    "sentence_count": total_sentences,
                    "content_profile": article["content_profile"],
                    "progress_unit": article["progress_unit"],
                    "capabilities": article["capabilities"],
                    "content_progress": content_progress,
                    "last_studied_at": (
                        study["last_studied_at"].isoformat()
                        if study["last_studied_at"]
                        else None
                    ),
                    "study_progress": {
                        "current_index": current_index,
                        "total": total_sentences,
                        "studied_count": studied_count,
                        "clear_count": study["clear_count"],
                        "unclear_count": study["unclear_count"],
                    },
                    "has_review_items": review_count > 0,
                    "status": status,
                }
            )

        return {"filename": filename, "user_id": user_id, "articles": articles}

    except HTTPException:
        raise
    except Exception as exc:
        import traceback

        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(exc))
