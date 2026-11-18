"""Preflight live Reading Review coordinates under the book publication fence.

Completed sessions/signals and all schedules, observations and receipts remain
historical authority. Never merge evidence, invent enrollments or replay events.
"""

from collections.abc import Callable
from dataclasses import dataclass
import json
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
from app.services.core.source_id import parse_strict_source_id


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
    current_source = parse_strict_source_id(old_source_id)
    historical_sources: set[str] = set()

    def position(index: int, *, source_id: str | None = None) -> int:
        if not isinstance(index, int) or isinstance(index, bool) or index < 0:
            raise ReadingReviewLocatorMigrationError("invalid_reading_locator")
        try:
            resolved = resolve_exact(
                old_source_id if source_id is None else source_id, index
            )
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

    def matches_source_key(stored_key: str, row) -> bool:
        if stored_key == key(old_source_id, row.sentence_index, row):
            return True
        # Earlier reindexing moved the Item without moving its dependent keys.
        # Canonical reconstruction checks every key component, not just its source.
        try:
            payload = json.loads(stored_key.partition(":")[2])
        except (TypeError, ValueError):
            return False
        if not isinstance(payload, list) or len(payload) != 4:
            return False
        historical_source_id = payload[0]
        if not isinstance(historical_source_id, str):
            return False
        historical_source = parse_strict_source_id(historical_source_id)
        if (
            current_source is None
            or historical_source is None
            or current_source.source_type != "epub"
            or historical_source.source_type != "epub"
            or current_source.item_id != historical_source.item_id
            or (historical_source.unit_model_version or 1)
            >= (current_source.unit_model_version or 1)
            or stored_key != key(historical_source_id, row.sentence_index, row)
        ):
            return False
        try:
            if position(row.sentence_index, source_id=historical_source_id) != position(
                row.sentence_index
            ):
                return False
        except ReadingReviewLocatorMigrationError:
            return False
        historical_sources.add(historical_source_id)
        return True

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
        if not matches_source_key(row.evidence_key, row):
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
            index = position(progress["sentence_index"])
            for historical_source_id in historical_sources:
                if (
                    position(progress["sentence_index"], source_id=historical_source_id)
                    != index
                ):
                    raise ReadingReviewLocatorMigrationError(
                        "reading_progress_source_mismatch"
                    )
            progress_updates.append((row, {**progress, "sentence_index": index}))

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
            or not matches_source_key(row.signal_key, row)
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
