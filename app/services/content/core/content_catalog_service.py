from app.services.content.core.epub_article_projection import (
    EPUB_UNIT_METADATA_FIELDS as EPUB_UNIT_METADATA_FIELDS,
    EPUB_UNIT_INDEX_METADATA_FIELDS as EPUB_UNIT_INDEX_METADATA_FIELDS,
    _EPUB_INTERNAL_SPAN_FIELDS as _EPUB_INTERNAL_SPAN_FIELDS,
    _WORD_RE as _WORD_RE,
    count_article_words as count_article_words,
    get_article_content_profile as get_article_content_profile,
    get_article_progress_unit as get_article_progress_unit,
    normalize_article_progress_unit as normalize_article_progress_unit,
    get_article_progress_total as get_article_progress_total,
    build_article_capabilities as build_article_capabilities,
    should_include_article_unit as should_include_article_unit,
    build_article_preview as build_article_preview,
    build_epub_source_id as build_epub_source_id,
    _article_migration_sentence_texts as _article_migration_sentence_texts,
    _build_valid_epub_articles as _build_valid_epub_articles,
)
from typing import Optional

from fastapi import HTTPException
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.content_schemas import SourceType
from app.models.orm import (
    ContentProgress,
    ReadingReviewTarget,
    ReviewSchedule,
    UserMasteredLexicalItem,
    SentenceLearningRecord,
)
from app.services.learning.progress_activity import progress_activity_at
from app.services.learning.sentence_study_projection import (
    latest_study_observation_clause,
)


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


def reading_unit_progress_status(progress_row, current: int, total: int) -> str:
    if getattr(progress_row, "is_completed", False) or (total > 0 and current >= total):
        return "completed"
    return "in_progress" if current > 0 else "not_started"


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

            status = reading_unit_progress_status(
                progress_row, progress_current, progress_total
            )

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

        mastered_target = (
            select(UserMasteredLexicalItem.id)
            .where(
                UserMasteredLexicalItem.user_id == user_id,
                UserMasteredLexicalItem.item_type == ReadingReviewTarget.kind,
                UserMasteredLexicalItem.canonical_text
                == ReadingReviewTarget.lexical_key,
            )
            .correlate(ReadingReviewTarget)
            .exists()
        )
        review_counts = await db.execute(
            select(ReadingReviewTarget.source_id, func.count())
            .join(ReviewSchedule, ReviewSchedule.id == ReadingReviewTarget.schedule_id)
            .where(
                ReadingReviewTarget.user_id == user_id,
                ReadingReviewTarget.material_status == "canonical",
                ReadingReviewTarget.source_id.in_(source_ids),
                ReviewSchedule.status == "active",
                ~mastered_target,
            )
            .group_by(ReadingReviewTarget.source_id)
        )
        review_stats = dict(review_counts.all())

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

            status = reading_unit_progress_status(
                progress_row, progress_current, progress_total
            )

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
