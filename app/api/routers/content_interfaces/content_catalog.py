from typing import Optional
import hashlib
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.content.content_schemas import SourceType
from app.models.orm import (
    ContentProgressCursor,
    ReadingSession,
    ReviewItem,
    SentenceLearningRecord,
)
from app.services.core.cache_service import cache_service
from app.services.content import source_subscription_service

router = APIRouter()


@router.get("/api/content/catalog/{source_type}")
async def get_content_catalog(
    source_type: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Return provider catalog for a source type."""
    if source_type != SourceType.EPUB.value:
        raise HTTPException(
            status_code=400, detail=f"Unsupported source_type: {source_type}"
        )

    allowed_filenames = (
        await source_subscription_service.list_accessible_epub_filenames(
            db, user_id=user_id
        )
    )
    allowed_hash = hashlib.sha1(
        "|".join(sorted(allowed_filenames)).encode("utf-8")
    ).hexdigest()[:12]
    cache_key = cache_service.namespaced(
        "content",
        "catalog",
        "u",
        user_id,
        "st",
        source_type,
        "allow",
        allowed_hash,
    )
    cached = await cache_service.get(cache_key)
    if cached is not None:
        return cached

    data = list_epub_books(allowed_filenames=allowed_filenames)
    response = {
        "source_type": source_type,
        "items": data.get("books", []),
    }
    await cache_service.set(cache_key, response, ttl_seconds=300)
    return response


@router.get("/api/content/units/{source_type}/{item_id}")
async def get_content_units(
    source_type: str,
    item_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Return units (chapters/articles/tracks) for a catalog item."""
    if source_type != SourceType.EPUB.value:
        raise HTTPException(
            status_code=400, detail=f"Unsupported source_type: {source_type}"
        )

    resolved = await source_subscription_service.resolve_user_accessible_epub_filename(
        db,
        user_id=user_id,
        item_reference=item_id,
    )
    if not resolved:
        raise HTTPException(status_code=404, detail="EPUB not found or not accessible")

    data = list_epub_articles(filename=resolved)
    return {
        "source_type": source_type,
        "item_id": resolved,
        "title": next(
            (
                item.get("title")
                for item in list_epub_books().get("books", [])
                if item.get("id") == resolved or item.get("filename") == resolved
            ),
            None,
        ),
        "total_units": data.get("total_articles", 0),
        "units": data.get("articles", []),
    }


@router.get("/api/content/units/{source_type}/{item_id}/with-status")
async def get_content_units_with_status(
    source_type: str,
    item_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Return units plus reading/study status for a catalog item."""
    if source_type != SourceType.EPUB.value:
        raise HTTPException(
            status_code=400, detail=f"Unsupported source_type: {source_type}"
        )

    resolved = await source_subscription_service.resolve_user_accessible_epub_filename(
        db,
        user_id=user_id,
        item_reference=item_id,
    )
    if not resolved:
        raise HTTPException(status_code=404, detail="EPUB not found or not accessible")

    content_ver = await cache_service.get_version("content", user_id)
    cache_key = cache_service.namespaced(
        "content",
        "units_status",
        "u",
        user_id,
        "ver",
        str(content_ver),
        "st",
        source_type,
        "item",
        resolved,
    )
    cached = await cache_service.get(cache_key)
    if cached is not None:
        return cached

    data = await list_epub_articles_with_status(
        filename=resolved, user_id=user_id, db=db
    )
    response = {
        "source_type": source_type,
        "item_id": resolved,
        "total_units": data.get("total_articles", 0),
        "units": data.get("articles", []),
    }
    await cache_service.set(cache_key, response, ttl_seconds=60)
    return response


def list_epub_books(allowed_filenames: Optional[set[str]] = None):
    """List all available EPUB books in the resources directory."""
    try:
        from app.services.content_providers.epub_provider import EpubProvider

        provider = EpubProvider()
        books = provider.list_books()

        if allowed_filenames is not None:
            books = [
                book
                for book in books
                if str(book.get("filename", "")).startswith("local/")
                or str(book.get("filename", "")) in allowed_filenames
            ]

        for book in books:
            item_id = book.get("id") or book.get("filename")
            cover_path = book.get("cover_path")
            if item_id and cover_path:
                encoded_path = quote(str(cover_path), safe="")
                book["thumbnail_url"] = (
                    f"/api/content/asset?source_id=epub:{item_id}:0&path={encoded_path}"
                )
            else:
                book["thumbnail_url"] = None

        return {"books": books}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


def list_epub_articles(filename: Optional[str] = None):
    """List all articles/chapters in an EPUB file."""
    try:
        from app.services.content_providers.epub_provider import EpubProvider

        provider = EpubProvider()

        if not filename:
            books = provider.list_books()
            if books:
                filename = books[0].get("id") or books[0]["filename"]
            else:
                return {"filename": None, "total_articles": 0, "articles": []}
        assert filename is not None

        articles_payload = provider.get_articles(filename)
        source_item_id = provider.get_book_id(filename) or filename
        if not articles_payload:
            raise HTTPException(status_code=404, detail=f"EPUB not found: {filename}")

        articles = []
        for i, article in enumerate(articles_payload):
            full_text = article.get("full_text", "")
            if article.get("is_toc"):
                continue

            sentence_count = provider.get_block_sentence_count(article)
            if sentence_count < 3:
                continue

            preview_sentences = provider.split_sentences(full_text)
            preview = (
                preview_sentences[0] if preview_sentences else full_text[:200] + "..."
            )

            articles.append(
                {
                    "index": i,
                    "title": article.get("title", f"Chapter {i + 1}"),
                    "preview": preview,
                    "source_id": f"epub:{source_item_id}:{i}",
                    "sentence_count": sentence_count,
                }
            )

        return {
            "filename": filename,
            "total_articles": len(articles),
            "articles": articles,
        }
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


async def list_epub_articles_with_status(
    filename: Optional[str] = None,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """List all units with their reading/study status in a single request."""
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

        articles_payload = provider.get_articles(filename)
        source_item_id = provider.get_book_id(filename) or filename
        if not articles_payload:
            raise HTTPException(status_code=404, detail=f"EPUB not found: {filename}")

        valid_articles = []
        for i, article in enumerate(articles_payload):
            if article.get("is_toc"):
                continue
            sentence_count = provider.get_block_sentence_count(article)
            if sentence_count < 3:
                continue

            full_text = article.get("full_text", "")
            preview_sentences = provider.split_sentences(full_text)
            preview = (
                preview_sentences[0] if preview_sentences else full_text[:200] + "..."
            )

            valid_articles.append(
                {
                    "index": i,
                    "title": article.get("title", f"Chapter {i + 1}"),
                    "preview": preview,
                    "source_id": f"epub:{source_item_id}:{i}",
                    "sentence_count": sentence_count,
                }
            )

        if not valid_articles:
            return {"filename": filename, "total_articles": 0, "articles": []}

        source_ids = [a["source_id"] for a in valid_articles]

        article_titles = [a["title"] for a in valid_articles]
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
            reading_index = min(reading_count, total_sentences)

            if (current_index >= total_sentences and studied_count > 0) or (
                total_sentences > 0
                and (reading_finished or reading_index >= total_sentences)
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
                "total": total_sentences,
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
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Get combined reading and study status for all articles in an EPUB."""
    try:
        from app.services.content_providers.epub_provider import EpubProvider

        provider = EpubProvider()

        articles_payload = provider.get_articles(filename)
        if not articles_payload:
            raise HTTPException(status_code=404, detail=f"EPUB not found: {filename}")

        valid_articles = []
        for i, article in enumerate(articles_payload):
            if article.get("is_toc"):
                continue
            sentence_count = provider.get_block_sentence_count(article)
            if sentence_count < 3:
                continue
            source_id = f"epub:{filename}:{i}"
            valid_articles.append(
                {
                    "index": i,
                    "title": article.get("title", f"Chapter {i + 1}"),
                    "source_id": source_id,
                    "sentence_count": sentence_count,
                }
            )

        if not valid_articles:
            return {"filename": filename, "user_id": user_id, "articles": []}

        source_ids = [a["source_id"] for a in valid_articles]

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
                    "reading_sessions": reading["count"],
                    "last_read": reading["last_read"].isoformat()
                    if reading["last_read"]
                    else None,
                    "last_studied_at": study["last_studied_at"].isoformat()
                    if study["last_studied_at"]
                    else None,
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
