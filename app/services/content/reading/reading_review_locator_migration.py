"""Preflight live Reading Review coordinates under the book publication fence.

Completed sessions/signals and all schedules, observations and receipts remain
historical authority. Never merge evidence, invent enrollments or replay events.
"""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Protocol

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import load_only

from app.models.learning.reading_review_schemas import (
    READING_REVIEW_PROGRESS_SOURCE_REQUIRED,
)
from app.models.orm import (
    ReadingReviewEvidence,
    ReadingReviewItem,
    ReadingReviewSession,
    ReadingReviewSessionSignal,
)


class ExactReadingAlias(Protocol):
    source_id: str
    anchor_index: int
    total: int


class ReadingReviewLocatorMigrationError(ValueError):
    """A live dependency cannot be moved without guessing or losing identity."""


@dataclass(frozen=True)
class ReadingReviewLocatorPlan:
    evidence: tuple[tuple[ReadingReviewEvidence, int, str], ...]
    progress: tuple[tuple[ReadingReviewSession, dict[str, Any]], ...]
    signals: tuple[tuple[ReadingReviewSessionSignal, int, str], ...]
    total: int

    def apply(self, item: ReadingReviewItem) -> None:
        for row, index, key in self.evidence:
            row.sentence_index = index
            row.evidence_key = key
        for row, progress in self.progress:
            row.progress_state = progress
        for row, index, key in self.signals:
            row.sentence_index = index
            row.signal_key = key
        item.metadata_json = {
            **dict(item.metadata_json or {}),
            "total_sentences": self.total,
            READING_REVIEW_PROGRESS_SOURCE_REQUIRED: True,
        }


async def plan_reading_review_locators(
    db: AsyncSession,
    *,
    item: ReadingReviewItem,
    target_source_id: str,
    target_total: int,
    resolve_exact: Callable[[str, int], ExactReadingAlias | None],
    build_key: Callable[..., str],
) -> ReadingReviewLocatorPlan:
    """Plan every dependent update before changing any row.

    Admission/activation owns the SourceItem publication lock. Select only live
    locator/key columns: do not decode historical completion responses, metadata
    payloads or stored sentence bodies merely to migrate their coordinates.
    """
    if target_total <= 0:
        raise ReadingReviewLocatorMigrationError("reading_target_has_no_sentences")
    old_source_id = item.unit_source_id

    def position(index: int) -> int:
        if not isinstance(index, int) or isinstance(index, bool) or index < 0:
            raise ReadingReviewLocatorMigrationError("invalid_reading_locator")
        try:
            resolved = resolve_exact(old_source_id, index)
        except (KeyError, TypeError, ValueError) as exc:
            raise ReadingReviewLocatorMigrationError(
                "invalid_reading_locator_alias"
            ) from exc
        if (
            resolved is None
            or resolved.source_id != target_source_id
            or resolved.total != target_total
            or not 0 <= resolved.anchor_index < target_total
        ):
            raise ReadingReviewLocatorMigrationError(
                "reading_locator_not_uniquely_exact_in_target"
            )
        return resolved.anchor_index

    def key(source_id: str, index: int, row) -> str:
        try:
            return build_key(
                unit_source_id=source_id,
                sentence_index=index,
                query=row.normalized_query,
                query_type=row.query_type,
            )
        except ValueError as exc:
            raise ReadingReviewLocatorMigrationError(
                "invalid_reading_evidence_identity"
            ) from exc

    evidence_rows = (
        await db.scalars(
            select(ReadingReviewEvidence)
            .options(
                load_only(
                    ReadingReviewEvidence.id,
                    ReadingReviewEvidence.review_item_id,
                    ReadingReviewEvidence.evidence_key,
                    ReadingReviewEvidence.query_type,
                    ReadingReviewEvidence.normalized_query,
                    ReadingReviewEvidence.sentence_index,
                )
            )
            .where(ReadingReviewEvidence.review_item_id == item.id)
            .order_by(ReadingReviewEvidence.id)
        )
    ).all()
    evidence_updates = []
    evidence_by_id = {}
    destination_keys = set()
    for row in evidence_rows:
        if row.evidence_key != key(old_source_id, row.sentence_index, row):
            raise ReadingReviewLocatorMigrationError("reading_evidence_source_mismatch")
        index = position(row.sentence_index)
        destination_key = key(target_source_id, index, row)
        if destination_key in destination_keys:
            raise ReadingReviewLocatorMigrationError("reading_evidence_key_collision")
        destination_keys.add(destination_key)
        evidence_updates.append((row, index, destination_key))
        evidence_by_id[row.id] = (row, index, destination_key)

    sessions = (
        await db.scalars(
            select(ReadingReviewSession)
            .options(
                load_only(
                    ReadingReviewSession.id,
                    ReadingReviewSession.review_item_id,
                    ReadingReviewSession.status,
                    ReadingReviewSession.progress_state,
                )
            )
            .where(
                ReadingReviewSession.review_item_id == item.id,
                ReadingReviewSession.status == "unfinished",
            )
            .order_by(ReadingReviewSession.id)
        )
    ).all()
    progress_updates = []
    for row in sessions:
        progress = row.progress_state
        if progress is None:
            continue
        if not isinstance(progress, dict):
            raise ReadingReviewLocatorMigrationError("invalid_reading_progress")
        if progress.get("sentence_index") is not None:
            progress_updates.append(
                (
                    row,
                    {
                        **progress,
                        "sentence_index": position(progress["sentence_index"]),
                    },
                )
            )

    signals = (
        (
            await db.scalars(
                select(ReadingReviewSessionSignal)
                .options(
                    load_only(
                        ReadingReviewSessionSignal.id,
                        ReadingReviewSessionSignal.session_id,
                        ReadingReviewSessionSignal.evidence_id,
                        ReadingReviewSessionSignal.signal_key,
                        ReadingReviewSessionSignal.query_type,
                        ReadingReviewSessionSignal.normalized_query,
                        ReadingReviewSessionSignal.sentence_index,
                    )
                )
                .where(
                    ReadingReviewSessionSignal.session_id.in_(
                        row.id for row in sessions
                    )
                )
                .order_by(ReadingReviewSessionSignal.id)
            )
        ).all()
        if sessions
        else []
    )
    signal_updates = []
    session_keys = set()
    for row in signals:
        owner = evidence_by_id.get(row.evidence_id)
        if (
            owner is None
            or row.signal_key != key(old_source_id, row.sentence_index, row)
            or row.signal_key != owner[0].evidence_key
        ):
            raise ReadingReviewLocatorMigrationError("reading_signal_owner_mismatch")
        index = position(row.sentence_index)
        destination_key = key(target_source_id, index, row)
        if (index, destination_key) != owner[1:]:
            raise ReadingReviewLocatorMigrationError("reading_signal_target_mismatch")
        session_key = (row.session_id, destination_key)
        if session_key in session_keys:
            raise ReadingReviewLocatorMigrationError("reading_signal_key_collision")
        session_keys.add(session_key)
        signal_updates.append((row, index, destination_key))

    return ReadingReviewLocatorPlan(
        tuple(evidence_updates),
        tuple(progress_updates),
        tuple(signal_updates),
        target_total,
    )
