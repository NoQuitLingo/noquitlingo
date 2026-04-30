from typing import Optional
import hashlib

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.content_schemas import SourceType
from app.models.orm import (
    ContentProgressCursor,
    ReadingSession,
    ReviewItem,
    SentenceLearningRecord,
)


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


def get_article_progress_total(
    article: dict, sentence_count: int, progress_unit: str | None = None
) -> int:
    if progress_unit == "sentence" or not progress_unit:
        return max(int(sentence_count or 0), 0)

    raw_images = article.get("raw_images")
    raw_image_count = len(raw_images) if isinstance(raw_images, list) else 0
    block_image_count = sum(
        1
        for block in article.get("blocks", [])
        if isinstance(block, dict) and str(block.get("type", "")) == "image"
    )
    return max(int(sentence_count or 0), raw_image_count, block_image_count, 0)


def build_article_capabilities(content_profile: str) -> dict[str, bool]:
    supports_sentence_study = content_profile == "prose"
    return {
        "supports_sentence_study": supports_sentence_study,
    }


def should_include_article_unit(sentence_count: int, content_profile: str) -> bool:
    if sentence_count >= 3:
        return True
    return content_profile in {"image_pages", "fixed_layout"}


def _build_valid_epub_articles(provider, filename: str) -> list[dict]:
    articles_payload = provider.get_articles(filename)
    source_item_id = provider.get_book_id(filename) or filename
    if not articles_payload:
        raise HTTPException(status_code=404, detail=f"EPUB not found: {filename}")

    valid_articles: list[dict] = []
    for idx, article in enumerate(articles_payload):
        if article.get("is_toc"):
            continue
        sentence_count = provider.get_block_sentence_count(article)
        content_profile = get_article_content_profile(article, sentence_count)
        progress_unit = article.get("progress_unit") or get_article_progress_unit(
            content_profile
        )
        progress_total = get_article_progress_total(
            article, sentence_count, progress_unit
        )
        if not should_include_article_unit(sentence_count, content_profile):
            continue

        full_text = article.get("full_text", "")
        preview_sentences = provider.split_sentences(full_text)
        preview = preview_sentences[0] if preview_sentences else full_text[:200] + "..."

        valid_articles.append(
            {
                "index": idx,
                "title": article.get("title", f"Chapter {idx + 1}"),
                "preview": preview,
                "source_id": f"epub:{source_item_id}:{idx}",
                "sentence_count": sentence_count,
                "progress_total": progress_total,
                "content_profile": content_profile,
                "progress_unit": progress_unit,
                "capabilities": build_article_capabilities(content_profile),
            }
        )
    return valid_articles


async def list_epub_articles_with_status(
    filename: Optional[str],
    user_id: str,
    db: AsyncSession,
) -> dict:
    try:
        from app.services.content.content_analysis import content_analysis_service
        from app.services.content_providers.epub_provider import EpubProvider

        provider = EpubProvider()

        if not filename:
            books = provider.list_books()
            if books:
                filename = books[0].get("id") or books[0]["filename"]
            else:
                return {"filename": None, "total_articles": 0, "articles": []}
        assert filename is not None

        valid_articles = _build_valid_epub_articles(provider, filename)
        if not valid_articles:
            return {"filename": filename, "total_articles": 0, "articles": []}

        source_ids = [article["source_id"] for article in valid_articles]

        article_titles = [article["title"] for article in valid_articles]
        overviews = await content_analysis_service.get_cached_overviews(article_titles)
        title_to_hash = {
            title: hashlib.md5(title.encode("utf-8")).hexdigest()
            for title in article_titles
        }

        reading_stats_result = await db.execute(
            select(
                ReadingSession.source_id,
                func.count(ReadingSession.id).label("session_count"),
                func.max(ReadingSession.ended_at).label("last_read"),
            )
            .where(ReadingSession.user_id == user_id)
            .where(ReadingSession.source_id.in_(source_ids))
            .group_by(ReadingSession.source_id)
        )
        reading_stats = {
            row.source_id: {"count": row.session_count, "last_read": row.last_read}
            for row in reading_stats_result.fetchall()
        }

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

        cursor_rows_result = await db.execute(
            select(
                ContentProgressCursor.content_id,
                ContentProgressCursor.position_seconds,
                ContentProgressCursor.is_finished,
            )
            .where(ContentProgressCursor.user_id == user_id)
            .where(ContentProgressCursor.source_type == SourceType.EPUB.value)
            .where(ContentProgressCursor.content_id.in_(source_ids))
        )
        cursor_progress = {
            row.content_id: {
                "current_index": max(int(float(row.position_seconds or 0.0)), 0),
                "is_finished": bool(row.is_finished),
            }
            for row in cursor_rows_result.fetchall()
        }

        for article in valid_articles:
            source_id = article["source_id"]
            total_sentences = article["sentence_count"]
            progress_total = max(
                int(article.get("progress_total") or total_sentences or 0),
                0,
            )

            reading = reading_stats.get(source_id, {"count": 0, "last_read": None})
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
            reading_cursor = cursor_progress.get(
                source_id,
                {"current_index": 0, "is_finished": False},
            )
            reading_count = reading_cursor["current_index"]
            reading_finished = reading_cursor["is_finished"]
            reading_index = min(reading_count, progress_total)

            if (current_index >= total_sentences and studied_count > 0) or (
                progress_total > 0
                and (reading_finished or reading_index >= progress_total)
            ):
                status = "completed"
            elif studied_count > 0 or reading_index > 0:
                status = "in_progress"
            elif reading["count"] > 0:
                status = "read"
            else:
                status = "new"

            article["reading_sessions"] = reading["count"]
            article["last_read"] = (
                reading["last_read"].isoformat() if reading["last_read"] else None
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
            article["reading_progress"] = {
                "current_index": reading_index,
                "total": progress_total,
            }
            article["status"] = status

            title_hash = title_to_hash.get(article["title"])
            if title_hash and title_hash in overviews:
                overview = overviews[title_hash]
                article["topics"] = overview["key_topics"]
                article["difficulty_hint"] = overview["difficulty_hint"]
            else:
                article["topics"] = []
                article["difficulty_hint"] = ""

        return {
            "filename": filename,
            "total_articles": len(valid_articles),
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
            progress_unit = article.get("progress_unit") or get_article_progress_unit(
                content_profile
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
                    "content_profile": content_profile,
                    "progress_unit": progress_unit,
                    "capabilities": build_article_capabilities(content_profile),
                }
            )

        if not valid_articles:
            return {"filename": filename, "user_id": user_id, "articles": []}

        source_ids = [article["source_id"] for article in valid_articles]

        reading_stats_result = await db.execute(
            select(
                ReadingSession.source_id,
                func.count(ReadingSession.id).label("session_count"),
                func.max(ReadingSession.ended_at).label("last_read"),
            )
            .where(ReadingSession.user_id == user_id)
            .where(ReadingSession.source_id.in_(source_ids))
            .group_by(ReadingSession.source_id)
        )
        reading_stats = {
            row.source_id: {"count": row.session_count, "last_read": row.last_read}
            for row in reading_stats_result.fetchall()
        }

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

        review_stats_result = await db.execute(
            select(
                ReviewItem.source_id,
                func.count(ReviewItem.id).label("review_count"),
            )
            .where(ReviewItem.user_id == user_id)
            .where(ReviewItem.source_id.in_(source_ids))
            .group_by(ReviewItem.source_id)
        )
        review_stats = {
            row.source_id: row.review_count for row in review_stats_result.fetchall()
        }

        articles = []
        for article in valid_articles:
            source_id = article["source_id"]
            total_sentences = article["sentence_count"]

            reading = reading_stats.get(source_id, {"count": 0, "last_read": None})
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

            current_index = (
                (study["max_index"] + 1) if study["max_index"] is not None else 0
            )
            studied_count = study["studied_count"]

            if current_index >= total_sentences and studied_count > 0:
                status = "completed"
            elif studied_count > 0:
                status = "in_progress"
            elif reading["count"] > 0:
                status = "read"
            else:
                status = "new"

            articles.append(
                {
                    "index": article["index"],
                    "title": article["title"],
                    "source_id": source_id,
                    "sentence_count": total_sentences,
                    "content_profile": article["content_profile"],
                    "progress_unit": article["progress_unit"],
                    "capabilities": article["capabilities"],
                    "reading_sessions": reading["count"],
                    "last_read": reading["last_read"].isoformat()
                    if reading["last_read"]
                    else None,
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
