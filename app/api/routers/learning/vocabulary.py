from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, desc
from typing import List, Literal, Optional, Set
from datetime import timedelta
import hashlib

from app.core.db import get_db
from app.core.datetime_utils import utc_now
from app.models.orm import VocabLearningLog, ReviewItem, WordProficiency
from app.services.learning.vocabulary_service import (
    fetch_word_contexts,
    fetch_word_usages,
)
from app.services.learning.unfamiliar_items_service import fetch_unfamiliar_items
from app.models.learning.vocabulary_schemas import (
    VocabularyDeleteResponse,
    DifficultWordsResponse,
    UnfamiliarItemsResponse,
    VocabularyContext,
    VocabularyLogItem,
    VocabularyLogRequest,
)
from app.api.deps.auth import get_current_user_id
from app.services.core.cache_invalidation import (
    invalidate_lookup_log_write,
    invalidate_vocab_review_content,
)
from app.services.core.cache_service import cache_service
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)

router = APIRouter(prefix="/api/vocabulary", tags=["vocabulary"])


def _clean_title_snapshot(value: Optional[str]) -> Optional[str]:
    cleaned = (value or "").strip()
    return cleaned or None


def _hash_token(value: Optional[str]) -> str:
    normalized = (value or "").strip().lower()
    if not normalized:
        return "_"
    return hashlib.sha1(normalized.encode("utf-8")).hexdigest()[:12]


@router.post("/log", status_code=201)
async def log_vocabulary_lookup(
    payload: VocabularyLogRequest,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """
    Log a vocabulary lookup event.
    Prevents duplicate logs for the same word AND same sentence within a short window (1 minute).
    Different sentences with the same word are always logged.
    """
    normalized_word = payload.word.lower().strip()
    normalized_sentence = (payload.context_sentence or "").strip()
    source_title_snapshot = _clean_title_snapshot(payload.source_title)
    chapter_title_snapshot = _clean_title_snapshot(payload.chapter_title)

    # Check for recent duplicate (same word + same sentence within 60 seconds)
    cutoff_time = utc_now() - timedelta(seconds=60)

    existing_stmt = select(VocabLearningLog).where(
        VocabLearningLog.user_id == user_id,
        VocabLearningLog.word == normalized_word,
        VocabLearningLog.context_sentence
        == normalized_sentence,  # Check exact sentence, not source_id
        VocabLearningLog.created_at >= cutoff_time,
    )

    result = await db.execute(existing_stmt)
    existing_log = result.scalar_one_or_none()

    if existing_log:
        snapshot_updated = False
        same_source = (getattr(existing_log, "source_type", None) or "") == (
            payload.source_type or ""
        ) and (getattr(existing_log, "source_id", None) or None) == (
            payload.source_id or None
        )
        if same_source:
            if (
                not getattr(existing_log, "source_title_snapshot", None)
                and source_title_snapshot
            ):
                existing_log.source_title_snapshot = source_title_snapshot
                snapshot_updated = True
            if (
                not getattr(existing_log, "chapter_title_snapshot", None)
                and chapter_title_snapshot
            ):
                existing_log.chapter_title_snapshot = chapter_title_snapshot
                snapshot_updated = True
        if snapshot_updated:
            await db.commit()
            await invalidate_lookup_log_write(user_id)
            response = {"status": "duplicate_skipped", "id": existing_log.id}
            await record_desktop_local_mutation_if_enabled(
                db,
                user_id=user_id,
                mutation_class="append_only_event",
                domain="learning",
                entity_type="vocabulary_lookup_log",
                entity_id=str(existing_log.id),
                operation="log",
                payload={
                    **response,
                    "word": normalized_word,
                    "source_type": payload.source_type,
                    "source_id": payload.source_id,
                    "context_sentence": normalized_sentence,
                    "source_title": source_title_snapshot,
                    "chapter_title": chapter_title_snapshot,
                },
            )
            return response
        return {"status": "duplicate_skipped", "id": existing_log.id}

    log_entry = VocabLearningLog(
        user_id=user_id,
        word=normalized_word,
        source_type=payload.source_type,
        source_id=payload.source_id,
        context_sentence=normalized_sentence,
        source_title_snapshot=source_title_snapshot,
        chapter_title_snapshot=chapter_title_snapshot,
        created_at=utc_now(),
    )
    db.add(log_entry)
    await db.commit()

    await invalidate_lookup_log_write(user_id)

    response = {"status": "logged", "id": log_entry.id}
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="append_only_event",
        domain="learning",
        entity_type="vocabulary_lookup_log",
        entity_id=str(log_entry.id),
        operation="log",
        payload={
            **response,
            "word": normalized_word,
            "source_type": payload.source_type,
            "source_id": payload.source_id,
            "context_sentence": normalized_sentence,
            "source_title": source_title_snapshot,
            "chapter_title": chapter_title_snapshot,
        },
    )
    return response


@router.delete("/logs/{log_id}", response_model=VocabularyDeleteResponse)
async def delete_lookup_log(
    log_id: int,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    stmt = select(VocabLearningLog).where(
        VocabLearningLog.id == log_id,
        VocabLearningLog.user_id == user_id,
    )
    result = await db.execute(stmt)
    log_entry = result.scalar_one_or_none()
    if not log_entry:
        raise HTTPException(status_code=404, detail="Lookup log not found")

    review_item_updated = False
    review_item_deleted = False

    normalized_word = (log_entry.word or "").strip().lower()
    normalized_sentence = (log_entry.context_sentence or "").strip()
    source_id = (log_entry.source_id or "").strip()

    if normalized_word and normalized_sentence and source_id:
        review_stmt = select(ReviewItem).where(
            ReviewItem.user_id == user_id,
            ReviewItem.source_id == source_id,
            ReviewItem.sentence_text == normalized_sentence,
        )
        review_result = await db.execute(review_stmt)
        review_item = review_result.scalar_one_or_none()

        if review_item:
            current_items = list(review_item.highlighted_items or [])
            filtered_items = [
                item
                for item in current_items
                if (item or "").strip().lower() != normalized_word
            ]

            if len(filtered_items) != len(current_items):
                if filtered_items:
                    review_item.highlighted_items = filtered_items
                    review_item_updated = True
                else:
                    await db.delete(review_item)
                    review_item_deleted = True

    await db.delete(log_entry)
    await db.commit()

    await invalidate_vocab_review_content(user_id)

    response = VocabularyDeleteResponse(
        status="deleted",
        deleted_log_id=log_id,
        review_item_updated=review_item_updated,
        review_item_deleted=review_item_deleted,
    )
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="versioned_user_authored_record",
        domain="learning",
        entity_type="vocabulary_lookup_log",
        entity_id=str(log_id),
        operation="delete",
        payload={
            **response.model_dump(mode="json"),
            "word": normalized_word,
            "source_id": source_id,
            "context_sentence": normalized_sentence,
        },
    )
    return response


@router.get("/logs", response_model=List[VocabularyLogItem])
async def get_lookup_logs(
    source_id: Optional[str] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    offset_value = int(getattr(offset, "default", offset))
    stmt = (
        select(VocabLearningLog)
        .where(VocabLearningLog.user_id == user_id)
        .order_by(desc(VocabLearningLog.created_at), desc(VocabLearningLog.id))
        .offset(offset_value)
        .limit(limit)
    )

    if source_id and source_id.strip():
        stmt = stmt.where(VocabLearningLog.source_id == source_id.strip())

    result = await db.execute(stmt)
    rows = result.scalars().all()

    mastered_words: Set[str] = set()
    lookup_words = {
        (row.word or "").strip().lower() for row in rows if (row.word or "").strip()
    }
    if lookup_words:
        mastered_stmt = select(WordProficiency.word).where(
            WordProficiency.user_id == user_id,
            WordProficiency.status == "mastered",
            WordProficiency.word.in_(lookup_words),
        )
        mastered_result = await db.execute(mastered_stmt)
        mastered_words = {
            (word or "").strip().lower()
            for (word,) in mastered_result.all()
            if (word or "").strip()
        }

    return [
        VocabularyLogItem(
            id=row.id,
            word=row.word,
            source_type=row.source_type,
            source_id=row.source_id,
            context_sentence=row.context_sentence,
            created_at=row.created_at,
            is_mastered=(row.word or "").strip().lower() in mastered_words,
        )
        for row in rows
    ]


@router.get("/contexts", response_model=List[VocabularyContext])
async def get_word_contexts(
    word: str,
    limit: int = 50,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """
    Lookup history for a specific item.
    This endpoint is dedicated to explicit user lookups (VocabLearningLog).
    """
    return await fetch_word_contexts(
        db=db,
        user_id=user_id,
        word=word,
        limit=limit,
    )


@router.get("/usages", response_model=List[VocabularyContext])
async def get_word_usages(
    word: str,
    limit: int = 10,
    exclude_sentence: Optional[str] = Query(default=None),
    source_type: Optional[str] = Query(default=None),
    source_id: Optional[str] = Query(default=None),
    scope: Literal["all", "current_book"] = Query(default="all"),
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """
    Explore other usages for a word/collocation, regardless of prior lookup history.
    """
    vocab_ver = await cache_service.get_version("vocab", user_id)
    key = cache_service.namespaced(
        "vocab",
        "usages",
        "u",
        user_id,
        "ver",
        str(vocab_ver),
        "w",
        _hash_token(word),
        "ex",
        _hash_token(exclude_sentence),
        "st",
        _hash_token(source_type),
        "sid",
        _hash_token(source_id),
        "scope",
        scope,
        "lim",
        str(limit),
    )

    cached = await cache_service.get(key)
    if cached is not None:
        return cached

    usages = await fetch_word_usages(
        db=db,
        user_id=user_id,
        word=word,
        limit=limit,
        exclude_sentence=exclude_sentence,
        source_type=source_type,
        source_id=source_id,
        scope=scope,
    )
    payload = [item.model_dump(mode="json") for item in usages]
    await cache_service.set(key, payload, ttl_seconds=300)
    return payload


@router.get("/difficult-words", response_model=DifficultWordsResponse)
async def get_difficult_words(
    db: AsyncSession = Depends(get_db), user_id: str = Depends(get_current_user_id)
):
    """
    Compatibility wrapper for legacy clients that expect `{ words: string[] }`.

    Canonical unfamiliar-item aggregation lives in `fetch_unfamiliar_items`.
    """
    unfamiliar = await fetch_unfamiliar_items(
        db=db,
        user_id=user_id,
        limit=100,
        offset=0,
        item_type="all",
        sort="recent",
        q=None,
    )
    return DifficultWordsResponse(words=[item.text for item in unfamiliar.items])


@router.get("/unfamiliar-items", response_model=UnfamiliarItemsResponse)
async def get_unfamiliar_items(
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    item_type: Literal["all", "word", "phrase"] = Query(default="all"),
    sort: Literal["recent", "count", "difficulty"] = Query(default="recent"),
    q: Optional[str] = Query(default=None, max_length=120),
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    return await fetch_unfamiliar_items(
        db=db,
        user_id=user_id,
        limit=limit,
        offset=offset,
        item_type=item_type,
        sort=sort,
        q=q,
    )
