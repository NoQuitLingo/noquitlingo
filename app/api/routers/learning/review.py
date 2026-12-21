"""Sentence Review API.

SentenceReview owns sentence identity, enrollment evidence, and product actions.
Shared Scheduling is the only owner of due time and FSRS state.
"""

from contextlib import AsyncExitStack

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.api.deps.content_runtime import get_content_read_stack, get_managed_files
from app.core.datetime_utils import utc_now
from app.models.core.language_schemas import LearningLanguage
from app.core.db import AsyncSessionFactory, get_async_session_factory, get_db
from app.models.learning.review_schemas import (
    CompleteReviewRequest,
    CompleteReviewResponse,
    CorrectReviewRequest,
    CreateReviewRequest,
    CreateReviewResponse,
    ReviewContextResponse,
    ReviewQueueItem,
    ReviewQueueResponse,
)
from app.models.orm import (
    ContentSource,
    ReviewSchedule,
    ReviewTransition,
    SentenceReviewItem,
    SourceItem,
    SourceItemUnit,
)
from app.services.content.core.source_item_reads import (
    source_item_summary_columns,
    source_item_summary_from_row,
)
from app.services.core.cache_service import cache_service
from app.services.core.managed_files import ManagedFiles
from app.services.core.source_id import get_source_type
from app.services.learning import review_command_service, review_context_service
from app.services.learning.review_projection_service import (
    project_review_items_for_user,
)
from app.services.learning.source_admission import (
    prepared_learning_source_clauses,
    review_languages,
)
from app.services.learning.review_scheduling_service import (
    ScheduleInactiveError,
    ScheduleNotDueError,
    ScheduleNotFoundError,
    TransitionNotFoundError,
    TransitionNotLatestError,
)

router = APIRouter(prefix="/api/review", tags=["review"])


def _apply_review_queue_availability_filters(statement, user_id: str):
    readable_unit_exists = exists(
        select(SourceItemUnit.id)
        .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            SourceItemUnit.source_id == SentenceReviewItem.source_id,
            *prepared_learning_source_clauses(user_id),
            SourceItemUnit.progress_total > 0,
        )
    )
    return statement.where(readable_unit_exists)


async def _review_source_metadata_by_id(
    db: AsyncSession,
    items: list[SentenceReviewItem],
) -> dict[str, dict]:
    source_ids = sorted({item.source_id for item in items if item.source_id})
    if not source_ids:
        return {}

    result = await db.execute(
        select(
            SourceItemUnit.source_id,
            SourceItemUnit.source_type,
            SourceItemUnit.title.label("chapter_title"),
            *source_item_summary_columns(),
        )
        .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            SourceItemUnit.source_id.in_(source_ids),
            *prepared_learning_source_clauses(items[0].user_id),
        )
    )
    metadata_by_source_id = {}
    for row in result.mappings():
        source_item = source_item_summary_from_row(row)
        cover = source_item.cover
        metadata_by_source_id[row["source_id"]] = {
            "source_type": row["source_type"],
            "source_title": source_item.title,
            "chapter_title": row["chapter_title"],
            "cover_url": (cover.image_url if cover else None)
            or source_item.payload_cover_url,
        }
    return metadata_by_source_id


def _build_review_queue_item(
    item: SentenceReviewItem,
    highlighted_items: list[str],
    metadata: dict | None = None,
) -> ReviewQueueItem:
    metadata = metadata or {}
    return ReviewQueueItem(
        learning_language=item.learning_language,
        id=item.id,
        source_id=item.source_id,
        source_type=metadata.get("source_type")
        or get_source_type(item.source_id, default="unknown"),
        sentence_index=item.sentence_index,
        sentence_text=item.sentence_text,
        source_title=metadata.get("source_title"),
        chapter_title=metadata.get("chapter_title"),
        cover_url=metadata.get("cover_url"),
        highlighted_items=highlighted_items,
        difficulty_type=item.difficulty_type,
        due_at=item.schedule.due_at,
        enrolled_at=item.enrolled_at,
        is_first_review=item.schedule.last_review_at is None,
    )


def _active_items_statement(user_id: str, learning_language: str | None):
    return (
        select(SentenceReviewItem)
        .join(ReviewSchedule, ReviewSchedule.id == SentenceReviewItem.schedule_id)
        .where(
            SentenceReviewItem.user_id == user_id,
            SentenceReviewItem.learning_language.in_(
                review_languages(learning_language)
            ),
        )
        .where(ReviewSchedule.status == "active")
    )


@router.get("/context/{item_id}", response_model=ReviewContextResponse)
async def get_review_context(
    item_id: int,
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
    files: ManagedFiles | None = Depends(get_managed_files),
    response_owner: AsyncExitStack = Depends(get_content_read_stack),
):
    try:
        return await review_context_service.get_sentence_review_context(
            item_id=item_id,
            user_id=user_id,
            session_factory=session_factory,
            files=files,
            response_owner=response_owner,
        )
    except review_command_service.SentenceReviewItemNotFoundError as exc:
        raise HTTPException(
            status_code=404, detail="Sentence Review item not found"
        ) from exc


@router.get("/queue", response_model=ReviewQueueResponse)
async def get_review_queue(
    user_id: str = Depends(get_current_user_id),
    limit: int = 20,
    db: AsyncSession = Depends(get_db),
    learning_language: LearningLanguage | None = None,
):
    statement = _active_items_statement(user_id, learning_language).where(
        ReviewSchedule.due_at <= utc_now()
    )
    statement = _apply_review_queue_availability_filters(statement, user_id).order_by(
        ReviewSchedule.due_at.asc(),
        SentenceReviewItem.id.asc(),
    )
    items = list((await db.scalars(statement)).all())
    projected = await project_review_items_for_user(db, user_id, items)
    eligible = [pair for pair in projected if pair[1].queue_eligible]
    visible = eligible[: max(0, limit)]
    metadata = await _review_source_metadata_by_id(
        db,
        [item for item, _projection in visible],
    )
    return ReviewQueueResponse(
        items=[
            _build_review_queue_item(
                item,
                projection.highlighted_items,
                metadata.get(item.source_id),
            )
            for item, projection in visible
        ],
        count=len(eligible),
    )


@router.get("/random", response_model=ReviewQueueResponse)
async def get_random_review(
    user_id: str = Depends(get_current_user_id),
    limit: int = 20,
    db: AsyncSession = Depends(get_db),
    learning_language: LearningLanguage | None = None,
):
    statement = _apply_review_queue_availability_filters(
        _active_items_statement(user_id, learning_language), user_id
    ).order_by(func.random())
    items = list((await db.scalars(statement)).all())
    projected = await project_review_items_for_user(db, user_id, items)
    visible = [pair for pair in projected if pair[1].queue_eligible][: max(0, limit)]
    metadata = await _review_source_metadata_by_id(
        db,
        [item for item, _projection in visible],
    )
    return ReviewQueueResponse(
        items=[
            _build_review_queue_item(
                item,
                projection.highlighted_items,
                metadata.get(item.source_id),
            )
            for item, projection in visible
        ],
        count=len(visible),
    )


def _complete_response(result, action: str) -> CompleteReviewResponse:
    return CompleteReviewResponse(
        item_id=result.item.id,
        transition_id=result.transition.id,
        action=action,
        rating=result.transition.rating,
        answered_at=result.transition.answered_at,
        next_due_at=result.schedule.due_at,
        corrected_at=result.transition.corrected_at,
    )


async def complete_review(
    req: CompleteReviewRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        result = await review_command_service.complete_sentence_review_command(
            db=db,
            user_id=user_id,
            item_id=req.item_id,
            action=req.action,
        )
    except review_command_service.SentenceReviewItemNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ScheduleNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (ScheduleInactiveError, ScheduleNotDueError) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    response = _complete_response(result, req.action)
    return response


async def correct_review(
    req: CorrectReviewRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        result = await review_command_service.correct_sentence_review_command(
            db=db,
            user_id=user_id,
            item_id=req.item_id,
            transition_id=req.transition_id,
            action=req.action,
        )
    except review_command_service.SentenceReviewItemNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (ScheduleNotFoundError, TransitionNotFoundError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (
        ScheduleInactiveError,
        TransitionNotLatestError,
        review_command_service.SentenceReviewHelpGateError,
    ) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    response = _complete_response(result, req.action)
    return response


@router.post("/create", response_model=CreateReviewResponse)
async def create_review_item(
    req: CreateReviewRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    item = await review_command_service.create_sentence_review_item_command(
        db=db,
        user_id=user_id,
        req=req,
    )
    response = CreateReviewResponse(
        id=item.id, due_at=item.schedule.due_at, learning_language=req.learning_language
    )
    return response


@router.get("/stats")
async def get_review_stats(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
    learning_language: LearningLanguage | None = None,
):
    review_version = await cache_service.get_version("review", user_id)
    cache_key = cache_service.namespaced(
        "review",
        "stats",
        learning_language or "all",
        "u",
        user_id,
        "ver",
        str(review_version),
    )
    cached = await cache_service.get(cache_key)
    if cached is not None:
        return cached

    statement = _apply_review_queue_availability_filters(
        _active_items_statement(user_id, learning_language), user_id
    )
    items = list((await db.scalars(statement)).all())
    projected = await project_review_items_for_user(db, user_id, items)
    eligible = [item for item, projection in projected if projection.queue_eligible]
    schedule_ids = [item.schedule_id for item in eligible]
    total_reviews = 0
    if schedule_ids:
        total_reviews = int(
            await db.scalar(
                select(func.count())
                .select_from(ReviewTransition)
                .where(ReviewTransition.schedule_id.in_(schedule_ids))
            )
            or 0
        )

    now = utc_now()
    payload = {
        "total_items": len(eligible),
        "due_items": sum(1 for item in eligible if item.schedule.due_at <= now),
        "total_reviews": total_reviews,
    }
    await cache_service.set(cache_key, payload, ttl_seconds=45)
    return payload
