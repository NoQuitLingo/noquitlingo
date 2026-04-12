"""
Inspect Router - Word inspection with source context tracking.

This endpoint combines dictionary lookup with learning context recording,
enabling "Where did I learn this word?" features during review.
"""

import asyncio

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession
from typing import Optional

from app.core.db import get_db
from app.models.orm import VocabLearningLog
from app.api.deps.auth import get_current_user_id
from app.services.dictionary.query_service import dictionary_query_service

router = APIRouter(prefix="/api", tags=["inspect"])


@router.get("/inspect")
async def inspect_word(
    word: str,
    source_type: Optional[str] = Query(
        "dictionary",
        description="Source type: epub, rss, podcast, plain_text, dictionary",
    ),
    source_id: Optional[str] = Query(
        None, description="Source identifier: e.g., 'epub:economist_2024_01'"
    ),
    context: Optional[str] = Query(
        None, description="The sentence where the word was encountered"
    ),
    timestamp: Optional[float] = Query(
        None, description="Audio timestamp in seconds (for podcast/audio sources)"
    ),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """
    Inspect a word: look up definition AND record learning context.

    This endpoint:
    1. Returns dictionary definition (Collins + LDOCE if available)
    2. Records the source context in VocabLearningLog for later review

    Example:
        GET /api/inspect?word=pivot&source_id=epub:economist&context=Let's+pivot
    """
    collins_data, ldoce_data = await asyncio.gather(
        dictionary_query_service.lookup_collins(word),
        dictionary_query_service.lookup_ldoce(word),
    )

    raw_results = []
    if collins_data.found:
        raw_results.append(
            {
                "dictionary": "Collins",
                "definition": collins_data.raw_html or "",
                "source_dir": "",
            }
        )
    if ldoce_data.found:
        raw_results.append(
            {
                "dictionary": "LDOCE",
                "definition": ldoce_data.raw_html or "",
                "source_dir": "",
            }
        )

    # 2. Record learning context (async DB operation)
    log_entry = VocabLearningLog(
        user_id=user_id,
        word=word.lower().strip(),
        source_type=source_type or "dictionary",
        source_id=source_id,
        context_sentence=context,
        audio_timestamp=timestamp,
    )
    db.add(log_entry)
    await db.commit()

    # 3. Check if this word should be added to review queue (Phase 3: Deep Integration)
    # If user looks up same word 2+ times in EPUB sources, it means they're struggling
    review_item_created = False
    if source_type == "epub" and source_id:
        from sqlalchemy import select, func
        from app.models.orm import ReviewItem
        from datetime import datetime, UTC

        # Count previous lookups of this word in any EPUB
        lookup_count_result = await db.execute(
            select(func.count(VocabLearningLog.id))
            .where(VocabLearningLog.user_id == user_id)
            .where(VocabLearningLog.word == word.lower().strip())
            .where(VocabLearningLog.source_type == "epub")
        )
        lookup_count = lookup_count_result.scalar() or 0

        # If looked up 2+ times, create ReviewItem (if not already exists)
        if lookup_count >= 2:
            existing_review = await db.execute(
                select(ReviewItem)
                .where(ReviewItem.user_id == user_id)
                .where(ReviewItem.source_id == source_id)
                .where(ReviewItem.sentence_text.contains(word))  # Approximate match
            )
            if not existing_review.scalar():
                # Create a new review item for this word
                review_item = ReviewItem(
                    user_id=user_id,
                    source_id=source_id,
                    sentence_index=-1,  # -1 indicates word-level review, not sentence
                    sentence_text=context or word,  # Use context if available
                    highlighted_items=[word.lower().strip()],
                    difficulty_type="vocabulary",
                    easiness_factor=2.5,
                    interval_days=1.0,
                    repetition=0,
                    next_review_at=datetime.now(UTC),
                    created_at=datetime.now(UTC),
                )
                db.add(review_item)
                await db.commit()
                review_item_created = True

    # 4. Return combined response
    return {
        "word": word,
        "logged": True,
        "log_id": log_entry.id,
        "review_item_created": review_item_created,
        "collins": collins_data.model_dump() if collins_data else None,
        "ldoce": ldoce_data.model_dump() if ldoce_data else None,
        "raw_results": raw_results,
    }


@router.get("/inspect/history")
async def get_word_history(
    word: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """
    Get learning history for a word: all contexts where it was encountered.

    Enables "Where did I learn this word?" feature during review.
    """
    from sqlalchemy import select

    stmt = (
        select(VocabLearningLog)
        .where(
            VocabLearningLog.user_id == user_id,
            VocabLearningLog.word == word.lower().strip(),
        )
        .order_by(VocabLearningLog.created_at.desc())
    )

    result = await db.execute(stmt)
    logs = result.scalars().all()

    return {
        "word": word,
        "total_encounters": len(logs),
        "history": [
            {
                "id": log.id,
                "source_type": log.source_type,
                "source_id": log.source_id,
                "context_sentence": log.context_sentence,
                "audio_timestamp": log.audio_timestamp,
                "created_at": log.created_at.isoformat() if log.created_at else None,
            }
            for log in logs
        ],
    }
