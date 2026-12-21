from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
import hashlib
from typing import Any, Iterable, Mapping

from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.db.upsert import (
    insert_for_session,
    on_conflict_do_update_for_session,
    with_for_update_if_supported,
)
from app.language_core import LearningLanguage, resolve_language_context
from app.services.content.media_language import podcast_language
from app.models.auth.user_orm import User
from app.models.content.podcast_orm import PodcastEpisode, PodcastListeningSession
from app.models.learning.learning_orm import StudyBasketState, UserActionEvent
from app.models.learning.podcast_review_orm import (
    PodcastClipPlan,
    PodcastReviewAnswer,
    PodcastReviewClip,
    PodcastReviewEvidence,
    PodcastReviewItem,
    PodcastReviewSession,
    PodcastReviewSessionItem,
)
from app.models.learning.podcast_review_schemas import PodcastRecentClipRequest
from app.models.learning.review_scheduling_orm import ReviewSchedule
from app.services.content.podcast.episode_reads import get_episode_content
from app.services.learning.podcast_review_planner import (
    ALGORITHM_VERSION,
    ClipCandidate,
    assign_cumulative_coverage,
    build_clip_candidates,
    candidate_from_dict,
    select_clip_candidates,
)
from app.services.learning.review_scheduling_service import (
    accept_rating_on_locked_schedule,
    create_schedule,
    lock_schedule,
)


RATING_MAPPER_VERSION = "podcast-comprehension-v1"
PODCAST_EPISODE_SCOPE_KEY_PREFIX = "podcast-episode:"
PODCAST_SESSION_KEY_PREFIX = "podcast-session:"


class PodcastReviewNotFoundError(ValueError):
    pass


class PodcastReviewConflictError(ValueError):
    def __init__(self, message: str, active: PodcastReviewSession | None = None):
        super().__init__(message)
        from app.models.learning.podcast_review_schemas import PodcastReviewScopeOwner

        self.detail = (
            {
                "code": "podcast_review.scope_conflict",
                "message": message,
                "params": PodcastReviewScopeOwner(
                    session_id=active.id,
                    queue_kind=active.queue_kind,
                    scope_key=active.scope_key,
                ).model_dump(),
            }
            if active is not None
            else message
        )


class PodcastReviewEmptyQueueError(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class PodcastReviewInventory:
    due_count: int
    new_count: int
    pending_sync_count: int
    upload_failed_count: int
    next_due_at: datetime | None
    first_due_clip: PodcastReviewClip | None
    first_new_clip: PodcastReviewClip | None


def _evidence_values(value: Any) -> dict[str, Any]:
    if hasattr(value, "model_dump"):
        # Evidence is domain input, not a JSON-column payload. Preserve parsed
        # datetimes so UTC normalization receives the type promised by the
        # Pydantic boundary.
        return dict(value.model_dump())
    if isinstance(value, Mapping):
        return dict(value)
    raise TypeError("Podcast review evidence must be a mapping or Pydantic model")


def _clip_key(*, episode_id: int, candidate: ClipCandidate) -> str:
    payload = f"{episode_id}:{candidate.candidate_key}"
    return f"podcast-clip-v2:{hashlib.sha256(payload.encode()).hexdigest()}"


def _overlaps_existing_clip(
    candidate: ClipCandidate, *, start_seconds: float, end_seconds: float
) -> bool:
    overlap = max(
        0.0,
        min(candidate.end_seconds, end_seconds)
        - max(candidate.start_seconds, start_seconds),
    )
    shorter_duration = min(
        candidate.end_seconds - candidate.start_seconds,
        end_seconds - start_seconds,
    )
    return shorter_duration > 0 and overlap / shorter_duration >= 0.8


def _track_language(
    episode: PodcastEpisode, language: str | None, revision: str | None
) -> LearningLanguage:
    resolved = resolve_language_context(
        podcast_language(episode)["content_language"]
    ).learning_language
    if not resolved or (language is not None and language != resolved):
        raise PodcastReviewConflictError("Podcast Clip transcript language changed")
    if revision is not None and revision != episode.transcript_revision:
        raise PodcastReviewConflictError("Podcast Clip transcript changed")
    return resolved


def _study_basket_evidence(
    state: StudyBasketState | None, language: str, revision: str
) -> list[dict[str, Any]]:
    if state is None:
        return []
    values: list[dict[str, Any]] = []

    def matches(item):
        return item.get("learning_language", "en") == language and (
            not item.get("transcript_revision")
            or item["transcript_revision"] == revision
        )

    for item in filter(matches, state.lookup_items or []):
        values.append(
            {
                "evidence_key": f"basket:lookup:{item.get('key')}",
                "kind": "lookup",
                "sentence_index": item.get("sentence_index"),
                "sentence_text": item.get("sentence"),
                "occurrence_count": item.get("count") or 1,
            }
        )
    for item in filter(matches, state.bookmarked_sentences or []):
        values.append(
            {
                "evidence_key": f"basket:bookmark:{item.get('key')}",
                "kind": "bookmark",
                "sentence_index": item.get("sentence_index"),
                "sentence_text": item.get("sentence"),
            }
        )
    for item in filter(matches, state.unclear_marks or []):
        values.append(
            {
                "evidence_key": f"basket:unclear:{item.get('key')}",
                "kind": "unclear",
                "position_seconds": item.get("marked_at_time"),
                "start_seconds": item.get("start_time"),
                "end_seconds": item.get("end_time"),
                "sentence_index": item.get("sentence_index"),
                "sentence_text": item.get("sentence"),
                "occurrence_count": (item.get("mark_count") or 1)
                + (item.get("jump_count") or 0),
            }
        )
    return values


def _action_event_evidence(
    events: Iterable[UserActionEvent], language: str, revision: str
) -> list[dict[str, Any]]:
    kind_by_action = {
        "seek_backward": "replay",
        "sentence_prev": "replay",
        "replay_start": "replay",
        "lookup": "lookup",
        "quick_jump_lookup": "lookup",
        "save_sentence": "bookmark",
        "bookmark_add": "bookmark",
        "mark_unclear": "unclear",
    }
    # Keep compatibility with the structured events already persisted by the
    # Web intensive player before action names were normalized for Clip V1.
    kind_by_event_name = {
        "study_lookup_add": "lookup",
        "study_bookmark_toggle": "bookmark",
        "study_unclear_mark": "unclear",
        "podcast_speed_change": "slow_playback",
    }
    values: list[dict[str, Any]] = []
    for event in events:
        kind = kind_by_action.get(event.action) or kind_by_event_name.get(
            event.event_name
        )
        attributes = dict(event.attributes or {})
        if attributes.get("learning_language", "en") != language or (
            attributes.get("transcript_revision")
            and attributes["transcript_revision"] != revision
        ):
            continue
        if event.event_name == "unified_player_replay_start" and attributes.get(
            "trigger"
        ) in {"unclear_auto_replay", "unclear_mark_replay"}:
            # Mark and its Jump count already describe these playback starts.
            continue
        if kind == "bookmark" and (
            event.action in {"remove", "bookmark_remove"}
            or attributes.get("bookmark_action") == "remove"
        ):
            continue
        if kind == "slow_playback" or (
            kind is None
            and event.action in {"playback_rate", "speed_change", "rate_change"}
        ):
            try:
                rate = float(attributes.get("playback_rate", attributes.get("rate")))
            except (TypeError, ValueError):
                rate = 1.0
            if rate < 1.0:
                kind = "slow_playback"
            elif kind == "slow_playback":
                kind = None
        if kind is None:
            continue
        values.append(
            {
                "evidence_key": f"action:{event.id}",
                "kind": kind,
                "observed_at": ensure_utc_datetime(event.occurred_at),
                "position_seconds": event.position_seconds,
                "start_seconds": attributes.get("start_time"),
                "end_seconds": attributes.get("end_time"),
                "sentence_index": attributes.get(
                    "sentence_index", attributes.get("to_segment_index")
                ),
                "occurrence_count": attributes.get("repeat_count") or event.count or 1,
            }
        )
    return values


async def create_recent_clip(
    db: AsyncSession,
    *,
    user_id: str,
    episode_id: int,
    request: PodcastRecentClipRequest,
) -> PodcastReviewClip:
    # Shared Podcast episodes have the same authenticated access as normal
    # playback. Do not require a published transcript or fabricate a Plan.
    episode = await db.get(PodcastEpisode, episode_id)
    if episode is None:
        raise PodcastReviewNotFoundError("Podcast episode not found")
    if episode.duration_seconds and request.end_seconds > episode.duration_seconds + 1:
        raise PodcastReviewConflictError("Recent Clip exceeds the episode duration")
    key = f"podcast-recent-v1:{request.capture_id}"
    query = (
        select(PodcastReviewClip)
        .options(selectinload(PodcastReviewClip.asset))
        .where(
            PodcastReviewClip.user_id == user_id,
            PodcastReviewClip.learning_language == request.learning_language,
            PodcastReviewClip.clip_key == key,
        )
    )

    timed_spans = (
        [span.model_dump() for span in request.timed_spans]
        if request.timed_spans
        else None
    )

    def validate_existing(clip: PodcastReviewClip) -> PodcastReviewClip:
        if (
            clip.origin != "recent_capture"
            or clip.episode_id != episode_id
            or clip.start_seconds != request.start_seconds
            or clip.end_seconds != request.end_seconds
            or clip.transcript != request.transcript
            or clip.timed_spans != timed_spans
            or clip.source_sha256 != request.source_sha256
        ):
            raise PodcastReviewConflictError(
                "Capture already saved with different content"
            )
        return clip

    existing = await db.scalar(query)
    if existing is not None:
        return validate_existing(existing)
    clip = PodcastReviewClip(
        origin="recent_capture",
        learning_language=request.learning_language,
        transcript_revision=request.capture_id,
        plan_id=None,
        user_id=user_id,
        episode_id=episode_id,
        clip_key=key,
        candidate_key=f"recent-capture:{request.capture_id}",
        start_seconds=request.start_seconds,
        end_seconds=request.end_seconds,
        transcript=request.transcript,
        timed_spans=timed_spans,
        source_sha256=request.source_sha256,
        previous_context=None,
        next_context=None,
        reasons=[],
        score=0,
        is_manual=True,
        status="awaiting_upload",
    )
    try:
        async with db.begin_nested():
            db.add(clip)
            await db.flush()
    except IntegrityError:
        # Another request can commit the same capture while this one is waiting.
        existing = await db.scalar(query.execution_options(populate_existing=True))
        if existing is None:
            raise
        return validate_existing(existing)
    await db.refresh(clip, ["asset"])
    return clip


async def get_episode_for_review(
    db: AsyncSession, *, episode_id: int
) -> PodcastEpisode:
    episode = await get_episode_content(db, episode_id)
    if episode is None:
        raise PodcastReviewNotFoundError("Podcast episode not found")
    if episode.transcript_status != "completed" or not episode.transcript_segments:
        raise PodcastReviewConflictError(
            "Podcast Clip requires a completed time-aligned transcript"
        )
    return episode


async def upsert_evidence(
    db: AsyncSession,
    *,
    user_id: str,
    episode_id: int,
    evidence: Any,
) -> PodcastReviewEvidence:
    episode = await get_episode_for_review(db, episode_id=episode_id)
    value = _evidence_values(evidence)
    revision = value.get("transcript_revision") or (value.get("metadata") or {}).get(
        "transcript_revision"
    )
    language = _track_language(episode, value.get("learning_language"), revision)
    session_key = str(value["session_key"]).strip()
    evidence_key = str(value["evidence_key"]).strip()
    table = PodcastReviewEvidence.__table__
    statement = insert_for_session(db, table).values(
        learning_language=language,
        transcript_revision=episode.transcript_revision,
        user_id=user_id,
        episode_id=episode_id,
        session_key=session_key,
        evidence_key=evidence_key,
        kind=str(value["kind"]),
        observed_at=ensure_utc_datetime(value.get("observed_at")) or utc_now(),
        position_seconds=value.get("position_seconds"),
        start_seconds=value.get("start_seconds"),
        end_seconds=value.get("end_seconds"),
        sentence_index=value.get("sentence_index"),
        sentence_text=value.get("sentence_text"),
        occurrence_count=max(1, int(value.get("occurrence_count") or 1)),
        metadata=dict(value.get("metadata") or {}),
    )
    incoming = statement.excluded
    updates = {
        column: incoming[column]
        for column in (
            "kind",
            "transcript_revision",
            "position_seconds",
            "start_seconds",
            "end_seconds",
            "sentence_index",
            "sentence_text",
            "metadata",
        )
    }
    for column in ("observed_at", "occurrence_count"):
        updates[column] = case(
            (incoming[column] > table.c[column], incoming[column]),
            else_=table.c[column],
        )
    statement = on_conflict_do_update_for_session(
        statement,
        db,
        constraint="uq_podcast_review_evidence_key",
        index_elements=[
            "user_id",
            "learning_language",
            "episode_id",
            "session_key",
            "evidence_key",
        ],
        set_={**updates, "updated_at": utc_now()},
    ).returning(*table.c)
    query = select(PodcastReviewEvidence).from_statement(statement)
    return (await db.scalars(query.execution_options(populate_existing=True))).one()


async def remove_evidence(
    db: AsyncSession,
    *,
    user_id: str,
    episode_id: int,
    session_key: str,
    evidence_key: str,
    learning_language: LearningLanguage,
) -> bool:
    row = await db.scalar(
        select(PodcastReviewEvidence).where(
            PodcastReviewEvidence.user_id == user_id,
            PodcastReviewEvidence.episode_id == episode_id,
            PodcastReviewEvidence.session_key == session_key.strip(),
            PodcastReviewEvidence.learning_language == learning_language,
            PodcastReviewEvidence.evidence_key == evidence_key,
        )
    )
    if row is None:
        return False
    await db.delete(row)
    await db.flush()
    return True


async def list_evidence(
    db: AsyncSession,
    *,
    user_id: str,
    episode_id: int,
    session_key: str,
    learning_language: LearningLanguage | None = None,
) -> list[PodcastReviewEvidence]:
    episode = await get_episode_for_review(db, episode_id=episode_id)
    language = _track_language(episode, learning_language, None)
    return list(
        (
            await db.scalars(
                select(PodcastReviewEvidence)
                .where(
                    PodcastReviewEvidence.user_id == user_id,
                    PodcastReviewEvidence.episode_id == episode_id,
                    PodcastReviewEvidence.session_key == session_key.strip(),
                    PodcastReviewEvidence.learning_language == language,
                    PodcastReviewEvidence.transcript_revision
                    == episode.transcript_revision,
                )
                .order_by(
                    PodcastReviewEvidence.observed_at,
                    PodcastReviewEvidence.id,
                )
            )
        ).all()
    )


async def build_plan(
    db: AsyncSession,
    *,
    user_id: str,
    episode_id: int,
    session_key: str,
    coverage: int,
    audio_duration_seconds: float | None = None,
    observations: Iterable[Any] = (),
    learning_language: LearningLanguage | None = None,
    transcript_revision: str | None = None,
) -> PodcastClipPlan:
    episode = await get_episode_for_review(db, episode_id=episode_id)
    language = _track_language(episode, learning_language, transcript_revision)
    session_key = session_key.strip()
    if not session_key:
        raise PodcastReviewConflictError("Podcast Clip session key is required")
    # Serialize Plan changes while allowing the foreign-key check on a
    # concurrent evidence insert, even when this Plan needs the same evidence.
    await db.execute(
        with_for_update_if_supported(
            select(PodcastEpisode.id).where(PodcastEpisode.id == episode_id),
            db,
            key_share=True,
        )
    )
    for observation in observations:
        observation_value = _evidence_values(observation)
        if str(observation_value.get("session_key") or "").strip() != session_key:
            raise PodcastReviewConflictError(
                "Podcast Clip evidence belongs to a different listening session"
            )
        await upsert_evidence(
            db,
            user_id=user_id,
            episode_id=episode_id,
            evidence=observation,
        )

    persisted = list(
        (
            await db.scalars(
                select(PodcastReviewEvidence).where(
                    PodcastReviewEvidence.user_id == user_id,
                    PodcastReviewEvidence.episode_id == episode_id,
                    PodcastReviewEvidence.session_key == session_key,
                    PodcastReviewEvidence.learning_language == language,
                )
            )
        ).all()
    )
    listening_session: PodcastListeningSession | None = None
    if session_key.startswith(PODCAST_EPISODE_SCOPE_KEY_PREFIX):
        raw_episode_id = session_key.removeprefix(PODCAST_EPISODE_SCOPE_KEY_PREFIX)
        try:
            scoped_episode_id = int(raw_episode_id)
        except ValueError as exc:
            raise PodcastReviewConflictError(
                "Podcast Clip episode scope key is invalid"
            ) from exc
        if scoped_episode_id != episode_id:
            raise PodcastReviewConflictError(
                "Podcast Clip episode scope belongs to another episode"
            )
    elif session_key.startswith(PODCAST_SESSION_KEY_PREFIX):
        raw_session_id = session_key.removeprefix(PODCAST_SESSION_KEY_PREFIX)
        try:
            listening_session_id = int(raw_session_id)
        except ValueError as exc:
            raise PodcastReviewConflictError(
                "Podcast Clip session key is invalid"
            ) from exc
        listening_session = await db.scalar(
            select(PodcastListeningSession).where(
                PodcastListeningSession.id == listening_session_id,
                PodcastListeningSession.user_id == user_id,
                PodcastListeningSession.episode_id == episode_id,
                PodcastListeningSession.listening_mode == "intensive",
            )
        )
        if listening_session is None:
            raise PodcastReviewConflictError(
                "Podcast Clip listening session was not found"
            )
    evidence_values = [
        {
            "evidence_key": item.evidence_key,
            "session_key": item.session_key,
            "kind": item.kind,
            "observed_at": ensure_utc_datetime(item.observed_at),
            "position_seconds": item.position_seconds,
            "start_seconds": item.start_seconds,
            "end_seconds": item.end_seconds,
            "sentence_index": item.sentence_index,
            "sentence_text": item.sentence_text,
            "occurrence_count": item.occurrence_count,
            "metadata": item.metadata_json,
        }
        for item in persisted
        if (
            not item.transcript_revision
            or item.transcript_revision == episode.transcript_revision
        )
        and not (
            item.kind in {"subtitle_reveal", "repeated_replay", "practice_loop"}
            and item.sentence_index is not None
            and (revision := (item.metadata_json or {}).get("transcript_revision"))
            and revision != episode.transcript_revision
        )
    ]
    # Episode-scoped Plans deliberately retain useful, unmaterialized learning
    # signals across listening visits. Real listening-session keys remain
    # bounded to that session, while legacy synthetic callers keep the same
    # episode-wide fallback for compatibility.
    if listening_session is None:
        basket = await db.scalar(
            select(StudyBasketState).where(
                StudyBasketState.user_id == user_id,
                StudyBasketState.source_type == "podcast",
                StudyBasketState.content_id == str(episode_id),
            )
        )
        evidence_values.extend(
            _study_basket_evidence(basket, language, episode.transcript_revision)
        )
    action_event_query = select(UserActionEvent).where(
        UserActionEvent.user_id == user_id,
        UserActionEvent.source_type == "podcast",
        UserActionEvent.content_id == str(episode_id),
        UserActionEvent.module.in_(("player", "podcast")),
    )
    if listening_session is not None:
        legacy_session_window = [
            UserActionEvent.occurred_at >= listening_session.started_at
        ]
        if listening_session.ended_at is not None:
            legacy_session_window.append(
                UserActionEvent.occurred_at <= listening_session.ended_at
            )
        action_event_query = action_event_query.where(
            or_(
                UserActionEvent.session_id == str(listening_session.id),
                and_(
                    UserActionEvent.session_id.is_(None),
                    *legacy_session_window,
                ),
            )
        )
    action_events = list(
        (
            await db.scalars(action_event_query.order_by(UserActionEvent.occurred_at))
        ).all()
    )
    evidence_values.extend(
        _action_event_evidence(action_events, language, episode.transcript_revision)
    )
    transcript_end_seconds = max(
        (
            float(segment.get("end_time", segment.get("end", 0)) or 0)
            for segment in episode.transcript_segments or []
            if isinstance(segment, dict)
        ),
        default=0.0,
    )
    fallback_duration_seconds = max(
        float(episode.duration_seconds or 0), transcript_end_seconds
    )
    effective_audio_duration_seconds = (
        float(audio_duration_seconds)
        if audio_duration_seconds is not None and audio_duration_seconds > 0
        else fallback_duration_seconds or None
    )
    candidates = build_clip_candidates(
        transcript_segments=episode.transcript_segments,
        evidence=evidence_values,
        episode_duration=effective_audio_duration_seconds,
    )
    # Keep the highest-ranked representative of duplicate windows before
    # assigning coverage. Long ASR segments can produce overlapping 30-second
    # candidates that cannot merge without exceeding the duration limit.
    distinct_candidates: list[ClipCandidate] = []
    for candidate in candidates:
        if not any(
            _overlaps_existing_clip(
                candidate,
                start_seconds=previous.start_seconds,
                end_seconds=previous.end_seconds,
            )
            for previous in distinct_candidates
        ):
            distinct_candidates.append(candidate)
    candidates = assign_cumulative_coverage(distinct_candidates)
    existing_windows = list(
        (
            await db.execute(
                select(
                    PodcastReviewClip.start_seconds,
                    PodcastReviewClip.end_seconds,
                ).where(
                    PodcastReviewClip.user_id == user_id,
                    PodcastReviewClip.episode_id == episode_id,
                    PodcastReviewClip.learning_language == language,
                )
            )
        ).all()
    )
    candidates = [
        candidate
        for candidate in candidates
        if not any(
            _overlaps_existing_clip(
                candidate,
                start_seconds=float(start_seconds),
                end_seconds=float(end_seconds),
            )
            for start_seconds, end_seconds in existing_windows
        )
    ]
    draft = await db.scalar(
        select(PodcastClipPlan).where(
            PodcastClipPlan.user_id == user_id,
            PodcastClipPlan.episode_id == episode_id,
            PodcastClipPlan.session_key == session_key,
            PodcastClipPlan.learning_language == language,
            PodcastClipPlan.status == "draft",
        )
    )
    snapshot = [candidate.to_dict() for candidate in candidates]
    selected_count = len(select_clip_candidates(candidates, coverage=coverage))
    if draft is not None:
        changed = (
            draft.transcript_revision != episode.transcript_revision
            or draft.coverage != coverage
            or draft.algorithm_version != ALGORITHM_VERSION
            or draft.candidate_snapshot != snapshot
        )
        draft.transcript_revision = episode.transcript_revision
        draft.coverage = coverage
        draft.algorithm_version = ALGORITHM_VERSION
        draft.candidate_snapshot = snapshot
        draft.selected_count = selected_count
        if changed:
            draft.revision += 1
        await db.flush()
        return draft
    latest_batch = int(
        await db.scalar(
            select(func.max(PodcastClipPlan.batch_number)).where(
                PodcastClipPlan.user_id == user_id,
                PodcastClipPlan.episode_id == episode_id,
                PodcastClipPlan.session_key == session_key,
                PodcastClipPlan.learning_language == language,
            )
        )
        or 0
    )
    plan = PodcastClipPlan(
        learning_language=language,
        transcript_revision=episode.transcript_revision,
        user_id=user_id,
        episode_id=episode_id,
        session_key=session_key,
        batch_number=latest_batch + 1,
        coverage=coverage,
        algorithm_version=ALGORITHM_VERSION,
        candidate_snapshot=snapshot,
        selected_count=selected_count,
    )
    db.add(plan)
    await db.flush()
    return plan


async def confirm_plan(
    db: AsyncSession,
    *,
    user_id: str,
    plan_id: int,
    coverage: int,
    plan_revision: int,
    idempotency_key: str,
    selected_candidate_keys: Iterable[str],
) -> tuple[PodcastClipPlan, list[PodcastReviewClip]]:
    episode_id = await db.scalar(
        select(PodcastClipPlan.episode_id).where(
            PodcastClipPlan.id == plan_id,
            PodcastClipPlan.user_id == user_id,
        )
    )
    if episode_id is None:
        raise PodcastReviewNotFoundError("Podcast Clip Plan not found")
    # Match build_plan's lock order. Re-read the Plan after the episode lock:
    # another device may have confirmed it while this request was waiting.
    await db.execute(
        with_for_update_if_supported(
            select(PodcastEpisode.id).where(PodcastEpisode.id == episode_id),
            db,
            key_share=True,
        )
    )
    statement = with_for_update_if_supported(
        select(PodcastClipPlan)
        .where(PodcastClipPlan.id == plan_id, PodcastClipPlan.user_id == user_id)
        .execution_options(populate_existing=True),
        db,
    )
    plan = (await db.execute(statement)).scalar_one_or_none()
    if plan is None:
        raise PodcastReviewNotFoundError("Podcast Clip Plan not found")
    candidates = [candidate_from_dict(value) for value in plan.candidate_snapshot]
    requested_keys = list(
        dict.fromkeys(str(value).strip() for value in selected_candidate_keys)
    )
    if any(not key for key in requested_keys):
        raise PodcastReviewConflictError("Podcast Clip selection contains an empty key")
    normalized_confirmation_key = idempotency_key.strip()
    if plan.status == "confirmed":
        if (
            plan.confirmation_key != normalized_confirmation_key
            or requested_keys != list(plan.selected_candidate_keys or [])
        ):
            raise PodcastReviewConflictError(
                "Podcast Clip Plan was already confirmed with another selection"
            )
        clip_keys = [
            _clip_key(episode_id=plan.episode_id, candidate=candidate)
            for candidate in candidates
            if candidate.candidate_key in set(plan.selected_candidate_keys or [])
        ]
        existing = list(
            (
                await db.scalars(
                    select(PodcastReviewClip)
                    .where(
                        PodcastReviewClip.user_id == user_id,
                        PodcastReviewClip.clip_key.in_(clip_keys),
                        PodcastReviewClip.learning_language == plan.learning_language,
                    )
                    .order_by(PodcastReviewClip.id)
                )
            ).all()
        )
        return plan, existing
    episode = await get_episode_for_review(db, episode_id=episode_id)
    _track_language(episode, plan.learning_language, plan.transcript_revision)
    if plan.revision != plan_revision:
        raise PodcastReviewConflictError(
            "Podcast Clip Plan changed; reopen it before confirming"
        )

    candidates_by_key = {candidate.candidate_key: candidate for candidate in candidates}
    unknown_keys = [key for key in requested_keys if key not in candidates_by_key]
    if unknown_keys:
        raise PodcastReviewConflictError(
            "Podcast Clip Plan changed; one or more selected Clips are unavailable"
        )
    selected_key_set = set(requested_keys)
    missing_manual = [
        candidate.candidate_key
        for candidate in candidates
        if candidate.is_manual and candidate.candidate_key not in selected_key_set
    ]
    if missing_manual:
        raise PodcastReviewConflictError(
            "Manual Clips must be included unless their evidence is removed"
        )
    expected_selection = select_clip_candidates(candidates, coverage=coverage)
    expected_keys = [candidate.candidate_key for candidate in expected_selection]
    if requested_keys != expected_keys:
        raise PodcastReviewConflictError(
            "Podcast Clip selection does not match the requested coverage"
        )
    selected = [
        candidate
        for candidate in candidates
        if candidate.candidate_key in selected_key_set
    ]
    existing_clips = list(
        (
            await db.scalars(
                select(PodcastReviewClip)
                .where(
                    PodcastReviewClip.user_id == user_id,
                    PodcastReviewClip.episode_id == plan.episode_id,
                    PodcastReviewClip.learning_language == plan.learning_language,
                )
                .execution_options(populate_existing=True)
            )
        ).all()
    )
    existing_by_key = {clip.clip_key: clip for clip in existing_clips}
    windows = [(clip.start_seconds, clip.end_seconds) for clip in existing_clips]
    # Validate the whole selection before adding rows. Exact keys can safely
    # reuse the existing Clip, including its audio and review history. A changed
    # key with the same window needs a refresh so confirmation retries keep a
    # stable Clip identity rather than pointing at a nonexistent new key.
    for candidate in selected:
        key = _clip_key(episode_id=plan.episode_id, candidate=candidate)
        if key in existing_by_key:
            continue
        if any(
            _overlaps_existing_clip(candidate, start_seconds=start, end_seconds=end)
            for start, end in windows
        ):
            raise PodcastReviewConflictError(
                "Podcast Clips changed; refresh the plan before confirming"
            )
        windows.append((candidate.start_seconds, candidate.end_seconds))

    created: list[PodcastReviewClip] = []
    for candidate in selected:
        key = _clip_key(episode_id=plan.episode_id, candidate=candidate)
        existing = existing_by_key.get(key)
        if existing is not None:
            created.append(existing)
            continue
        clip = PodcastReviewClip(
            learning_language=plan.learning_language,
            transcript_revision=plan.transcript_revision,
            plan_id=plan.id,
            user_id=user_id,
            episode_id=plan.episode_id,
            clip_key=key,
            candidate_key=candidate.candidate_key,
            start_seconds=candidate.start_seconds,
            end_seconds=candidate.end_seconds,
            transcript=candidate.transcript,
            timed_spans=(
                [span.model_dump() for span in candidate.timed_spans]
                if candidate.timed_spans
                else None
            ),
            previous_context=candidate.previous_context,
            next_context=candidate.next_context,
            reasons=list(candidate.reasons),
            score=candidate.score,
            is_manual=candidate.is_manual,
            status="awaiting_upload",
        )
        db.add(clip)
        created.append(clip)

    plan.coverage = coverage
    plan.selected_count = len(selected)
    plan.selected_candidate_keys = expected_keys
    plan.status = "confirmed"
    plan.confirmation_key = normalized_confirmation_key
    plan.confirmed_at = utc_now()
    await db.flush()
    return plan, created


async def get_inventory(
    db: AsyncSession, *, user_id: str, now: datetime | None = None
) -> PodcastReviewInventory:
    now = ensure_utc_datetime(now) or utc_now()
    new_query = (
        select(PodcastReviewClip)
        .options(selectinload(PodcastReviewClip.asset))
        .where(
            PodcastReviewClip.user_id == user_id,
            PodcastReviewClip.status == "ready_new",
            ~PodcastReviewClip.review_item.has(),
        )
    )
    new_count = int(
        await db.scalar(
            select(func.count()).select_from(
                new_query.with_only_columns(PodcastReviewClip.id).subquery()
            )
        )
        or 0
    )
    new_clips = list(
        (
            await db.scalars(
                new_query.order_by(
                    PodcastReviewClip.ready_at, PodcastReviewClip.id
                ).limit(1)
            )
        ).all()
    )
    due_query = (
        select(PodcastReviewClip, ReviewSchedule)
        .options(selectinload(PodcastReviewClip.asset))
        .join(PodcastReviewItem, PodcastReviewItem.clip_id == PodcastReviewClip.id)
        .join(ReviewSchedule, ReviewSchedule.id == PodcastReviewItem.schedule_id)
        .where(
            PodcastReviewItem.user_id == user_id,
            ReviewSchedule.status == "active",
            ReviewSchedule.due_at <= now,
        )
        .order_by(ReviewSchedule.due_at, PodcastReviewClip.id)
    )
    due_count = int(
        await db.scalar(
            select(func.count()).select_from(
                due_query.with_only_columns(PodcastReviewClip.id)
                .order_by(None)
                .subquery()
            )
        )
        or 0
    )
    due_rows = list((await db.execute(due_query.limit(1))).all())
    pending_sync_count = int(
        await db.scalar(
            select(func.count())
            .select_from(PodcastReviewClip)
            .where(
                PodcastReviewClip.user_id == user_id,
                PodcastReviewClip.status == "awaiting_upload",
            )
        )
        or 0
    )
    upload_failed_count = int(
        await db.scalar(
            select(func.count())
            .select_from(PodcastReviewClip)
            .where(
                PodcastReviewClip.user_id == user_id,
                PodcastReviewClip.status == "upload_failed",
            )
        )
        or 0
    )
    next_due_at = await db.scalar(
        select(func.min(ReviewSchedule.due_at))
        .select_from(PodcastReviewItem)
        .join(ReviewSchedule, ReviewSchedule.id == PodcastReviewItem.schedule_id)
        .where(
            PodcastReviewItem.user_id == user_id,
            ReviewSchedule.status == "active",
            ReviewSchedule.due_at > now,
        )
    )
    return PodcastReviewInventory(
        due_count=due_count,
        new_count=new_count,
        pending_sync_count=pending_sync_count,
        upload_failed_count=upload_failed_count,
        next_due_at=ensure_utc_datetime(next_due_at),
        first_due_clip=due_rows[0][0] if due_rows else None,
        first_new_clip=new_clips[0] if new_clips else None,
    )


async def _load_session(
    db: AsyncSession, *, user_id: str, session_id: int
) -> PodcastReviewSession:
    session = await db.scalar(
        select(PodcastReviewSession)
        .options(
            selectinload(PodcastReviewSession.items)
            .selectinload(PodcastReviewSessionItem.clip)
            .selectinload(PodcastReviewClip.asset),
            selectinload(PodcastReviewSession.items).selectinload(
                PodcastReviewSessionItem.answer
            ),
        )
        .where(
            PodcastReviewSession.id == session_id,
            PodcastReviewSession.user_id == user_id,
        )
        .execution_options(populate_existing=True)
    )
    if session is None:
        raise PodcastReviewNotFoundError("Podcast Review session not found")
    return session


async def get_session(
    db: AsyncSession, *, user_id: str, session_id: int
) -> PodcastReviewSession:
    return await _load_session(db, user_id=user_id, session_id=session_id)


async def lock_session_owner(db: AsyncSession, user_id: str) -> None:
    # SQLAlchemy key_share=True with read=False emits FOR NO KEY UPDATE on
    # PostgreSQL: mutually exclusive here, compatible with unrelated FK inserts.
    # Local-Only SQLite serializes writes through its transaction owner.
    if user_id.isascii() and user_id.isdigit():
        await db.execute(
            with_for_update_if_supported(
                select(User.id).where(User.id == int(user_id)),
                db,
                key_share=True,
            )
        )


def review_scope_key(episode_id: int | None) -> str:
    return f"episode:{episode_id}" if episode_id is not None else "global"


async def find_active_session(
    db, *, user_id: str, queue_kind: str, episode_id: int | None = None
):
    statement = select(PodcastReviewSession).where(
        PodcastReviewSession.user_id == user_id,
        PodcastReviewSession.queue_kind == queue_kind,
        PodcastReviewSession.status == "active",
    )
    if episode_id is not None:
        # Legacy global selections retain their owner and full membership.
        matching_clip = (
            select(PodcastReviewSessionItem.id)
            .join(
                PodcastReviewClip,
                PodcastReviewClip.id == PodcastReviewSessionItem.clip_id,
            )
            .where(
                PodcastReviewSessionItem.session_id == PodcastReviewSession.id,
                PodcastReviewClip.episode_id == episode_id,
            )
            .exists()
        )
        statement = statement.where(
            or_(
                PodcastReviewSession.scope_key == review_scope_key(episode_id),
                matching_clip,
            )
        )
    return await db.scalar(
        statement.order_by(PodcastReviewSession.id)
        .limit(1)
        .execution_options(populate_existing=True)
    )


async def select_session_clips(
    db: AsyncSession,
    *,
    user_id: str,
    queue_kind: str,
    limit: int,
    now: datetime,
    selected_clip_ids: list[int] | None = None,
    episode_id: int | None = None,
    preferred_clip_id: int | None = None,
):
    occupied = (
        select(PodcastReviewSessionItem.id)
        .join(
            PodcastReviewSession,
            PodcastReviewSession.id == PodcastReviewSessionItem.session_id,
        )
        .where(
            PodcastReviewSessionItem.clip_id == PodcastReviewClip.id,
            PodcastReviewSessionItem.status == "pending",
            PodcastReviewSession.user_id == user_id,
            PodcastReviewSession.status == "active",
        )
        .exists()
    )
    selection_filters = [~occupied]
    if episode_id is not None:
        selection_filters.append(PodcastReviewClip.episode_id == episode_id)
    if queue_kind == "new":
        clips = list(
            (
                await db.scalars(
                    select(PodcastReviewClip)
                    .where(
                        PodcastReviewClip.user_id == user_id,
                        PodcastReviewClip.status == "ready_new",
                        ~PodcastReviewClip.review_item.has(),
                        *selection_filters,
                    )
                    .where(
                        PodcastReviewClip.id.in_(selected_clip_ids)
                        if selected_clip_ids is not None
                        else True
                    )
                    .order_by(
                        *(
                            [(PodcastReviewClip.id == preferred_clip_id).desc()]
                            if preferred_clip_id and selected_clip_ids is None
                            else []
                        ),
                        PodcastReviewClip.start_seconds
                        if episode_id
                        else PodcastReviewClip.ready_at,
                        PodcastReviewClip.id,
                    )
                    .limit(limit)
                )
            ).all()
        )
        review_items: dict[int, int] = {}
    elif queue_kind == "due":
        rows = list(
            (
                await db.execute(
                    select(PodcastReviewClip, PodcastReviewItem)
                    .join(
                        PodcastReviewItem,
                        PodcastReviewItem.clip_id == PodcastReviewClip.id,
                    )
                    .join(
                        ReviewSchedule,
                        ReviewSchedule.id == PodcastReviewItem.schedule_id,
                    )
                    .where(
                        PodcastReviewItem.user_id == user_id,
                        ReviewSchedule.status == "active",
                        ReviewSchedule.due_at <= now,
                        *selection_filters,
                    )
                    .where(
                        PodcastReviewClip.id.in_(selected_clip_ids)
                        if selected_clip_ids is not None
                        else True
                    )
                    .order_by(
                        *(
                            [(PodcastReviewClip.id == preferred_clip_id).desc()]
                            if preferred_clip_id and selected_clip_ids is None
                            else []
                        ),
                        PodcastReviewClip.start_seconds
                        if episode_id
                        else ReviewSchedule.due_at,
                        PodcastReviewClip.id,
                    )
                    .limit(limit)
                )
            ).all()
        )
        clips = [row[0] for row in rows]
        review_items = {row[0].id: row[1].id for row in rows}
    else:
        raise ValueError("Unsupported Podcast Review queue kind")

    if selected_clip_ids is not None:
        by_id = {clip.id: clip for clip in clips}
        if len(set(selected_clip_ids)) != len(selected_clip_ids) or set(by_id) != set(
            selected_clip_ids
        ):
            active_owner = await db.scalar(
                select(PodcastReviewSession)
                .join(PodcastReviewSessionItem)
                .where(
                    PodcastReviewSession.user_id == user_id,
                    PodcastReviewSession.status == "active",
                    PodcastReviewSessionItem.clip_id.in_(selected_clip_ids),
                    PodcastReviewSessionItem.status == "pending",
                )
                .order_by(PodcastReviewSession.id)
                .limit(1)
            )
            raise PodcastReviewConflictError(
                "Prepared Clip selection changed", active_owner
            )
        clips = [by_id[clip_id] for clip_id in selected_clip_ids]
    elif episode_id:
        clips.sort(key=lambda clip: (clip.start_seconds, clip.end_seconds, clip.id))
    return clips, review_items


async def start_session(
    db: AsyncSession,
    *,
    user_id: str,
    queue_kind: str,
    limit: int,
    now: datetime | None = None,
    selected_clip_ids: list[int] | None = None,
    episode_id: int | None = None,
    preferred_clip_id: int | None = None,
) -> PodcastReviewSession:
    now = ensure_utc_datetime(now) or utc_now()
    await lock_session_owner(db, user_id)
    active = await find_active_session(
        db, user_id=user_id, queue_kind=queue_kind, episode_id=episode_id
    )
    if active is not None:
        loaded = await _load_session(db, user_id=user_id, session_id=active.id)
        if selected_clip_ids is not None and selected_clip_ids != [
            item.clip_id for item in loaded.items if item.status == "pending"
        ]:
            raise PodcastReviewConflictError("Active Clip selection changed", active)
        return loaded

    clips, review_items = await select_session_clips(
        db,
        user_id=user_id,
        queue_kind=queue_kind,
        limit=limit,
        now=now,
        selected_clip_ids=selected_clip_ids,
        episode_id=episode_id,
        preferred_clip_id=preferred_clip_id,
    )

    if not clips:
        raise PodcastReviewEmptyQueueError("No Podcast Review clips are available")
    session = PodcastReviewSession(
        user_id=user_id, queue_kind=queue_kind, scope_key=review_scope_key(episode_id)
    )
    try:
        async with db.begin_nested():
            db.add(session)
            await db.flush()
    except IntegrityError:
        concurrent = await find_active_session(
            db, user_id=user_id, queue_kind=queue_kind, episode_id=episode_id
        )
        if selected_clip_ids is not None:
            raise PodcastReviewConflictError(
                "Active Clip selection changed", concurrent
            ) from None
        if concurrent is None:
            raise
        return await _load_session(db, user_id=user_id, session_id=concurrent.id)
    for position, clip in enumerate(clips):
        db.add(
            PodcastReviewSessionItem(
                session_id=session.id,
                clip_id=clip.id,
                review_item_id=review_items.get(clip.id),
                position=position,
            )
        )
    await db.flush()
    return await _load_session(db, user_id=user_id, session_id=session.id)


def map_comprehension_rating(
    *, outcome: str, assistance: Mapping[str, bool] | None = None
) -> str:
    if outcome == "still_unclear":
        return "Again"
    if outcome != "understood":
        raise ValueError("Unsupported Podcast Review outcome")
    return (
        "Hard" if any(bool(value) for value in (assistance or {}).values()) else "Good"
    )


async def answer_session_item(
    db: AsyncSession,
    *,
    user_id: str,
    session_id: int,
    session_item_id: int,
    outcome: str,
    assistance: Mapping[str, bool],
    answered_at: datetime | None = None,
) -> tuple[PodcastReviewAnswer, ReviewSchedule, PodcastReviewSession]:
    answered_at = ensure_utc_datetime(answered_at) or utc_now()
    await lock_session_owner(db, user_id)
    statement = with_for_update_if_supported(
        select(PodcastReviewSessionItem)
        .join(PodcastReviewSession)
        .where(
            PodcastReviewSessionItem.id == session_item_id,
            PodcastReviewSessionItem.session_id == session_id,
            PodcastReviewSession.user_id == user_id,
        ),
        db,
    )
    session_item = (await db.execute(statement)).scalar_one_or_none()
    if session_item is None:
        raise PodcastReviewNotFoundError("Podcast Review session item not found")
    existing_answer = await db.scalar(
        select(PodcastReviewAnswer).where(
            PodcastReviewAnswer.session_item_id == session_item.id
        )
    )
    if existing_answer is not None:
        existing_item = await db.get(PodcastReviewItem, existing_answer.review_item_id)
        assert existing_item is not None
        schedule = await db.get(ReviewSchedule, existing_item.schedule_id)
        assert schedule is not None
        return (
            existing_answer,
            schedule,
            await _load_session(db, user_id=user_id, session_id=session_id),
        )

    session = await db.get(PodcastReviewSession, session_id)
    if session is None or session.status != "active":
        raise PodcastReviewConflictError("Podcast Review session is not active")
    clip = await db.get(PodcastReviewClip, session_item.clip_id)
    if clip is None or clip.user_id != user_id:
        raise PodcastReviewNotFoundError("Podcast Review Clip not found")
    rating = map_comprehension_rating(outcome=outcome, assistance=assistance)

    if session_item.review_item_id is None:
        schedule = await create_schedule(db=db, enrolled_at=answered_at)
        review_item = PodcastReviewItem(
            clip_id=clip.id,
            schedule_id=schedule.id,
            user_id=user_id,
            enrolled_at=answered_at,
        )
        db.add(review_item)
        await db.flush()
        session_item.review_item_id = review_item.id
        clip.status = "scheduled"
        accepted = await accept_rating_on_locked_schedule(
            db=db,
            schedule=schedule,
            rating=rating,
            rating_mapper_version=RATING_MAPPER_VERSION,
            answered_at=answered_at,
            require_due=False,
        )
    else:
        review_item = await db.get(PodcastReviewItem, session_item.review_item_id)
        if review_item is None or review_item.user_id != user_id:
            raise PodcastReviewNotFoundError("Podcast Review item not found")
        schedule = await lock_schedule(db, review_item.schedule_id)
        accepted = await accept_rating_on_locked_schedule(
            db=db,
            schedule=schedule,
            rating=rating,
            rating_mapper_version=RATING_MAPPER_VERSION,
            answered_at=answered_at,
            require_due=True,
        )

    answer = PodcastReviewAnswer(
        session_item_id=session_item.id,
        review_item_id=review_item.id,
        transition_id=accepted.transition.id,
        outcome=outcome,
        assistance=dict(assistance),
        rating=rating,
        rating_mapper_version=RATING_MAPPER_VERSION,
        answered_at=answered_at,
    )
    db.add(answer)
    session_item.status = "answered"
    await db.flush()
    pending_count = int(
        await db.scalar(
            select(func.count())
            .select_from(PodcastReviewSessionItem)
            .where(
                PodcastReviewSessionItem.session_id == session_id,
                PodcastReviewSessionItem.status == "pending",
            )
        )
        or 0
    )
    if pending_count == 0:
        session.status = "completed"
        session.completed_at = answered_at
    await db.flush()
    loaded = await _load_session(db, user_id=user_id, session_id=session_id)
    return answer, accepted.schedule, loaded
