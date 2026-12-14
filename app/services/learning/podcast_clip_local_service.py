"""Retained Clip preparation and transactional replay over the existing FSRS owner.

Preparation never opens a session. Start binds an exact selection; every answer
rechecks its own content and schedule version. No provider or file work runs here.
"""

import hashlib
import json
from datetime import datetime

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.db.upsert import with_for_update_if_supported
from app.models.core.local_command_orm import LocalCommandReceipt
from app.models.learning.podcast_clip_local_schemas import (
    PodcastClipBasis,
    PodcastClipPrepared,
    PodcastClipPreparation,
    PodcastClipLocalReceipt,
)
from app.models.learning.podcast_review_orm import (
    PodcastReviewClip,
    PodcastReviewItem,
)
from app.models.learning.podcast_review_schemas import PodcastReviewInventoryResponse
from app.models.learning.review_scheduling_orm import ReviewTransition
from app.services.core.local_command_receipts import claim_local_command
from app.services.core.cache_invalidation import invalidate_vocab_review_content
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)
from app.services.learning import podcast_review_service as owner
from app.services.learning.podcast_review_projection import (
    clip_response,
    episode_labels,
)
from app.services.learning.review_scheduling_service import (
    SCHEDULER_VERSION,
    lock_schedule,
)


def _digest(value):
    def default(item):
        if isinstance(item, datetime):
            return ensure_utc_datetime(item).isoformat()
        raise TypeError(type(item).__name__)

    encoded = json.dumps(value, default=default, sort_keys=True, separators=(",", ":"))
    return "sha256:" + hashlib.sha256(encoded.encode()).hexdigest()


def _conflict():
    return HTTPException(status_code=409, detail="podcast_clip_evidence_conflict")


async def _active(db, user_id, queue_kind, episode_id=None):
    return await owner.find_active_session(
        db, user_id=user_id, queue_kind=queue_kind, episode_id=episode_id
    )


async def _subject(db, user_id, clip_id, queue_kind):
    clip = await db.scalar(
        with_for_update_if_supported(
            select(PodcastReviewClip)
            .where(
                PodcastReviewClip.id == clip_id, PodcastReviewClip.user_id == user_id
            )
            .options(selectinload(PodcastReviewClip.asset)),
            db,
            of=PodcastReviewClip,
        ).execution_options(populate_existing=True)
    )
    if clip is None or clip.asset is None or clip.asset.owner_user_id != user_id:
        raise HTTPException(status_code=404, detail="podcast_clip_unavailable")
    item = await db.scalar(
        select(PodcastReviewItem).where(
            PodcastReviewItem.clip_id == clip_id,
            PodcastReviewItem.user_id == user_id,
        )
    )
    revision = _digest(
        [
            clip.id,
            clip.episode_id,
            clip.candidate_key,
            clip.source_sha256,
            clip.start_seconds,
            clip.end_seconds,
            clip.transcript,
            clip.previous_context,
            clip.next_context,
            clip.reasons,
            clip.is_manual,
            clip.asset_id,
            clip.asset.sha256,
            clip.asset.mime_type,
            clip.asset.byte_size,
            clip.asset.duration_seconds,
        ]
    )
    schedule_state = None
    if queue_kind == "new":
        if item is not None or clip.status != "ready_new":
            raise _conflict()
    else:
        if item is None or clip.status != "scheduled":
            raise _conflict()
        schedule = await lock_schedule(db, item.schedule_id)
        if (
            schedule.status != "active"
            or ensure_utc_datetime(schedule.due_at) > utc_now()
        ):
            raise _conflict()
        transition = (
            await db.execute(
                select(
                    ReviewTransition.id,
                    ReviewTransition.rating,
                    ReviewTransition.corrected_at,
                )
                .where(ReviewTransition.schedule_id == schedule.id)
                .order_by(ReviewTransition.id.desc())
                .limit(1)
            )
        ).one_or_none()
        schedule_state = [
            {
                key: getattr(schedule, key)
                for key in (
                    "id",
                    "status",
                    "due_at",
                    "last_review_at",
                    "fsrs_state",
                    "fsrs_step",
                    "fsrs_stability",
                    "fsrs_difficulty",
                )
            },
            tuple(transition) if transition else None,
        ]
    return clip, PodcastClipBasis(
        learning_language=clip.learning_language,
        transcript_revision=clip.transcript_revision,
        clip_id=clip.id,
        content_revision=revision,
        basis=_digest(
            [
                "podcast-clip-local-v1",
                user_id,
                queue_kind,
                revision,
                SCHEDULER_VERSION,
                owner.RATING_MAPPER_VERSION,
                schedule_state,
            ]
        ),
    )


async def prepare_clips(
    db, *, user_id, queue_kind, episode_id=None, preferred_clip_id=None
):
    await owner.lock_session_owner(db, user_id)
    active = await _active(db, user_id, queue_kind, episode_id)
    if active:
        session = await owner.get_session(db, user_id=user_id, session_id=active.id)
        clip_ids = [item.clip_id for item in session.items if item.status == "pending"]
    else:
        clips, _ = await owner.select_session_clips(
            db,
            user_id=user_id,
            queue_kind=queue_kind,
            limit=100,
            now=utc_now(),
            episode_id=episode_id,
            preferred_clip_id=preferred_clip_id,
        )
        clip_ids = [clip.id for clip in clips]
    # Lock in deterministic order even when the queue order is by due date.
    prepared = {}
    for clip_id in sorted(clip_ids):
        clip, basis = await _subject(db, user_id, clip_id, queue_kind)
        prepared[clip_id] = (clip, basis)
    inventory = await owner.get_inventory(db, user_id=user_id)
    previews = [
        clip for clip in (inventory.first_due_clip, inventory.first_new_clip) if clip
    ]
    labels = await episode_labels(
        db,
        {clip.episode_id for clip in previews}
        | {clip.episode_id for clip, _ in prepared.values()},
    )

    def project(clip):
        if clip is None:
            return None
        title, subtitle = labels.get(clip.episode_id, ("Podcast Clip", None))
        return clip_response(clip, title=title, source_title=subtitle)

    return PodcastClipPreparation(
        queue_kind=queue_kind,
        prepared_at=utc_now(),
        session_id=active.id if active else None,
        episode_id=(
            int(active.scope_key.removeprefix("episode:"))
            if active and active.scope_key.startswith("episode:")
            else None
            if active
            else episode_id
        ),
        inventory=PodcastReviewInventoryResponse(
            due_count=inventory.due_count,
            new_count=inventory.new_count,
            pending_sync_count=inventory.pending_sync_count,
            upload_failed_count=inventory.upload_failed_count,
            next_due_at=inventory.next_due_at,
            first_due_clip=project(inventory.first_due_clip),
            first_new_clip=project(inventory.first_new_clip),
        ),
        items=[
            PodcastClipPrepared(
                **prepared[clip_id][1].model_dump(), clip=project(prepared[clip_id][0])
            )
            for clip_id in clip_ids
        ],
    )


async def replay_clip(db, *, user_id, request):
    payload = request.model_dump(mode="json")
    # Preserve the exact pre-scope payload digest for already journaled commands.
    if payload["command"].get("episode_id") is None:
        payload["command"].pop("episode_id", None)
    if len(json.dumps(payload).encode()) > 128 * 1024:
        raise HTTPException(status_code=413, detail="podcast_clip_evidence_too_large")
    try:
        receipt, fresh = await claim_local_command(
            db,
            user_id=user_id,
            operation_id=str(request.operation_id),
            domain="podcast-clip",
            payload=payload,
        )
        if not fresh:
            response = PodcastClipLocalReceipt.model_validate(receipt.result)
            await db.rollback()
            return response
        await owner.lock_session_owner(db, user_id)
        command = request.command
        if command.type == "clip.start":
            active = await _active(db, user_id, command.queue_kind, command.episode_id)
            if (active.id if active else None) != command.expected_session_id:
                if active is not None:
                    raise owner.PodcastReviewConflictError(
                        "Active Clip selection changed", active
                    )
                raise _conflict()
            for selected in sorted(command.selection, key=lambda item: item.clip_id):
                _, current = await _subject(
                    db, user_id, selected.clip_id, command.queue_kind
                )
                if selected != current:
                    raise _conflict()
            session = await owner.start_session(
                db,
                user_id=user_id,
                queue_kind=command.queue_kind,
                limit=len(command.selection),
                selected_clip_ids=[item.clip_id for item in command.selection],
                episode_id=command.episode_id,
            )
            result = {
                "session_id": session.id,
                "queue_kind": command.queue_kind,
                "selection": [item.model_dump() for item in command.selection],
                "session_items": {str(item.clip_id): item.id for item in session.items},
            }
        else:
            previous = await db.get(
                LocalCommandReceipt, (user_id, str(command.session))
            )
            if (
                previous is None
                or previous.domain != "podcast-clip"
                or previous.result.get("protocol_version") != 1
                or previous.result.get("command_type") != "clip.start"
            ):
                raise _conflict()
            start = previous.result["result"]
            selected = command.subject.model_dump()
            if selected not in start["selection"]:
                raise _conflict()
            _, current = await _subject(
                db, user_id, command.subject.clip_id, start["queue_kind"]
            )
            if current != command.subject:
                raise _conflict()
            answer, schedule, _ = await owner.answer_session_item(
                db,
                user_id=user_id,
                session_id=start["session_id"],
                session_item_id=start["session_items"][str(command.subject.clip_id)],
                outcome=command.outcome,
                assistance=command.assistance,
            )
            result = {
                "session_id": start["session_id"],
                "clip_id": command.subject.clip_id,
                "answer_id": answer.id,
                "review_item_id": answer.review_item_id,
                "transition_id": answer.transition_id,
                "rating": answer.rating,
                "answered_at": ensure_utc_datetime(answer.answered_at).isoformat(),
                "next_due_at": ensure_utc_datetime(schedule.due_at).isoformat(),
            }
        response = PodcastClipLocalReceipt(
            operation_id=str(request.operation_id),
            command_type=command.type,
            result=result,
        )
        receipt.result = response.model_dump(mode="json")
        await record_desktop_local_mutation_if_enabled(
            db,
            user_id=user_id,
            mutation_class="append_only_event",
            domain="learning",
            entity_type="podcast_clip_evidence",
            entity_id=str(request.operation_id),
            operation=command.type,
            payload={"request": payload, "response": receipt.result},
            commit=False,
        )
        await db.commit()
    except Exception:
        await db.rollback()
        raise
    await invalidate_vocab_review_content(user_id)
    return response
