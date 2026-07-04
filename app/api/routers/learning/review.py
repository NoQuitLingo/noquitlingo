"""
Review System API Router for SM-2 based spaced repetition.
Endpoints for managing review queue, completing reviews, and memory curve statistics.
"""

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.core.db import get_db
from app.models.orm import ReviewItem, ReviewLog, SourceItem, SourceItemUnit
from app.models.learning.review_schemas import (
    CompleteReviewRequest,
    CompleteReviewResponse,
    CreateReviewRequest,
    CreateReviewResponse,
    MemoryCurveDebugResponse,
    MemoryCurvePoint,
    MemoryCurveResponse,
    ReviewContextResponse,
    ReviewQueueItem,
    ReviewQueueResponse,
    ReviewScheduleResponse,
)
from app.api.deps.auth import get_current_user_id
from app.services.core.cache_service import cache_service
from app.services.core.log_collector import log_collector, LogLevel, LogCategory
from app.services.core.log_collector import LogSource
from app.services.learning.review_service import (
    build_memory_curve_debug,
    build_review_schedule_debug,
    calculate_sm2,
    calculate_theoretical_retention,
)
from app.services.learning import review_command_service
from app.services.core.source_id import parse_epub_source_id
from app.services.content.core.cover_resource_service import (
    build_payload_cover_url,
    build_shelf_cover_resource,
)
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)

router = APIRouter(prefix="/api/review", tags=["review"])


def _apply_review_queue_availability_filters(stmt):
    readable_epub_unit_exists = exists(
        select(SourceItemUnit.id).where(
            SourceItemUnit.source_id == ReviewItem.source_id,
            SourceItemUnit.source_type == "epub",
            SourceItemUnit.status == "active",
            SourceItemUnit.progress_unit == "sentence",
            SourceItemUnit.progress_total > 0,
        )
    )
    return stmt.where(
        or_(
            ~ReviewItem.source_id.like("epub:%"),
            readable_epub_unit_exists,
        )
    )


async def _review_source_metadata_by_id(db: AsyncSession, items) -> dict[str, dict]:
    source_ids = sorted({item.source_id for item in items if item.source_id})
    if not source_ids:
        return {}

    result = await db.execute(
        select(
            SourceItemUnit.source_id,
            SourceItemUnit.title.label("chapter_title"),
            SourceItem,
        )
        .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
        .where(SourceItemUnit.source_id.in_(source_ids))
        .where(SourceItemUnit.status == "active")
    )
    metadata_by_source_id = {}
    for row in result.all():
        source_item = row.SourceItem
        cover = build_shelf_cover_resource(source_item, include_cover=True)
        metadata_by_source_id[row.source_id] = {
            "source_title": source_item.title,
            "chapter_title": row.chapter_title,
            "cover_url": (cover.image_url if cover else None)
            or build_payload_cover_url(source_item),
        }
    return metadata_by_source_id


# ============================================================
# API Endpoints
# ============================================================


@router.get("/debug/schedule", response_model=ReviewScheduleResponse)
async def get_review_schedule_debug(
    days: int = 14,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """
    Get detailed review schedule for debugging purposes.
    Returns items grouped by date (YYYY-MM-DD), including logic trace.
    """
    return await build_review_schedule_debug(db=db, user_id=user_id, days=days)


@router.get("/debug/memory-curve", response_model=MemoryCurveDebugResponse)
async def get_memory_curve_debug(
    user_id: str = Depends(get_current_user_id),
    limit: int = 100,
    db: AsyncSession = Depends(get_db),
):
    """
    Get detailed debug info for memory curve analysis.
    Shows ReviewLog data, interval distribution, and bucket statistics.
    """
    return await build_memory_curve_debug(db=db, user_id=user_id, limit=limit)


@router.get("/context/{item_id}", response_model=ReviewContextResponse)
async def get_review_context(
    item_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """
    Get context (surrounding sentences) for a review item.
    Resolves the source content via ContentService.
    """
    # 1. Get Review Item
    stmt = (
        select(ReviewItem)
        .where(ReviewItem.id == item_id)
        .where(ReviewItem.user_id == user_id)
    )
    result = await db.execute(stmt)
    item = result.scalar_one_or_none()

    if not item:
        raise HTTPException(status_code=404, detail="Review item not found")

    parsed_epub = parse_epub_source_id(item.source_id)
    if not parsed_epub:
        return ReviewContextResponse(target_sentence=item.sentence_text)

    try:
        from app.services.content.core.content_service import content_service
        from app.models.content.content_schemas import BlockType, SourceType

        filename, chapter_index = parsed_epub

        bundle = await content_service.get_content(
            source_type=SourceType.EPUB,
            filename=filename,
            chapter_index=chapter_index,
        )

        # Flatten sentences from blocks
        all_sentences = []
        for block in bundle.blocks:
            if block.type == BlockType.PARAGRAPH:
                all_sentences.extend(block.sentences)

        # 4. Find Target and Neighbors
        # Use stored index if valid
        target_idx = item.sentence_index

        # Verify index points to correct sentence (handle content updates)
        if 0 <= target_idx < len(all_sentences):
            # Fuzzy check or exact check? Let's trust index first, but verify length
            pass
        else:
            # Fallback: find by text
            try:
                target_idx = all_sentences.index(item.sentence_text)
            except ValueError:
                # Text mismatch (maybe cleaned?), return just target
                return ReviewContextResponse(
                    target_sentence=item.sentence_text, source_title=bundle.title
                )

        # 5. Extract Context
        prev_sent = all_sentences[target_idx - 1] if target_idx > 0 else None
        next_sent = (
            all_sentences[target_idx + 1]
            if target_idx < len(all_sentences) - 1
            else None
        )

        return ReviewContextResponse(
            previous_sentence=prev_sent,
            target_sentence=item.sentence_text,
            next_sentence=next_sent,
            source_title=bundle.metadata.get("filename", "epub"),
            chapter_title=bundle.title,
        )

    except Exception as e:
        log_collector.log(
            f"Error fetching context: {e}",
            level=LogLevel.WARN,
            category=LogCategory.GENERAL,
            source=LogSource.BACKEND,
        )
        # Graceful fallback
        return ReviewContextResponse(target_sentence=item.sentence_text)


@router.get("/queue", response_model=ReviewQueueResponse)
async def get_review_queue(
    user_id: str = Depends(get_current_user_id),
    limit: int = 20,
    db: AsyncSession = Depends(get_db),
):
    """Get review items that are due for review (next_review_at <= now)."""
    now = utc_now()

    stmt = (
        select(ReviewItem)
        .where(ReviewItem.user_id == user_id)
        .where(ReviewItem.next_review_at <= now)
    )
    stmt = _apply_review_queue_availability_filters(stmt).order_by(
        ReviewItem.next_review_at.asc()
    ).limit(limit)

    result = await db.execute(stmt)
    items = result.scalars().all()
    source_metadata = await _review_source_metadata_by_id(db, items)

    # Get total count of due items
    count_stmt = (
        select(func.count())
        .select_from(ReviewItem)
        .where(ReviewItem.user_id == user_id)
        .where(ReviewItem.next_review_at <= now)
    )
    count_stmt = _apply_review_queue_availability_filters(count_stmt)
    count_result = await db.execute(count_stmt)
    total_count = count_result.scalar() or 0

    return ReviewQueueResponse(
        items=[
            ReviewQueueItem(
                id=item.id,
                source_id=item.source_id,
                sentence_index=item.sentence_index,
                sentence_text=item.sentence_text,
                source_title=source_metadata.get(item.source_id, {}).get(
                    "source_title"
                ),
                chapter_title=source_metadata.get(item.source_id, {}).get(
                    "chapter_title"
                ),
                cover_url=source_metadata.get(item.source_id, {}).get("cover_url"),
                highlighted_items=item.highlighted_items or [],
                difficulty_type=item.difficulty_type,
                interval_days=item.interval_days,
                repetition=item.repetition,
                next_review_at=item.next_review_at.isoformat(),
                created_at=item.created_at.isoformat(),
            )
            for item in items
        ],
        count=total_count,
    )


@router.get("/random", response_model=ReviewQueueResponse)
async def get_random_review(
    user_id: str = Depends(get_current_user_id),
    limit: int = 20,
    db: AsyncSession = Depends(get_db),
):
    """Get random review items for extra practice (does not affect SM-2 schedule)."""
    # Use random ordering
    stmt = (
        select(ReviewItem)
        .where(ReviewItem.user_id == user_id)
        .order_by(func.random())
        .limit(limit)
    )

    result = await db.execute(stmt)
    items = result.scalars().all()

    return ReviewQueueResponse(
        items=[
            ReviewQueueItem(
                id=item.id,
                source_id=item.source_id,
                sentence_index=item.sentence_index,
                sentence_text=item.sentence_text,
                highlighted_items=item.highlighted_items or [],
                difficulty_type=item.difficulty_type,
                interval_days=item.interval_days,
                repetition=item.repetition,
                next_review_at=item.next_review_at.isoformat(),
                created_at=item.created_at.isoformat(),
            )
            for item in items
        ],
        count=len(items),
    )


@router.post("/undo", response_model=ReviewQueueItem)
async def undo_last_review(
    user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)
):
    """
    Undo the last review action for the user.
    Restores the item's state (interval, rep, EF) and deletes the log.
    """
    try:
        item = await review_command_service.undo_last_review_command(
            db=db,
            user_id=user_id,
        )
    except review_command_service.ReviewHistoryNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except review_command_service.ReviewItemNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    response = ReviewQueueItem(
        id=item.id,
        source_id=item.source_id,
        sentence_index=item.sentence_index,
        sentence_text=item.sentence_text,
        highlighted_items=item.highlighted_items or [],
        difficulty_type=item.difficulty_type,
        interval_days=item.interval_days,
        repetition=item.repetition,
        next_review_at=item.next_review_at.isoformat(),
        created_at=item.created_at.isoformat(),
    )
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="append_only_event",
        domain="learning",
        entity_type="review_item",
        entity_id=str(item.id),
        operation="undo_last",
        payload=response.model_dump(mode="json"),
    )
    return response


@router.post("/complete", response_model=CompleteReviewResponse)
async def complete_review(
    req: CompleteReviewRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Complete a review and update SM-2 scheduling parameters."""
    # Validate quality: 1=forgot, 2=remembered after help, 3=remembered, 5=easy
    if req.quality not in (1, 2, 3, 5):
        raise HTTPException(status_code=400, detail="Quality must be 1, 2, 3, or 5")

    try:
        item = await review_command_service.complete_review_command(
            db=db,
            user_id=user_id,
            req=req,
            calculate_sm2_fn=calculate_sm2,
        )
    except review_command_service.ReviewItemNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    response = CompleteReviewResponse(
        next_review_at=item.next_review_at.isoformat(),
        new_interval=item.interval_days,
        new_ef=item.easiness_factor,
        repetition=item.repetition,
    )
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="append_only_event",
        domain="learning",
        entity_type="review_item",
        entity_id=str(req.item_id),
        operation="complete",
        payload={
            "request": req.model_dump(mode="json"),
            "response": response.model_dump(mode="json"),
        },
    )
    return response


@router.post("/create", response_model=CreateReviewResponse)
async def create_review_item(
    req: CreateReviewRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Create a new review item (typically called when user studies a sentence)."""
    item = await review_command_service.create_review_item_command(
        db=db,
        user_id=user_id,
        req=req,
    )

    response = CreateReviewResponse(
        id=item.id, next_review_at=item.next_review_at.isoformat()
    )
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="append_only_event",
        domain="learning",
        entity_type="review_item",
        entity_id=str(item.id),
        operation="create",
        payload={
            "request": req.model_dump(mode="json"),
            "response": response.model_dump(mode="json"),
        },
    )
    return response


@router.get("/memory-curve", response_model=MemoryCurveResponse)
async def get_memory_curve(
    user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)
):
    """
    Get memory curve statistics comparing theoretical Ebbinghaus curve
    with user's actual retention rate at key time points.

    Delegates to shared function in app.database.performance.
    """
    from app.database import get_memory_curve_data

    data = await get_memory_curve_data(user_id)

    # Transform to response model format
    theoretical = [
        MemoryCurvePoint(
            days_since_first_review=point["day"],
            retention_rate=round(point["retention"] * 100, 1),
        )
        for point in data["ebbinghaus"]
    ]

    actual_points = [
        MemoryCurvePoint(
            days_since_first_review=point["day"],
            retention_rate=round(point["retention"] * 100, 1)
            if point["retention"] is not None
            else round(calculate_theoretical_retention(point["day"]) * 100, 1),
        )
        for point in data["actual"]
    ]

    return MemoryCurveResponse(
        theoretical=theoretical,
        actual=actual_points,
        total_reviews=data["total_reviews"],
        successful_reviews=data["successful_reviews"],
    )


@router.get("/stats")
async def get_review_stats(
    user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)
):
    """Get overall review statistics for the user."""
    review_ver = await cache_service.get_version("review", user_id)
    cache_key = cache_service.namespaced(
        "review",
        "stats",
        "u",
        user_id,
        "ver",
        str(review_ver),
    )
    cached = await cache_service.get(cache_key)
    if cached is not None:
        return cached

    # Total items
    total_stmt = (
        select(func.count())
        .select_from(ReviewItem)
        .where(ReviewItem.user_id == user_id)
    )
    total_result = await db.execute(total_stmt)
    total_items = total_result.scalar() or 0

    # Due items
    now = utc_now()
    due_stmt = (
        select(func.count())
        .select_from(ReviewItem)
        .where(ReviewItem.user_id == user_id)
        .where(ReviewItem.next_review_at <= now)
    )
    due_result = await db.execute(due_stmt)
    due_items = due_result.scalar() or 0

    # Total reviews done
    reviews_stmt = (
        select(func.count())
        .select_from(ReviewLog)
        .join(ReviewItem)
        .where(ReviewItem.user_id == user_id)
    )
    reviews_result = await db.execute(reviews_stmt)
    total_reviews = reviews_result.scalar() or 0

    # Average EF
    avg_ef_stmt = select(func.avg(ReviewItem.easiness_factor)).where(
        ReviewItem.user_id == user_id
    )
    avg_ef_result = await db.execute(avg_ef_stmt)
    avg_ef = avg_ef_result.scalar() or 2.5

    payload = {
        "total_items": total_items,
        "due_items": due_items,
        "total_reviews": total_reviews,
        "average_easiness_factor": round(avg_ef, 2),
    }
    await cache_service.set(cache_key, payload, ttl_seconds=45)
    return payload
