from fastapi import APIRouter, HTTPException, Depends
from pydantic import BaseModel
from typing import List, Optional
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.learning.proficiency_service import proficiency_service
from app.api.deps.auth import get_current_user_id
from app.services.core.cache_service import cache_service
from app.core.db import get_db
from app.models.orm import ReviewItem

router = APIRouter(tags=["Proficiency"])


class WordUpdatePayload(BaseModel):
    word: str
    status: str = "mastered"  # mastered, learning, unseen


class SweepPayload(BaseModel):
    swept_words: List[str]
    inspected_words: List[str]
    book_code: Optional[str] = None  # Context for analysis


@router.put("/api/proficiency/word")
async def update_word_proficiency(
    payload: WordUpdatePayload,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """
    Explicitly update a word's status (e.g., Mark as Known).
    """
    try:
        normalized_status = (payload.status or "mastered").strip().lower()
        if normalized_status == "mastered":
            record = await proficiency_service.master_word(
                word=payload.word,
                user_id=user_id,
                source="manual",
            )
        elif normalized_status in {"learning", "unseen"}:
            record = await proficiency_service.set_word_status(
                word=payload.word,
                status=normalized_status,
                user_id=user_id,
                source="manual",
            )
        else:
            raise HTTPException(
                status_code=400,
                detail="Unsupported status. Use mastered, learning, or unseen.",
            )

        removed_from_review_items = 0
        updated_review_items = 0
        normalized_word = " ".join(
            (record.word or payload.word or "").strip().lower().split()
        )

        if normalized_status == "mastered" and normalized_word:
            stmt = select(ReviewItem).where(
                ReviewItem.user_id == user_id,
                ReviewItem.highlighted_items.isnot(None),
            )
            result = await db.execute(stmt)
            review_items = result.scalars().all()

            for item in review_items:
                highlighted = item.highlighted_items or []
                if not isinstance(highlighted, list):
                    continue

                filtered = [
                    token
                    for token in highlighted
                    if isinstance(token, str)
                    and " ".join(token.strip().lower().split()) != normalized_word
                ]
                if len(filtered) == len(highlighted):
                    continue

                if filtered:
                    item.highlighted_items = filtered
                    updated_review_items += 1
                else:
                    await db.delete(item)
                    removed_from_review_items += 1

            if updated_review_items > 0 or removed_from_review_items > 0:
                await db.commit()

        await cache_service.bump_version("vocab", user_id)
        await cache_service.bump_version("review", user_id)
        await cache_service.bump_version("content", user_id)

        return {
            "status": "success",
            "word": record.word,
            "new_status": record.status,
            "review_items_updated": updated_review_items,
            "review_items_removed": removed_from_review_items,
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/api/proficiency/sweep")
async def sweep_words(
    payload: SweepPayload, user_id: str = Depends(get_current_user_id)
):
    """
    Batch mark words as known (Sweep) and analyze frequency bands.
    """
    try:
        result = await proficiency_service.process_sweep(
            user_id=user_id,
            swept_words=payload.swept_words,
            inspected_words=payload.inspected_words,
        )
        return result
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


class CalibrationItem(BaseModel):
    sentence_text: str
    status: str  # clear, confused
    confused_words: List[str] = []


class CalibrationPayload(BaseModel):
    session_data: List[CalibrationItem]


@router.post("/api/proficiency/calibrate")
async def calibrate_proficiency(
    payload: CalibrationPayload, user_id: str = Depends(get_current_user_id)
):
    """
    Process a calibration session to update proficiency and diagnose syntax gaps.
    """
    try:
        # Convert Pydantic models to dicts for service
        session_data = [item.model_dump() for item in payload.session_data]

        result = await proficiency_service.analyze_calibration(
            user_id=user_id, session_data=session_data
        )
        return result
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/api/proficiency/calibration/session")
async def get_calibration_session(level: int = 0, count: int = 5):
    """
    Get a new batch of sentences for the calibration session.
    """
    try:
        sentences = await proficiency_service.generate_calibration_session(
            level=level, count=count
        )
        return {"sentences": sentences, "level": level}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


# --- Calibration Level Persistence ---


class CalibrationLevelPayload(BaseModel):
    level: int  # 0-11


@router.put("/api/proficiency/calibration/level")
async def save_calibration_level(
    payload: CalibrationLevelPayload, user_id: str = Depends(get_current_user_id)
):
    """
    Save user's calibration level.
    Called after calibration is complete.
    """
    try:
        result = await proficiency_service.save_calibration_level(
            level=payload.level, user_id=user_id
        )
        return result
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/api/proficiency/calibration/level")
async def get_calibration_level(user_id: str = Depends(get_current_user_id)):
    """
    Get user's saved calibration level.
    Used by Reading Mode to auto-select highlight band.
    """
    try:
        result = await proficiency_service.get_calibration_level(user_id=user_id)
        if result is None:
            return {"level": None, "message": "No calibration found"}
        return result
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
