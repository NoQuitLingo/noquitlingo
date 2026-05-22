from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, or_, desc
from typing import Any, Dict, List, Literal, Optional, Set
from datetime import timedelta
import hashlib

from app.core.db import get_db
from app.core.datetime_utils import utc_now
from app.models.orm import (
    VocabLearningLog,
    ReviewItem,
    WordProficiency,
    SentenceLearningRecord,
    User,
)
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
from app.api.deps.auth import get_current_user
from app.services.core.cache_invalidation import (
    invalidate_lookup_log_write,
    invalidate_vocab_review_content,
)
from app.services.core.cache_service import cache_service

router = APIRouter(prefix="/api/vocabulary", tags=["vocabulary"])


def _hash_token(value: Optional[str]) -> str:
    normalized = (value or "").strip().lower()
    if not normalized:
        return "_"
    return hashlib.sha1(normalized.encode("utf-8")).hexdigest()[:12]


@router.post("/log", status_code=201)
async def log_vocabulary_lookup(
    payload: VocabularyLogRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    Log a vocabulary lookup event.
    Prevents duplicate logs for the same word AND same sentence within a short window (1 minute).
    Different sentences with the same word are always logged.
    """
    normalized_word = payload.word.lower().strip()
    normalized_sentence = (payload.context_sentence or "").strip()

    # Check for recent duplicate (same word + same sentence within 60 seconds)
    cutoff_time = utc_now() - timedelta(seconds=60)

    existing_stmt = select(VocabLearningLog).where(
        VocabLearningLog.user_id == current_user.user_id_str,
        VocabLearningLog.word == normalized_word,
        VocabLearningLog.context_sentence
        == normalized_sentence,  # Check exact sentence, not source_id
        VocabLearningLog.created_at >= cutoff_time,
    )

    result = await db.execute(existing_stmt)
    existing_log = result.scalar_one_or_none()

    if existing_log:
        return {"status": "duplicate_skipped", "id": existing_log.id}

    log_entry = VocabLearningLog(
        user_id=current_user.user_id_str,
        word=normalized_word,
        source_type=payload.source_type,
        source_id=payload.source_id,
        context_sentence=normalized_sentence,
        created_at=utc_now(),
    )
    db.add(log_entry)
    await db.commit()

    await invalidate_lookup_log_write(current_user.user_id_str)

    return {"status": "logged", "id": log_entry.id}


@router.delete("/logs/{log_id}", response_model=VocabularyDeleteResponse)
async def delete_lookup_log(
    log_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    stmt = select(VocabLearningLog).where(
        VocabLearningLog.id == log_id,
        VocabLearningLog.user_id == current_user.user_id_str,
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
            ReviewItem.user_id == current_user.user_id_str,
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

    await invalidate_vocab_review_content(current_user.user_id_str)

    return VocabularyDeleteResponse(
        status="deleted",
        deleted_log_id=log_id,
        review_item_updated=review_item_updated,
        review_item_deleted=review_item_deleted,
    )


@router.get("/logs", response_model=List[VocabularyLogItem])
async def get_lookup_logs(
    source_id: Optional[str] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    offset_value = int(getattr(offset, "default", offset))
    stmt = (
        select(VocabLearningLog)
        .where(VocabLearningLog.user_id == current_user.user_id_str)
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
            WordProficiency.user_id == current_user.user_id_str,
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
    current_user: User = Depends(get_current_user),
):
    """
    Lookup history for a specific item.
    This endpoint is dedicated to explicit user lookups (VocabLearningLog).
    """
    return await fetch_word_contexts(
        db=db,
        user_id=current_user.user_id_str,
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
    current_user: User = Depends(get_current_user),
):
    """
    Explore other usages for a word/collocation, regardless of prior lookup history.
    """
    vocab_ver = await cache_service.get_version("vocab", current_user.user_id_str)
    key = cache_service.namespaced(
        "vocab",
        "usages",
        "u",
        current_user.user_id_str,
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
        user_id=current_user.user_id_str,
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
    db: AsyncSession = Depends(get_db), current_user: User = Depends(get_current_user)
):
    """
    Get a list of words/phrases the user has struggled with.
    Combines:
    1. Active Review Items (where difficulty_type='vocabulary' or 'both')
    2. WordProficiency entries with high difficulty score or 'learning' status

    Excludes words marked as 'mastered' in WordProficiency.
    """

    # 1. Fetch from Review Items (explicitly marked as unclear)
    # Filter for items that have highlighted_items (JSON list of strings)
    review_stmt = select(ReviewItem.highlighted_items).where(
        ReviewItem.user_id == current_user.user_id_str,
        ReviewItem.highlighted_items.isnot(None),
    )

    # 2. Fetch from Word Proficiency (high lookups / difficulty, excluding mastered)
    prof_stmt = select(WordProficiency.word).where(
        WordProficiency.user_id == current_user.user_id_str,
        or_(
            WordProficiency.status.in_(["new", "learning"]),
            WordProficiency.huh_count > 0,
        ),
        WordProficiency.status != "mastered",  # Explicitly exclude mastered
    )

    # 2.5 Fetch global click history from sentence-study records
    slr_stmt = (
        select(
            SentenceLearningRecord.word_clicks,
            SentenceLearningRecord.phrase_clicks,
        )
        .where(SentenceLearningRecord.user_id == current_user.user_id_str)
        .order_by(desc(SentenceLearningRecord.updated_at))
        .limit(3000)
    )

    # 2.6 Fetch vocabulary lookup logs (all materials)
    lookup_stmt = (
        select(VocabLearningLog.word)
        .where(VocabLearningLog.user_id == current_user.user_id_str)
        .order_by(desc(VocabLearningLog.created_at))
        .limit(3000)
    )

    # 3. Fetch mastered words to exclude from final result
    mastered_stmt = select(WordProficiency.word).where(
        WordProficiency.user_id == current_user.user_id_str,
        WordProficiency.status == "mastered",
    )

    # Execute queries
    review_result = await db.execute(review_stmt)
    prof_result = await db.execute(prof_stmt)
    slr_result = await db.execute(slr_stmt)
    lookup_result = await db.execute(lookup_stmt)
    mastered_result = await db.execute(mastered_stmt)

    # Build mastered set first
    mastered_set = set()
    for (word,) in mastered_result.all():
        if word:
            mastered_set.add(word.lower().strip())

    difficult_set = set()

    # Process Review Items (highlighted_items is a JSON list of strings)
    for (items,) in review_result.all():
        if items and isinstance(items, list):
            for item in items:
                if isinstance(item, str):
                    word_lower = item.lower().strip()
                    # Exclude mastered words
                    if word_lower not in mastered_set:
                        difficult_set.add(word_lower)

    # Process Proficiency Items (already filtered to exclude mastered in query)
    for (word,) in prof_result.all():
        if word:
            word_lower = word.lower().strip()
            if word_lower not in mastered_set:
                difficult_set.add(word_lower)

    # Process sentence-study click history
    for word_clicks, phrase_clicks in slr_result.all():
        for token in word_clicks or []:
            if isinstance(token, str):
                normalized = token.lower().strip()
                if normalized and normalized not in mastered_set:
                    difficult_set.add(normalized)
        for token in phrase_clicks or []:
            if isinstance(token, str):
                normalized = token.lower().strip()
                if normalized and normalized not in mastered_set:
                    difficult_set.add(normalized)

    # Process cross-material lookup logs
    for (word,) in lookup_result.all():
        if isinstance(word, str):
            normalized = word.lower().strip()
            if normalized and normalized not in mastered_set:
                difficult_set.add(normalized)

    return DifficultWordsResponse(words=list(difficult_set))


@router.get("/unfamiliar-items", response_model=UnfamiliarItemsResponse)
async def get_unfamiliar_items(
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    item_type: Literal["all", "word", "phrase"] = Query(default="all"),
    sort: Literal["recent", "count", "difficulty"] = Query(default="recent"),
    q: Optional[str] = Query(default=None, max_length=120),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return await fetch_unfamiliar_items(
        db=db,
        user_id=current_user.user_id_str,
        limit=limit,
        offset=offset,
        item_type=item_type,
        sort=sort,
        q=q,
    )
