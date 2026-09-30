from __future__ import annotations

import math

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
)
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api.deps.auth import (
    get_current_user_id,
    get_current_user_id_with_access_or_refresh,
)
from app.api.deps.content_runtime import get_managed_podcast_review_assets
from app.core.db import get_db
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.models.learning.podcast_review_orm import (
    PodcastClipPlan,
    PodcastReviewClip,
    PodcastReviewEvidence,
    PodcastReviewSession,
)
from app.models.learning.podcast_review_schemas import (
    PodcastClipCandidateResponse,
    PodcastClipPlanConfirmRequest,
    PodcastClipPlanConfirmResponse,
    PodcastClipPlanRequest,
    PodcastClipPlanResponse,
    PodcastReviewAnswerRequest,
    PodcastReviewAnswerResponse,
    PodcastReviewAssetUploadResponse,
    PodcastReviewClipResponse,
    PodcastReviewEvidenceInput,
    PodcastReviewEvidenceResponse,
    PodcastReviewInventoryResponse,
    PodcastReviewSessionCreateRequest,
    PodcastReviewSessionItemResponse,
    PodcastReviewSessionResponse,
)
from app.services.core.managed_byte_response import managed_object_response
from app.services.learning.managed_podcast_review_assets import (
    ManagedPodcastReviewAssets,
    clip_asset_error,
)
from app.services.learning.podcast_review_planner import (
    CLIP_COVERAGE_STEPS,
    candidate_from_dict,
    selected_candidate_count,
)
from app.services.learning.podcast_review_service import (
    PodcastReviewConflictError,
    PodcastReviewEmptyQueueError,
    PodcastReviewNotFoundError,
    answer_session_item,
    build_plan,
    confirm_plan,
    get_inventory,
    get_session,
    list_evidence,
    remove_evidence,
    start_session,
    upsert_evidence,
)


router = APIRouter(prefix="/api/podcast-review", tags=["podcast-review"])


def _translate_error(exc: Exception) -> HTTPException:
    if isinstance(exc, PodcastReviewNotFoundError):
        return HTTPException(status_code=404, detail=str(exc))
    if isinstance(exc, PodcastReviewEmptyQueueError):
        return HTTPException(status_code=409, detail=str(exc))
    if isinstance(exc, PodcastReviewConflictError):
        return HTTPException(status_code=409, detail=str(exc))
    return HTTPException(status_code=400, detail=str(exc))


def _evidence_response(row: PodcastReviewEvidence) -> PodcastReviewEvidenceResponse:
    return PodcastReviewEvidenceResponse(
        id=row.id,
        episode_id=row.episode_id,
        session_key=row.session_key,
        evidence_key=row.evidence_key,
        kind=row.kind,  # type: ignore[arg-type]
        observed_at=row.observed_at,
        position_seconds=row.position_seconds,
        start_seconds=row.start_seconds,
        end_seconds=row.end_seconds,
        sentence_index=row.sentence_index,
        sentence_text=row.sentence_text,
        occurrence_count=row.occurrence_count,
        metadata=row.metadata_json,
    )


def _plan_response(plan: PodcastClipPlan) -> PodcastClipPlanResponse:
    candidates = [candidate_from_dict(value) for value in plan.candidate_snapshot]
    manual_count = sum(candidate.is_manual for candidate in candidates)
    selected_count = selected_candidate_count(
        total_candidates=len(candidates),
        manual_count=manual_count,
        coverage=plan.coverage,
    )
    return PodcastClipPlanResponse(
        id=plan.id,
        episode_id=plan.episode_id,
        session_key=plan.session_key,
        batch_number=plan.batch_number,
        revision=plan.revision,
        status=plan.status,  # type: ignore[arg-type]
        coverage=plan.coverage,
        coverage_label=CLIP_COVERAGE_STEPS[plan.coverage][0],
        candidate_count=len(candidates),
        selected_count=plan.selected_count
        if plan.status == "confirmed"
        else selected_count,
        manual_count=manual_count,
        estimated_minutes=(
            0 if selected_count == 0 else max(1, math.floor(selected_count * 0.6 + 0.5))
        ),
        algorithm_version=plan.algorithm_version,
        candidates=[
            PodcastClipCandidateResponse(**candidate.to_dict())
            for candidate in candidates
        ],
        created_at=plan.created_at,
        confirmed_at=plan.confirmed_at,
    )


async def _episode_labels(
    db: AsyncSession, episode_ids: set[int]
) -> dict[int, tuple[str, str | None]]:
    if not episode_ids:
        return {}
    rows = list(
        (
            await db.execute(
                select(PodcastEpisode.id, PodcastEpisode.title, PodcastFeed.title)
                .join(PodcastFeed, PodcastFeed.id == PodcastEpisode.feed_id)
                .where(PodcastEpisode.id.in_(episode_ids))
            )
        ).all()
    )
    return {row[0]: (row[1], row[2]) for row in rows}


def _clip_response(
    clip: PodcastReviewClip,
    *,
    title: str,
    source_title: str | None,
) -> PodcastReviewClipResponse:
    asset = clip.asset
    return PodcastReviewClipResponse(
        id=clip.id,
        episode_id=clip.episode_id,
        candidate_key=clip.candidate_key,
        title=title,
        source_title=source_title,
        start_seconds=clip.start_seconds,
        end_seconds=clip.end_seconds,
        duration_seconds=clip.end_seconds - clip.start_seconds,
        transcript=clip.transcript,
        previous_context=clip.previous_context,
        next_context=clip.next_context,
        reasons=list(clip.reasons or []),
        is_manual=clip.is_manual,
        status=clip.status,  # type: ignore[arg-type]
        upload_error=clip.upload_error,
        asset_id=asset.id if asset else None,
        asset_sha256=asset.sha256 if asset else None,
        source_sha256=clip.source_sha256,
        asset_url=f"/api/podcast-review/assets/{asset.id}" if asset else None,
    )


async def _session_response(
    db: AsyncSession, session: PodcastReviewSession
) -> PodcastReviewSessionResponse:
    labels = await _episode_labels(
        db, {session_item.clip.episode_id for session_item in session.items}
    )
    current_position = next(
        (item.position for item in session.items if item.status == "pending"),
        len(session.items),
    )
    return PodcastReviewSessionResponse(
        id=session.id,
        queue_kind=session.queue_kind,  # type: ignore[arg-type]
        status=session.status,  # type: ignore[arg-type]
        started_at=session.started_at,
        completed_at=session.completed_at,
        current_position=current_position,
        total_count=len(session.items),
        items=[
            PodcastReviewSessionItemResponse(
                id=item.id,
                position=item.position,
                status=item.status,  # type: ignore[arg-type]
                clip=_clip_response(
                    item.clip,
                    title=labels.get(item.clip.episode_id, ("Podcast Clip", None))[0],
                    source_title=labels.get(item.clip.episode_id, ("", None))[1],
                ),
            )
            for item in session.items
        ],
    )


@router.put(
    "/episodes/{episode_id}/evidence",
    response_model=PodcastReviewEvidenceResponse,
)
async def put_podcast_review_evidence(
    episode_id: int,
    payload: PodcastReviewEvidenceInput,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    try:
        row = await upsert_evidence(
            db, user_id=user_id, episode_id=episode_id, evidence=payload
        )
        await db.commit()
        await db.refresh(row)
        return _evidence_response(row)
    except (PodcastReviewNotFoundError, PodcastReviewConflictError) as exc:
        await db.rollback()
        raise _translate_error(exc) from exc


@router.get(
    "/episodes/{episode_id}/evidence",
    response_model=list[PodcastReviewEvidenceResponse],
)
async def get_podcast_review_evidence(
    episode_id: int,
    session_key: str = Query(min_length=1, max_length=200),
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    try:
        rows = await list_evidence(
            db,
            user_id=user_id,
            episode_id=episode_id,
            session_key=session_key,
        )
        return [_evidence_response(row) for row in rows]
    except (PodcastReviewNotFoundError, PodcastReviewConflictError) as exc:
        raise _translate_error(exc) from exc


@router.delete("/episodes/{episode_id}/evidence/{evidence_key:path}", status_code=204)
async def delete_podcast_review_evidence(
    episode_id: int,
    evidence_key: str,
    session_key: str = Query(min_length=1, max_length=200),
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    await remove_evidence(
        db,
        user_id=user_id,
        episode_id=episode_id,
        session_key=session_key,
        evidence_key=evidence_key,
    )
    await db.commit()
    return Response(status_code=204)


@router.post("/episodes/{episode_id}/plans", response_model=PodcastClipPlanResponse)
async def create_podcast_clip_plan(
    episode_id: int,
    payload: PodcastClipPlanRequest,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    try:
        plan = await build_plan(
            db,
            user_id=user_id,
            episode_id=episode_id,
            session_key=payload.session_key,
            coverage=payload.coverage,
            audio_duration_seconds=payload.audio_duration_seconds,
            observations=payload.observations,
        )
        await db.commit()
        await db.refresh(plan)
        return _plan_response(plan)
    except (PodcastReviewNotFoundError, PodcastReviewConflictError) as exc:
        await db.rollback()
        raise _translate_error(exc) from exc


@router.post("/plans/{plan_id}/confirm", response_model=PodcastClipPlanConfirmResponse)
async def confirm_podcast_clip_plan(
    plan_id: int,
    payload: PodcastClipPlanConfirmRequest,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    try:
        plan, clips = await confirm_plan(
            db,
            user_id=user_id,
            plan_id=plan_id,
            coverage=payload.coverage,
            plan_revision=payload.plan_revision,
            idempotency_key=payload.idempotency_key,
            selected_candidate_keys=payload.selected_candidate_keys,
        )
        await db.commit()
        await db.refresh(plan)
        loaded_clips = list(
            (
                await db.scalars(
                    select(PodcastReviewClip)
                    .options(selectinload(PodcastReviewClip.asset))
                    .where(PodcastReviewClip.id.in_([clip.id for clip in clips]))
                    .order_by(PodcastReviewClip.id)
                )
            ).all()
        )
        labels = await _episode_labels(db, {clip.episode_id for clip in loaded_clips})
        return PodcastClipPlanConfirmResponse(
            plan=_plan_response(plan),
            clips=[
                _clip_response(
                    clip,
                    title=labels.get(clip.episode_id, ("Podcast Clip", None))[0],
                    source_title=labels.get(clip.episode_id, ("", None))[1],
                )
                for clip in loaded_clips
            ],
        )
    except (PodcastReviewNotFoundError, PodcastReviewConflictError) as exc:
        await db.rollback()
        raise _translate_error(exc) from exc


@router.get("/inventory", response_model=PodcastReviewInventoryResponse)
async def get_podcast_review_inventory(
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    inventory = await get_inventory(db, user_id=user_id)
    clips = [
        clip
        for clip in (inventory.first_due_clip, inventory.first_new_clip)
        if clip is not None
    ]
    labels = await _episode_labels(db, {clip.episode_id for clip in clips})

    def response_for(clip: PodcastReviewClip | None):
        if clip is None:
            return None
        title, source_title = labels.get(clip.episode_id, ("Podcast Clip", None))
        return _clip_response(clip, title=title, source_title=source_title)

    return PodcastReviewInventoryResponse(
        due_count=inventory.due_count,
        new_count=inventory.new_count,
        pending_sync_count=inventory.pending_sync_count,
        upload_failed_count=inventory.upload_failed_count,
        next_due_at=inventory.next_due_at,
        first_due_clip=response_for(inventory.first_due_clip),
        first_new_clip=response_for(inventory.first_new_clip),
    )


@router.put("/clips/{clip_id}/asset", response_model=PodcastReviewAssetUploadResponse)
async def upload_podcast_clip_asset(
    clip_id: int,
    audio: UploadFile = File(...),
    source_sha256: str = Form(min_length=64, max_length=64),
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
    assets: ManagedPodcastReviewAssets | None = Depends(
        get_managed_podcast_review_assets
    ),
):
    if assets is None:
        raise clip_asset_error("clip_unavailable", retryable=True)
    # The lazy projection session has not checked out a connection. The App owner
    # drains staging/native/publication before this UploadFile can be closed.
    reused = await assets.save_upload(
        clip_id=clip_id,
        user_id=user_id,
        source=audio.file,
        declared_source_sha256=source_sha256,
    )
    clip = await db.scalar(
        select(PodcastReviewClip)
        .where(
            PodcastReviewClip.id == clip_id,
            PodcastReviewClip.user_id == user_id,
        )
        .options(selectinload(PodcastReviewClip.asset))
    )
    if clip is None:
        raise HTTPException(status_code=404, detail="Podcast Clip not found")
    title, source_title = (await _episode_labels(db, {clip.episode_id})).get(
        clip.episode_id, ("Podcast Clip", None)
    )
    return PodcastReviewAssetUploadResponse(
        clip=_clip_response(clip, title=title, source_title=source_title),
        reused=reused,
    )


@router.head("/assets/{asset_id}", include_in_schema=False)
@router.get("/assets/{asset_id}")
async def get_podcast_clip_asset(
    asset_id: int,
    request: Request,
    user_id: str = Depends(get_current_user_id_with_access_or_refresh),
    assets: ManagedPodcastReviewAssets | None = Depends(
        get_managed_podcast_review_assets
    ),
) -> Response:
    if assets is None:
        raise clip_asset_error("clip_unavailable", retryable=True)
    # Resolve live ownership even for HEAD/304. The returned descriptor owns no
    # SQL session, cached permission, mutable path or provider capability.
    admitted = await assets.resolve(asset_id=asset_id, user_id=user_id)
    return await managed_object_response(
        admitted,
        assets.files,
        method=request.method,
        range_header=request.headers.get("range"),
        if_none_match=request.headers.get("if-none-match"),
        if_range=request.headers.get("if-range"),
    )


@router.post("/sessions", response_model=PodcastReviewSessionResponse)
async def create_podcast_review_session(
    payload: PodcastReviewSessionCreateRequest,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    try:
        session = await start_session(
            db,
            user_id=user_id,
            queue_kind=payload.queue_kind,
            limit=payload.limit,
        )
        await db.commit()
        return await _session_response(db, session)
    except PodcastReviewEmptyQueueError as exc:
        await db.rollback()
        raise _translate_error(exc) from exc


@router.get("/sessions/{session_id}", response_model=PodcastReviewSessionResponse)
async def get_podcast_review_session(
    session_id: int,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    try:
        session = await get_session(db, user_id=user_id, session_id=session_id)
        return await _session_response(db, session)
    except PodcastReviewNotFoundError as exc:
        raise _translate_error(exc) from exc


@router.post(
    "/sessions/{session_id}/items/{session_item_id}/answer",
    response_model=PodcastReviewAnswerResponse,
)
async def answer_podcast_review_session_item(
    session_id: int,
    session_item_id: int,
    payload: PodcastReviewAnswerRequest,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    try:
        answer, schedule, session = await answer_session_item(
            db,
            user_id=user_id,
            session_id=session_id,
            session_item_id=session_item_id,
            outcome=payload.outcome,
            assistance=payload.assistance,
        )
        await db.commit()
        return PodcastReviewAnswerResponse(
            answer_id=answer.id,
            review_item_id=answer.review_item_id,
            transition_id=answer.transition_id,
            rating=answer.rating,  # type: ignore[arg-type]
            answered_at=answer.answered_at,
            next_due_at=schedule.due_at,
            session=await _session_response(db, session),
        )
    except (
        PodcastReviewNotFoundError,
        PodcastReviewConflictError,
        ValueError,
    ) as exc:
        await db.rollback()
        raise _translate_error(exc) from exc
