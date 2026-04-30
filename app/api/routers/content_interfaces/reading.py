"""
Reading Session API Router
Tracks reading behavior with mixed signals for accurate input measurement.
"""

from fastapi import APIRouter, Depends
from pydantic import BaseModel, model_validator
from typing import Optional
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.database import (
    start_reading_session,
    update_reading_session,
    increment_word_click,
    end_reading_session,
    get_reading_stats_v2,
)
from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.orm import ReadingSession
from app.services.core.cache_service import cache_service
from app.services.core.log_collector import log_collector, LogCategory, LogLevel, LogSource
from app.services.learning import content_review_service
from app.services.learning.progress_cursor_service import (
    build_sentence_progress_locator,
    upsert_progress_cursor,
)

router = APIRouter(prefix="/api/reading", tags=["reading"])


async def _maybe_enqueue_finished_reading_content_review(
    *, rs: ReadingSession | None, user_id: str, is_finished: bool, db: AsyncSession
) -> None:
    if not is_finished or rs is None or rs.source_type != "epub":
        return

    try:
        await content_review_service.upsert_reading_chapter_item(
            db=db,
            user_id=user_id,
            source_id=rs.source_id,
            title=getattr(rs, "article_title", None) or rs.source_id,
            total_sentences=int(getattr(rs, "total_sentences", 0) or 0),
        )
    except Exception as exc:
        log_collector.log(
            f"Reading content-review enqueue failed: {exc}",
            level=LogLevel.WARN,
            category=LogCategory.GENERAL,
            source=LogSource.BACKEND,
        )


def _build_epub_sentence_locator(
    source_id: str, sentence_index: int, total_sentences: int
) -> dict | None:
    if int(total_sentences or 0) < 3:
        return None
    return build_sentence_progress_locator(source_id, sentence_index, total_sentences)


class StartSessionRequest(BaseModel):
    source_type: str  # epub, rss
    source_id: str
    article_title: Optional[str] = None
    total_word_count: int
    total_sentences: int


class HeartbeatRequest(BaseModel):
    session_id: int
    current_sentence_index: Optional[int] = None
    max_sentence_reached: Optional[int] = 0
    total_active_seconds: Optional[int] = 0
    total_idle_seconds: Optional[int] = 0
    scroll_jump_count: Optional[int] = 0

    @model_validator(mode="before")
    @classmethod
    def coerce_nulls(cls, values):
        """Convert null values to 0 for numeric fields."""
        if isinstance(values, dict):
            for field in [
                "max_sentence_reached",
                "total_active_seconds",
                "total_idle_seconds",
                "scroll_jump_count",
            ]:
                if values.get(field) is None:
                    values[field] = 0
        return values


class EndSessionRequest(BaseModel):
    session_id: int
    current_sentence_index: Optional[int] = None
    max_sentence_reached: Optional[int] = 0
    total_active_seconds: Optional[int] = 0
    total_idle_seconds: Optional[int] = 0
    scroll_jump_count: Optional[int] = 0

    @model_validator(mode="before")
    @classmethod
    def coerce_nulls(cls, values):
        """Convert null values to 0 for numeric fields."""
        if isinstance(values, dict):
            for field in [
                "max_sentence_reached",
                "total_active_seconds",
                "total_idle_seconds",
                "scroll_jump_count",
            ]:
                if values.get(field) is None:
                    values[field] = 0
        return values


class WordClickRequest(BaseModel):
    session_id: int


@router.post("/start")
async def api_start_reading(
    body: StartSessionRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Start a new reading session."""
    session_id = await start_reading_session(
        user_id=user_id,
        source_type=body.source_type,
        source_id=body.source_id,
        article_title=body.article_title or "",
        total_word_count=body.total_word_count,
        total_sentences=body.total_sentences,
        db=db,
    )

    if session_id:
        if body.source_type == "epub":
            await upsert_progress_cursor(
                db,
                user_id=user_id,
                source_type="epub",
                content_id=body.source_id,
                track_index=0,
                position_seconds=0.0,
                duration_seconds=float(max(body.total_sentences, 0)),
                is_finished=None,
                last_mode="reading",
                locator=_build_epub_sentence_locator(
                    body.source_id, -1, body.total_sentences
                ),
                keep_max_position=True,
            )
            await db.commit()
            await cache_service.bump_version("content", user_id)
        return {"success": True, "session_id": session_id}
    return {"success": False, "error": "Failed to create session"}


@router.put("/heartbeat")
async def api_heartbeat(
    body: HeartbeatRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Update reading progress (called periodically by frontend)."""
    success = await update_reading_session(
        session_id=body.session_id,
        user_id=user_id,
        max_sentence_reached=int(body.max_sentence_reached or 0),
        total_active_seconds=int(body.total_active_seconds or 0),
        total_idle_seconds=int(body.total_idle_seconds or 0),
        scroll_jump_count=int(body.scroll_jump_count or 0),
        db=db,
    )
    if success:
        stmt = select(ReadingSession).where(
            ReadingSession.id == body.session_id,
            ReadingSession.user_id == user_id,
        )
        res = await db.execute(stmt)
        rs = res.scalar_one_or_none()
        if rs and rs.source_type == "epub":
            current_sentence_index = body.current_sentence_index
            if current_sentence_index is None:
                current_sentence_index = int(body.max_sentence_reached or 0)
            current_index = int(current_sentence_index)
            is_finished = (
                rs.total_sentences > 0
                and current_index + 1 >= rs.total_sentences
            )
            await upsert_progress_cursor(
                db,
                user_id=user_id,
                source_type="epub",
                content_id=rs.source_id,
                track_index=0,
                position_seconds=float(max(current_index + 1, 0)),
                duration_seconds=float(max(rs.total_sentences, 0)),
                is_finished=is_finished,
                last_mode="reading",
                locator=_build_epub_sentence_locator(
                    rs.source_id, current_index, rs.total_sentences
                ),
                keep_max_position=False,
            )
            await db.commit()
            await cache_service.bump_version("content", user_id)
            await _maybe_enqueue_finished_reading_content_review(
                rs=rs,
                user_id=user_id,
                is_finished=is_finished,
                db=db,
            )
    return {"success": success}


@router.post("/word-click")
async def api_word_click(
    body: WordClickRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Increment word click count for high-confidence reading signal."""
    success = await increment_word_click(body.session_id, user_id=user_id, db=db)
    return {"success": success}


@router.post("/end")
async def api_end_reading(
    body: EndSessionRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """End reading session and calculate validated word count."""
    result = await end_reading_session(
        session_id=body.session_id,
        user_id=user_id,
        final_data={
            "max_sentence_reached": int(body.max_sentence_reached or 0),
            "total_active_seconds": int(body.total_active_seconds or 0),
            "total_idle_seconds": int(body.total_idle_seconds or 0),
            "scroll_jump_count": int(body.scroll_jump_count or 0),
        },
        db=db,
    )
    stmt = select(ReadingSession).where(
        ReadingSession.id == body.session_id,
        ReadingSession.user_id == user_id,
    )
    rs_result = await db.execute(stmt)
    rs = rs_result.scalar_one_or_none()
    if rs and rs.source_type == "epub":
        current_sentence_index = body.current_sentence_index
        if current_sentence_index is None:
            current_sentence_index = int(
                body.max_sentence_reached or rs.max_sentence_reached
            )
        current_index = max(int(current_sentence_index) + 1, 0)
        sentence_index = max(int(current_sentence_index), 0)
        is_finished = rs.total_sentences > 0 and current_index >= rs.total_sentences
        await upsert_progress_cursor(
            db,
            user_id=user_id,
            source_type="epub",
            content_id=rs.source_id,
            track_index=0,
            position_seconds=float(current_index),
            duration_seconds=float(max(rs.total_sentences, 0)),
            is_finished=is_finished,
            last_mode="reading",
            locator=_build_epub_sentence_locator(
                rs.source_id, sentence_index, rs.total_sentences
            ),
            keep_max_position=False,
        )
        await db.commit()
        await cache_service.bump_version("content", user_id)
        await _maybe_enqueue_finished_reading_content_review(
            rs=rs,
            user_id=user_id,
            is_finished=is_finished,
            db=db,
        )
    return result


@router.get("/stats")
async def api_reading_stats(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Get reading statistics with validated word count."""
    return await get_reading_stats_v2(user_id=user_id, db=db)
