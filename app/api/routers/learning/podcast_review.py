from __future__ import annotations

import math
from typing import Literal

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
from app.language_core import LearningLanguage
from app.models.learning.podcast_review_orm import (
    PodcastClipPlan,
    PodcastReviewClip,
    PodcastReviewEvidence,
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
    PodcastRecentClipRequest,
    PodcastReviewClipResponse,
    PodcastReviewEvidenceInput,
    PodcastReviewEvidenceResponse,
    PodcastReviewInventoryResponse,
    PodcastReviewSessionCreateRequest,
    PodcastReviewSessionResponse,
)
from app.services.learning.podcast_review_projection import (
    episode_labels as _episode_labels,
    clip_response as _clip_response,
    session_response as _session_response,
)
from app.services.content.core.local_retention import retain_response
from app.models.learning.podcast_clip_local_schemas import (
    PodcastClipPreparation,
    PodcastClipLocalCommand,
    PodcastClipLocalReceipt,
)
from app.services.learning.podcast_clip_local_service import prepare_clips, replay_clip
from app.services.core.managed_byte_response import managed_object_response
from app.services.learning.managed_podcast_review_assets import (
    ManagedPodcastReviewAssets,
    clip_asset_error,
)
from app.services.learning.podcast_review_planner import (
    CLIP_COVERAGE_STEPS,
    candidate_from_dict,
    select_clip_candidates,
)
from app.services.learning.podcast_review_service import (
    PodcastReviewConflictError,
    PodcastReviewEmptyQueueError,
    PodcastReviewNotFoundError,
    answer_session_item,
    build_plan,
    confirm_plan,
    create_recent_clip,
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
        return HTTPException(status_code=409, detail=exc.detail)
    return HTTPException(status_code=400, detail=str(exc))


def _evidence_response(row: PodcastReviewEvidence) -> PodcastReviewEvidenceResponse:
    return PodcastReviewEvidenceResponse(
        id=row.id,
        learning_language=row.learning_language,
        transcript_revision=row.transcript_revision,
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
    selected_count = (
        plan.selected_count
        if plan.status == "confirmed"
        else len(select_clip_candidates(candidates, coverage=plan.coverage))
    )
    return PodcastClipPlanResponse(
        id=plan.id,
        learning_language=plan.learning_language,
        transcript_revision=plan.transcript_revision,
        episode_id=plan.episode_id,
        session_key=plan.session_key,
        batch_number=plan.batch_number,
        revision=plan.revision,
        status=plan.status,  # type: ignore[arg-type]
        coverage=plan.coverage,
        coverage_label=CLIP_COVERAGE_STEPS[plan.coverage][0],
        candidate_count=len(candidates),
        selected_count=selected_count,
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
    learning_language: LearningLanguage,
    session_key: str = Query(min_length=1, max_length=200),
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    try:
        rows = await list_evidence(
            db,
            learning_language=learning_language,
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
    learning_language: LearningLanguage,
    session_key: str = Query(min_length=1, max_length=200),
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    await remove_evidence(
        db,
        learning_language=learning_language,
        user_id=user_id,
        episode_id=episode_id,
        session_key=session_key,
        evidence_key=evidence_key,
    )
    await db.commit()
    return Response(status_code=204)


@router.post(
    "/episodes/{episode_id}/recent-clips", response_model=PodcastReviewClipResponse
)
async def create_podcast_recent_clip(
    episode_id: int,
    payload: PodcastRecentClipRequest,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    try:
        clip = await create_recent_clip(
            db, user_id=user_id, episode_id=episode_id, request=payload
        )
        await db.commit()
        await db.refresh(clip, ["asset"])
        labels = await _episode_labels(db, {episode_id})
        title, source_title = labels.get(episode_id, ("Podcast Clip", None))
        return _clip_response(clip, title=title, source_title=source_title)
    except (PodcastReviewNotFoundError, PodcastReviewConflictError) as exc:
        await db.rollback()
        raise _translate_error(exc) from exc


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
            learning_language=payload.learning_language,
            transcript_revision=payload.transcript_revision,
        )
        await db.commit()
        await db.refresh(plan)
        response = _plan_response(plan)
        # A new draft must not hide audio preparation left unfinished by any
        # earlier batch or another device. Ready/scheduled Clips need no replay.
        pending_clips = list(
            (
                await db.scalars(
                    select(PodcastReviewClip)
                    .options(selectinload(PodcastReviewClip.asset))
                    .where(
                        PodcastReviewClip.user_id == user_id,
                        PodcastReviewClip.episode_id == episode_id,
                        PodcastReviewClip.origin == "plan",
                        PodcastReviewClip.learning_language == plan.learning_language,
                        PodcastReviewClip.status.in_(
                            ("awaiting_upload", "upload_failed")
                        ),
                    )
                    .order_by(PodcastReviewClip.id)
                )
            ).all()
        )
        if pending_clips:
            labels = await _episode_labels(db, {episode_id})
            title, source_title = labels.get(episode_id, ("Podcast Clip", None))
            response.pending_clips = [
                _clip_response(clip, title=title, source_title=source_title)
                for clip in pending_clips
            ]
        return response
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


@router.get("/local/prepare/{queue_kind}", response_model=PodcastClipPreparation)
async def prepare_local_clips(
    queue_kind: Literal["new", "due"],
    response: Response,
    episode_id: int | None = Query(default=None, gt=0),
    preferred_clip_id: int | None = Query(default=None, gt=0),
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    response.headers["Cache-Control"] = "no-store"
    try:
        return await prepare_clips(
            db,
            user_id=user_id,
            queue_kind=queue_kind,
            episode_id=episode_id,
            preferred_clip_id=preferred_clip_id,
        )
    except PodcastReviewConflictError as exc:
        raise _translate_error(exc) from exc
    except ValueError as exc:
        raise HTTPException(
            status_code=409, detail="podcast_clip_evidence_conflict"
        ) from exc


@router.post("/local/evidence", response_model=PodcastClipLocalReceipt)
async def replay_local_clip(
    payload: PodcastClipLocalCommand,
    response: Response,
    db: AsyncSession = Depends(get_db),
    user_id: str = Depends(get_current_user_id),
):
    response.headers["Cache-Control"] = "no-store"
    try:
        return await replay_clip(db, user_id=user_id, request=payload)
    except PodcastReviewConflictError as exc:
        raise _translate_error(exc) from exc
    except ValueError as exc:
        raise HTTPException(
            status_code=409, detail="podcast_clip_evidence_conflict"
        ) from exc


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
    response = await managed_object_response(
        admitted,
        assets.files,
        method=request.method,
        range_header=request.headers.get("range"),
        if_none_match=request.headers.get("if-none-match"),
        if_range=request.headers.get("if-range"),
    )
    return retain_response(
        response, key=f"podcast-review-audio/{asset_id}/v1", revision=admitted.sha256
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
            episode_id=payload.episode_id,
            preferred_clip_id=payload.preferred_clip_id,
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
