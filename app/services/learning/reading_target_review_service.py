"""One contextual target, one FSRS schedule, one immutable result per cycle.

All work is indexed SQL. Callers own the transaction and learning.evidence receipt.
Lock order is source publication/unit -> account -> target -> schedule -> attempt.
Global Known uses account -> target -> schedule and never acquires a source lock.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime
from typing import get_args
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import func, select, text as sql_text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.db.upsert import with_for_update_if_supported
from app.models.core.language_schemas import LearningLanguage
from app.models.learning.lexical_mastery_schemas import ReadingMasteryTarget
from app.models.learning.local_learning_schemas import LocalLearningSnapshot
from app.models.learning.reading_target_review_orm import (
    ReadingReviewTarget,
    ReadingReviewTargetAttempt,
    ReadingReviewTargetHelp,
)
from app.models.learning.reading_target_review_schemas import (
    ReadingTargetSnapshotData,
    TargetComplete,
    TargetCompletionResult,
    TargetEvidenceResult,
    TargetHelp,
    TargetStart,
    canonical_uuid,
)
from app.models.orm import (
    ContentSource,
    ReviewTransition,
    SourceItem,
    SourceItemUnit,
    UserMasteredLexicalItem,
)
from app.services.learning.lexical_item import (
    LexicalItemIdentity,
    canonicalize_lexical_item,
)
from app.services.learning.review_scheduling_service import (
    SCHEDULER_VERSION,
    accept_rating_on_locked_schedule,
    create_schedule,
    lock_schedule,
    pause_schedule,
    reactivate_schedule,
)
from app.services.learning.source_admission import (
    accessible_learning_source_clauses,
    check_source_language,
    learning_source_language,
    learning_source_revision,
    prepared_learning_source_clauses,
)

RATING_MAPPER_VERSION = "reading-target-help-v1"
_HELP_STRENGTH = {
    "none": 0,
    "hint": 1,
    "follow_up": 2,
    "full_meaning": 3,
    "still_unclear": 4,
}


def conflict() -> HTTPException:
    return HTTPException(status_code=409, detail="learning_evidence_basis_conflict")


def rating_for_help(kind: str) -> str:
    if kind == "none":
        return "Good"
    if kind in {"hint", "follow_up"}:
        return "Hard"
    if kind in {"full_meaning", "still_unclear"}:
        return "Again"
    raise ValueError("Unsupported help kind")


async def lock_target_account(db: AsyncSession, user_id: str) -> None:
    # Serialize absent targets and global Known without locking unrelated user data.
    # SQLite's owning write transaction supplies its single-writer exclusion.
    if db.get_bind().dialect.name == "postgresql":
        key = int.from_bytes(
            hashlib.sha256(f"reading-target:{user_id}".encode()).digest()[:8],
            byteorder="big",
            signed=True,
        )
        await db.execute(sql_text("SELECT pg_advisory_xact_lock(:key)"), {"key": key})


async def lock_source_publication(
    db: AsyncSession, user_id: str, source_id: str
) -> int:
    # Lock the book before its unit, matching publication/locator migration.
    # Scalar reads avoid hydrating a book's deferred payloads in preparation.
    item_id = await db.scalar(
        select(SourceItem.id)
        .join(SourceItemUnit, SourceItemUnit.source_item_id == SourceItem.id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(
            SourceItemUnit.source_id == source_id,
            *accessible_learning_source_clauses(user_id),
        )
    )
    if item_id is None:
        raise HTTPException(status_code=404, detail="learning_source_unavailable")
    locked = await db.scalar(
        with_for_update_if_supported(
            select(SourceItem.id).where(SourceItem.id == item_id), db
        )
    )
    if locked is None:
        raise HTTPException(status_code=404, detail="learning_source_unavailable")
    return item_id


async def _source(db: AsyncSession, user_id: str, source_id: str):
    item_id = await lock_source_publication(db, user_id, source_id)
    row = (
        (
            await db.execute(
                with_for_update_if_supported(
                    select(
                        SourceItemUnit.source_id,
                        SourceItemUnit.source_type,
                        SourceItemUnit.progress_total,
                        SourceItemUnit.indexed_generation,
                        learning_source_revision().label("revision"),
                        learning_source_language().label("content_language"),
                    )
                    .select_from(SourceItemUnit)
                    .join(SourceItem, SourceItem.id == SourceItemUnit.source_item_id)
                    .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
                    .where(
                        SourceItem.id == item_id,
                        SourceItemUnit.source_id == source_id,
                        SourceItemUnit.source_type.in_(["epub", "plain_text"]),
                        *prepared_learning_source_clauses(user_id),
                    ),
                    db,
                    of=SourceItemUnit,
                )
            )
        )
        .mappings()
        .one_or_none()
    )
    if row is None:
        raise HTTPException(status_code=404, detail="learning_source_unavailable")
    return row


async def _known(
    db, user_id: str, learning_language: str, kind: str, lexical_key: str
) -> bool:
    if kind == "sentence":
        return False
    return (
        await db.scalar(
            select(UserMasteredLexicalItem.id).where(
                UserMasteredLexicalItem.user_id == user_id,
                UserMasteredLexicalItem.learning_language == learning_language,
                UserMasteredLexicalItem.item_type == kind,
                UserMasteredLexicalItem.canonical_text == lexical_key,
            )
        )
        is not None
    )


async def enroll_target(
    *,
    db: AsyncSession,
    user_id: str,
    learning_language: str,
    source_id: str,
    sentence_index: int,
    sentence_text: str,
    kind: str,
    text: str,
    enrolled_at: datetime,
    source_type: str | None = None,
) -> ReadingReviewTarget:
    """Enroll only the new owner; never create or mutate historical Review rows."""
    if kind == "sentence":
        lexical_key = ""
    else:
        identity = canonicalize_lexical_item(text, learning_language)
        if identity.item_type != kind:
            raise ValueError("Target kind does not match lexical identity")
        lexical_key = identity.canonical_text
    identity_filters = (
        ReadingReviewTarget.user_id == user_id,
        ReadingReviewTarget.learning_language == learning_language,
        ReadingReviewTarget.source_id == source_id,
        ReadingReviewTarget.sentence_index == sentence_index,
        ReadingReviewTarget.kind == kind,
        ReadingReviewTarget.lexical_key == lexical_key,
    )
    unresolved = await db.scalar(
        select(ReadingReviewTarget)
        .where(*identity_filters, ReadingReviewTarget.material_status == "unresolved")
        .execution_options(populate_existing=True)
    )
    if unresolved is not None:
        # Returning immutable account-owned history changes no target/schedule.
        # Do not acquire downstream locks here: a later canonical enrollment in
        # this transaction must still lock its source before account/target.
        return unresolved
    source = await _source(db, user_id, source_id)
    check_source_language(source["content_language"], learning_language)
    await lock_target_account(db, user_id)
    statement = with_for_update_if_supported(
        select(ReadingReviewTarget).where(*identity_filters), db
    ).execution_options(populate_existing=True)
    target = await db.scalar(statement)
    if target is not None and target.material_status == "unresolved":
        return target
    if (
        sentence_index < 0
        or sentence_index >= source["progress_total"]
        or not sentence_text.strip()
        or (source_type is not None and source_type != source["source_type"])
    ):
        raise conflict()
    known = await _known(db, user_id, learning_language, kind, lexical_key)
    if target is not None:
        # Rebinding text/locators belongs to proven publication migration, not a lookup.
        if (
            target.sentence_text != sentence_text
            or target.source_type != source["source_type"]
        ):
            raise conflict()
        schedule = await lock_schedule(db, target.schedule_id)
        if known:
            pause_schedule(schedule)
        elif schedule.status == "paused":
            reactivate_schedule(schedule, observed_at=enrolled_at)
    else:
        schedule = await create_schedule(
            db=db, enrolled_at=enrolled_at, status="paused" if known else "active"
        )
        target = ReadingReviewTarget(
            id=str(uuid4()),
            user_id=user_id,
            learning_language=learning_language,
            schedule_id=schedule.id,
            source_id=source_id,
            source_type=source["source_type"],
            sentence_index=sentence_index,
            sentence_text=sentence_text,
            kind=kind,
            lexical_key=lexical_key,
            enrolled_at=enrolled_at,
        )
        db.add(target)
    await db.flush()
    return target


async def _locked_target(db, user_id: str, target_id: str):
    target = await db.scalar(
        with_for_update_if_supported(
            select(ReadingReviewTarget).where(
                ReadingReviewTarget.id == target_id,
                ReadingReviewTarget.user_id == user_id,
            ),
            db,
        ).execution_options(populate_existing=True)
    )
    if target is None:
        raise HTTPException(status_code=404, detail="learning_item_unavailable")
    return target


async def _cycle(db, schedule_id: int) -> int:
    return int(
        await db.scalar(
            select(func.coalesce(func.max(ReviewTransition.id), 0)).where(
                ReviewTransition.schedule_id == schedule_id
            )
        )
        or 0
    )


def _json(value):
    if isinstance(value, datetime):
        return ensure_utc_datetime(value).isoformat()
    raise TypeError(type(value).__name__)


async def prepare_target(db: AsyncSession, *, user_id: str, target_id: str):
    try:
        canonical_uuid(target_id)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="learning_item_invalid") from exc
    initial = (
        await db.execute(
            select(
                ReadingReviewTarget.source_id, ReadingReviewTarget.material_status
            ).where(
                ReadingReviewTarget.id == target_id,
                ReadingReviewTarget.user_id == user_id,
            )
        )
    ).one_or_none()
    if initial is None:
        raise HTTPException(status_code=404, detail="learning_item_unavailable")
    if initial.material_status != "canonical":
        raise conflict()
    source = await _source(db, user_id, initial.source_id)
    await lock_target_account(db, user_id)
    target = await _locked_target(db, user_id, target_id)
    if (
        target.material_status != "canonical"
        or target.source_id != initial.source_id
        or target.source_type != source["source_type"]
        or target.sentence_index >= source["progress_total"]
    ):
        raise conflict()
    schedule = await lock_schedule(db, target.schedule_id)
    cycle = await _cycle(db, schedule.id)
    attempt = await db.scalar(
        with_for_update_if_supported(
            select(ReadingReviewTargetAttempt).where(
                ReadingReviewTargetAttempt.target_id == target.id,
                ReadingReviewTargetAttempt.user_id == user_id,
                ReadingReviewTargetAttempt.cycle == cycle,
            ),
            db,
        ).execution_options(populate_existing=True)
    )
    if target.learning_language not in get_args(LearningLanguage):
        raise HTTPException(422, "learning_language_unsupported")
    known = await _known(
        db, user_id, target.learning_language, target.kind, target.lexical_key
    )
    eligible = (
        schedule.status == "active"
        and ensure_utc_datetime(schedule.due_at) <= utc_now()
        and not known
    )
    data = ReadingTargetSnapshotData(
        target={
            "id": target.id,
            "learning_language": target.learning_language,
            "source_id": target.source_id,
            "source_type": target.source_type,
            "sentence_index": target.sentence_index,
            "sentence_text": target.sentence_text,
            "kind": target.kind,
            "text": target.text,
        },
        cycle=cycle,
        eligible=eligible,
        attempt={
            "id": attempt.id,
            "evidence_count": attempt.evidence_count,
            "strongest_help": attempt.strongest_help,
        }
        if attempt is not None and attempt.status == "open"
        else None,
    )
    # Due eligibility is time-dependent, not a state mutation. Hash durable facts only.
    state = [
        "reading-target-v3",
        user_id,
        target.id,
        target.material_status,
        # A new decision changes subsequent lookups, not an existing target.
        {key: value for key, value in source.items() if key != "content_language"},
        SCHEDULER_VERSION,
        RATING_MAPPER_VERSION,
        data.target.model_dump(mode="json"),
        cycle,
        known,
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
        {
            key: getattr(attempt, key)
            for key in (
                "id",
                "cycle",
                "content_revision",
                "rating_mapper_version",
                "status",
                "evidence_count",
                "strongest_help",
                "transition_id",
            )
        }
        if attempt is not None
        else None,
    ]
    basis = (
        "sha256:"
        + hashlib.sha256(
            json.dumps(
                state, sort_keys=True, separators=(",", ":"), default=_json
            ).encode()
        ).hexdigest()
    )
    return LocalLearningSnapshot(
        protocol_version=3,
        learning_language=target.learning_language,
        domain="reading-target",
        target=target_id,
        basis=basis,
        content_revision=str(source["revision"]),
        data=data.model_dump(mode="json"),
    )


def _attempt_result(attempt):
    return TargetEvidenceResult(
        attempt_id=attempt.id,
        evidence_count=attempt.evidence_count,
        strongest_help=attempt.strongest_help,
    ).model_dump(mode="json")


async def apply_target(db: AsyncSession, *, user_id: str, request, snapshot):
    """Apply after exact revision/basis validation under prepare_target's locks."""
    command = request.command
    target = await _locked_target(db, user_id, request.target)
    if (
        target.material_status != "canonical"
        or target.learning_language != request.learning_language
    ):
        raise conflict()
    schedule = await lock_schedule(db, target.schedule_id)
    attempt = await db.scalar(
        with_for_update_if_supported(
            select(ReadingReviewTargetAttempt).where(
                ReadingReviewTargetAttempt.id == command.attempt_id
            ),
            db,
        ).execution_options(populate_existing=True)
    )
    if isinstance(command, TargetStart) and attempt is None:
        if not snapshot.data["eligible"] or snapshot.data["attempt"] is not None:
            raise conflict()
        attempt = ReadingReviewTargetAttempt(
            id=command.attempt_id,
            user_id=user_id,
            target_id=target.id,
            cycle=snapshot.data["cycle"],
            content_revision=request.content_revision,
            rating_mapper_version=RATING_MAPPER_VERSION,
            status="open",
            evidence_count=0,
            strongest_help="none",
            opened_at=utc_now(),
        )
        try:
            async with db.begin_nested():
                db.add(attempt)
                await db.flush()
        except IntegrityError as exc:
            raise conflict() from exc
    if (
        attempt is None
        or attempt.user_id != user_id
        or attempt.target_id != target.id
        or attempt.content_revision != request.content_revision
        or attempt.rating_mapper_version != RATING_MAPPER_VERSION
    ):
        raise conflict()
    if attempt.status == "completed":
        if (
            isinstance(command, TargetComplete)
            and command.evidence_count == attempt.evidence_count
        ):
            return TargetCompletionResult.model_validate(
                attempt.completed_response
            ).model_dump(mode="json")
        raise conflict()
    if attempt.cycle != snapshot.data["cycle"] or not snapshot.data["eligible"]:
        raise conflict()
    if isinstance(command, TargetStart):
        return _attempt_result(attempt)
    if isinstance(command, TargetHelp):
        previous = await db.scalar(
            select(ReadingReviewTargetHelp).where(
                ReadingReviewTargetHelp.attempt_id == attempt.id,
                ReadingReviewTargetHelp.event_id == command.event_id,
            )
        )
        if previous is not None:
            if previous.user_id != user_id or previous.kind != command.kind:
                raise conflict()
            return _attempt_result(attempt)
        attempt.evidence_count += 1
        db.add(
            ReadingReviewTargetHelp(
                user_id=user_id,
                attempt_id=attempt.id,
                event_id=command.event_id,
                sequence=attempt.evidence_count,
                kind=command.kind,
                observed_at=utc_now(),
            )
        )
        if _HELP_STRENGTH[command.kind] > _HELP_STRENGTH[attempt.strongest_help]:
            attempt.strongest_help = command.kind
        await db.flush()
        return _attempt_result(attempt)
    if not isinstance(command, TargetComplete):
        raise conflict()
    actual_count = await db.scalar(
        select(func.count())
        .select_from(ReadingReviewTargetHelp)
        .where(
            ReadingReviewTargetHelp.attempt_id == attempt.id,
            ReadingReviewTargetHelp.user_id == user_id,
        )
    )
    if (
        command.evidence_count != attempt.evidence_count
        or actual_count != attempt.evidence_count
    ):
        raise conflict()
    accepted = await accept_rating_on_locked_schedule(
        db=db,
        schedule=schedule,
        rating=rating_for_help(attempt.strongest_help),
        rating_mapper_version=attempt.rating_mapper_version,
        answered_at=utc_now(),
    )
    result = TargetCompletionResult(
        attempt_id=attempt.id,
        target_id=target.id,
        rating=accepted.transition.rating,
        transition_id=accepted.transition.id,
        next_due_at=accepted.schedule.due_at,
        answered_at=accepted.transition.answered_at,
    ).model_dump(mode="json")
    attempt.status = "completed"
    attempt.completed_at = accepted.transition.answered_at
    attempt.transition_id = accepted.transition.id
    attempt.completed_response = result
    await db.flush()
    return result


async def reactivate_existing_lexical_target(
    *,
    db: AsyncSession,
    user_id: str,
    identity: LexicalItemIdentity,
    selection: ReadingMasteryTarget,
) -> None:
    """Restore an existing exact occurrence without creating lookup or rating history."""
    try:
        source = await _source(db, user_id, selection.source_id)
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        return
    if (
        source["revision"] != selection.content_revision
        or selection.sentence_index >= source["progress_total"]
    ):
        return
    await lock_target_account(db, user_id)
    target = await db.scalar(
        with_for_update_if_supported(
            select(ReadingReviewTarget).where(
                ReadingReviewTarget.user_id == user_id,
                ReadingReviewTarget.learning_language == identity.learning_language,
                ReadingReviewTarget.source_id == selection.source_id,
                ReadingReviewTarget.source_type == source["source_type"],
                ReadingReviewTarget.sentence_index == selection.sentence_index,
                ReadingReviewTarget.sentence_text == selection.sentence_text,
                ReadingReviewTarget.material_status == "canonical",
                ReadingReviewTarget.kind == identity.item_type,
                ReadingReviewTarget.lexical_key == identity.canonical_text,
            ),
            db,
        ).execution_options(populate_existing=True)
    )
    if target is not None:
        schedule = await lock_schedule(db, target.schedule_id)
        if schedule.status == "paused":
            reactivate_schedule(schedule, observed_at=utc_now())


async def reconcile_target_mastery(
    *, db: AsyncSession, user_id: str, learning_language: str, kind: str, text: str
) -> None:
    """Pause canonical schedules, never rewrite unresolved history or attempts."""
    targets = list(
        (
            await db.scalars(
                with_for_update_if_supported(
                    select(ReadingReviewTarget)
                    .where(
                        ReadingReviewTarget.user_id == user_id,
                        ReadingReviewTarget.material_status == "canonical",
                        ReadingReviewTarget.learning_language == learning_language,
                        ReadingReviewTarget.kind == kind,
                        ReadingReviewTarget.lexical_key == text,
                    )
                    .order_by(ReadingReviewTarget.id),
                    db,
                )
            )
        ).all()
    )
    for target in targets:
        schedule = await lock_schedule(db, target.schedule_id)
        if schedule.status == "active":
            pause_schedule(schedule)
    await db.flush()
