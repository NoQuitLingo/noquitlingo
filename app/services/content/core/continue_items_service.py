import hashlib
import re
from datetime import datetime, timedelta
from typing import Any, Optional
from urllib.parse import quote

from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.audiobook_orm import AudiobookFeed, AudiobookSubscription
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastFeed,
    PodcastFeedSubscription,
    PodcastListeningSession,
    PodcastPlaybackContext,
    PodcastPlaylist,
    PodcastPlaylistItem,
)
from app.models.orm import (
    ContentProgress,
    ContentProgressCursor,
    ContentSource,
    SourceItem,
    SourceItemUnit,
)
from app.services.content.audiobook.audiobook_identity import (
    LOCAL_AUDIOBOOK_PROGRESS_PREFIX,
    resolve_audiobook_progress_identity,
)
from app.services.content.comic.comic_content_indexer import (
    BUILTIN_VISUAL_READING_SOURCE_ID,
)
from app.services.content.core.source_item_reads import (
    SourceItemSummary,
    source_item_summary_columns,
    source_item_summary_from_row,
)
from app.services.content.core.source_unit_reads import (
    SourceUnitSummary,
    source_unit_summary_columns,
    source_unit_summary_from_row,
)
from app.services.content.podcast.episode_reads import (
    PodcastEpisodeSummary,
    episode_summary_columns,
    episode_summary_from_row,
)
from app.services.content.core.library_entries import (
    accessible_indexed_item_clause,
    library_membership_cache_token,
)
from app.services.content.audiobook.audiobook_access import (
    RSS_AUDIOBOOK_SOURCE_ID,
    indexed_audiobook_access_clause,
)
from app.services.content.audiobook.metadata_reads import (
    rss_cover_path,
    rss_detail_value,
)
from app.services.content.podcast.podcast_progress_service import (
    PODCAST_END_EPSILON_SECONDS,
    calculate_progress_percent,
)
from app.core.datetime_utils import ensure_utc_datetime, parse_datetime_string, utc_now
from app.services.core.source_id import parse_source_id, parse_strict_source_id
from app.services.learning.progress_activity import progress_activity_at


PODCAST_OPEN_SESSION_ACTIVE_SECONDS = 30 * 60


async def continue_membership_cache_token(db: AsyncSession, *, user_id: str) -> str:
    """Live membership, not a cached permission: Continue combines three domains."""
    digest = hashlib.sha256(
        (await library_membership_cache_token(db, user_id=user_id)).encode("ascii")
    )
    audiobook_rows = await db.execute(
        select(AudiobookSubscription.feed_id, AudiobookSubscription.created_at)
        .join(AudiobookFeed, AudiobookFeed.id == AudiobookSubscription.feed_id)
        .join(SourceItem, SourceItem.id == AudiobookFeed.source_item_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            AudiobookSubscription.user_id == user_id,
            SourceItem.status == "active",
            ContentSource.status == "active",
        )
        .order_by(AudiobookSubscription.feed_id)
    )
    podcast_rows = await db.execute(
        select(PodcastFeedSubscription.feed_id, PodcastFeedSubscription.created_at)
        .where(PodcastFeedSubscription.user_id == user_id)
        .order_by(PodcastFeedSubscription.feed_id)
    )
    for prefix, rows in (("a", audiobook_rows), ("p", podcast_rows)):
        for feed_id, created_at in rows:
            digest.update(
                f"{prefix}:{feed_id}:{created_at.isoformat()};".encode("ascii")
            )
    return digest.hexdigest()


def _iso(value: datetime | None) -> str | None:
    normalized = ensure_utc_datetime(value)
    return normalized.isoformat() if normalized else None


def _podcast_activity_at(progress: PodcastEpisodeProgress) -> datetime | None:
    return progress.last_synced_at or progress.updated_at or progress.created_at


def _podcast_continue_cover_url(
    episode: PodcastEpisodeSummary, feed: PodcastFeed
) -> str | None:
    # Home shares the channel's Library thumbnail. An advertised episode URL
    # can still fail or time out, yielding feed bytes with no-store under the
    # episode identity; those bytes cannot survive an offline app restart.
    if feed.image_url:
        return f"/api/podcast/feed/{feed.id}/artwork?variant=thumb"
    if episode.image_url:
        return f"/api/podcast/episode/{episode.id}/artwork?variant=thumb"
    return None


async def _has_recent_open_podcast_session(
    db: AsyncSession,
    *,
    user_id: str,
    episode_id: int,
) -> bool:
    cutoff = utc_now() - timedelta(seconds=PODCAST_OPEN_SESSION_ACTIVE_SECONDS)
    session_id = await db.scalar(
        select(PodcastListeningSession.id)
        .where(
            PodcastListeningSession.user_id == user_id,
            PodcastListeningSession.episode_id == episode_id,
            PodcastListeningSession.listening_mode == "normal",
            PodcastListeningSession.ended_at.is_(None),
            PodcastListeningSession.last_server_ts >= cutoff,
        )
        .order_by(PodcastListeningSession.last_server_ts.desc())
        .limit(1)
    )
    return session_id is not None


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


def _admitted_unit_clause(user_id: str, source_id, source_type: str):
    return (
        select(SourceItemUnit.id)
        .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            SourceItemUnit.source_id == source_id,
            SourceItemUnit.source_type == source_type,
            SourceItemUnit.status == "active",
            SourceItem.status == "active",
            ContentSource.status == "active",
            accessible_indexed_item_clause(user_id),
        )
        .correlate_except(SourceItemUnit, SourceItem, ContentSource)
        .exists()
    )


async def _indexed_units_by_source_id(
    db: AsyncSession,
    *,
    user_id: str,
    source_ids: list[str],
    source_type: str,
) -> dict[str, tuple[SourceUnitSummary, SourceItemSummary, object]]:
    if not source_ids:
        return {}
    columns = [
        *source_unit_summary_columns(include_revision=source_type in {"comic", "pdf"}),
        *source_item_summary_columns(),
    ]
    if source_type == "pdf":
        columns.append(
            SourceItem.detail_json["indexed_pdf_revision"].label("indexed_pdf_revision")
        )
    result = await db.execute(
        select(*columns)
        .select_from(SourceItemUnit)
        .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            ContentSource.status == "active", accessible_indexed_item_clause(user_id)
        )
        .where(SourceItemUnit.source_id.in_(source_ids))
        .where(SourceItemUnit.source_type == source_type)
        .where(SourceItemUnit.status == "active")
        .where(SourceItem.status == "active")
    )
    return {
        row["unit__source_id"]: (
            source_unit_summary_from_row(row),
            source_item_summary_from_row(row),
            row.get("indexed_pdf_revision"),
        )
        for row in result.mappings()
    }


def _unit_label(unit: SourceUnitSummary) -> tuple[str, str | None]:
    chapter_title = _clean_epub_chapter_title(unit.title, unit.unit_index)
    label = f"Chapter {unit.unit_index + 1}"
    if chapter_title:
        label = f"{label}: {chapter_title}"
    return label, chapter_title


async def _build_epub_next_chapter_handoff(
    db: AsyncSession,
    user_id: str,
    *,
    current_items: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    finished_cursor = await db.scalar(
        select(ContentProgressCursor)
        .where(
            ContentProgressCursor.user_id == user_id,
            ContentProgressCursor.source_type == "epub",
            ContentProgressCursor.is_finished.is_(True),
            _admitted_unit_clause(user_id, ContentProgressCursor.content_id, "epub"),
        )
        .order_by(ContentProgressCursor.last_activity_at.desc())
        .limit(1)
    )
    if finished_cursor is None or not finished_cursor.content_id:
        return []

    unit_map = await _indexed_units_by_source_id(
        db,
        user_id=user_id,
        source_ids=[finished_cursor.content_id],
        source_type="epub",
    )
    current_row = unit_map.get(finished_cursor.content_id)
    if current_row is None:
        return []
    current_unit, source_item, _ = current_row

    parsed_current = parse_source_id(current_unit.source_id)
    if parsed_current is None or parsed_current.source_type != "epub":
        return []
    source_card_id = f"epub:{parsed_current.item_id}"
    if any(item.get("source_card_id") == source_card_id for item in current_items):
        return []

    unit_progress_rows = (
        await db.execute(
            select(
                *source_unit_summary_columns(),
                case(
                    (
                        ContentProgressCursor.id.is_not(None),
                        case(
                            (ContentProgressCursor.is_finished.is_(True), "finished"),
                            else_="unfinished",
                        ),
                    ),
                    (ContentProgress.id.is_(None), "unstarted"),
                    (
                        and_(
                            SourceItemUnit.progress_total > 0,
                            func.coalesce(ContentProgress.anchor_index, 0) + 1
                            >= SourceItemUnit.progress_total,
                        ),
                        "finished",
                    ),
                    else_="unfinished",
                ).label("progress_state"),
            )
            .select_from(SourceItemUnit)
            .outerjoin(
                ContentProgressCursor,
                and_(
                    ContentProgressCursor.user_id == user_id,
                    ContentProgressCursor.source_type == "epub",
                    ContentProgressCursor.content_id == SourceItemUnit.source_id,
                ),
            )
            .outerjoin(
                ContentProgress,
                and_(
                    ContentProgress.user_id == user_id,
                    ContentProgress.source_type == "epub",
                    ContentProgress.source_id == SourceItemUnit.source_id,
                ),
            )
            .where(
                SourceItemUnit.source_item_id == source_item.id,
                SourceItemUnit.source_type == "epub",
                SourceItemUnit.status == "active",
            )
            .order_by(SourceItemUnit.unit_index.asc())
        )
    ).mappings()

    states = [
        (source_unit_summary_from_row(row), row["progress_state"])
        for row in unit_progress_rows
    ]
    if any(
        unit.source_id != current_unit.source_id and state == "unfinished"
        for unit, state in states
    ):
        return []

    next_unit = next(
        (
            unit
            for unit, state in states
            if unit.unit_index > current_unit.unit_index and state == "unstarted"
        ),
        None,
    )
    if next_unit is None:
        return []

    parsed_next = parse_source_id(next_unit.source_id)
    if parsed_next is None or parsed_next.source_type != "epub":
        return []

    completed_label, completed_chapter_title = _unit_label(current_unit)
    next_label, next_chapter_title = _unit_label(next_unit)
    cover_image_url = source_item.cover_image_url
    return [
        {
            "id": f"epub:{next_unit.source_id}:reading:next-chapter",
            "source_type": "epub",
            "content_id": parsed_next.item_id,
            "source_id": next_unit.source_id,
            "mode": "reading",
            "title": source_item.title or f"EPUB {parsed_next.item_id}",
            "subtitle": f"Next in Reading - {next_label}",
            "chapter_title": next_chapter_title,
            "cover_image_url": cover_image_url,
            "progress_percent": 0,
            "updated_at": _iso(progress_activity_at(finished_cursor)),
            "path": f"/reading?source_id={quote(next_unit.source_id, safe='')}",
            "source_collection_id": "reading",
            "source_card_id": source_card_id,
            "next_chapter_handoff": {
                "kind": "completed_to_next",
                "completed_source_id": current_unit.source_id,
                "completed_unit_index": current_unit.unit_index,
                "completed_chapter_title": completed_chapter_title,
                "completed_subtitle": f"Completed - {completed_label}",
            },
        }
    ]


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
            _admitted_unit_clause(user_id, ContentProgress.source_id, "epub"),
        )
        .order_by(ContentProgress.last_activity_at.desc())
    )

    seen_source_ids: set[str] = set()

    cursor_result = await db.execute(
        select(ContentProgressCursor, ContentProgress)
        .outerjoin(
            ContentProgress,
            and_(
                ContentProgress.user_id == ContentProgressCursor.user_id,
                ContentProgress.source_type == "epub",
                ContentProgress.source_id == ContentProgressCursor.content_id,
            ),
        )
        .where(
            ContentProgressCursor.user_id == user_id,
            ContentProgressCursor.source_type == "epub",
            _admitted_unit_clause(user_id, ContentProgressCursor.content_id, "epub"),
            or_(
                ContentProgress.is_completed.is_(False),
                and_(
                    ContentProgress.id.is_(None),
                    ContentProgressCursor.is_finished.is_(False),
                ),
            ),
        )
        .order_by(
            func.coalesce(
                ContentProgress.last_activity_at,
                ContentProgressCursor.last_activity_at,
            ).desc()
        )
        .limit(3)
    )
    epub_cursor_rows = cursor_result.all()
    cursor_unit_map = await _indexed_units_by_source_id(
        db,
        user_id=user_id,
        source_ids=[
            cursor.content_id for cursor, _ in epub_cursor_rows if cursor.content_id
        ],
        source_type="epub",
    )

    for cursor, progress in epub_cursor_rows:
        source_id = cursor.content_id
        if not source_id:
            continue

        parsed = parse_source_id(source_id)
        if not parsed or parsed.source_type != "epub":
            continue

        unit_row = cursor_unit_map.get(source_id)
        if not unit_row:
            continue
        unit, source_item, _ = unit_row

        unit_label, chapter_title = _unit_label(unit)
        # Reading and /progress/resolve use ContentProgress. A legacy cursor can
        # retain an old furthest-read position; it is only a fallback, never a
        # competing resume authority.
        duration = max(
            0.0,
            float(unit.progress_total if progress else cursor.duration_seconds or 0.0),
        )
        position = max(
            0.0,
            float(
                progress.anchor_index + 1
                if progress
                else cursor.position_seconds or 0.0
            ),
        )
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
                "cover_image_url": source_item.cover_image_url,
                "progress_percent": progress_percent,
                "updated_at": _iso(
                    progress_activity_at(progress if progress else cursor)
                ),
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
            user_id=user_id,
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
            unit, source_item, _ = unit_row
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
                    "cover_image_url": source_item.cover_image_url,
                    "progress_percent": progress_percent,
                    "updated_at": _iso(progress_activity_at(progress)),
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
    playback_context = await db.scalar(
        select(PodcastPlaybackContext).where(PodcastPlaybackContext.user_id == user_id)
    )
    podcast_activity_at = func.coalesce(
        PodcastEpisodeProgress.last_synced_at,
        PodcastEpisodeProgress.updated_at,
        PodcastEpisodeProgress.created_at,
    )
    podcast_query = (
        select(PodcastEpisodeProgress, *episode_summary_columns(), PodcastFeed)
        .join(
            PodcastEpisode,
            PodcastEpisodeProgress.episode_id == PodcastEpisode.id,
        )
        .join(PodcastFeed, PodcastEpisode.feed_id == PodcastFeed.id)
        .join(
            PodcastFeedSubscription,
            and_(
                PodcastFeedSubscription.feed_id == PodcastFeed.id,
                PodcastFeedSubscription.user_id == user_id,
            ),
        )
        .where(
            PodcastEpisodeProgress.user_id == user_id,
        )
        .order_by(
            podcast_activity_at.desc(),
            PodcastEpisodeProgress.updated_at.desc(),
        )
    )

    podcast_progress: PodcastEpisodeProgress | None = None
    podcast_row: (
        tuple[
            PodcastEpisodeSummary,
            PodcastFeed,
        ]
        | None
    ) = None
    podcast_progress_percent: float | None = None
    podcast_updated_at: datetime | None = None
    context_progress_candidate: PodcastEpisodeProgress | None = None
    context_row_candidate: (
        tuple[
            PodcastEpisodeSummary,
            PodcastFeed,
        ]
        | None
    ) = None
    context_progress_percent: float | None = None
    context_updated_at: datetime | None = None

    if playback_context and playback_context.current_episode_id:
        context_row_result = await db.execute(
            select(*episode_summary_columns(), PodcastFeed, PodcastEpisodeProgress)
            .select_from(PodcastEpisode)
            .join(PodcastFeed, PodcastEpisode.feed_id == PodcastFeed.id)
            .join(
                PodcastFeedSubscription,
                PodcastFeedSubscription.feed_id == PodcastFeed.id,
            )
            .outerjoin(
                PodcastEpisodeProgress,
                and_(
                    PodcastEpisodeProgress.episode_id == PodcastEpisode.id,
                    PodcastEpisodeProgress.user_id == user_id,
                ),
            )
            .where(
                PodcastEpisode.id == playback_context.current_episode_id,
                PodcastFeedSubscription.user_id == user_id,
            )
        )
        context_row = context_row_result.mappings().first()
        if context_row:
            episode = episode_summary_from_row(context_row)
            feed = context_row[PodcastFeed]
            context_progress = context_row[PodcastEpisodeProgress]
            is_context_progress_finished = bool(
                context_progress and context_progress.is_finished
            )
            has_active_replay_session = (
                await _has_recent_open_podcast_session(
                    db,
                    user_id=user_id,
                    episode_id=episode.id,
                )
                if is_context_progress_finished
                else False
            )
            if (
                context_progress is None
                or not is_context_progress_finished
                or has_active_replay_session
            ):
                context_progress_candidate = context_progress
                context_row_candidate = (episode, feed)
                duration_base = (
                    context_progress.duration_seconds
                    if context_progress and context_progress.duration_seconds > 0
                    else float(episode.duration_seconds or 0)
                )
                position = (
                    float(context_progress.position_seconds or 0.0)
                    if context_progress
                    else 0.0
                )
                context_progress_percent = calculate_progress_percent(
                    position,
                    duration_base,
                )
                context_updated_at = (
                    _podcast_activity_at(context_progress)
                    if context_progress
                    else playback_context.updated_at
                )

    batch_size = 20
    offset = 0
    while True:
        podcast_result = await db.execute(
            podcast_query.offset(offset).limit(batch_size)
        )
        candidate_rows = podcast_result.mappings().all()
        if not candidate_rows:
            break

        for candidate in candidate_rows:
            candidate_progress = candidate[PodcastEpisodeProgress]
            episode = episode_summary_from_row(candidate)
            feed = candidate[PodcastFeed]
            if (
                bool(candidate_progress.is_finished)
                and candidate_progress.last_mode != "podcast_intensive"
            ):
                continue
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
            podcast_updated_at = _podcast_activity_at(candidate_progress)
            break

        if podcast_row is not None or len(candidate_rows) < batch_size:
            break
        offset += batch_size

    if context_row_candidate is not None and (
        podcast_row is None
        or (
            context_updated_at is not None
            and (podcast_updated_at is None or context_updated_at >= podcast_updated_at)
        )
    ):
        podcast_progress = context_progress_candidate
        podcast_row = context_row_candidate
        podcast_progress_percent = context_progress_percent
        podcast_updated_at = context_updated_at

    if not podcast_row:
        return None

    episode, feed = podcast_row
    mode = (
        "podcast_intensive"
        if podcast_progress and podcast_progress.last_mode == "podcast_intensive"
        else "podcast_normal"
    )

    progress_percent = podcast_progress_percent
    position_seconds = (
        float(podcast_progress.position_seconds or 0.0) if podcast_progress else 0.0
    )
    is_finished = bool(podcast_progress.is_finished) if podcast_progress else False

    playback_mode = "single"
    playback_source_type = "single"
    playback_source_id: str | None = str(episode.id)
    playback_source_name: str | None = None
    order_mode = "ordered"
    playlist_id: str | None = None
    playlist_name: str | None = None
    next_episode_id: int | None = None
    next_episode_title: str | None = None
    path = f"/player/podcast/{episode.id}"
    if mode == "podcast_intensive":
        path = f"/player/podcast/{episode.id}?resume=1&autoplay=1"

    if mode == "podcast_normal":
        context = (
            playback_context
            if playback_context and playback_context.current_episode_id == episode.id
            else None
        )
        if context:
            playback_source_type = (
                (context.source_type or context.mode or "single").strip().lower()
            )
            if playback_source_type == "feed":
                playback_source_type = "channel"
            if playback_source_type not in {"single", "playlist", "channel"}:
                playback_source_type = "single"
            playback_mode = playback_source_type
            playback_source_id = context.source_id
            order_mode = context.order_mode or "ordered"
            if playback_source_type == "playlist" and not playback_source_id:
                playback_source_id = context.playlist_id
            if playback_source_type == "single" and not playback_source_id:
                playback_source_id = str(episode.id)
        if playback_source_type == "playlist" and playback_source_id:
            playlist_result = await db.execute(
                select(PodcastPlaylist, PodcastPlaylistItem)
                .join(
                    PodcastPlaylistItem,
                    PodcastPlaylistItem.playlist_id == PodcastPlaylist.id,
                )
                .where(
                    PodcastPlaylist.id == playback_source_id,
                    PodcastPlaylist.user_id == user_id,
                    PodcastPlaylistItem.episode_id == episode.id,
                )
                .limit(1)
            )
            playlist_row = playlist_result.first()
            if playlist_row:
                playlist, playlist_item = playlist_row
                playback_mode = "playlist"
                playlist_id = playlist.id
                playlist_name = playlist.name
                playback_source_name = playlist.name
                next_episode = (
                    await db.execute(
                        select(PodcastEpisode.id, PodcastEpisode.title)
                        .join(
                            PodcastPlaylistItem,
                            PodcastPlaylistItem.episode_id == PodcastEpisode.id,
                        )
                        .where(
                            PodcastPlaylistItem.playlist_id == playlist.id,
                            PodcastPlaylistItem.position > playlist_item.position,
                        )
                        .order_by(PodcastPlaylistItem.position.asc())
                        .limit(1)
                    )
                ).first()
                if next_episode:
                    next_episode_id = next_episode.id
                    next_episode_title = next_episode.title
            else:
                playback_mode = "single"
                playback_source_type = "single"
                playback_source_id = str(episode.id)
        elif playback_source_type == "channel" and playback_source_id:
            try:
                source_feed_id = int(playback_source_id)
            except (TypeError, ValueError):
                source_feed_id = feed.id
                playback_source_id = str(feed.id)
            if source_feed_id == feed.id:
                playback_source_name = feed.title
                next_conditions = [PodcastEpisode.feed_id == feed.id]
                if episode.published_at is not None:
                    next_conditions.append(
                        or_(
                            PodcastEpisode.published_at < episode.published_at,
                            and_(
                                PodcastEpisode.published_at == episode.published_at,
                                PodcastEpisode.id < episode.id,
                            ),
                        )
                    )
                else:
                    next_conditions.append(PodcastEpisode.id < episode.id)
                next_episode = (
                    await db.execute(
                        select(PodcastEpisode.id, PodcastEpisode.title)
                        .where(*next_conditions)
                        .order_by(
                            PodcastEpisode.published_at.desc().nulls_last(),
                            PodcastEpisode.id.desc(),
                        )
                        .limit(1)
                    )
                ).first()
                if next_episode:
                    next_episode_id = next_episode.id
                    next_episode_title = next_episode.title
            else:
                playback_mode = "single"
                playback_source_type = "single"
                playback_source_id = str(episode.id)

        query_params = {
            "resume_episode": str(episode.id),
            "source_type": playback_source_type,
            "source_id": playback_source_id or str(episode.id),
            "source_name": playback_source_name or feed.title,
        }
        query = "&".join(
            f"{key}={quote(value, safe='')}" for key, value in query_params.items()
        )
        path = f"/podcast/feed/{feed.id}?{query}"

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
        "position_seconds": position_seconds,
        "is_finished": is_finished,
        "updated_at": _iso(podcast_updated_at),
        "path": path,
        "source_collection_id": "podcast",
        "source_card_id": f"podcast:{feed.id}",
        "playback_mode": playback_mode,
        "playback_source_type": playback_source_type,
        "playback_source_id": playback_source_id,
        "playback_source_name": playback_source_name,
        "order_mode": order_mode,
        "playlist_id": playlist_id,
        "playlist_name": playlist_name,
        "next_episode_id": next_episode_id,
        "next_episode_title": next_episode_title,
    }


async def _build_audiobook_continue_item(
    db: AsyncSession,
    user_id: str,
    *,
    include_device_local: bool = False,
) -> Optional[dict[str, Any]]:
    audiobook_query = select(ContentProgressCursor).where(
        ContentProgressCursor.user_id == user_id,
        ContentProgressCursor.source_type == "audiobook",
        ContentProgressCursor.is_finished.is_(False),
    )
    admitted_remote = (
        select(SourceItem.id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            SourceItem.item_id == ContentProgressCursor.content_id,
            SourceItem.status == "active",
            ContentSource.status == "active",
            indexed_audiobook_access_clause(user_id),
        )
        .correlate_except(SourceItem, ContentSource)
        .exists()
    )
    device_local = ContentProgressCursor.content_id.startswith(
        LOCAL_AUDIOBOOK_PROGRESS_PREFIX
    )
    audiobook_query = audiobook_query.where(
        or_(device_local, admitted_remote)
        if include_device_local
        else and_(~device_local, admitted_remote)
    )
    audiobook_result = await db.execute(
        audiobook_query.order_by(ContentProgressCursor.last_activity_at.desc()).limit(1)
    )
    audiobook_cursor = audiobook_result.scalar_one_or_none()
    if not audiobook_cursor or not audiobook_cursor.content_id:
        return None

    identity = resolve_audiobook_progress_identity(audiobook_cursor)
    if not identity.book_id:
        return None

    source_item = None
    cover_url = None
    if identity.origin == "remote":
        source_item = (
            await db.execute(
                select(
                    SourceItem.id,
                    SourceItem.title,
                    SourceItem.cover_url,
                    ContentSource.source_id,
                    rss_detail_value(SourceItem.detail_json, "cover_url").label(
                        "publisher_cover_url"
                    ),
                )
                .select_from(SourceItem)
                .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
                .where(
                    ContentSource.status == "active",
                    SourceItem.item_id == identity.book_id,
                    SourceItem.status == "active",
                    indexed_audiobook_access_clause(user_id),
                )
                .limit(1)
            )
        ).first()
        if source_item is None:
            return None
        cover_url = (
            rss_cover_path(identity.book_id, source_item.publisher_cover_url)
            if source_item.source_id == RSS_AUDIOBOOK_SOURCE_ID
            else source_item.cover_url
        )

    expected_source_id = f"audiobook:{identity.book_id}:{audiobook_cursor.track_index}"
    unit_source_id = None
    if source_item is not None:
        unit_source_id = await db.scalar(
            select(SourceItemUnit.source_id)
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
    route_prefix = "/player/audiobook" if mode == "audiobook_timeline" else "/audiobook"
    path = (
        f"{route_prefix}/{quote(identity.book_id, safe='')}"
        f"?track={audiobook_cursor.track_index}&origin={identity.origin}"
    )

    progress_percent: int | None = None
    if audiobook_cursor.duration_seconds > 0:
        ratio = audiobook_cursor.position_seconds / max(
            audiobook_cursor.duration_seconds,
            1.0,
        )
        progress_percent = int(max(0, min(100, round(ratio * 100))))

    item_identity = (
        f"local:{identity.book_id}" if identity.origin == "local" else identity.book_id
    )
    return {
        "id": f"audiobook:{item_identity}",
        "source_type": "audiobook",
        "content_id": identity.book_id,
        "source_id": unit_source_id
        if unit_source_id is not None
        else expected_source_id,
        "mode": mode,
        "title": (
            source_item.title
            if source_item is not None and source_item.title
            else f"Audiobook {identity.book_id}"
        ),
        "subtitle": (
            "Resume in timeline player"
            if mode == "audiobook_timeline"
            else "Resume in audiobook"
        ),
        "cover_image_url": cover_url,
        "progress_percent": progress_percent,
        "updated_at": _iso(progress_activity_at(audiobook_cursor)),
        "path": path,
        "source_collection_id": "audiobook",
        "source_card_id": f"audiobook:{item_identity}",
    }


def _normalized_pdf_revision(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    normalized = value.strip().lower()
    digest = normalized.removeprefix("sha256:")
    if (
        not normalized.startswith("sha256:")
        or len(digest) != 64
        or any(char not in "0123456789abcdef" for char in digest)
    ):
        return None
    return normalized


def _pdf_progress_matches_active_unit(
    progress: ContentProgress,
    unit: SourceUnitSummary,
    source_item: SourceItemSummary,
    indexed_revision: object,
) -> bool:
    active_revision = _normalized_pdf_revision(source_item.checksum)
    return (
        active_revision is not None
        and _normalized_pdf_revision(indexed_revision) == active_revision
        and _normalized_pdf_revision(unit.document_revision) == active_revision
        and _normalized_pdf_revision(progress.document_revision) == active_revision
    )


def _comic_progress_matches_active_unit(
    progress: ContentProgress,
    unit: SourceUnitSummary,
    source_item: SourceItemSummary,
) -> bool:
    revision = source_item.catalog_metadata.get("document_revision")
    return (
        isinstance(revision, str)
        and re.fullmatch(r"sha256:[0-9a-f]{64}", revision) is not None
        and unit.document_revision == revision
        and progress.document_revision == revision
    )


async def _build_page_continue_items(
    db: AsyncSession,
    user_id: str,
    *,
    source_type: str,
    id_prefix: str,
    title_fallback: str,
    subtitle_prefix: str,
    path_prefix: str,
    source_collection_id: str = "visual-reading",
    source_card_suffix: str = "",
) -> list[dict[str, Any]]:
    query = select(ContentProgress).where(
        ContentProgress.user_id == user_id,
        ContentProgress.source_type == source_type,
        ContentProgress.anchor_kind == "page",
        _admitted_unit_clause(user_id, ContentProgress.source_id, source_type),
    )
    if source_type == "comic":
        # Filter before the output limit: newer legacy, deleted or completed
        # candidates must not hide older valid resumes of current documents.
        item_revision = SourceItem.catalog_metadata_json[
            "document_revision"
        ].as_string()
        query = (
            query.add_columns(
                *source_unit_summary_columns(include_revision=True),
                *source_item_summary_columns(),
            )
            .join(
                SourceItemUnit,
                and_(
                    SourceItemUnit.source_id == ContentProgress.source_id,
                    SourceItemUnit.source_type == source_type,
                ),
            )
            .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
            .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
            .where(
                SourceItemUnit.status == "active",
                SourceItemUnit.unit_index == 0,
                SourceItem.status == "active",
                SourceItem.item_type == "comic_book",
                ContentSource.status == "active",
                ContentSource.source_id == BUILTIN_VISUAL_READING_SOURCE_ID,
                func.coalesce(SourceItem.index_status, "").not_in(
                    ["unreadable", "failed"]
                ),
                ContentProgress.document_revision == item_revision,
                SourceItemUnit.detail_json["document_revision"].as_string()
                == item_revision,
                ContentProgress.is_completed.is_(False),
                ContentProgress.anchor_index + 1 < SourceItemUnit.progress_total,
            )
            .order_by(
                ContentProgress.last_activity_at.desc(), ContentProgress.id.desc()
            )
            .execution_options(yield_per=30)
        )
        progress_rows = []
        unit_map = {}
        # Bound hydrated rows, not the number inspected before eligibility.
        # Malformed legacy identities must not consume the three result slots.
        result = await db.stream(query)
        try:
            async for row in result.mappings():
                progress = row[ContentProgress]
                unit = source_unit_summary_from_row(row)
                source_item = source_item_summary_from_row(row)
                parsed = parse_strict_source_id(progress.source_id or "")
                if (
                    not parsed
                    or parsed.source_type != source_type
                    or parsed.unit_index != 0
                    or parsed.item_id != source_item.item_id
                    or progress.source_id != f"comic:{source_item.item_id}:0"
                    or not _comic_progress_matches_active_unit(
                        progress, unit, source_item
                    )
                ):
                    continue
                progress_rows.append(progress)
                unit_map[progress.source_id] = (unit, source_item, None)
                if len(progress_rows) >= 3:
                    break
        finally:
            await result.close()
    else:
        result = await db.execute(
            query.order_by(ContentProgress.last_activity_at.desc()).limit(30)
        )
        progress_rows = result.scalars().all()
        unit_map = await _indexed_units_by_source_id(
            db,
            user_id=user_id,
            source_ids=[row.source_id for row in progress_rows if row.source_id],
            source_type=source_type,
        )

    if not progress_rows:
        return []

    items: list[dict[str, Any]] = []
    for progress in progress_rows:
        parsed = parse_source_id(progress.source_id or "")
        if not parsed or parsed.source_type != source_type:
            continue

        unit_row = unit_map.get(progress.source_id)
        if not unit_row:
            continue
        unit, source_item, indexed_revision = unit_row
        if source_type == "pdf" and not _pdf_progress_matches_active_unit(
            progress,
            unit,
            source_item,
            indexed_revision,
        ):
            continue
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
                "id": f"{id_prefix}:{parsed.item_id}",
                "source_type": source_type,
                "content_id": parsed.item_id,
                "source_id": progress.source_id,
                "mode": "visual_reading",
                "title": source_item.title or f"{title_fallback} {parsed.item_id}",
                "subtitle": f"{subtitle_prefix} - {native_progress_label}",
                "chapter_title": None,
                "cover_image_url": source_item.cover_image_url,
                "progress_percent": progress_percent,
                "native_progress_label": native_progress_label,
                "updated_at": _iso(progress_activity_at(progress)),
                "path": f"/{path_prefix}/{quote(parsed.item_id, safe='')}",
                "source_collection_id": source_collection_id,
                "source_card_id": f"{id_prefix}:{parsed.item_id}{source_card_suffix}",
            }
        )
        if len(items) >= 3:
            break

    return items


async def _build_comic_continue_items(
    db: AsyncSession,
    user_id: str,
) -> list[dict[str, Any]]:
    return await _build_page_continue_items(
        db,
        user_id,
        source_type="comic",
        id_prefix="comic",
        title_fallback="Comic",
        subtitle_prefix="Resume Visual Reading",
        path_prefix="comic",
    )


async def _build_pdf_continue_items(
    db: AsyncSession,
    user_id: str,
) -> list[dict[str, Any]]:
    return await _build_page_continue_items(
        db,
        user_id,
        source_type="pdf",
        id_prefix="pdf",
        title_fallback="PDF",
        subtitle_prefix="Resume PDF",
        path_prefix="pdf",
        source_collection_id="reading",
        source_card_suffix=":0",
    )


async def build_continue_items(
    db: AsyncSession,
    user_id: str,
    *,
    include_device_local: bool = False,
) -> list[dict[str, Any]]:
    items = await _build_epub_continue_items(db=db, user_id=user_id)
    items.extend(
        await _build_epub_next_chapter_handoff(
            db,
            user_id,
            current_items=items,
        )
    )

    podcast_item = await _build_podcast_continue_item(db=db, user_id=user_id)
    if podcast_item:
        items.append(podcast_item)

    audiobook_item = await _build_audiobook_continue_item(
        db=db,
        user_id=user_id,
        include_device_local=include_device_local,
    )
    if audiobook_item:
        items.append(audiobook_item)

    items.extend(await _build_comic_continue_items(db=db, user_id=user_id))
    items.extend(await _build_pdf_continue_items(db=db, user_id=user_id))

    return items


def sort_continue_items(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    def _sort_key(item: dict[str, Any]) -> float:
        value = item.get("updated_at")
        parsed = parse_datetime_string(value if isinstance(value, str) else None)
        if parsed is None:
            return 0.0
        return parsed.timestamp()

    return sorted(items, key=_sort_key, reverse=True)
