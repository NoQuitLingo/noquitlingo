from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
import json
import logging
from typing import Any, Mapping

from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.db.upsert import with_for_update_if_supported
from app.models.learning.reading_review_schemas import (
    READING_REVIEW_PROGRESS_SOURCE_REQUIRED,
)
from app.models.orm import (
    ContentSource,
    ReadingReviewEvidence,
    ReadingReviewItem,
    ReadingReviewSession,
    ReadingReviewSessionSignal,
    ReviewSchedule,
    SourceItem,
    SourceItemUnit,
    UserMasteredLexicalItem,
)
from app.services.content.core.content_publication_guard import lock_content_publication
from app.services.content.core.source_item_reads import (
    SourceItemSummary,
    source_item_summary_columns,
    source_item_summary_from_row,
)
from app.services.learning.lexical_item import canonicalize_lexical_item
from app.services.learning.lexical_mastery_service import is_lexical_item_mastered
from app.services.learning.source_admission import prepared_learning_source_clauses
from app.services.learning.review_scheduling_service import (
    accept_rating_on_locked_schedule,
    create_schedule,
    lock_schedule,
    pause_schedule,
    reactivate_schedule,
    require_due_schedule,
)


logger = logging.getLogger(__name__)

READING_EVIDENCE_KEY_VERSION = "reading-evidence-v1"
READING_RATING_MAPPER_VERSION = "reading-rating-v1"
_READING_SOURCE_TYPES = {"epub", "plain_text"}


class ReadingReviewItemNotFoundError(ValueError):
    pass


class ReadingReviewSessionNotFoundError(ValueError):
    pass


class ReadingReviewSessionCompletedError(ValueError):
    pass


class ReadingReviewSourceChangedError(ValueError):
    pass


@dataclass(frozen=True, slots=True)
class ReadingQueryResult:
    item: ReadingReviewItem
    evidence: ReadingReviewEvidence
    schedule: ReviewSchedule
    created: bool


@dataclass(frozen=True, slots=True)
class ReadingSessionStart:
    item: ReadingReviewItem
    schedule: ReviewSchedule
    session: ReadingReviewSession
    signals: tuple[ReadingReviewSessionSignal, ...]
    review_targets: tuple[ReadingReviewEvidence, ...]
    highlight_sentence_indexes: tuple[int, ...]
    resumed: bool


@dataclass(frozen=True, slots=True)
class ReadingSessionSignalResult:
    signal: ReadingReviewSessionSignal
    evidence: ReadingReviewEvidence
    duplicate: bool


@dataclass(frozen=True, slots=True)
class ReadingCompletionResult:
    item_id: int
    session_id: int
    transition_id: int
    signal_count: int
    rating: str
    answered_at: datetime
    next_due_at: datetime


@dataclass(frozen=True, slots=True)
class ReadingQueueItem:
    id: int
    unit_source_id: str
    source_type: str
    title: str
    subtitle: str | None
    due_at: datetime
    last_review_at: datetime | None
    enrolled_at: datetime
    metadata: dict[str, Any]


def _aware_utc(value: datetime) -> datetime:
    normalized = ensure_utc_datetime(value)
    if normalized is None:
        raise ValueError("Reading Review requires a timezone-aware instant")
    return normalized.astimezone(UTC)


def _response_datetime(value: Any) -> datetime | None:
    if isinstance(value, str):
        value = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return ensure_utc_datetime(value)


def map_reading_signal_count_to_rating(signal_count: int) -> str:
    count = max(0, int(signal_count))
    if count == 0:
        return "Good"
    if count <= 2:
        return "Hard"
    return "Again"


def build_reading_evidence_key(
    *,
    unit_source_id: str,
    sentence_index: int,
    query: str,
    query_type: str,
) -> str:
    identity = canonicalize_lexical_item(query)
    if query_type != identity.item_type:
        raise ValueError(f"Reading query_type={query_type!r} does not match the query")
    payload = json.dumps(
        [
            unit_source_id.strip(),
            max(0, int(sentence_index)),
            identity.item_type,
            identity.canonical_text,
        ],
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return f"{READING_EVIDENCE_KEY_VERSION}:{payload}"


async def _finalize_write(db: AsyncSession, *, commit: bool) -> None:
    if commit:
        await db.commit()
    else:
        await db.flush()


@dataclass(frozen=True, slots=True)
class _ReadingUnit:
    title: str
    progress_total: int


async def _reading_unit(
    db: AsyncSession,
    *,
    source_type: str,
    unit_source_id: str,
    lock_publication: bool = False,
) -> tuple[_ReadingUnit, SourceItemSummary] | None:
    if source_type not in _READING_SOURCE_TYPES:
        return None
    statement = (
        select(
            SourceItemUnit.title.label("unit_title"),
            SourceItemUnit.progress_total.label("unit_progress_total"),
            *source_item_summary_columns(),
        )
        .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
        .where(
            SourceItemUnit.source_id == unit_source_id,
            SourceItemUnit.source_type == source_type,
            SourceItemUnit.status == "active",
            SourceItemUnit.progress_unit == "sentence",
            SourceItemUnit.progress_total > 0,
            or_(
                SourceItemUnit.content_profile.is_(None),
                SourceItemUnit.content_profile != "image_pages",
            ),
            SourceItem.status == "active",
        )
    )
    row = (await db.execute(statement)).mappings().one_or_none()
    if row is not None and lock_publication:
        # Publication and every live Review writer take the book fence before
        # Schedule/Session/Evidence locks. Re-read after waiting: an old unit may
        # have been retired while this request was acquiring the fence.
        if await lock_content_publication(db, row["source_item__id"]) is None:
            return None
        row = (
            (await db.execute(statement.execution_options(populate_existing=True)))
            .mappings()
            .one_or_none()
        )
    if row is None:
        return None
    return (
        _ReadingUnit(
            title=row["unit_title"], progress_total=row["unit_progress_total"]
        ),
        source_item_summary_from_row(row),
    )


async def lock_reading_review_query_source(
    db: AsyncSession, *, source_type: str, unit_source_id: str
) -> bool:
    """Fence/admit Reading BEFORE vocabulary locks; a miss stays ineligible."""
    return (
        await _reading_unit(
            db,
            source_type=source_type,
            unit_source_id=unit_source_id.strip(),
            lock_publication=True,
        )
        is not None
    )


async def _lock_item_publication(db: AsyncSession, item: ReadingReviewItem) -> None:
    old_source_id = item.unit_source_id
    unit = await _reading_unit(
        db,
        source_type=item.source_type,
        unit_source_id=old_source_id,
        lock_publication=True,
    )
    if unit is None:
        raise ReadingReviewSourceChangedError("Reading source changed; reopen Review")
    await db.refresh(item)
    if item.unit_source_id != old_source_id:
        raise ReadingReviewSourceChangedError("Reading source changed; reopen Review")


def _cover_metadata(
    source_item: SourceItemSummary, *, sentence_total: int
) -> dict[str, Any]:
    metadata: dict[str, Any] = {"total_sentences": max(0, sentence_total)}
    cover = source_item.cover
    if cover is not None:
        cover_payload = cover.model_dump(mode="json")
        thumbnail_url = str(cover_payload.get("thumbnail_url") or "").strip()
        image_url = str(cover_payload.get("image_url") or "").strip()
        if thumbnail_url:
            metadata["thumbnail_url"] = thumbnail_url
        if image_url:
            metadata["image_url"] = image_url
    cover_url = str(source_item.payload_cover_url or "").strip()
    if cover_url:
        metadata["cover_url"] = cover_url
    metadata["source_title"] = source_item.title
    return metadata


async def _item_for_user(
    db: AsyncSession,
    *,
    user_id: str,
    item_id: int,
    lock_publication: bool = False,
) -> ReadingReviewItem:
    item = await db.scalar(
        select(ReadingReviewItem).where(
            ReadingReviewItem.id == item_id,
            ReadingReviewItem.user_id == user_id,
        )
    )
    if item is None:
        raise ReadingReviewItemNotFoundError("Reading Review item not found")
    if lock_publication:
        await _lock_item_publication(db, item)
    return item


async def _item_by_unit(
    db: AsyncSession,
    *,
    user_id: str,
    unit_source_id: str,
) -> ReadingReviewItem | None:
    return await db.scalar(
        select(ReadingReviewItem).where(
            ReadingReviewItem.user_id == user_id,
            ReadingReviewItem.unit_source_id == unit_source_id,
        )
    )


async def _upsert_evidence(
    *,
    db: AsyncSession,
    item: ReadingReviewItem,
    evidence_key: str,
    query_type: str,
    normalized_query: str,
    sentence_index: int,
    sentence_text: str,
    observed_at: datetime,
    metadata: Mapping[str, Any] | None,
    increment_occurrence: bool,
) -> tuple[ReadingReviewEvidence, bool]:
    statement = with_for_update_if_supported(
        select(ReadingReviewEvidence).where(
            ReadingReviewEvidence.review_item_id == item.id,
            ReadingReviewEvidence.evidence_key == evidence_key,
        ),
        db,
    ).execution_options(populate_existing=True)
    evidence = (await db.execute(statement)).scalar_one_or_none()
    if evidence is not None:
        if increment_occurrence:
            evidence.occurrence_count = max(1, evidence.occurrence_count) + 1
            evidence.last_observed_at = observed_at
        if not evidence.sentence_text and sentence_text:
            evidence.sentence_text = sentence_text
        await db.flush()
        return evidence, False

    try:
        async with db.begin_nested():
            evidence = ReadingReviewEvidence(
                review_item_id=item.id,
                evidence_key=evidence_key,
                query_type=query_type,
                normalized_query=normalized_query,
                sentence_index=sentence_index,
                sentence_text=sentence_text,
                occurrence_count=1,
                first_observed_at=observed_at,
                last_observed_at=observed_at,
                metadata_json=dict(metadata or {}),
            )
            db.add(evidence)
            await db.flush()
        return evidence, True
    except IntegrityError:
        evidence = (await db.execute(statement)).scalar_one_or_none()
        if evidence is None:
            raise
        if increment_occurrence:
            evidence.occurrence_count = max(1, evidence.occurrence_count) + 1
            evidence.last_observed_at = observed_at
            await db.flush()
        return evidence, False


async def record_ordinary_reading_query(
    *,
    db: AsyncSession,
    user_id: str,
    source_type: str,
    unit_source_id: str,
    sentence_index: int,
    sentence_text: str,
    query: str,
    title: str | None = None,
    subtitle: str | None = None,
    observed_at: datetime | None = None,
    metadata: Mapping[str, Any] | None = None,
    increment_occurrence: bool = True,
    commit: bool = True,
) -> ReadingQueryResult | None:
    """Persist ordinary Reading evidence and enroll its Unit exactly once."""
    observed_at = _aware_utc(observed_at or utc_now())
    unit_source_id = unit_source_id.strip()
    unit_row = await _reading_unit(
        db,
        source_type=source_type,
        unit_source_id=unit_source_id,
        lock_publication=True,
    )
    if unit_row is None:
        return None
    unit, source_item = unit_row
    identity = canonicalize_lexical_item(query)
    sentence_index = max(0, int(sentence_index))
    evidence_key = build_reading_evidence_key(
        unit_source_id=unit_source_id,
        sentence_index=sentence_index,
        query=identity.canonical_text,
        query_type=identity.item_type,
    )

    item = await _item_by_unit(
        db,
        user_id=user_id,
        unit_source_id=unit_source_id,
    )
    created = False
    if item is None:
        try:
            async with db.begin_nested():
                schedule = await create_schedule(db=db, enrolled_at=observed_at)
                item = ReadingReviewItem(
                    schedule_id=schedule.id,
                    user_id=user_id,
                    source_type=source_type,
                    unit_source_id=unit_source_id,
                    title=(title or unit.title or source_item.title).strip(),
                    subtitle=(subtitle or source_item.title or "").strip() or None,
                    enrolled_at=observed_at,
                    metadata_json={
                        **_cover_metadata(
                            source_item,
                            sentence_total=int(unit.progress_total or 0),
                        ),
                        **dict(metadata or {}),
                    },
                )
                db.add(item)
                await db.flush()
            created = True
        except IntegrityError:
            item = await _item_by_unit(
                db,
                user_id=user_id,
                unit_source_id=unit_source_id,
            )
            if item is None:
                raise
            schedule = await lock_schedule(db, item.schedule_id)
    else:
        schedule = await lock_schedule(db, item.schedule_id)

    evidence, _evidence_created = await _upsert_evidence(
        db=db,
        item=item,
        evidence_key=evidence_key,
        query_type=identity.item_type,
        normalized_query=identity.canonical_text,
        sentence_index=sentence_index,
        sentence_text=sentence_text.strip() or identity.canonical_text,
        observed_at=observed_at,
        metadata=metadata,
        increment_occurrence=increment_occurrence,
    )
    mastered = await is_lexical_item_mastered(db, user_id, identity)
    if created and mastered:
        pause_schedule(schedule)
    elif not mastered and schedule.status == "paused":
        reactivate_schedule(schedule, observed_at=observed_at)

    await _finalize_write(db, commit=commit)
    logger.info(
        "Reading Review ordinary query: user=%s item=%s evidence=%s "
        "created=%s schedule_status=%s due_at=%s",
        user_id,
        item.id,
        evidence.id,
        created,
        schedule.status,
        schedule.due_at,
    )
    return ReadingQueryResult(
        item=item,
        evidence=evidence,
        schedule=schedule,
        created=created,
    )


async def _unfinished_session(
    db: AsyncSession,
    *,
    item_id: int,
    lock: bool,
) -> ReadingReviewSession | None:
    statement = select(ReadingReviewSession).where(
        ReadingReviewSession.review_item_id == item_id,
        ReadingReviewSession.status == "unfinished",
    )
    if lock:
        statement = with_for_update_if_supported(statement, db)
    return (await db.execute(statement)).scalar_one_or_none()


async def _session_signals(
    db: AsyncSession,
    *,
    session_id: int,
) -> tuple[ReadingReviewSessionSignal, ...]:
    rows = await db.scalars(
        select(ReadingReviewSessionSignal)
        .where(ReadingReviewSessionSignal.session_id == session_id)
        .order_by(ReadingReviewSessionSignal.observed_at, ReadingReviewSessionSignal.id)
    )
    return tuple(rows.all())


async def _review_targets(
    db: AsyncSession,
    *,
    user_id: str,
    item_id: int,
) -> tuple[ReadingReviewEvidence, ...]:
    mastered_evidence = (
        select(UserMasteredLexicalItem.id)
        .where(
            UserMasteredLexicalItem.user_id == user_id,
            UserMasteredLexicalItem.item_type == ReadingReviewEvidence.query_type,
            UserMasteredLexicalItem.canonical_text
            == ReadingReviewEvidence.normalized_query,
        )
        .correlate(ReadingReviewEvidence)
        .exists()
    )
    targets = await db.scalars(
        select(ReadingReviewEvidence)
        .where(
            ReadingReviewEvidence.review_item_id == item_id,
            ~mastered_evidence,
        )
        .order_by(ReadingReviewEvidence.sentence_index, ReadingReviewEvidence.id)
    )
    return tuple(targets.all())


async def start_reading_review_session(
    *,
    db: AsyncSession,
    user_id: str,
    item_id: int,
    started_at: datetime | None = None,
    commit: bool = True,
) -> ReadingSessionStart:
    started_at = _aware_utc(started_at or utc_now())
    item = await _item_for_user(
        db, user_id=user_id, item_id=item_id, lock_publication=True
    )
    schedule = await lock_schedule(db, item.schedule_id)
    require_due_schedule(schedule, now=started_at)
    review_targets = await _review_targets(
        db,
        user_id=user_id,
        item_id=item.id,
    )
    highlight_sentence_indexes = tuple(
        dict.fromkeys(target.sentence_index for target in review_targets)
    )
    session = await _unfinished_session(db, item_id=item.id, lock=True)
    resumed = session is not None
    if session is None:
        initial_progress = (
            {"sentence_index": highlight_sentence_indexes[0]}
            if highlight_sentence_indexes
            else None
        )
        try:
            async with db.begin_nested():
                session = ReadingReviewSession(
                    review_item_id=item.id,
                    status="unfinished",
                    started_at=started_at,
                    progress_state=initial_progress,
                    progress_updated_at=(
                        started_at if initial_progress is not None else None
                    ),
                )
                db.add(session)
                await db.flush()
        except IntegrityError:
            session = await _unfinished_session(db, item_id=item.id, lock=True)
            if session is None:
                raise
            resumed = True
    signals = await _session_signals(db, session_id=session.id)
    await _finalize_write(db, commit=commit)
    logger.info(
        "Reading Review session start: user=%s item=%s session=%s resumed=%s signals=%d",
        user_id,
        item.id,
        session.id,
        resumed,
        len(signals),
    )
    return ReadingSessionStart(
        item=item,
        schedule=schedule,
        session=session,
        signals=signals,
        review_targets=review_targets,
        highlight_sentence_indexes=highlight_sentence_indexes,
        resumed=resumed,
    )


async def _session_for_user(
    db: AsyncSession,
    *,
    user_id: str,
    session_id: int,
    lock: bool,
) -> tuple[ReadingReviewSession, ReadingReviewItem]:
    statement = (
        select(ReadingReviewSession, ReadingReviewItem)
        .join(
            ReadingReviewItem,
            ReadingReviewItem.id == ReadingReviewSession.review_item_id,
        )
        .where(
            ReadingReviewSession.id == session_id,
            ReadingReviewItem.user_id == user_id,
        )
    )
    row = (
        await db.execute(statement.execution_options(populate_existing=True))
    ).one_or_none()
    if row is None:
        raise ReadingReviewSessionNotFoundError("Reading Review session not found")
    if lock:
        # Completed responses are immutable history and remain replayable even
        # after their source is retired. Live writers must first pin publication.
        if row[0].status != "completed":
            await _lock_item_publication(db, row[1])
        statement = with_for_update_if_supported(
            statement,
            db,
            of=ReadingReviewSession,
        ).execution_options(populate_existing=True)
        row = (await db.execute(statement)).one_or_none()
        if row is None:
            raise ReadingReviewSessionNotFoundError("Reading Review session not found")
    return row


async def record_reading_session_signal(
    *,
    db: AsyncSession,
    user_id: str,
    session_id: int,
    unit_source_id: str,
    sentence_index: int,
    sentence_text: str,
    query: str,
    observed_at: datetime | None = None,
    metadata: Mapping[str, Any] | None = None,
    commit: bool = True,
) -> ReadingSessionSignalResult:
    observed_at = _aware_utc(observed_at or utc_now())
    session, item = await _session_for_user(
        db,
        user_id=user_id,
        session_id=session_id,
        lock=True,
    )
    if session.status != "unfinished":
        raise ReadingReviewSessionCompletedError(
            "Reading Review session is already completed"
        )
    if item.unit_source_id != unit_source_id.strip():
        raise ValueError("Reading signal does not belong to this Review Item")

    identity = canonicalize_lexical_item(query)
    sentence_index = max(0, int(sentence_index))
    signal_key = build_reading_evidence_key(
        unit_source_id=item.unit_source_id,
        sentence_index=sentence_index,
        query=identity.canonical_text,
        query_type=identity.item_type,
    )
    existing = await db.scalar(
        select(ReadingReviewSessionSignal).where(
            ReadingReviewSessionSignal.session_id == session.id,
            ReadingReviewSessionSignal.signal_key == signal_key,
        )
    )
    if existing is not None:
        evidence = await db.get(ReadingReviewEvidence, existing.evidence_id)
        assert evidence is not None
        await _finalize_write(db, commit=commit)
        return ReadingSessionSignalResult(
            signal=existing,
            evidence=evidence,
            duplicate=True,
        )

    evidence, _created = await _upsert_evidence(
        db=db,
        item=item,
        evidence_key=signal_key,
        query_type=identity.item_type,
        normalized_query=identity.canonical_text,
        sentence_index=sentence_index,
        sentence_text=sentence_text.strip() or identity.canonical_text,
        observed_at=observed_at,
        metadata=metadata,
        increment_occurrence=True,
    )
    try:
        async with db.begin_nested():
            signal = ReadingReviewSessionSignal(
                session_id=session.id,
                evidence_id=evidence.id,
                signal_key=signal_key,
                query_type=identity.item_type,
                normalized_query=identity.canonical_text,
                sentence_index=sentence_index,
                sentence_text=sentence_text.strip() or identity.canonical_text,
                observed_at=observed_at,
                metadata_json=dict(metadata or {}),
            )
            db.add(signal)
            await db.flush()
    except IntegrityError:
        signal = await db.scalar(
            select(ReadingReviewSessionSignal).where(
                ReadingReviewSessionSignal.session_id == session.id,
                ReadingReviewSessionSignal.signal_key == signal_key,
            )
        )
        if signal is None:
            raise
        # The competing insert already represents this signal. Undo the local
        # occurrence increment so an HTTP retry cannot inflate Evidence.
        evidence.occurrence_count = max(1, evidence.occurrence_count - 1)
        duplicate = True
    else:
        duplicate = False

    await _finalize_write(db, commit=commit)
    logger.info(
        "Reading Review signal: user=%s item=%s session=%s signal=%s duplicate=%s",
        user_id,
        item.id,
        session.id,
        signal.id,
        duplicate,
    )
    return ReadingSessionSignalResult(
        signal=signal,
        evidence=evidence,
        duplicate=duplicate,
    )


async def update_reading_review_progress(
    *,
    db: AsyncSession,
    user_id: str,
    session_id: int,
    sentence_index: int | None,
    expected_unit_source_id: str | None = None,
    updated_at: datetime | None = None,
    commit: bool = True,
) -> ReadingReviewSession:
    updated_at = _aware_utc(updated_at or utc_now())
    session, item = await _session_for_user(
        db,
        user_id=user_id,
        session_id=session_id,
        lock=True,
    )
    if session.status != "unfinished":
        raise ReadingReviewSessionCompletedError(
            "Reading Review session is already completed"
        )
    expected = expected_unit_source_id.strip() if expected_unit_source_id else None
    if (expected is not None and expected != item.unit_source_id) or (
        (item.metadata_json or {}).get(READING_REVIEW_PROGRESS_SOURCE_REQUIRED)
        and expected != item.unit_source_id
    ):
        raise ReadingReviewSourceChangedError("Reading source changed; reopen Review")
    session.progress_state = {
        "sentence_index": (
            max(0, int(sentence_index)) if sentence_index is not None else None
        )
    }
    session.progress_updated_at = updated_at
    await _finalize_write(db, commit=commit)
    return session


def _completion_from_session(
    session: ReadingReviewSession,
) -> ReadingCompletionResult:
    payload = dict(session.completed_response or {})
    answered_at = _response_datetime(payload.get("answered_at"))
    next_due_at = _response_datetime(payload.get("next_due_at"))
    if (
        session.transition_id is None
        or session.signal_count is None
        or session.rating is None
        or answered_at is None
        or next_due_at is None
    ):
        raise RuntimeError(
            f"Completed Reading Review session {session.id} is missing its response"
        )
    return ReadingCompletionResult(
        item_id=session.review_item_id,
        session_id=session.id,
        transition_id=session.transition_id,
        signal_count=session.signal_count,
        rating=session.rating,
        answered_at=answered_at,
        next_due_at=next_due_at,
    )


async def complete_reading_review_session(
    *,
    db: AsyncSession,
    user_id: str,
    session_id: int,
    answered_at: datetime | None = None,
    commit: bool = True,
) -> ReadingCompletionResult:
    answered_at = _aware_utc(answered_at or utc_now())
    unlocked_session, item = await _session_for_user(
        db,
        user_id=user_id,
        session_id=session_id,
        lock=False,
    )
    if unlocked_session.status != "completed":
        await _lock_item_publication(db, item)
    schedule = await lock_schedule(db, item.schedule_id)
    session, item = await _session_for_user(
        db,
        user_id=user_id,
        session_id=unlocked_session.id,
        lock=True,
    )
    if session.status == "completed":
        result = _completion_from_session(session)
        await _finalize_write(db, commit=commit)
        return result

    signal_count = int(
        await db.scalar(
            select(func.count())
            .select_from(ReadingReviewSessionSignal)
            .where(ReadingReviewSessionSignal.session_id == session.id)
        )
        or 0
    )
    rating = map_reading_signal_count_to_rating(signal_count)
    accepted = await accept_rating_on_locked_schedule(
        db=db,
        schedule=schedule,
        rating=rating,
        rating_mapper_version=READING_RATING_MAPPER_VERSION,
        answered_at=answered_at,
        require_due=True,
    )
    session.status = "completed"
    session.completed_at = answered_at
    session.transition_id = accepted.transition.id
    session.signal_count = signal_count
    session.rating = rating
    session.rating_mapper_version = READING_RATING_MAPPER_VERSION
    session.completed_response = {
        "item_id": item.id,
        "session_id": session.id,
        "transition_id": accepted.transition.id,
        "signal_count": signal_count,
        "rating": rating,
        "answered_at": answered_at.isoformat(),
        "next_due_at": accepted.schedule.due_at.isoformat(),
    }
    await _finalize_write(db, commit=commit)
    result = _completion_from_session(session)
    logger.info(
        "Reading Review complete: user=%s item=%s session=%s transition=%s "
        "signals=%d rating=%s next_due_at=%s",
        user_id,
        item.id,
        session.id,
        accepted.transition.id,
        signal_count,
        rating,
        accepted.schedule.due_at,
    )
    return result


def _queue_view(
    item: ReadingReviewItem,
    schedule: ReviewSchedule,
    source_item: SourceItemSummary,
) -> ReadingQueueItem:
    metadata = dict(item.metadata_json or {})
    metadata.update(
        _cover_metadata(
            source_item,
            sentence_total=int(metadata.get("total_sentences") or 0),
        )
    )
    return ReadingQueueItem(
        id=item.id,
        unit_source_id=item.unit_source_id,
        source_type=item.source_type,
        title=item.title,
        subtitle=source_item.title or item.subtitle,
        due_at=_aware_utc(schedule.due_at),
        last_review_at=(
            _aware_utc(schedule.last_review_at)
            if schedule.last_review_at is not None
            else None
        ),
        enrolled_at=_aware_utc(item.enrolled_at),
        metadata=metadata,
    )


async def get_due_reading_queue(
    *,
    db: AsyncSession,
    user_id: str,
    limit: int = 20,
    now: datetime | None = None,
) -> tuple[list[ReadingQueueItem], int, int]:
    now = _aware_utc(now or utc_now())
    available = (
        select(
            ReadingReviewItem,
            ReviewSchedule,
            *source_item_summary_columns(),
        )
        .join(ReviewSchedule, ReviewSchedule.id == ReadingReviewItem.schedule_id)
        .join(
            SourceItemUnit,
            (
                (SourceItemUnit.source_id == ReadingReviewItem.unit_source_id)
                & (SourceItemUnit.source_type == ReadingReviewItem.source_type)
            ),
        )
        .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            ReadingReviewItem.user_id == user_id,
            ReviewSchedule.status == "active",
            *prepared_learning_source_clauses(user_id),
            SourceItemUnit.progress_total > 0,
            or_(
                SourceItemUnit.content_profile.is_(None),
                SourceItemUnit.content_profile != "image_pages",
            ),
        )
    )
    total_count = int(
        await db.scalar(select(func.count()).select_from(available.subquery())) or 0
    )
    due_statement = (
        available.where(ReviewSchedule.due_at <= now)
        .order_by(ReviewSchedule.due_at, ReadingReviewItem.id)
        .limit(min(100, max(1, int(limit))))
    )
    rows = (await db.execute(due_statement)).mappings().all()
    due_count = int(
        await db.scalar(
            select(func.count()).select_from(
                available.where(ReviewSchedule.due_at <= now).subquery()
            )
        )
        or 0
    )
    return (
        [
            _queue_view(
                row[ReadingReviewItem],
                row[ReviewSchedule],
                source_item_summary_from_row(row),
            )
            for row in rows
        ],
        due_count,
        total_count,
    )


async def reconcile_reading_review_mastery(
    *,
    db: AsyncSession,
    user_id: str,
    query_type: str,
    normalized_query: str,
) -> int:
    """Pause affected schedules when every retained Evidence item is mastered."""
    candidate_rows = list(
        (
            await db.execute(
                select(ReadingReviewItem.id, ReadingReviewItem.schedule_id)
                .join(
                    ReadingReviewEvidence,
                    ReadingReviewEvidence.review_item_id == ReadingReviewItem.id,
                )
                .where(
                    ReadingReviewItem.user_id == user_id,
                    ReadingReviewEvidence.query_type == query_type,
                    ReadingReviewEvidence.normalized_query == normalized_query,
                )
                .distinct()
                .order_by(ReadingReviewItem.schedule_id)
            )
        ).all()
    )
    if not candidate_rows:
        return 0

    from app.services.learning.lexical_mastery_service import (
        get_mastered_lexical_item_keys,
    )

    mastered_keys = await get_mastered_lexical_item_keys(db, user_id)
    paused = 0
    for item_id, schedule_id in candidate_rows:
        schedule = await lock_schedule(db, int(schedule_id))
        if schedule.status != "active":
            continue
        evidence_rows = list(
            (
                await db.execute(
                    select(
                        ReadingReviewEvidence.query_type,
                        ReadingReviewEvidence.normalized_query,
                    ).where(ReadingReviewEvidence.review_item_id == int(item_id))
                )
            ).all()
        )
        if evidence_rows and all(
            (evidence_type, evidence_query) in mastered_keys
            for evidence_type, evidence_query in evidence_rows
        ):
            pause_schedule(schedule)
            paused += 1
    await db.flush()
    if paused:
        logger.info(
            "Reading Review mastery reconciliation: user=%s query=%s:%s paused=%d",
            user_id,
            query_type,
            normalized_query,
            paused,
        )
    return paused
