from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.orm import ContentProgressCursor


def build_sentence_progress_locator(
    source_id: str,
    sentence_index: int,
    total_sentences: int | None = None,
    *,
    locator_context: dict[str, Any] | None = None,
) -> dict[str, Any]:
    locator: dict[str, Any] = {
        "kind": "sentence",
        "source_id": source_id,
        "sentence_index": int(sentence_index),
    }
    if total_sentences is not None:
        locator["total_sentences"] = int(total_sentences)
    if locator_context:
        locator.update(
            {
                str(key): value
                for key, value in locator_context.items()
                if value is not None
            }
        )
    return locator


async def upsert_progress_cursor(
    db: AsyncSession,
    *,
    user_id: str,
    source_type: str,
    content_id: str,
    track_index: int = 0,
    position_seconds: float = 0.0,
    duration_seconds: float = 0.0,
    is_finished: bool = False,
    last_mode: str | None = None,
    locator: dict[str, Any] | None = None,
    keep_max_position: bool = False,
    preserve_finished: bool = False,
) -> ContentProgressCursor:
    result = await db.execute(
        select(ContentProgressCursor).where(
            ContentProgressCursor.user_id == user_id,
            ContentProgressCursor.source_type == source_type,
            ContentProgressCursor.content_id == content_id,
        )
    )
    cursor = result.scalar_one_or_none()

    safe_track = max(0, int(track_index))
    safe_position = max(0.0, float(position_seconds or 0.0))
    safe_duration = max(0.0, float(duration_seconds or 0.0))
    safe_finished = bool(
        is_finished or (safe_duration > 0 and safe_position >= safe_duration)
    )
    now = utc_now()

    if cursor is None:
        cursor = ContentProgressCursor(
            user_id=user_id,
            source_type=source_type,
            content_id=content_id,
            track_index=safe_track,
            position_seconds=safe_position,
            duration_seconds=safe_duration,
            is_finished=safe_finished,
            last_mode=last_mode,
            locator=locator,
            last_activity_at=now,
            updated_at=now,
        )
        db.add(cursor)
        return cursor

    previous_position = max(0.0, float(cursor.position_seconds or 0.0))
    previous_finished = bool(getattr(cursor, "is_finished", False))
    should_preserve_position = keep_max_position and safe_position < previous_position
    effective_position = (
        previous_position if should_preserve_position else safe_position
    )
    if not should_preserve_position:
        cursor.track_index = safe_track
        cursor.position_seconds = safe_position
        cursor.locator = locator

    cursor.duration_seconds = safe_duration
    cursor.is_finished = bool(
        safe_finished
        or (previous_finished and (should_preserve_position or preserve_finished))
        or (safe_duration > 0 and effective_position >= safe_duration)
    )
    if last_mode is not None:
        cursor.last_mode = last_mode
    cursor.last_activity_at = now
    cursor.updated_at = now
    return cursor
