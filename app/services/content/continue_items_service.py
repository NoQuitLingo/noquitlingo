from datetime import datetime
from typing import Any, Optional, cast
from urllib.parse import quote

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.content_schemas import SourceType
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastFeed,
    PodcastFeedSubscription,
)
from app.models.orm import ContentProgressCursor
from app.services.content.content_service import content_service
from app.services.content_providers.audiobook_provider import AudiobookProvider
from app.services.content_providers.epub_provider import EpubProvider
from app.services.core.source_id import parse_source_id


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


def _list_epub_books() -> list[dict[str, Any]]:
    provider = EpubProvider()
    books = provider.list_books()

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

    return books


def _book_maps() -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, Any]]]:
    books = _list_epub_books()
    by_id: dict[str, dict[str, Any]] = {}
    by_filename: dict[str, dict[str, Any]] = {}
    for book in books:
        item_id = book.get("id")
        filename = book.get("filename")
        if item_id:
            by_id[str(item_id)] = book
        if filename:
            by_filename[str(filename)] = book
    return by_id, by_filename


async def _build_epub_continue_items(
    db: AsyncSession,
    user_id: str,
) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    epub_result = await db.execute(
        select(ContentProgressCursor)
        .where(
            ContentProgressCursor.user_id == user_id,
            ContentProgressCursor.source_type == "epub",
            ContentProgressCursor.is_finished.is_(False),
        )
        .order_by(ContentProgressCursor.updated_at.desc())
        .limit(3)
    )
    epub_cursors = epub_result.scalars().all()
    if not epub_cursors:
        return items

    books_by_id, books_by_filename = _book_maps()
    epub_provider: EpubProvider | None = None
    try:
        provider = content_service.get_provider(SourceType.EPUB)
        if isinstance(provider, EpubProvider):
            epub_provider = provider
    except Exception:
        epub_provider = None

    article_title_cache: dict[str, dict[int, str]] = {}

    for epub_cursor in epub_cursors:
        if not epub_cursor.content_id:
            continue

        parsed = parse_source_id(epub_cursor.content_id)
        if not parsed or parsed.source_type != "epub":
            continue

        book = books_by_id.get(parsed.item_id) or books_by_filename.get(parsed.item_id)
        if not book:
            book = books_by_filename.get(str(epub_cursor.content_id))
        if not book:
            book = books_by_id.get(str(epub_cursor.content_id))
        if not book:
            book = books_by_filename.get(f"local/{parsed.item_id}")
        if not book:
            book = books_by_id.get(f"local/{parsed.item_id}")
        if not book:
            book = books_by_filename.get(parsed.item_id.removeprefix("local/"))
        if not book:
            continue

        mode = (
            "sentence_study" if epub_cursor.last_mode == "sentence_study" else "reading"
        )

        unit_label = f"Chapter {parsed.unit_index + 1}"
        unit_title: str | None = None
        if epub_provider:
            article_titles = article_title_cache.get(parsed.item_id)
            if article_titles is None:
                article_titles = {}
                articles = epub_provider.get_articles(parsed.item_id)
                for index, article in enumerate(articles):
                    title = str(article.get("title") or "").strip()
                    if title:
                        article_titles[index] = title
                article_title_cache[parsed.item_id] = article_titles
            unit_title = article_titles.get(parsed.unit_index)

        subtitle_prefix = (
            "Continue in Sentence Study"
            if mode == "sentence_study"
            else "Continue in Reading"
        )
        subtitle = (
            f"{subtitle_prefix} - {unit_label}: {unit_title}"
            if unit_title
            else f"{subtitle_prefix} - {unit_label}"
        )

        progress_percent: int | None = None
        if epub_cursor.duration_seconds > 0:
            ratio = epub_cursor.position_seconds / max(
                epub_cursor.duration_seconds, 1.0
            )
            progress_percent = int(max(0, min(100, round(ratio * 100))))

        items.append(
            {
                "id": f"epub:{epub_cursor.content_id}:{mode}",
                "source_type": "epub",
                "content_id": parsed.item_id,
                "source_id": epub_cursor.content_id,
                "mode": mode,
                "title": (book or {}).get("title") or f"EPUB {parsed.item_id}",
                "subtitle": subtitle,
                "cover_image_url": (book or {}).get("thumbnail_url"),
                "progress_percent": progress_percent,
                "updated_at": _iso(epub_cursor.updated_at),
                "path": (
                    f"/sentence-study?source_id={quote(epub_cursor.content_id, safe='')}"
                    if mode == "sentence_study"
                    else f"/reading?source_id={quote(epub_cursor.content_id, safe='')}"
                ),
                "source_collection_id": "reading",
                "source_card_id": f"epub:{parsed.item_id}",
            }
        )

    return items


async def _build_podcast_continue_item(
    db: AsyncSession,
    user_id: str,
) -> Optional[dict[str, Any]]:
    podcast_result = await db.execute(
        select(ContentProgressCursor)
        .where(
            ContentProgressCursor.user_id == user_id,
            ContentProgressCursor.source_type == "podcast",
            ContentProgressCursor.is_finished.is_(False),
        )
        .order_by(ContentProgressCursor.updated_at.desc())
        .limit(20)
    )

    podcast_cursor: ContentProgressCursor | None = None
    podcast_row: tuple[PodcastEpisode, PodcastFeed] | None = None

    for candidate_cursor in podcast_result.scalars().all():
        if not candidate_cursor.content_id:
            continue

        try:
            episode_id = int(candidate_cursor.content_id)
        except (TypeError, ValueError):
            continue

        row_result = await db.execute(
            select(PodcastEpisode, PodcastFeed)
            .join(PodcastFeed, PodcastEpisode.feed_id == PodcastFeed.id)
            .join(
                PodcastFeedSubscription,
                PodcastFeedSubscription.feed_id == PodcastFeed.id,
            )
            .where(
                PodcastEpisode.id == episode_id,
                PodcastFeedSubscription.user_id == user_id,
            )
        )
        row = row_result.first()
        if row is None:
            continue

        podcast_cursor = candidate_cursor
        podcast_row = row
        break

    if not podcast_cursor or not podcast_row:
        return None

    episode, feed = podcast_row
    mode = (
        "podcast_intensive"
        if podcast_cursor.last_mode == "podcast_intensive"
        else "podcast_normal"
    )

    progress_percent: int | None = None
    duration_base = (
        podcast_cursor.duration_seconds
        if podcast_cursor.duration_seconds > 0
        else float(episode.duration_seconds or 0)
    )
    if duration_base > 0:
        ratio = podcast_cursor.position_seconds / max(duration_base, 1.0)
        progress_percent = int(max(0, min(100, round(ratio * 100))))

    return {
        "id": f"podcast:{episode.id}",
        "source_type": "podcast",
        "content_id": str(episode.id),
        "source_id": f"podcast:{feed.id}",
        "mode": mode,
        "title": episode.title,
        "subtitle": (
            "Resume in Intensive Listening"
            if mode == "podcast_intensive"
            else "Resume in Podcast"
        ),
        "cover_image_url": episode.image_url or feed.image_url,
        "progress_percent": progress_percent,
        "position_seconds": podcast_cursor.position_seconds,
        "updated_at": _iso(podcast_cursor.updated_at),
        "path": (
            f"/player/podcast/{episode.id}"
            if mode == "podcast_intensive"
            else f"/podcast/feed/{feed.id}?resume_episode={episode.id}"
        ),
        "source_collection_id": "podcast",
        "source_card_id": f"podcast:{feed.id}",
    }


async def _build_audiobook_continue_item(
    db: AsyncSession,
    user_id: str,
) -> Optional[dict[str, Any]]:
    audiobook_result = await db.execute(
        select(ContentProgressCursor)
        .where(
            ContentProgressCursor.user_id == user_id,
            ContentProgressCursor.source_type == "audiobook",
            ContentProgressCursor.is_finished.is_(False),
        )
        .order_by(ContentProgressCursor.updated_at.desc())
        .limit(1)
    )
    audiobook_cursor = audiobook_result.scalar_one_or_none()
    if not audiobook_cursor or not audiobook_cursor.content_id:
        return None

    try:
        provider = content_service.get_provider(SourceType.AUDIOBOOK)
        if isinstance(provider, AudiobookProvider):
            audiobook_items = cast(AudiobookProvider, provider).list_audiobooks()
        else:
            audiobook_items = []
    except Exception:
        audiobook_items = []

    audiobook_meta = next(
        (
            item
            for item in audiobook_items
            if str(item.get("id")) == str(audiobook_cursor.content_id)
        ),
        None,
    )
    if not audiobook_meta:
        return None

    mode = (
        "audiobook_timeline"
        if audiobook_cursor.last_mode == "timeline"
        else "audiobook_casual"
    )
    path = (
        f"/player/audiobook/{quote(audiobook_cursor.content_id, safe='')}?track={audiobook_cursor.track_index}"
        if mode == "audiobook_timeline"
        else f"/audiobook/{quote(audiobook_cursor.content_id, safe='')}?track={audiobook_cursor.track_index}"
    )

    progress_percent: int | None = None
    if audiobook_cursor.duration_seconds > 0:
        ratio = audiobook_cursor.position_seconds / max(
            audiobook_cursor.duration_seconds,
            1.0,
        )
        progress_percent = int(max(0, min(100, round(ratio * 100))))

    return {
        "id": f"audiobook:{audiobook_cursor.content_id}",
        "source_type": "audiobook",
        "content_id": audiobook_cursor.content_id,
        "source_id": f"audiobook:{audiobook_cursor.content_id}",
        "mode": mode,
        "title": (audiobook_meta or {}).get("title")
        or f"Audiobook {audiobook_cursor.content_id}",
        "subtitle": (
            "Resume in timeline player"
            if mode == "audiobook_timeline"
            else "Resume in audiobook"
        ),
        "cover_image_url": (audiobook_meta or {}).get("cover_image_url"),
        "progress_percent": progress_percent,
        "updated_at": _iso(audiobook_cursor.updated_at),
        "path": path,
        "source_collection_id": "audiobook",
        "source_card_id": f"audiobook:{audiobook_cursor.content_id}",
    }


async def build_continue_items(
    db: AsyncSession,
    user_id: str,
) -> list[dict[str, Any]]:
    items = await _build_epub_continue_items(db=db, user_id=user_id)

    podcast_item = await _build_podcast_continue_item(db=db, user_id=user_id)
    if podcast_item:
        items.append(podcast_item)

    audiobook_item = await _build_audiobook_continue_item(db=db, user_id=user_id)
    if audiobook_item:
        items.append(audiobook_item)

    return items


def sort_continue_items(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    def _sort_key(item: dict[str, Any]) -> float:
        value = item.get("updated_at")
        if not value:
            return 0.0
        try:
            return datetime.fromisoformat(value).timestamp()
        except ValueError:
            return 0.0

    return sorted(items, key=_sort_key, reverse=True)
