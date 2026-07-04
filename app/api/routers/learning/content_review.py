from typing import List

from fastapi import APIRouter, Body, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.learning.content_review_schemas import (
    AbandonContentReviewRequest,
    CompleteContentReviewRequest,
    EnqueuePodcastContentReviewRequest,
    EnqueuePodcastContentReviewResponse,
    ContentReviewItemResponse,
    ContentReviewQueueResponse,
    ContentReviewSessionResultResponse,
    ContentReviewSignalResponse,
    StartContentReviewSessionResponse,
    UpdateContentReviewProgressRequest,
    UpdateContentReviewProgressResponse,
)
from app.services.learning import content_review_service
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)

router = APIRouter(prefix="/api/content-review", tags=["content-review"])


def _item_response(item) -> ContentReviewItemResponse:
    return ContentReviewItemResponse.model_validate(item)


@router.get("/reading/queue", response_model=ContentReviewQueueResponse)
async def get_reading_content_review_queue(
    user_id: str = Depends(get_current_user_id),
    limit: int = 20,
    db: AsyncSession = Depends(get_db),
):
    items, due_count, total_count = await content_review_service.get_due_queue(
        db=db,
        user_id=user_id,
        review_type="reading_chapter",
        limit=limit,
    )
    return ContentReviewQueueResponse(
        items=[_item_response(item) for item in items],
        due_count=due_count,
        total_count=total_count,
    )


@router.post(
    "/podcast/{episode_id}/enqueue", response_model=EnqueuePodcastContentReviewResponse
)
async def enqueue_podcast_content_review_item(
    episode_id: int,
    req: EnqueuePodcastContentReviewRequest = Body(
        default_factory=EnqueuePodcastContentReviewRequest
    ),
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        item_id, created = await content_review_service.enqueue_podcast_episode_item(
            db=db,
            user_id=user_id,
            episode_id=episode_id,
            unclear_marks=(
                [mark.model_dump(mode="json") for mark in req.unclear_marks]
                if req.unclear_marks is not None
                else None
            ),
        )
    except content_review_service.ContentReviewSourceNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    response = EnqueuePodcastContentReviewResponse(item_id=item_id, created=created)
    if created:
        await record_desktop_local_mutation_if_enabled(
            db,
            user_id=user_id,
            mutation_class="append_only_event",
            domain="learning",
            entity_type="content_review_item",
            entity_id=str(item_id),
            operation="enqueue_podcast",
            payload={
                "episode_id": episode_id,
                "request": req.model_dump(mode="json"),
                "response": response.model_dump(mode="json"),
            },
        )
    return response


@router.get("/podcast/queue", response_model=ContentReviewQueueResponse)
async def get_podcast_content_review_queue(
    user_id: str = Depends(get_current_user_id),
    limit: int = 20,
    db: AsyncSession = Depends(get_db),
):
    items, due_count, total_count = await content_review_service.get_due_queue(
        db=db,
        user_id=user_id,
        review_type="podcast_episode",
        limit=limit,
    )
    return ContentReviewQueueResponse(
        items=[_item_response(item) for item in items],
        due_count=due_count,
        total_count=total_count,
    )


@router.post("/items/{item_id}/sessions", response_model=StartContentReviewSessionResponse)
async def start_content_review_session(
    item_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        item, session, resumed = await content_review_service.start_content_review_session(
            db=db,
            user_id=user_id,
            item_id=item_id,
        )
    except content_review_service.ContentReviewItemNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except content_review_service.ContentReviewItemUnavailableError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    return StartContentReviewSessionResponse(
        review_session_id=session.id,
        item=_item_response(item),
        resumed=resumed,
        progress_state=dict(getattr(session, "progress_state", None) or {}) or None,
    )


@router.put(
    "/items/{item_id}/sessions/{session_id}/progress",
    response_model=UpdateContentReviewProgressResponse,
)
async def update_content_review_session_progress(
    item_id: int,
    session_id: int,
    req: UpdateContentReviewProgressRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        payload = await content_review_service.update_content_review_session_progress(
            db=db,
            user_id=user_id,
            item_id=item_id,
            review_session_id=session_id,
            progress_state=req.progress_state.model_dump(mode="json"),
        )
    except (
        content_review_service.ContentReviewItemNotFoundError,
        content_review_service.ContentReviewSessionNotFoundError,
    ) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except content_review_service.ContentReviewItemUnavailableError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    response = UpdateContentReviewProgressResponse(**payload)
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="current_position_state",
        domain="learning",
        entity_type="content_review_session",
        entity_id=str(session_id),
        operation="update_progress",
        payload={
            "item_id": item_id,
            "request": req.model_dump(mode="json"),
            "response": response.model_dump(mode="json"),
        },
    )
    return response


@router.get("/items/{item_id}", response_model=ContentReviewItemResponse)
async def get_content_review_item(
    item_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    item = await content_review_service.get_content_review_item(
        db=db,
        user_id=user_id,
        item_id=item_id,
    )
    if item is None:
        raise HTTPException(status_code=404, detail="Content review item not found")
    return _item_response(item)


@router.get("/items/{item_id}/signals", response_model=List[ContentReviewSignalResponse])
async def get_content_review_signals(
    item_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    signals = await content_review_service.get_content_review_signals(
        db=db,
        user_id=user_id,
        item_id=item_id,
    )
    return [ContentReviewSignalResponse.model_validate(signal) for signal in signals]


@router.post(
    "/items/{item_id}/complete", response_model=ContentReviewSessionResultResponse
)
async def complete_content_review_item(
    item_id: int,
    req: CompleteContentReviewRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        payload = await content_review_service.complete_content_review_session(
            db=db,
            user_id=user_id,
            item_id=item_id,
            review_session_id=req.review_session_id,
            signal_count=req.signal_count,
            signals=[signal.model_dump(mode="json") for signal in req.signals],
            result_summary=req.result_summary,
        )
    except (
        content_review_service.ContentReviewItemNotFoundError,
        content_review_service.ContentReviewSessionNotFoundError,
    ) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    response = ContentReviewSessionResultResponse(**payload)
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="append_only_event",
        domain="learning",
        entity_type="content_review_session",
        entity_id=str(req.review_session_id),
        operation="complete",
        payload={
            "item_id": item_id,
            "request": req.model_dump(mode="json"),
            "response": response.model_dump(mode="json"),
        },
    )
    return response


@router.post(
    "/items/{item_id}/abandon", response_model=ContentReviewSessionResultResponse
)
async def abandon_content_review_item(
    item_id: int,
    req: AbandonContentReviewRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        payload = await content_review_service.abandon_content_review_session(
            db=db,
            user_id=user_id,
            item_id=item_id,
            review_session_id=req.review_session_id,
            result_summary=req.result_summary,
        )
    except (
        content_review_service.ContentReviewItemNotFoundError,
        content_review_service.ContentReviewSessionNotFoundError,
    ) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    response = ContentReviewSessionResultResponse(**payload)
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="append_only_event",
        domain="learning",
        entity_type="content_review_session",
        entity_id=str(req.review_session_id),
        operation="abandon",
        payload={
            "item_id": item_id,
            "request": req.model_dump(mode="json"),
            "response": response.model_dump(mode="json"),
        },
    )
    return response
