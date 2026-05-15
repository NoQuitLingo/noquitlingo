import re
from datetime import datetime
from typing import Any, Optional, cast
from urllib.parse import quote

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastFeed,
    PodcastFeedSubscription,
)
from app.models.content.content_schemas import SourceType
from app.models.orm import ContentProgress, ContentProgressCursor
from app.services.content import content_catalog_service
from app.services.content.content_service import content_service
from app.services.content.podcast_progress_service import (
    PODCAST_END_EPSILON_SECONDS,
    calculate_progress_percent,
)
from app.services.content_providers.audiobook_provider import AudiobookProvider
from app.services.content_providers.comic.provider import ComicProvider
from app.services.content_providers.epub_provider import EpubProvider
from app.core.datetime_utils import parse_datetime_string
from app.services.core.source_id import parse_source_id


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


def _podcast_activity_at(progress: PodcastEpisodeProgress) -> datetime | None:
    return progress.last_synced_at or progress.created_at or progress.updated_at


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


def _clean_epub_chapter_title(value: Any, unit_index: int) -> str | None:
    if not isinstance(value, str):
        return None

    title = value.strip()
    if not title:
        return None

    fallback = f"Chapter {unit_index + 1}"
    if title.casefold() == fallback.casefold():
        return None

    prefix_match = re.match(
        r"^chapter\s+\d+\s*[:.-]\s*(.+)$",
        title,
        re.IGNORECASE,
    )
    if prefix_match:
        title = prefix_match.group(1).strip()

    return title or None


async def _get_epub_articles_for_continue(
    provider: EpubProvider,
    article_cache: dict[str, list[dict[str, Any]]],
    candidate: str,
) -> list[dict[str, Any]]:
    if candidate in article_cache:
        return article_cache[candidate]

    try:
        articles = await run_in_threadpool(provider.get_articles, candidate)
    except Exception:
        articles = []

    article_cache[candidate] = articles
    return articles


async def _epub_chapter_title(
    provider: EpubProvider,
    article_cache: dict[str, list[dict[str, Any]]],
    book: dict[str, Any],
    item_id: str,
    unit_index: int,
) -> str | None:
    candidates: list[str] = []
    for value in (item_id, book.get("id"), book.get("filename")):
        if isinstance(value, str) and value and value not in candidates:
            candidates.append(value)

    for candidate in candidates:
        articles = await _get_epub_articles_for_continue(
            provider, article_cache, candidate
        )
        if 0 <= unit_index < len(articles):
            title = _clean_epub_chapter_title(
                articles[unit_index].get("title"),
                unit_index,
            )
            if title:
                return title

    return None


def _find_epub_book_for_source(
    *,
    books_by_id: dict[str, dict[str, Any]],
    books_by_filename: dict[str, dict[str, Any]],
    item_id: str,
    source_id: str,
) -> dict[str, Any] | None:
    return (
        books_by_id.get(item_id)
        or books_by_filename.get(item_id)
        or books_by_filename.get(str(source_id))
        or books_by_id.get(str(source_id))
        or books_by_filename.get(f"local-cache/{item_id}")
        or books_by_id.get(f"local-cache/{item_id}")
        or books_by_filename.get(item_id.removeprefix("local-cache/"))
    )


async def _epub_cursor_supports_sentence_study(content_id: str) -> bool:
    parsed = parse_source_id(content_id)
    if not parsed or parsed.source_type != "epub":
        return False
    try:
        bundle = await content_service.get_content(
            SourceType.EPUB,
            source_item_id=parsed.item_id,
            chapter_index=parsed.unit_index,
        )
    except Exception:
        return False

    metadata = getattr(bundle, "metadata", None)
    if not isinstance(metadata, dict):
        return True
    capabilities = metadata.get("capabilities")
    if not isinstance(capabilities, dict):
        return True
    return capabilities.get("supports_sentence_study") is not False


async def _build_epub_continue_items(
    db: AsyncSession,
    user_id: str,
) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    epub_query = (
        select(ContentProgress)
        .where(
            ContentProgress.user_id == user_id,
            ContentProgress.source_type == "epub",
        )
        .order_by(ContentProgress.updated_at.desc())
    )

    books_by_id: dict[str, dict[str, Any]] = {}
    books_by_filename: dict[str, dict[str, Any]] = {}
    epub_provider: EpubProvider | None = None
    article_cache: dict[str, list[dict[str, Any]]] = {}
    seen_source_ids: set[str] = set()

    cursor_result = await db.execute(
        select(ContentProgressCursor)
        .where(
            ContentProgressCursor.user_id == user_id,
            ContentProgressCursor.source_type == "epub",
            ContentProgressCursor.is_finished.is_(False),
        )
        .order_by(ContentProgressCursor.updated_at.desc())
        .limit(3)
    )
    epub_cursor_rows = cursor_result.scalars().all()
    if epub_cursor_rows:
        books_by_id, books_by_filename = await run_in_threadpool(_book_maps)

    for cursor in epub_cursor_rows:
        source_id = cursor.content_id
        if not source_id:
            continue

        parsed = parse_source_id(source_id)
        if not parsed or parsed.source_type != "epub":
            continue

        book = _find_epub_book_for_source(
            books_by_id=books_by_id,
            books_by_filename=books_by_filename,
            item_id=parsed.item_id,
            source_id=source_id,
        )
        if not book:
            continue

        unit_label = f"Chapter {parsed.unit_index + 1}"
        duration = max(0.0, float(cursor.duration_seconds or 0.0))
        position = max(0.0, float(cursor.position_seconds or 0.0))
        if duration > 0 and position >= duration:
            seen_source_ids.add(source_id)
            continue
        progress_percent = (
            int(max(0, min(100, round((position / duration) * 100))))
            if duration > 0
            else None
        )

        items.append(
            {
                "id": f"epub:{source_id}:reading",
                "source_type": "epub",
                "content_id": parsed.item_id,
                "source_id": source_id,
                "mode": "reading",
                "title": (book or {}).get("title") or f"EPUB {parsed.item_id}",
                "subtitle": f"Continue in Reading - {unit_label}",
                "chapter_title": None,
                "cover_image_url": (book or {}).get("thumbnail_url"),
                "progress_percent": progress_percent,
                "updated_at": _iso(cursor.updated_at),
                "path": f"/reading?source_id={quote(source_id, safe='')}",
                "source_collection_id": "reading",
                "source_card_id": f"epub:{parsed.item_id}",
            }
        )
        seen_source_ids.add(source_id)
        if len(items) >= 3:
            return items

    batch_size = 20
    offset = 0
    while len(items) < 3:
        epub_result = await db.execute(epub_query.offset(offset).limit(batch_size))
        epub_progress_rows = epub_result.scalars().all()
        if not epub_progress_rows:
            break

        if epub_provider is None:
            books_by_id, books_by_filename = await run_in_threadpool(_book_maps)
            epub_provider = EpubProvider()

        for progress in epub_progress_rows:
            if not progress.source_id:
                continue
            if progress.source_id in seen_source_ids:
                continue

            parsed = parse_source_id(progress.source_id)
            if not parsed or parsed.source_type != "epub":
                continue

            book = _find_epub_book_for_source(
                books_by_id=books_by_id,
                books_by_filename=books_by_filename,
                item_id=parsed.item_id,
                source_id=progress.source_id,
            )
            if not book:
                continue

            mode = "reading"

            chapter_title = await _epub_chapter_title(
                epub_provider,
                article_cache,
                book,
                parsed.item_id,
                parsed.unit_index,
            )
            unit_label = f"Chapter {parsed.unit_index + 1}"
            if chapter_title:
                unit_label = f"{unit_label}: {chapter_title}"

            articles = await _get_epub_articles_for_continue(
                epub_provider,
                article_cache,
                parsed.item_id,
            )
            if not (0 <= parsed.unit_index < len(articles)):
                continue
            article = articles[parsed.unit_index]
            sentence_count = epub_provider.get_block_sentence_count(article)
            content_profile = content_catalog_service.get_article_content_profile(
                article,
                sentence_count,
            )
            progress_unit = content_catalog_service.normalize_article_progress_unit(
                article,
                content_profile,
            )
            progress_total = content_catalog_service.get_article_progress_total(
                article,
                sentence_count,
                progress_unit,
            )
            if progress_total <= 0:
                continue

            progress_current = min(
                max(int(progress.anchor_index or 0) + 1, 0),
                progress_total,
            )
            if progress_current >= progress_total:
                continue

            subtitle_prefix = (
                "Continue in Sentence Study"
                if mode == "sentence_study"
                else "Continue in Reading"
            )
            subtitle = f"{subtitle_prefix} - {unit_label}"

            progress_percent = int(
                max(0, min(100, round((progress_current / progress_total) * 100)))
            )

            items.append(
                {
                    "id": f"epub:{progress.source_id}:{mode}",
                    "source_type": "epub",
                    "content_id": parsed.item_id,
                    "source_id": progress.source_id,
                    "mode": mode,
                    "title": (book or {}).get("title") or f"EPUB {parsed.item_id}",
                    "subtitle": subtitle,
                    "chapter_title": chapter_title,
                    "cover_image_url": (book or {}).get("thumbnail_url"),
                    "progress_percent": progress_percent,
                    "updated_at": _iso(progress.updated_at),
                    "path": (
                        f"/sentence-study?source_id={quote(progress.source_id, safe='')}"
                        if mode == "sentence_study"
                        else f"/reading?source_id={quote(progress.source_id, safe='')}"
                    ),
                    "source_collection_id": "reading",
                    "source_card_id": f"epub:{parsed.item_id}",
                }
            )

            if len(items) >= 3:
                break

        if len(items) >= 3 or len(epub_progress_rows) < batch_size:
            break
        offset += batch_size

    return items


async def _build_podcast_continue_item(
    db: AsyncSession,
    user_id: str,
) -> Optional[dict[str, Any]]:
    podcast_activity_at = func.coalesce(
        PodcastEpisodeProgress.last_synced_at,
        PodcastEpisodeProgress.created_at,
        PodcastEpisodeProgress.updated_at,
    )
    podcast_query = (
        select(PodcastEpisodeProgress)
        .where(
            PodcastEpisodeProgress.user_id == user_id,
            PodcastEpisodeProgress.is_finished.is_not(True),
        )
        .order_by(
            podcast_activity_at.desc(),
            PodcastEpisodeProgress.updated_at.desc(),
        )
    )

    podcast_progress: PodcastEpisodeProgress | None = None
    podcast_row: tuple[
        PodcastEpisode,
        PodcastFeed,
    ] | None = None
    podcast_progress_percent: float | None = None

    batch_size = 20
    offset = 0
    while podcast_progress is None:
        podcast_result = await db.execute(
            podcast_query.offset(offset).limit(batch_size)
        )
        candidate_progress_rows = podcast_result.scalars().all()
        if not candidate_progress_rows:
            break

        for candidate_progress in candidate_progress_rows:
            row_result = await db.execute(
                select(PodcastEpisode, PodcastFeed)
                .join(PodcastFeed, PodcastEpisode.feed_id == PodcastFeed.id)
                .join(
                    PodcastFeedSubscription,
                    PodcastFeedSubscription.feed_id == PodcastFeed.id,
                )
                .where(
                    PodcastEpisode.id == candidate_progress.episode_id,
                    PodcastFeedSubscription.user_id == user_id,
                )
            )
            row = row_result.first()
            if row is None:
                continue

            episode, feed = row

            duration_base = (
                candidate_progress.duration_seconds
                if candidate_progress.duration_seconds > 0
                else float(episode.duration_seconds or 0)
            )
            position = float(candidate_progress.position_seconds or 0.0)
            candidate_progress_percent = calculate_progress_percent(
                position,
                duration_base,
            )
            if position <= 1:
                continue
            if duration_base > 0 and position >= (
                duration_base - PODCAST_END_EPSILON_SECONDS
            ):
                continue

            podcast_progress = candidate_progress
            podcast_row = (episode, feed)
            podcast_progress_percent = candidate_progress_percent
            break

        if podcast_progress is not None or len(candidate_progress_rows) < batch_size:
            break
        offset += batch_size

    if not podcast_progress or not podcast_row:
        return None

    episode, feed = podcast_row
    mode = (
        "podcast_intensive"
        if podcast_progress.last_mode == "podcast_intensive"
        else "podcast_normal"
    )

    progress_percent = podcast_progress_percent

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
        "position_seconds": podcast_progress.position_seconds,
        "is_finished": bool(podcast_progress.is_finished),
        "updated_at": _iso(_podcast_activity_at(podcast_progress)),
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


def _comic_catalog_by_id() -> dict[str, dict[str, Any]]:
    try:
        books = ComicProvider().list_books()
    except Exception:
        return {}

    by_id: dict[str, dict[str, Any]] = {}
    for book in books:
        item_id = book.get("id")
        metadata = book.get("metadata") if isinstance(book.get("metadata"), dict) else {}
        if not item_id or metadata.get("error"):
            continue
        try:
            page_count = int(book.get("page_count") or 0)
        except (TypeError, ValueError):
            page_count = 0
        if page_count <= 0:
            continue
        by_id[str(item_id)] = book
    return by_id


async def _build_comic_continue_items(
    db: AsyncSession,
    user_id: str,
) -> list[dict[str, Any]]:
    result = await db.execute(
        select(ContentProgress)
        .where(
            ContentProgress.user_id == user_id,
            ContentProgress.source_type == "comic",
            ContentProgress.anchor_kind == "page",
        )
        .order_by(ContentProgress.updated_at.desc())
        .limit(3)
    )
    progress_rows = result.scalars().all()
    if not progress_rows:
        return []

    catalog_by_id = await run_in_threadpool(_comic_catalog_by_id)
    if not catalog_by_id:
        return []

    items: list[dict[str, Any]] = []
    for progress in progress_rows:
        parsed = parse_source_id(progress.source_id or "")
        if not parsed or parsed.source_type != "comic":
            continue

        book = catalog_by_id.get(parsed.item_id)
        if not book:
            continue

        try:
            page_count = int(book.get("page_count") or 0)
        except (TypeError, ValueError):
            page_count = 0
        if page_count <= 0:
            continue

        if bool(getattr(progress, "is_completed", False)):
            continue

        current_page = max(1, min(page_count, int(progress.anchor_index or 0) + 1))
        if current_page >= page_count:
            continue
        progress_percent = int(
            max(0, min(100, round((current_page / page_count) * 100)))
        )
        native_progress_label = f"Page {current_page}/{page_count}"

        items.append(
            {
                "id": f"comic:{parsed.item_id}",
                "source_type": "comic",
                "content_id": parsed.item_id,
                "source_id": progress.source_id,
                "mode": "visual_reading",
                "title": book.get("title") or f"Comic {parsed.item_id}",
                "subtitle": f"Resume Visual Reading - {native_progress_label}",
                "chapter_title": None,
                "cover_image_url": book.get("thumbnail_url"),
                "progress_percent": progress_percent,
                "native_progress_label": native_progress_label,
                "updated_at": _iso(progress.updated_at),
                "path": f"/comic/{quote(parsed.item_id, safe='')}",
                "source_collection_id": "visual-reading",
                "source_card_id": f"comic:{parsed.item_id}",
            }
        )

    return items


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

    items.extend(await _build_comic_continue_items(db=db, user_id=user_id))

    return items


def sort_continue_items(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    def _sort_key(item: dict[str, Any]) -> float:
        value = item.get("updated_at")
        parsed = parse_datetime_string(value if isinstance(value, str) else None)
        if parsed is None:
            return 0.0
        return parsed.timestamp()

    return sorted(items, key=_sort_key, reverse=True)
