from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import desc, select, tuple_
from typing import List, Literal, Optional
from datetime import datetime
import hashlib

from app.core.db import get_db
from app.core.datetime_utils import ensure_utc_datetime
from app.models.orm import SentenceReviewItem, VocabLearningLog
from app.services.content.subscription import source_title_service
from app.services.learning.vocabulary_service import (
    fetch_word_contexts,
    fetch_word_usages,
)
from app.services.learning.vocabulary_usage_pipeline import (
    apply_epub_artifact_source_filter,
    enrich_source_titles,
    source_ids_share_epub_artifact,
    source_ids_share_epub_artifact_across_unit_models,
)
from app.services.learning.unfamiliar_items_service import fetch_unfamiliar_items
from app.models.learning.vocabulary_schemas import (
    VocabularyDeleteResponse,
    DifficultWordsResponse,
    UnfamiliarItemsResponse,
    VocabularyContext,
    VocabularyLogItem,
    VocabularyLogRequest,
    VocabularyLogWriteResponse,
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
from app.services.learning.lexical_item import (
    LexicalItemValidationError,
    try_canonicalize_lexical_item,
)
from app.services.learning.lexical_mastery_service import (
    get_mastered_lexical_item_keys,
)
from app.services.learning.vocabulary_lookup_service import record_vocabulary_lookup
from app.services.learning.reading_review_service import (
    lock_reading_review_query_source,
    record_ordinary_reading_query,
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


def _apply_vocab_log_before_cursor(
    stmt,
    *,
    before_created_at: datetime,
    before_id: int,
):
    return stmt.where(
        tuple_(VocabLearningLog.last_looked_up_at, VocabLearningLog.id)
        < tuple_(before_created_at, before_id)
    )


@router.post("/log", status_code=201, response_model=VocabularyLogWriteResponse)
async def log_vocabulary_lookup(
    payload: VocabularyLogRequest,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    """Create or update one vocabulary lookup record per source context."""
    try:
        reading_source_admitted = False
        if payload.source_id and payload.sentence_index is not None:
            reading_source_admitted = await lock_reading_review_query_source(
                db,
                source_type=payload.source_type,
                unit_source_id=payload.source_id,
            )
        result = await record_vocabulary_lookup(
            db=db,
            user_id=user_id,
            word=payload.word,
            source_type=payload.source_type,
            source_id=payload.source_id,
            context_sentence=payload.context_sentence,
            source_title=payload.source_title,
            chapter_title=payload.chapter_title,
            commit=False,
        )
        if (
            reading_source_admitted
            and payload.source_id
            and payload.sentence_index is not None
        ):
            await record_ordinary_reading_query(
                db=db,
                user_id=user_id,
                source_type=payload.source_type,
                unit_source_id=payload.source_id,
                sentence_index=payload.sentence_index,
                sentence_text=payload.context_sentence or payload.word,
                query=payload.word,
                title=payload.chapter_title,
                subtitle=payload.source_title,
                observed_at=result.last_looked_up_at,
                increment_occurrence=result.status != "duplicate_skipped",
                commit=False,
            )
        response = VocabularyLogWriteResponse(
            status=result.status,
            id=result.record_id,
            lookup_count=result.lookup_count,
            first_looked_up_at=result.first_looked_up_at,
            last_looked_up_at=result.last_looked_up_at,
        )

        if result.changed:
            await record_desktop_local_mutation_if_enabled(
                db,
                user_id=user_id,
                mutation_class="versioned_user_authored_record",
                domain="learning",
                entity_type="vocabulary_lookup_log",
                entity_id=str(result.record_id),
                operation="upsert",
                payload={
                    **response.model_dump(mode="json"),
                    "word": result.word,
                    "source_type": result.source_type,
                    "source_id": result.source_id,
                    "context_sentence": result.context_sentence,
                    "source_title": result.source_title,
                    "chapter_title": result.chapter_title,
                },
                commit=False,
            )
        await db.commit()
    except LexicalItemValidationError as exc:
        await db.rollback()
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception:
        await db.rollback()
        raise
    if result.changed:
        await invalidate_lookup_log_write(user_id)
    return response


@router.delete("/logs/{log_id}", response_model=VocabularyDeleteResponse)
async def delete_lookup_log(
    log_id: int,
    current_source_id: Optional[str] = Query(default=None),
    current_sentence_index: Optional[int] = Query(default=None, ge=0),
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

    log_identity = try_canonicalize_lexical_item(log_entry.word)
    normalized_word = log_identity.canonical_text if log_identity else ""
    normalized_sentence = (log_entry.context_sentence or "").strip()
    source_id = (log_entry.source_id or "").strip()
    current_source_id_value = str(
        getattr(current_source_id, "default", current_source_id) or ""
    ).strip()
    current_sentence_index_raw = getattr(
        current_sentence_index,
        "default",
        current_sentence_index,
    )
    current_sentence_index_value = (
        int(current_sentence_index_raw)
        if current_sentence_index_raw is not None
        else None
    )

    should_sync_review_item = (
        not current_source_id_value or current_sentence_index_value is not None
    )
    if (
        normalized_word
        and normalized_sentence
        and source_id
        and should_sync_review_item
    ):
        review_source_id = source_id
        if current_source_id_value == source_id or (
            source_ids_share_epub_artifact_across_unit_models(
                source_id,
                current_source_id_value,
            )
        ):
            review_source_id = current_source_id_value
        review_stmt = select(SentenceReviewItem).where(
            SentenceReviewItem.user_id == user_id,
            SentenceReviewItem.source_id == review_source_id,
            SentenceReviewItem.sentence_text == normalized_sentence,
        )
        if current_sentence_index_value is not None:
            review_stmt = review_stmt.where(
                SentenceReviewItem.sentence_index == current_sentence_index_value
            )
        review_result = await db.execute(review_stmt)
        review_items = list(review_result.scalars().all())
        if len(review_items) == 1:
            review_item = review_items[0]
            current_items = list(review_item.highlighted_items or [])
            filtered_items = [
                item
                for item in current_items
                if (
                    (item_identity := try_canonicalize_lexical_item(item)) is None
                    or log_identity is None
                    or item_identity.key != log_identity.key
                )
            ]

            if len(filtered_items) != len(current_items):
                review_item.highlighted_items = filtered_items
                review_item_updated = True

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
            "current_source_id": current_source_id_value or None,
            "current_sentence_index": current_sentence_index_value,
            "context_sentence": normalized_sentence,
        },
    )
    return response


@router.get("/logs", response_model=List[VocabularyLogItem])
async def get_lookup_logs(
    source_id: Optional[str] = Query(default=None),
    scope: Literal["unit", "current_book"] = "unit",
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(
        default=0,
        ge=0,
        description="Legacy offset pagination; prefer the before_* cursor pair.",
    ),
    before_created_at: Optional[datetime] = Query(
        default=None,
        description="Exclusive created_at cursor from the last item of the prior page.",
    ),
    before_id: Optional[int] = Query(
        default=None,
        ge=1,
        description="Exclusive id tie-breaker paired with before_created_at.",
    ),
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    offset_value = int(getattr(offset, "default", offset))
    limit_value = int(getattr(limit, "default", limit))
    before_created_at_value = getattr(
        before_created_at,
        "default",
        before_created_at,
    )
    before_id_value = getattr(before_id, "default", before_id)
    has_cursor_time = before_created_at_value is not None
    has_cursor_id = before_id_value is not None
    if has_cursor_time != has_cursor_id:
        raise HTTPException(
            status_code=422,
            detail="before_created_at and before_id must be provided together",
        )
    if has_cursor_time and offset_value:
        raise HTTPException(
            status_code=422,
            detail="offset cannot be combined with the before_* cursor",
        )

    cursor_created_at = (
        ensure_utc_datetime(before_created_at_value) if has_cursor_time else None
    )
    cursor_id = int(before_id_value) if has_cursor_id else None
    target_source_id = (source_id or "").strip()
    is_current_book_scope = scope == "current_book"
    stmt = select(VocabLearningLog).where(VocabLearningLog.user_id == user_id)
    if is_current_book_scope:
        stmt = apply_epub_artifact_source_filter(
            stmt,
            VocabLearningLog.source_id,
            target_source_id,
        )
    elif target_source_id:
        stmt = stmt.where(VocabLearningLog.source_id == target_source_id)
    if cursor_created_at is not None and cursor_id is not None:
        stmt = _apply_vocab_log_before_cursor(
            stmt,
            before_created_at=cursor_created_at,
            before_id=cursor_id,
        )
    stmt = stmt.order_by(
        desc(VocabLearningLog.last_looked_up_at),
        desc(VocabLearningLog.id),
    )
    if is_current_book_scope:
        rows = []
        matching_rows_seen = 0
        candidate_stmt = stmt
        candidate_batch_size = max(limit_value, 500)
        while len(rows) < limit_value:
            candidate_result = await db.execute(
                candidate_stmt.limit(candidate_batch_size)
            )
            candidates = list(candidate_result.scalars().all())
            if not candidates:
                break
            for row in candidates:
                if not source_ids_share_epub_artifact(
                    row.source_id,
                    target_source_id,
                ):
                    continue
                if matching_rows_seen >= offset_value:
                    rows.append(row)
                    if len(rows) >= limit_value:
                        break
                matching_rows_seen += 1
            if len(candidates) < candidate_batch_size:
                break
            last_candidate = candidates[-1]
            candidate_stmt = _apply_vocab_log_before_cursor(
                stmt,
                before_created_at=last_candidate.last_looked_up_at,
                before_id=last_candidate.id,
            )
    else:
        page_stmt = stmt
        if cursor_created_at is None:
            page_stmt = page_stmt.offset(offset_value)
        result = await db.execute(page_stmt.limit(limit_value))
        rows = list(result.scalars().all())

    mastered_keys = await get_mastered_lexical_item_keys(db, user_id)

    unresolved_title_rows = []
    for row in rows:
        source_type = (row.source_type or "").strip().lower()
        source_id_value = (row.source_id or "").strip()
        source_title_hint = getattr(row, "source_title_snapshot", None)
        chapter_title_hint = getattr(row, "chapter_title_snapshot", None)
        normalized_source_title = source_title_service.normalize_source_title_hint(
            source_type,
            source_title_hint,
        )
        needs_indexed_title = not normalized_source_title
        if (
            source_type in {"epub", "podcast"}
            and source_id_value
            and needs_indexed_title
        ):
            unresolved_title_rows.append(
                {
                    "log_id": row.id,
                    "source_type": source_type,
                    "source_id": source_id_value,
                    "source_title_hint": source_title_hint,
                    "chapter_title_hint": chapter_title_hint,
                }
            )

    enriched_title_rows = await enrich_source_titles(
        db,
        user_id,
        unresolved_title_rows,
    )
    resolved_titles_by_log_id = {
        title_row["log_id"]: title_row for title_row in enriched_title_rows
    }

    items: List[VocabularyLogItem] = []
    for row in rows:
        source_type = (row.source_type or "").strip().lower()
        resolved_titles = resolved_titles_by_log_id.get(row.id, {})
        source_title = source_title_service.normalize_source_title_hint(
            source_type,
            getattr(row, "source_title_snapshot", None),
        ) or resolved_titles.get("source_title")
        chapter_title = _clean_title_snapshot(
            getattr(row, "chapter_title_snapshot", None)
        ) or resolved_titles.get("chapter_title")
        source_label = (
            chapter_title
            or source_title
            or resolved_titles.get("source_label")
            or row.source_id
            or row.source_type
        )
        items.append(
            VocabularyLogItem(
                id=row.id,
                word=row.word,
                source_type=row.source_type,
                source_id=row.source_id,
                source_title=source_title,
                chapter_title=chapter_title,
                source_label=source_label,
                context_sentence=row.context_sentence,
                created_at=row.last_looked_up_at,
                lookup_count=max(1, int(row.lookup_count or 1)),
                first_looked_up_at=row.first_looked_up_at,
                last_looked_up_at=row.last_looked_up_at,
                is_mastered=(
                    (identity := try_canonicalize_lexical_item(row.word)) is not None
                    and identity.key in mastered_keys
                ),
            )
        )
    return items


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
    sort: Literal["recent", "count"] = Query(default="recent"),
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
