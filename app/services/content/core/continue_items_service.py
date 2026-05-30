import re
from datetime import datetime
from typing import Any, Optional, cast
from urllib.parse import quote

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastFeed,
    PodcastFeedSubscription,
)
from app.models.orm import ContentProgress, ContentProgressCursor, ContentSource, SourceItem, SourceItemUnit
from app.services.content.core.cover_resource_service import build_list_cover_url
from app.services.content.podcast.podcast_progress_service import (
    PODCAST_END_EPSILON_SECONDS,
    calculate_progress_percent,
)
from app.core.datetime_utils import parse_datetime_string
from app.services.core.source_id import parse_source_id


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


def _podcast_activity_at(progress: PodcastEpisodeProgress) -> datetime | None:
    return progress.last_synced_at or progress.created_at or progress.updated_at


def _podcast_continue_cover_url(episode: PodcastEpisode, feed: PodcastFeed) -> str | None:
    if episode.image_url or feed.image_url:
        return f"/api/podcast/episode/{episode.id}/artwork?variant=thumb"
    return None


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


async def _indexed_units_by_source_id(
    db: AsyncSession,
    *,
    source_ids: list[str],
    source_type: str,
) -> dict[str, tuple[SourceItemUnit, SourceItem]]:
    if not source_ids:
        return {}
    result = await db.execute(
        select(SourceItemUnit, SourceItem)
        .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
        .where(SourceItemUnit.source_id.in_(source_ids))
        .where(SourceItemUnit.source_type == source_type)
        .where(SourceItemUnit.status == "active")
        .where(SourceItem.status == "active")
    )
    return {unit.source_id: (unit, item) for unit, item in result.all()}


def _unit_label(unit: SourceItemUnit) -> tuple[str, str | None]:
    chapter_title = _clean_epub_chapter_title(unit.title, unit.unit_index)
    label = f"Chapter {unit.unit_index + 1}"
    if chapter_title:
        label = f"{label}: {chapter_title}"
    return label, chapter_title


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
    cursor_unit_map = await _indexed_units_by_source_id(
        db,
        source_ids=[row.content_id for row in epub_cursor_rows if row.content_id],
        source_type="epub",
    )

    for cursor in epub_cursor_rows:
        source_id = cursor.content_id
        if not source_id:
            continue

        parsed = parse_source_id(source_id)
        if not parsed or parsed.source_type != "epub":
            continue

        unit_row = cursor_unit_map.get(source_id)
        if not unit_row:
            continue
        unit, source_item = unit_row

        unit_label, chapter_title = _unit_label(unit)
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
                "title": source_item.title or f"EPUB {parsed.item_id}",
                "subtitle": f"Continue in Reading - {unit_label}",
                "chapter_title": chapter_title,
                "cover_image_url": build_list_cover_url(source_item),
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

        unit_map = await _indexed_units_by_source_id(
            db,
            source_ids=[row.source_id for row in epub_progress_rows if row.source_id],
            source_type="epub",
        )

        for progress in epub_progress_rows:
            if not progress.source_id:
                continue
            if progress.source_id in seen_source_ids:
                continue

            parsed = parse_source_id(progress.source_id)
            if not parsed or parsed.source_type != "epub":
                continue

            unit_row = unit_map.get(progress.source_id)
            if not unit_row:
                continue
            unit, source_item = unit_row
            mode = "reading"
            unit_label, chapter_title = _unit_label(unit)
            progress_total = int(unit.progress_total or 0)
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
                    "title": source_item.title or f"EPUB {parsed.item_id}",
                    "subtitle": subtitle,
                    "chapter_title": chapter_title,
                    "cover_image_url": build_list_cover_url(source_item),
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
        "cover_image_url": _podcast_continue_cover_url(episode, feed),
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

    source_item = await db.scalar(
        select(SourceItem)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(ContentSource.source_type == "audiobook")
        .where(SourceItem.item_id == audiobook_cursor.content_id)
        .where(SourceItem.status == "active")
        .limit(1)
    )
    if source_item is None:
        return None

    expected_source_id = (
        f"audiobook:{audiobook_cursor.content_id}:{audiobook_cursor.track_index}"
    )
    unit = await db.scalar(
        select(SourceItemUnit)
        .where(SourceItemUnit.source_item_id == source_item.id)
        .where(SourceItemUnit.status == "active")
        .where(
            (SourceItemUnit.source_id == expected_source_id)
            | (SourceItemUnit.unit_index == int(audiobook_cursor.track_index or 0))
        )
        .order_by(SourceItemUnit.unit_index.asc())
        .limit(1)
    )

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
        "source_id": unit.source_id if unit is not None else expected_source_id,
        "mode": mode,
        "title": source_item.title or f"Audiobook {audiobook_cursor.content_id}",
        "subtitle": (
            "Resume in timeline player"
            if mode == "audiobook_timeline"
            else "Resume in audiobook"
        ),
        "cover_image_url": source_item.cover_url,
        "progress_percent": progress_percent,
        "updated_at": _iso(audiobook_cursor.updated_at),
        "path": path,
        "source_collection_id": "audiobook",
        "source_card_id": f"audiobook:{audiobook_cursor.content_id}",
    }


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

    unit_map = await _indexed_units_by_source_id(
        db,
        source_ids=[row.source_id for row in progress_rows if row.source_id],
        source_type="comic",
    )

    items: list[dict[str, Any]] = []
    for progress in progress_rows:
        parsed = parse_source_id(progress.source_id or "")
        if not parsed or parsed.source_type != "comic":
            continue

        unit_row = unit_map.get(progress.source_id)
        if not unit_row:
            continue
        unit, source_item = unit_row
        page_count = int(unit.progress_total or 0)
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
                "title": source_item.title or f"Comic {parsed.item_id}",
                "subtitle": f"Resume Visual Reading - {native_progress_label}",
                "chapter_title": None,
                "cover_image_url": source_item.cover_url,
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
