from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.learning.reading_review_schemas import (
    CompleteReadingReviewSessionResponse,
    ReadingReviewItemResponse,
    ReadingReviewProgress,
    ReadingReviewProgressRequest,
    ReadingReviewProgressResponse,
    ReadingReviewQueueResponse,
    ReadingReviewSignalRequest,
    ReadingReviewSignalResponse,
    ReadingReviewTargetResponse,
    StartReadingReviewSessionResponse,
)
from app.services.core.cache_invalidation import invalidate_vocab_and_review
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)
from app.services.learning import reading_review_service
from app.services.learning.review_scheduling_service import (
    ScheduleInactiveError,
    ScheduleNotDueError,
)


logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/reading-review", tags=["reading-review"])


async def _record_mutation(
    db: AsyncSession,
    *,
    user_id: str,
    entity_type: str,
    entity_id: int,
    operation: str,
    payload: dict,
    mutation_class: str = "append_only_event",
) -> None:
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class=mutation_class,
        domain="learning",
        entity_type=entity_type,
        entity_id=str(entity_id),
        operation=operation,
        payload=payload,
        commit=False,
    )


def _queue_item_response(item) -> ReadingReviewItemResponse:
    return ReadingReviewItemResponse.model_validate(item)


def _signal_response(signal) -> ReadingReviewSignalResponse:
    return ReadingReviewSignalResponse.model_validate(signal)


@router.get("/queue", response_model=ReadingReviewQueueResponse)
async def get_reading_review_queue(
    limit: int = 20,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ReadingReviewQueueResponse:
    items, due_count, total_count = await reading_review_service.get_due_reading_queue(
        db=db,
        user_id=user_id,
        limit=limit,
    )
    return ReadingReviewQueueResponse(
        items=[_queue_item_response(item) for item in items],
        due_count=due_count,
        total_count=total_count,
    )


@router.post(
    "/items/{item_id}/sessions",
    response_model=StartReadingReviewSessionResponse,
)
async def start_reading_review_session(
    item_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> StartReadingReviewSessionResponse:
    try:
        result = await reading_review_service.start_reading_review_session(
            db=db,
            user_id=user_id,
            item_id=item_id,
            commit=False,
        )
        response = StartReadingReviewSessionResponse(
            session_id=result.session.id,
            item=ReadingReviewItemResponse(
                id=result.item.id,
                unit_source_id=result.item.unit_source_id,
                source_type=result.item.source_type,
                title=result.item.title,
                subtitle=result.item.subtitle,
                due_at=result.schedule.due_at,
                last_review_at=result.schedule.last_review_at,
                enrolled_at=result.item.enrolled_at,
                metadata=dict(result.item.metadata_json or {}),
            ),
            resumed=result.resumed,
            progress=(
                ReadingReviewProgress.model_validate(result.session.progress_state)
                if result.session.progress_state is not None
                else None
            ),
            signals=[_signal_response(signal) for signal in result.signals],
            review_targets=[
                ReadingReviewTargetResponse.model_validate(target)
                for target in result.review_targets
            ],
            highlight_sentence_indexes=list(result.highlight_sentence_indexes),
        )
        if not result.resumed:
            await _record_mutation(
                db,
                user_id=user_id,
                entity_type="reading_review_session",
                entity_id=result.session.id,
                operation="start",
                payload=response.model_dump(mode="json"),
            )
        await db.commit()
    except reading_review_service.ReadingReviewItemNotFoundError as exc:
        await db.rollback()
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (
        ScheduleInactiveError,
        ScheduleNotDueError,
        reading_review_service.ReadingReviewSourceChangedError,
    ) as exc:
        await db.rollback()
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except Exception:
        await db.rollback()
        raise
    return response


@router.post(
    "/sessions/{session_id}/signals",
    response_model=ReadingReviewSignalResponse,
)
async def record_reading_review_signal(
    session_id: int,
    req: ReadingReviewSignalRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ReadingReviewSignalResponse:
    try:
        result = await reading_review_service.record_reading_session_signal(
            db=db,
            user_id=user_id,
            session_id=session_id,
            unit_source_id=req.unit_source_id,
            sentence_index=req.sentence_index,
            sentence_text=req.sentence_text,
            query=req.query,
            metadata=req.metadata,
            commit=False,
        )
        response = _signal_response(result.signal)
        if not result.duplicate:
            await _record_mutation(
                db,
                user_id=user_id,
                entity_type="reading_review_session_signal",
                entity_id=result.signal.id,
                operation="record",
                payload={
                    "session_id": session_id,
                    "signal": response.model_dump(mode="json"),
                },
            )
        await db.commit()
    except reading_review_service.ReadingReviewSessionNotFoundError as exc:
        await db.rollback()
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (
        reading_review_service.ReadingReviewSessionCompletedError,
        reading_review_service.ReadingReviewSourceChangedError,
    ) as exc:
        await db.rollback()
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except ValueError as exc:
        await db.rollback()
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception:
        await db.rollback()
        raise
    return response


@router.put(
    "/sessions/{session_id}/progress",
    response_model=ReadingReviewProgressResponse,
)
async def update_reading_review_progress(
    session_id: int,
    req: ReadingReviewProgressRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> ReadingReviewProgressResponse:
    try:
        session = await reading_review_service.update_reading_review_progress(
            db=db,
            user_id=user_id,
            session_id=session_id,
            sentence_index=req.progress.sentence_index,
            expected_unit_source_id=req.unit_source_id,
            commit=False,
        )
        assert session.progress_updated_at is not None
        response = ReadingReviewProgressResponse(
            session_id=session.id,
            progress=ReadingReviewProgress.model_validate(session.progress_state),
            progress_updated_at=session.progress_updated_at,
        )
        await _record_mutation(
            db,
            user_id=user_id,
            entity_type="reading_review_session",
            entity_id=session.id,
            operation="update_progress",
            payload=response.model_dump(mode="json"),
            mutation_class="current_position_state",
        )
        await db.commit()
    except reading_review_service.ReadingReviewSessionNotFoundError as exc:
        await db.rollback()
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (
        reading_review_service.ReadingReviewSessionCompletedError,
        reading_review_service.ReadingReviewSourceChangedError,
    ) as exc:
        await db.rollback()
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except Exception:
        await db.rollback()
        raise
    return response


@router.post(
    "/sessions/{session_id}/complete",
    response_model=CompleteReadingReviewSessionResponse,
)
async def complete_reading_review_session(
    session_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
) -> CompleteReadingReviewSessionResponse:
    try:
        result = await reading_review_service.complete_reading_review_session(
            db=db,
            user_id=user_id,
            session_id=session_id,
            commit=False,
        )
        response = CompleteReadingReviewSessionResponse.model_validate(result)
        await _record_mutation(
            db,
            user_id=user_id,
            entity_type="reading_review_session",
            entity_id=session_id,
            operation="complete",
            payload=response.model_dump(mode="json"),
        )
        await db.commit()
    except reading_review_service.ReadingReviewSessionNotFoundError as exc:
        await db.rollback()
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (
        ScheduleInactiveError,
        ScheduleNotDueError,
        reading_review_service.ReadingReviewSourceChangedError,
    ) as exc:
        await db.rollback()
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except Exception:
        await db.rollback()
        raise
    await invalidate_vocab_and_review(user_id)
    return response
