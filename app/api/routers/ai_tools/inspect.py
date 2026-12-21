"""
Inspect Router - Word inspection with source context tracking.

This endpoint combines dictionary lookup with learning context recording,
enabling "Where did I learn this word?" features during review.
"""

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.core.language_schemas import LearningLanguage
from app.models.orm import VocabLearningLog
from app.services.core.cache_invalidation import invalidate_lookup_log_write
from app.services.dictionary.query_service import dictionary_query_service
from app.services.learning.lexical_item import (
    LexicalItemType,
    LexicalItemValidationError,
    canonicalize_lexical_item,
)
from app.services.learning.vocabulary_lookup_service import (
    record_vocabulary_lookup,
    verify_lookup_source,
)

router = APIRouter(prefix="/api", tags=["inspect"])


@router.get("/inspect")
async def inspect_word(
    word: str,
    learning_language: LearningLanguage,
    item_type: LexicalItemType,
    content_revision: str | None = None,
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
    1. Returns dictionary definitions from registered structured sources
    2. Records the source context in VocabLearningLog for later review

    Example:
        GET /api/inspect?word=pivot&learning_language=en&item_type=word&context=Let's+pivot
    """
    source_results = await dictionary_query_service.lookup_sources(word)

    # 2. Record learning context (async DB operation)
    try:
        await verify_lookup_source(
            db,
            user_id=user_id,
            learning_language=learning_language,
            source_type=source_type or "dictionary",
            source_id=source_id,
            content_revision=content_revision,
            context_sentence=context,
        )
        lookup_result = await record_vocabulary_lookup(
            learning_language=learning_language,
            item_type=item_type,
            db=db,
            user_id=user_id,
            word=word,
            source_type=source_type or "dictionary",
            source_id=source_id,
            context_sentence=context,
            audio_timestamp=timestamp,
        )
    except LexicalItemValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if lookup_result.changed:
        await invalidate_lookup_log_write(user_id)

    # Generic inspection records lexical evidence only. It never enrolls a
    # Sentence Review item because SentenceReview owns that product decision.
    return {
        "word": word,
        "learning_language": learning_language,
        "item_type": item_type,
        "canonical_text": lookup_result.identity.canonical_text,
        "logged": True,
        "log_id": lookup_result.record_id,
        "lookup_count": lookup_result.lookup_count,
        "sources": [
            _dump_dictionary_result(result)
            for result in source_results
            if getattr(result, "found", False)
        ],
    }


def _dump_dictionary_result(result):
    if result is None or not getattr(result, "found", False):
        return None
    model_dump = getattr(result, "model_dump", None)
    if model_dump is None:
        return result
    try:
        return model_dump(mode="json")
    except TypeError:
        return model_dump()


@router.get("/inspect/history")
async def get_word_history(
    word: str,
    learning_language: LearningLanguage,
    item_type: LexicalItemType,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """
    Get learning history for a word: all contexts where it was encountered.

    Enables "Where did I learn this word?" feature during review.
    """
    try:
        identity = canonicalize_lexical_item(
            word, learning_language, item_type=item_type
        )
    except LexicalItemValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    stmt = (
        select(VocabLearningLog)
        .where(
            VocabLearningLog.user_id == user_id,
            VocabLearningLog.learning_language == learning_language,
            VocabLearningLog.item_type == identity.item_type,
            VocabLearningLog.canonical_text == identity.canonical_text,
        )
        .order_by(VocabLearningLog.last_looked_up_at.desc())
    )

    result = await db.execute(stmt)
    logs = result.scalars().all()

    return {
        "word": word,
        "learning_language": learning_language,
        "item_type": identity.item_type,
        "canonical_text": identity.canonical_text,
        "total_encounters": sum(max(1, int(log.lookup_count or 1)) for log in logs),
        "history": [
            {
                "id": log.id,
                "source_type": log.source_type,
                "source_id": log.source_id,
                "context_sentence": log.context_sentence,
                "audio_timestamp": log.audio_timestamp,
                "lookup_count": max(1, int(log.lookup_count or 1)),
                "first_looked_up_at": log.first_looked_up_at.isoformat(),
                "last_looked_up_at": log.last_looked_up_at.isoformat(),
                "created_at": log.last_looked_up_at.isoformat(),
            }
            for log in logs
        ],
    }
