from typing import Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.orm import ContentProgressCursor


async def upsert_progress_cursor(
    db: AsyncSession,
    *,
    user_id: str,
    source_type: str,
    content_id: str,
    track_index: Optional[int] = None,
    position_seconds: Optional[float] = None,
    duration_seconds: Optional[float] = None,
    is_finished: Optional[bool] = None,
    last_mode: Optional[str] = None,
    keep_max_position: bool = True,
) -> ContentProgressCursor:
    """Upsert canonical content progress cursor without committing."""
    safe_content_id = str(content_id)
    stmt = select(ContentProgressCursor).where(
        ContentProgressCursor.user_id == user_id,
        ContentProgressCursor.source_type == source_type,
        ContentProgressCursor.content_id == safe_content_id,
    )
    result = await db.execute(stmt)
    cursor = result.scalar_one_or_none()

    if cursor is None:
        cursor = ContentProgressCursor(
            user_id=user_id,
            source_type=source_type,
            content_id=safe_content_id,
            track_index=max(0, int(track_index or 0)),
            position_seconds=max(0.0, float(position_seconds or 0.0)),
            duration_seconds=max(0.0, float(duration_seconds or 0.0)),
            is_finished=bool(is_finished) if is_finished is not None else False,
            last_mode=last_mode,
        )
        db.add(cursor)
        return cursor

    if track_index is not None:
        cursor.track_index = max(0, int(track_index))

    if position_seconds is not None:
        next_position = max(0.0, float(position_seconds))
        if keep_max_position:
            cursor.position_seconds = max(cursor.position_seconds or 0.0, next_position)
        else:
            cursor.position_seconds = next_position

    if duration_seconds is not None:
        cursor.duration_seconds = max(0.0, float(duration_seconds))

    if is_finished is not None:
        cursor.is_finished = bool(is_finished)

    if last_mode is not None:
        cursor.last_mode = last_mode

    return cursor
