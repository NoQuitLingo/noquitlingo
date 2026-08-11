"""Cut Reading Review over to mode-owned context and shared FSRS.

Revision ID: e4b8c2d7f1a9
Revises: d2f7a9c4e1b6
Create Date: 2026-08-10 12:00:00.000000
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
import json
import logging
import random
import re
from typing import Any, Mapping, Sequence, Union
import unicodedata

from alembic import op
from fsrs import Card, Rating, Scheduler, State
import sqlalchemy as sa


revision: str = "e4b8c2d7f1a9"
down_revision: Union[str, Sequence[str], None] = "d2f7a9c4e1b6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

logger = logging.getLogger("alembic.runtime.migration")

_MIGRATION_FUZZ_SEED = 20260810
_SCHEDULER = Scheduler(
    desired_retention=0.90,
    learning_steps=(),
    relearning_steps=(),
    enable_fuzzing=True,
)
_FSRS_RATINGS = {
    "Again": Rating.Again,
    "Hard": Rating.Hard,
    "Good": Rating.Good,
}
_UNICODE_WHITESPACE = re.compile(r"\s+", flags=re.UNICODE)
_QUOTE_TRANSLATION = str.maketrans({"\u2018": "'", "\u2019": "'"})


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None or value.utcoffset() is None:
        raise RuntimeError("Reading Review migration requires aware UTC instants")
    return value.astimezone(UTC)


def _normalize_query(value: Any) -> str:
    normalized = unicodedata.normalize("NFKC", str(value or ""))
    normalized = normalized.translate(_QUOTE_TRANSLATION)
    normalized = _UNICODE_WHITESPACE.sub(" ", normalized).strip()
    return normalized.casefold()


def _query_type(query: str) -> str:
    return "phrase" if " " in query else "word"


def _evidence_key(
    *,
    unit_source_id: str,
    sentence_index: int,
    query: str,
    query_type: str,
) -> str:
    payload = json.dumps(
        [unit_source_id.strip(), max(0, sentence_index), query_type, query],
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return f"reading-evidence-v1:{payload}"


def _rating(signal_count: int) -> str:
    if signal_count <= 0:
        return "Good"
    if signal_count <= 2:
        return "Hard"
    return "Again"


def _initial_card(enrolled_at: datetime) -> Card:
    return Card(
        state=State.Learning,
        step=0,
        stability=None,
        difficulty=None,
        due=_as_utc(enrolled_at) + timedelta(hours=24),
        last_review=None,
    )


def _review_card(
    card: Card,
    *,
    rating: str,
    answered_at: datetime,
    seed: int,
) -> Card:
    previous_random_state = random.getstate()
    random.seed(seed)
    try:
        reviewed, _log = _SCHEDULER.review_card(
            card,
            _FSRS_RATINGS[rating],
            review_datetime=_as_utc(answered_at),
        )
        return reviewed
    finally:
        random.setstate(previous_random_state)


def _schedule_values(card: Card) -> dict[str, object]:
    if card.due is None:
        raise RuntimeError("FSRS returned a Reading Review card without due_at")
    return {
        "due_at": _as_utc(card.due),
        "last_review_at": (
            _as_utc(card.last_review) if card.last_review is not None else None
        ),
        "fsrs_state": card.state.name.lower(),
        "fsrs_step": card.step,
        "fsrs_stability": card.stability,
        "fsrs_difficulty": card.difficulty,
    }


def _json_value(value: Any) -> dict[str, Any]:
    if isinstance(value, Mapping):
        return dict(value)
    if isinstance(value, str):
        parsed = json.loads(value)
        return dict(parsed) if isinstance(parsed, Mapping) else {}
    return {}


def _create_tables() -> None:
    op.create_table(
        "reading_review_items",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("schedule_id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("source_type", sa.Text(), nullable=False),
        sa.Column("unit_source_id", sa.Text(), nullable=False),
        sa.Column("title", sa.Text(), nullable=False),
        sa.Column("subtitle", sa.Text(), nullable=True),
        sa.Column("enrolled_at", sa.TIMESTAMP(timezone=True), nullable=False),
        sa.Column("metadata", sa.JSON(), nullable=False),
        sa.ForeignKeyConstraint(
            ["schedule_id"], ["review_schedules.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("schedule_id", name="uq_reading_review_schedule"),
        sa.UniqueConstraint(
            "user_id", "unit_source_id", name="uq_reading_review_user_unit"
        ),
    )
    op.create_index(
        "ix_reading_review_items_user_id",
        "reading_review_items",
        ["user_id"],
    )
    op.create_index(
        "idx_reading_review_user_enrolled",
        "reading_review_items",
        ["user_id", "enrolled_at"],
    )

    op.create_table(
        "reading_review_evidence",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("review_item_id", sa.Integer(), nullable=False),
        sa.Column("evidence_key", sa.Text(), nullable=False),
        sa.Column("query_type", sa.Text(), nullable=False),
        sa.Column("normalized_query", sa.Text(), nullable=False),
        sa.Column("sentence_index", sa.Integer(), nullable=False),
        sa.Column("sentence_text", sa.Text(), nullable=False),
        sa.Column("occurrence_count", sa.Integer(), server_default="1", nullable=False),
        sa.Column("first_observed_at", sa.TIMESTAMP(timezone=True), nullable=False),
        sa.Column("last_observed_at", sa.TIMESTAMP(timezone=True), nullable=False),
        sa.Column("metadata", sa.JSON(), nullable=False),
        sa.CheckConstraint(
            "query_type IN ('word', 'phrase')",
            name="ck_reading_review_evidence_query_type",
        ),
        sa.ForeignKeyConstraint(
            ["review_item_id"], ["reading_review_items.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "review_item_id",
            "evidence_key",
            name="uq_reading_review_evidence_item_key",
        ),
    )
    op.create_index(
        "idx_reading_review_evidence_query",
        "reading_review_evidence",
        ["query_type", "normalized_query"],
    )

    op.create_table(
        "reading_review_sessions",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("review_item_id", sa.Integer(), nullable=False),
        sa.Column(
            "status",
            sa.Text(),
            server_default=sa.text("'unfinished'"),
            nullable=False,
        ),
        sa.Column("started_at", sa.TIMESTAMP(timezone=True), nullable=False),
        sa.Column("completed_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.Column("progress_state", sa.JSON(), nullable=True),
        sa.Column("progress_updated_at", sa.TIMESTAMP(timezone=True), nullable=True),
        sa.Column("transition_id", sa.Integer(), nullable=True),
        sa.Column("signal_count", sa.Integer(), nullable=True),
        sa.Column("rating", sa.Text(), nullable=True),
        sa.Column("rating_mapper_version", sa.Text(), nullable=True),
        sa.Column("completed_response", sa.JSON(), nullable=True),
        sa.CheckConstraint(
            "status IN ('unfinished', 'completed')",
            name="ck_reading_review_sessions_status",
        ),
        sa.ForeignKeyConstraint(
            ["review_item_id"], ["reading_review_items.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["transition_id"], ["review_transitions.id"], ondelete="SET NULL"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("transition_id"),
    )
    op.create_index(
        "idx_reading_review_sessions_item_started",
        "reading_review_sessions",
        ["review_item_id", "started_at"],
    )
    op.create_index(
        "uq_reading_review_unfinished_session",
        "reading_review_sessions",
        ["review_item_id"],
        unique=True,
        postgresql_where=sa.text("status = 'unfinished'"),
        sqlite_where=sa.text("status = 'unfinished'"),
    )

    op.create_table(
        "reading_review_session_signals",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("session_id", sa.Integer(), nullable=False),
        sa.Column("evidence_id", sa.Integer(), nullable=False),
        sa.Column("signal_key", sa.Text(), nullable=False),
        sa.Column("query_type", sa.Text(), nullable=False),
        sa.Column("normalized_query", sa.Text(), nullable=False),
        sa.Column("sentence_index", sa.Integer(), nullable=False),
        sa.Column("sentence_text", sa.Text(), nullable=False),
        sa.Column("observed_at", sa.TIMESTAMP(timezone=True), nullable=False),
        sa.Column("metadata", sa.JSON(), nullable=False),
        sa.CheckConstraint(
            "query_type IN ('word', 'phrase')",
            name="ck_reading_review_session_signals_query_type",
        ),
        sa.ForeignKeyConstraint(
            ["evidence_id"], ["reading_review_evidence.id"], ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["session_id"], ["reading_review_sessions.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "session_id",
            "signal_key",
            name="uq_reading_review_session_signal_key",
        ),
    )
    op.create_index(
        "idx_reading_review_session_signals_session",
        "reading_review_session_signals",
        ["session_id"],
    )


def _migrate_rows(connection: sa.Connection) -> None:
    items = list(
        connection.execute(
            sa.text(
                """
                SELECT id, user_id, source_type, content_scope_id, title,
                       subtitle, status, created_at, metadata
                FROM content_review_items
                WHERE review_type = 'reading_chapter'
                ORDER BY id
                """
            )
        ).mappings()
    )
    item_ids = [int(row["id"]) for row in items]
    if not item_ids:
        logger.info("Reading Review migration: no legacy Reading rows found")
        return

    active_duplicates = list(
        connection.execute(
            sa.text(
                """
                SELECT review_item_id, count(*) AS session_count
                FROM content_review_sessions
                WHERE review_type = 'reading_chapter' AND status = 'active'
                GROUP BY review_item_id
                HAVING count(*) > 1
                """
            )
        ).mappings()
    )
    if active_duplicates:
        raise RuntimeError(
            "Reading Review migration found multiple active sessions: "
            f"{[dict(row) for row in active_duplicates]}"
        )

    mastered = {
        (str(row["user_id"]), str(row["item_type"]), str(row["canonical_text"]))
        for row in connection.execute(
            sa.text(
                """
                SELECT user_id, item_type, canonical_text
                FROM user_mastered_lexical_items
                """
            )
        ).mappings()
    }
    sessions_by_item: dict[int, list[sa.RowMapping]] = {}
    for row in connection.execute(
        sa.text(
            """
            SELECT id, review_item_id, status, started_at, ended_at,
                   signal_count, progress_state, progress_updated_at,
                   result_summary
            FROM content_review_sessions
            WHERE review_type = 'reading_chapter'
            ORDER BY review_item_id, started_at, id
            """
        )
    ).mappings():
        sessions_by_item.setdefault(int(row["review_item_id"]), []).append(row)
    signals_by_item: dict[int, list[sa.RowMapping]] = {}
    for row in connection.execute(
        sa.text(
            """
            SELECT id, review_item_id, signal_key, sentence_index,
                   sentence_text, signal_text, mark_count, last_marked_at,
                   metadata
            FROM content_review_signals
            WHERE review_item_id IN (
                SELECT id FROM content_review_items
                WHERE review_type = 'reading_chapter'
            )
            ORDER BY review_item_id, id
            """
        )
    ).mappings():
        signals_by_item.setdefault(int(row["review_item_id"]), []).append(row)

    totals = {
        "schedules": 0,
        "evidence": 0,
        "unfinished_sessions": 0,
        "completed_sessions": 0,
        "skipped_sessions": 0,
        "transitions": 0,
        "paused": 0,
    }
    for item in items:
        item_id = int(item["id"])
        enrolled_at = _as_utc(item["created_at"])
        card = _initial_card(enrolled_at)
        initial_values = _schedule_values(card)
        schedule_id = int(
            connection.execute(
                sa.text(
                    """
                    INSERT INTO review_schedules (
                        status, due_at, last_review_at, fsrs_state, fsrs_step,
                        fsrs_stability, fsrs_difficulty, created_at, updated_at
                    ) VALUES (
                        'active', :due_at, :last_review_at, :fsrs_state,
                        :fsrs_step, :fsrs_stability, :fsrs_difficulty,
                        :created_at, :updated_at
                    ) RETURNING id
                    """
                ),
                {
                    **initial_values,
                    "created_at": enrolled_at,
                    "updated_at": enrolled_at,
                },
            ).scalar_one()
        )
        totals["schedules"] += 1
        metadata = _json_value(item["metadata"])
        connection.execute(
            sa.text(
                """
                INSERT INTO reading_review_items (
                    id, schedule_id, user_id, source_type, unit_source_id,
                    title, subtitle, enrolled_at, metadata
                ) VALUES (
                    :id, :schedule_id, :user_id, :source_type, :unit_source_id,
                    :title, :subtitle, :enrolled_at, CAST(:metadata AS json)
                )
                """
            ),
            {
                "id": item_id,
                "schedule_id": schedule_id,
                "user_id": str(item["user_id"]),
                "source_type": str(item["source_type"]),
                "unit_source_id": str(item["content_scope_id"]),
                "title": str(item["title"]),
                "subtitle": item["subtitle"],
                "enrolled_at": enrolled_at,
                "metadata": json.dumps(metadata, ensure_ascii=False),
            },
        )

        evidence_identities: set[tuple[str, str]] = set()
        evidence_keys: set[str] = set()
        for signal in signals_by_item.get(item_id, []):
            normalized_query = _normalize_query(signal["signal_text"])
            if not normalized_query:
                logger.warning(
                    "Reading Review migration skipped empty legacy signal id=%s",
                    signal["id"],
                )
                continue
            query_type = _query_type(normalized_query)
            evidence_identities.add((query_type, normalized_query))
            observed_at = _as_utc(signal["last_marked_at"] or enrolled_at)
            evidence_key = _evidence_key(
                unit_source_id=str(item["content_scope_id"]),
                sentence_index=int(signal["sentence_index"] or 0),
                query=normalized_query,
                query_type=query_type,
            )
            evidence_keys.add(evidence_key)
            connection.execute(
                sa.text(
                    """
                    INSERT INTO reading_review_evidence (
                        review_item_id, evidence_key, query_type,
                        normalized_query, sentence_index, sentence_text,
                        occurrence_count, first_observed_at, last_observed_at,
                        metadata
                    ) VALUES (
                        :review_item_id, :evidence_key, :query_type,
                        :normalized_query, :sentence_index, :sentence_text,
                        :occurrence_count, :first_observed_at,
                        :last_observed_at, CAST(:metadata AS json)
                    )
                    ON CONFLICT (review_item_id, evidence_key) DO UPDATE SET
                        occurrence_count = reading_review_evidence.occurrence_count
                            + EXCLUDED.occurrence_count,
                        first_observed_at = LEAST(
                            reading_review_evidence.first_observed_at,
                            EXCLUDED.first_observed_at
                        ),
                        last_observed_at = GREATEST(
                            reading_review_evidence.last_observed_at,
                            EXCLUDED.last_observed_at
                        )
                    """
                ),
                {
                    "review_item_id": item_id,
                    "evidence_key": evidence_key,
                    "query_type": query_type,
                    "normalized_query": normalized_query,
                    "sentence_index": int(signal["sentence_index"] or 0),
                    "sentence_text": str(signal["sentence_text"] or normalized_query),
                    "occurrence_count": max(1, int(signal["mark_count"] or 1)),
                    "first_observed_at": observed_at,
                    "last_observed_at": observed_at,
                    "metadata": json.dumps(
                        _json_value(signal["metadata"]), ensure_ascii=False
                    ),
                },
            )
        totals["evidence"] += len(evidence_keys)

        legacy_sessions = sessions_by_item.get(item_id, [])
        active_session_ids = [
            int(session["id"])
            for session in legacy_sessions
            if str(session["status"]) == "active"
        ]
        latest_session = legacy_sessions[-1] if legacy_sessions else None
        recoverable_session_id = active_session_ids[0] if active_session_ids else None
        if (
            recoverable_session_id is None
            and latest_session is not None
            and str(latest_session["status"]) in {"interrupted", "abandoned"}
        ):
            recoverable_session_id = int(latest_session["id"])
        completed_ordinal = 0
        for session in legacy_sessions:
            legacy_status = str(session["status"])
            if int(session["id"]) == recoverable_session_id:
                connection.execute(
                    sa.text(
                        """
                        INSERT INTO reading_review_sessions (
                            id, review_item_id, status, started_at,
                            progress_state, progress_updated_at
                        ) VALUES (
                            :id, :review_item_id, 'unfinished', :started_at,
                            CAST(:progress_state AS json), :progress_updated_at
                        )
                        """
                    ),
                    {
                        "id": int(session["id"]),
                        "review_item_id": item_id,
                        "started_at": _as_utc(session["started_at"]),
                        "progress_state": (
                            json.dumps(_json_value(session["progress_state"]))
                            if session["progress_state"] is not None
                            else None
                        ),
                        "progress_updated_at": (
                            _as_utc(session["progress_updated_at"])
                            if session["progress_updated_at"] is not None
                            else None
                        ),
                    },
                )
                totals["unfinished_sessions"] += 1
                continue
            if legacy_status != "completed" or session["ended_at"] is None:
                totals["skipped_sessions"] += 1
                logger.warning(
                    "Reading Review migration omitted superseded non-rating session "
                    "id=%s status=%s",
                    session["id"],
                    legacy_status,
                )
                continue

            completed_ordinal += 1
            signal_count = max(0, int(session["signal_count"] or 0))
            rating = _rating(signal_count)
            answered_at = _as_utc(session["ended_at"])
            card = _review_card(
                card,
                rating=rating,
                answered_at=answered_at,
                seed=(_MIGRATION_FUZZ_SEED + schedule_id * 100_000 + completed_ordinal),
            )
            transition_id = int(
                connection.execute(
                    sa.text(
                        """
                        INSERT INTO review_transitions (
                            schedule_id, rating, answered_at,
                            rating_mapper_version, scheduler_version,
                            corrected_at
                        ) VALUES (
                            :schedule_id, :rating, :answered_at,
                            'reading-legacy-signal-count-v1', 'fsrs-v1', NULL
                        ) RETURNING id
                        """
                    ),
                    {
                        "schedule_id": schedule_id,
                        "rating": rating,
                        "answered_at": answered_at,
                    },
                ).scalar_one()
            )
            values = _schedule_values(card)
            completed_response = {
                "item_id": item_id,
                "session_id": int(session["id"]),
                "transition_id": transition_id,
                "signal_count": signal_count,
                "rating": rating,
                "answered_at": answered_at.isoformat(),
                "next_due_at": values["due_at"].isoformat(),
            }
            connection.execute(
                sa.text(
                    """
                    INSERT INTO reading_review_sessions (
                        id, review_item_id, status, started_at, completed_at,
                        progress_state, progress_updated_at, transition_id,
                        signal_count, rating, rating_mapper_version,
                        completed_response
                    ) VALUES (
                        :id, :review_item_id, 'completed', :started_at,
                        :completed_at, CAST(:progress_state AS json),
                        :progress_updated_at, :transition_id, :signal_count,
                        :rating, 'reading-legacy-signal-count-v1',
                        CAST(:completed_response AS json)
                    )
                    """
                ),
                {
                    "id": int(session["id"]),
                    "review_item_id": item_id,
                    "started_at": _as_utc(session["started_at"]),
                    "completed_at": answered_at,
                    "progress_state": (
                        json.dumps(_json_value(session["progress_state"]))
                        if session["progress_state"] is not None
                        else None
                    ),
                    "progress_updated_at": (
                        _as_utc(session["progress_updated_at"])
                        if session["progress_updated_at"] is not None
                        else None
                    ),
                    "transition_id": transition_id,
                    "signal_count": signal_count,
                    "rating": rating,
                    "completed_response": json.dumps(completed_response),
                },
            )
            totals["completed_sessions"] += 1
            totals["transitions"] += 1

        final_values = _schedule_values(card)
        all_evidence_mastered = bool(evidence_identities) and all(
            (str(item["user_id"]), query_type, query) in mastered
            for query_type, query in evidence_identities
        )
        schedule_status = (
            "paused"
            if str(item["status"]) != "active" or all_evidence_mastered
            else "active"
        )
        if schedule_status == "paused":
            totals["paused"] += 1
        connection.execute(
            sa.text(
                """
                UPDATE review_schedules
                SET status = :status,
                    due_at = :due_at,
                    last_review_at = :last_review_at,
                    fsrs_state = :fsrs_state,
                    fsrs_step = :fsrs_step,
                    fsrs_stability = :fsrs_stability,
                    fsrs_difficulty = :fsrs_difficulty,
                    updated_at = :updated_at
                WHERE id = :schedule_id
                """
            ),
            {
                **final_values,
                "status": schedule_status,
                "updated_at": final_values["last_review_at"] or enrolled_at,
                "schedule_id": schedule_id,
            },
        )

    connection.execute(
        sa.text(
            """
            DELETE FROM content_review_signals
            WHERE review_item_id IN (
                SELECT id FROM content_review_items
                WHERE review_type = 'reading_chapter'
            )
            """
        )
    )
    connection.execute(
        sa.text(
            "DELETE FROM content_review_sessions WHERE review_type = 'reading_chapter'"
        )
    )
    connection.execute(
        sa.text(
            "DELETE FROM content_review_items WHERE review_type = 'reading_chapter'"
        )
    )
    connection.execute(
        sa.text(
            """
            SELECT setval(
                pg_get_serial_sequence('reading_review_items', 'id'),
                COALESCE((SELECT max(id) FROM reading_review_items), 1),
                EXISTS(SELECT 1 FROM reading_review_items)
            )
            """
        )
    )
    connection.execute(
        sa.text(
            """
            SELECT setval(
                pg_get_serial_sequence('reading_review_sessions', 'id'),
                COALESCE((SELECT max(id) FROM reading_review_sessions), 1),
                EXISTS(SELECT 1 FROM reading_review_sessions)
            )
            """
        )
    )
    logger.info(
        "Reading Review migration: items=%d schedules=%d evidence=%d "
        "unfinished_sessions=%d completed_sessions=%d skipped_sessions=%d "
        "transitions=%d paused=%d seed=%d scheduler=fsrs-v1",
        len(items),
        totals["schedules"],
        totals["evidence"],
        totals["unfinished_sessions"],
        totals["completed_sessions"],
        totals["skipped_sessions"],
        totals["transitions"],
        totals["paused"],
        _MIGRATION_FUZZ_SEED,
    )


def upgrade() -> None:
    _create_tables()
    _migrate_rows(op.get_bind())


def _legacy_next_stage(current_stage: int, signal_count: int) -> int:
    stage = max(0, min(current_stage, 4))
    if signal_count <= 0:
        return min(stage + 1, 4)
    if signal_count <= 2:
        return stage
    return max(stage - 1, 0)


def _collision_safe_id_map(
    connection: sa.Connection,
    *,
    table_name: str,
    source_ids: Sequence[int],
) -> dict[int, int]:
    if table_name not in {"content_review_items", "content_review_sessions"}:
        raise RuntimeError(f"Unsupported downgrade ID target: {table_name}")
    occupied = {
        int(value)
        for value in connection.scalars(
            sa.text(f"SELECT id FROM {table_name} ORDER BY id")
        )
    }
    next_id = max([*occupied, *source_ids], default=0) + 1
    mapped: dict[int, int] = {}
    for source_id in source_ids:
        if source_id not in occupied:
            target_id = source_id
        else:
            while next_id in occupied:
                next_id += 1
            target_id = next_id
            next_id += 1
        occupied.add(target_id)
        mapped[source_id] = target_id
    return mapped


def _json_instant(value: Any) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return _as_utc(value)
    raw = str(value).strip()
    if not raw:
        return None
    if raw.endswith("Z"):
        raw = f"{raw[:-1]}+00:00"
    return _as_utc(datetime.fromisoformat(raw))


def downgrade() -> None:
    connection = op.get_bind()
    schedule_ids = [
        int(value)
        for value in connection.scalars(
            sa.text("SELECT schedule_id FROM reading_review_items ORDER BY id")
        )
    ]
    items = list(
        connection.execute(
            sa.text(
                """
                SELECT rri.*, rs.status AS schedule_status, rs.due_at,
                       rs.last_review_at
                FROM reading_review_items rri
                JOIN review_schedules rs ON rs.id = rri.schedule_id
                ORDER BY rri.id
                """
            )
        ).mappings()
    )
    sessions_by_item: dict[int, list[sa.RowMapping]] = {}
    sessions = list(
        connection.execute(
            sa.text(
                """
                SELECT rrs.*,
                       (
                           SELECT count(*)
                           FROM reading_review_session_signals rrss
                           WHERE rrss.session_id = rrs.id
                       ) AS persisted_signal_count
                FROM reading_review_sessions rrs
                ORDER BY review_item_id, started_at, id
                """
            )
        ).mappings()
    )
    for row in sessions:
        sessions_by_item.setdefault(int(row["review_item_id"]), []).append(row)
    evidence = list(
        connection.execute(
            sa.text(
                """
                SELECT * FROM reading_review_evidence
                ORDER BY review_item_id, id
                """
            )
        ).mappings()
    )
    item_id_map = _collision_safe_id_map(
        connection,
        table_name="content_review_items",
        source_ids=[int(item["id"]) for item in items],
    )
    session_id_map = _collision_safe_id_map(
        connection,
        table_name="content_review_sessions",
        source_ids=[int(session["id"]) for session in sessions],
    )

    for item in items:
        item_id = int(item["id"])
        legacy_item_id = item_id_map[item_id]
        stage = 0
        session_result_stages: dict[int, int] = {}
        for session in sessions_by_item.get(item_id, []):
            if str(session["status"]) == "completed":
                stage = _legacy_next_stage(stage, int(session["signal_count"] or 0))
                session_result_stages[int(session["id"])] = stage
        connection.execute(
            sa.text(
                """
                INSERT INTO content_review_items (
                    id, user_id, review_type, source_type, content_scope_id,
                    title, subtitle, status, current_stage, next_due_at,
                    last_reviewed_at, created_at, updated_at, metadata
                ) VALUES (
                    :id, :user_id, 'reading_chapter', :source_type,
                    :content_scope_id, :title, :subtitle, :status,
                    :current_stage, :next_due_at, :last_reviewed_at,
                    :created_at, :updated_at, CAST(:metadata AS json)
                )
                """
            ),
            {
                "id": legacy_item_id,
                "user_id": str(item["user_id"]),
                "source_type": str(item["source_type"]),
                "content_scope_id": str(item["unit_source_id"]),
                "title": str(item["title"]),
                "subtitle": item["subtitle"],
                "status": (
                    "active" if str(item["schedule_status"]) == "active" else "archived"
                ),
                "current_stage": stage,
                "next_due_at": item["due_at"],
                "last_reviewed_at": item["last_review_at"],
                "created_at": item["enrolled_at"],
                "updated_at": item["last_review_at"] or item["enrolled_at"],
                "metadata": json.dumps(
                    _json_value(item["metadata"]), ensure_ascii=False
                ),
            },
        )
        for session in sessions_by_item.get(item_id, []):
            session_id = int(session["id"])
            status = "active" if str(session["status"]) == "unfinished" else "completed"
            response = _json_value(session["completed_response"])
            connection.execute(
                sa.text(
                    """
                    INSERT INTO content_review_sessions (
                        id, review_item_id, user_id, review_type, status,
                        started_at, ended_at, signal_count, result_stage,
                        result_next_due_at, progress_state,
                        progress_updated_at, result_summary
                    ) VALUES (
                        :id, :review_item_id, :user_id, 'reading_chapter',
                        :status, :started_at, :ended_at, :signal_count,
                        :result_stage, :result_next_due_at,
                        CAST(:progress_state AS json), :progress_updated_at,
                        CAST(:result_summary AS json)
                    )
                    """
                ),
                {
                    "id": session_id_map[session_id],
                    "review_item_id": legacy_item_id,
                    "user_id": str(item["user_id"]),
                    "status": status,
                    "started_at": session["started_at"],
                    "ended_at": session["completed_at"],
                    "signal_count": (
                        session["signal_count"]
                        if status == "completed"
                        else int(session["persisted_signal_count"] or 0)
                    ),
                    "result_stage": session_result_stages.get(session_id),
                    "result_next_due_at": _json_instant(response.get("next_due_at")),
                    "progress_state": (
                        json.dumps(_json_value(session["progress_state"]))
                        if session["progress_state"] is not None
                        else None
                    ),
                    "progress_updated_at": session["progress_updated_at"],
                    "result_summary": json.dumps(
                        {
                            "rating": session["rating"],
                            "rating_mapper_version": session["rating_mapper_version"],
                        }
                    ),
                },
            )

    for row in evidence:
        connection.execute(
            sa.text(
                """
            INSERT INTO content_review_signals (
                review_item_id, user_id, signal_type, signal_key,
                sentence_index, sentence_text, signal_text, mark_count,
                review_fail_count, last_marked_at, metadata
            )
            VALUES (
                :review_item_id, :user_id, 'reading_review_token',
                :signal_key, :sentence_index, :sentence_text, :signal_text,
                :mark_count, 0, :last_marked_at, CAST(:metadata AS json)
            )
                """
            ),
            {
                "review_item_id": item_id_map[int(row["review_item_id"])],
                "user_id": next(
                    str(item["user_id"])
                    for item in items
                    if int(item["id"]) == int(row["review_item_id"])
                ),
                "signal_key": str(row["evidence_key"]),
                "sentence_index": int(row["sentence_index"]),
                "sentence_text": str(row["sentence_text"]),
                "signal_text": str(row["normalized_query"]),
                "mark_count": int(row["occurrence_count"]),
                "last_marked_at": row["last_observed_at"],
                "metadata": json.dumps(
                    _json_value(row["metadata"]), ensure_ascii=False
                ),
            },
        )

    op.drop_index(
        "idx_reading_review_session_signals_session",
        table_name="reading_review_session_signals",
    )
    op.drop_table("reading_review_session_signals")
    op.drop_index(
        "uq_reading_review_unfinished_session",
        table_name="reading_review_sessions",
    )
    op.drop_index(
        "idx_reading_review_sessions_item_started",
        table_name="reading_review_sessions",
    )
    op.drop_table("reading_review_sessions")
    op.drop_index(
        "idx_reading_review_evidence_query",
        table_name="reading_review_evidence",
    )
    op.drop_table("reading_review_evidence")
    op.drop_index(
        "idx_reading_review_user_enrolled",
        table_name="reading_review_items",
    )
    op.drop_index(
        "ix_reading_review_items_user_id",
        table_name="reading_review_items",
    )
    op.drop_table("reading_review_items")

    if schedule_ids:
        ids_parameter = sa.bindparam("ids", expanding=True)
        connection.execute(
            sa.text(
                "DELETE FROM review_transitions WHERE schedule_id IN :ids"
            ).bindparams(ids_parameter),
            {"ids": tuple(schedule_ids)},
        )
        connection.execute(
            sa.text("DELETE FROM review_schedules WHERE id IN :ids").bindparams(
                ids_parameter
            ),
            {"ids": tuple(schedule_ids)},
        )
    connection.execute(
        sa.text(
            """
            SELECT setval(
                pg_get_serial_sequence('content_review_items', 'id'),
                COALESCE((SELECT max(id) FROM content_review_items), 1),
                EXISTS(SELECT 1 FROM content_review_items)
            )
            """
        )
    )
    connection.execute(
        sa.text(
            """
            SELECT setval(
                pg_get_serial_sequence('content_review_sessions', 'id'),
                COALESCE((SELECT max(id) FROM content_review_sessions), 1),
                EXISTS(SELECT 1 FROM content_review_sessions)
            )
            """
        )
    )
    logger.info(
        "Reading Review downgrade: restored_items=%d restored_sessions=%d "
        "restored_evidence=%d remapped_item_ids=%d remapped_session_ids=%d "
        "schedules_removed=%d",
        len(items),
        len(sessions),
        len(evidence),
        sum(source != target for source, target in item_id_map.items()),
        sum(source != target for source, target in session_id_map.items()),
        len(schedule_ids),
    )
