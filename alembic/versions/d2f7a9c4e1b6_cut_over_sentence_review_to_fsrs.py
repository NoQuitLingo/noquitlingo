"""Cut Sentence Review over to shared FSRS scheduling.

Revision ID: d2f7a9c4e1b6
Revises: c8d4f2a1e6b9
Create Date: 2026-08-10 00:00:00.000000
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
import logging
import random
from typing import Sequence, Union

from alembic import op
from fsrs import Card, Rating, Scheduler, State
import sqlalchemy as sa


revision: str = "d2f7a9c4e1b6"
down_revision: Union[str, Sequence[str], None] = "c8d4f2a1e6b9"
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
_LEGACY_RATINGS = {
    1: ("Again", Rating.Again),
    2: ("Again", Rating.Again),
    3: ("Good", Rating.Good),
    5: ("Easy", Rating.Easy),
}


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None or value.utcoffset() is None:
        raise RuntimeError("Sentence Review migration requires aware UTC instants")
    return value.astimezone(UTC)


def _review_card_with_seed(
    card: Card,
    *,
    rating: Rating,
    answered_at: datetime,
    seed: int,
) -> Card:
    previous_random_state = random.getstate()
    random.seed(seed)
    try:
        reviewed, _log = _SCHEDULER.review_card(
            card,
            rating,
            review_datetime=_as_utc(answered_at),
        )
        return reviewed
    finally:
        random.setstate(previous_random_state)


def _schedule_values(card: Card) -> dict[str, object]:
    if card.due is None:
        raise RuntimeError("FSRS returned a Sentence Review card without due_at")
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


def _migrate_sentence_history(connection: sa.Connection) -> None:
    existing_schedules = connection.scalar(
        sa.text("SELECT count(*) FROM review_schedules")
    )
    existing_transitions = connection.scalar(
        sa.text("SELECT count(*) FROM review_transitions")
    )
    if existing_schedules or existing_transitions:
        raise RuntimeError(
            "Expected the new scheduling foundation to be empty before Sentence cutover"
        )

    items = list(
        connection.execute(
            sa.text(
                """
                SELECT id, user_id, enrolled_at
                FROM sentence_review_items
                ORDER BY id
                """
            )
        ).mappings()
    )
    logs_by_item: dict[int, list[sa.RowMapping]] = {}
    for row in connection.execute(
        sa.text(
            """
            SELECT id, review_item_id, quality, reviewed_at, duration_ms
            FROM review_logs
            ORDER BY review_item_id, reviewed_at, id
            """
        )
    ).mappings():
        logs_by_item.setdefault(int(row["review_item_id"]), []).append(row)

    rating_totals = {"Again": 0, "Good": 0, "Easy": 0}
    for item in items:
        item_id = int(item["id"])
        enrolled_at = _as_utc(item["enrolled_at"])
        initial_card = Card(
            state=State.Learning,
            step=0,
            stability=None,
            difficulty=None,
            due=enrolled_at + timedelta(hours=24),
            last_review=None,
        )
        initial_values = _schedule_values(initial_card)
        schedule_id = connection.execute(
            sa.text(
                """
                INSERT INTO review_schedules (
                    status, due_at, last_review_at, fsrs_state, fsrs_step,
                    fsrs_stability, fsrs_difficulty, created_at, updated_at
                ) VALUES (
                    'active', :due_at, :last_review_at, :fsrs_state, :fsrs_step,
                    :fsrs_stability, :fsrs_difficulty, :created_at, :updated_at
                )
                RETURNING id
                """
            ),
            {
                **initial_values,
                "created_at": enrolled_at,
                "updated_at": enrolled_at,
            },
        ).scalar_one()
        connection.execute(
            sa.text(
                """
                UPDATE sentence_review_items
                SET schedule_id = :schedule_id
                WHERE id = :item_id
                """
            ),
            {"schedule_id": schedule_id, "item_id": item_id},
        )

        card = initial_card
        for ordinal, legacy_log in enumerate(logs_by_item.get(item_id, []), start=1):
            quality = int(legacy_log["quality"])
            rating_pair = _LEGACY_RATINGS.get(quality)
            if rating_pair is None:
                raise RuntimeError(
                    f"Unsupported legacy Sentence Review quality={quality} "
                    f"for review_log={legacy_log['id']}"
                )
            rating_name, fsrs_rating = rating_pair
            answered_at = _as_utc(legacy_log["reviewed_at"])
            card = _review_card_with_seed(
                card,
                rating=fsrs_rating,
                answered_at=answered_at,
                seed=(_MIGRATION_FUZZ_SEED + int(schedule_id) * 100_000 + ordinal),
            )
            connection.execute(
                sa.text(
                    """
                    INSERT INTO review_transitions (
                        schedule_id, rating, answered_at, rating_mapper_version,
                        scheduler_version, corrected_at
                    ) VALUES (
                        :schedule_id, :rating, :answered_at,
                        'sentence-legacy-quality-v1', 'fsrs-v1', NULL
                    )
                    """
                ),
                {
                    "schedule_id": schedule_id,
                    "rating": rating_name,
                    "answered_at": answered_at,
                },
            )
            connection.execute(
                sa.text(
                    """
                    INSERT INTO user_action_events (
                        user_id, event_name, module, action, source, source_type,
                        content_id, duration_ms, event_version, dedupe_key,
                        attributes, occurred_at, received_at
                    ) VALUES (
                        :user_id, 'review_submit', 'review', 'rate',
                        'sentence-review-migration', 'review', :content_id,
                        :duration_ms, 1, :dedupe_key, CAST(:attributes AS json),
                        :occurred_at, :received_at
                    )
                    ON CONFLICT (user_id, dedupe_key) DO NOTHING
                    """
                ),
                {
                    "user_id": str(item["user_id"]),
                    "content_id": str(item_id),
                    "duration_ms": int(legacy_log["duration_ms"] or 0),
                    "dedupe_key": f"sentence-review-migration:{legacy_log['id']}",
                    "attributes": (
                        '{"legacy_quality": '
                        + str(quality)
                        + ', "rating": "'
                        + rating_name
                        + '"}'
                    ),
                    "occurred_at": answered_at,
                    "received_at": answered_at,
                },
            )
            rating_totals[rating_name] += 1

        final_values = _schedule_values(card)
        connection.execute(
            sa.text(
                """
                UPDATE review_schedules
                SET due_at = :due_at,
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
                "updated_at": final_values["last_review_at"] or enrolled_at,
                "schedule_id": schedule_id,
            },
        )

    logger.info(
        "Sentence Review migration: items=%d schedules=%d transitions=%d "
        "Again=%d Good=%d Easy=%d seed=%d scheduler=fsrs-v1",
        len(items),
        len(items),
        sum(rating_totals.values()),
        rating_totals["Again"],
        rating_totals["Good"],
        rating_totals["Easy"],
        _MIGRATION_FUZZ_SEED,
    )


def _assert_sentence_learning_schedule_state_is_empty(
    connection: sa.Connection,
) -> None:
    row = (
        connection.execute(
            sa.text(
                """
            SELECT
                count(*) FILTER (WHERE scheduled_review IS NOT NULL)
                    AS scheduled_count,
                count(*) FILTER (WHERE review_count <> 0)
                    AS reviewed_count
            FROM sentence_learning_records
            """
            )
        )
        .mappings()
        .one()
    )
    scheduled_count = int(row["scheduled_count"] or 0)
    reviewed_count = int(row["reviewed_count"] or 0)
    if scheduled_count or reviewed_count:
        raise RuntimeError(
            "Sentence Review migration refuses to discard legacy "
            "SentenceLearningRecord scheduling state: "
            f"scheduled_review={scheduled_count}, review_count={reviewed_count}"
        )
    logger.info(
        "Sentence Review migration preflight: legacy SentenceLearningRecord "
        "scheduling state is empty"
    )


def upgrade() -> None:
    _assert_sentence_learning_schedule_state_is_empty(op.get_bind())
    op.rename_table("review_items", "sentence_review_items")
    op.alter_column(
        "sentence_review_items",
        "created_at",
        new_column_name="enrolled_at",
        existing_type=sa.TIMESTAMP(timezone=True),
        existing_nullable=False,
    )
    op.add_column(
        "sentence_review_items",
        sa.Column("schedule_id", sa.Integer(), nullable=True),
    )

    _migrate_sentence_history(op.get_bind())

    op.drop_index("idx_log_reviewed_at", table_name="review_logs")
    op.drop_index("idx_log_item", table_name="review_logs")
    op.drop_table("review_logs")

    op.drop_constraint(
        "uq_review_item_user_source_sentence",
        "sentence_review_items",
        type_="unique",
    )
    op.drop_index("idx_review_user_next", table_name="sentence_review_items")
    op.drop_index("idx_review_user_created", table_name="sentence_review_items")
    op.drop_index("idx_review_source", table_name="sentence_review_items")
    op.drop_index("ix_review_items_user_id", table_name="sentence_review_items")

    op.drop_column("sentence_review_items", "easiness_factor")
    op.drop_column("sentence_review_items", "interval_days")
    op.drop_column("sentence_review_items", "repetition")
    op.drop_column("sentence_review_items", "next_review_at")
    op.drop_column("sentence_review_items", "last_reviewed_at")
    op.alter_column(
        "sentence_review_items",
        "enrolled_at",
        existing_type=sa.TIMESTAMP(timezone=True),
        existing_nullable=False,
        server_default=None,
    )
    op.alter_column(
        "sentence_review_items",
        "schedule_id",
        existing_type=sa.Integer(),
        nullable=False,
    )
    op.create_foreign_key(
        "fk_sentence_review_schedule",
        "sentence_review_items",
        "review_schedules",
        ["schedule_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.create_unique_constraint(
        "uq_sentence_review_schedule",
        "sentence_review_items",
        ["schedule_id"],
    )
    op.create_unique_constraint(
        "uq_sentence_review_user_source_sentence",
        "sentence_review_items",
        ["user_id", "source_id", "sentence_index"],
    )
    op.create_index(
        "ix_sentence_review_items_user_id",
        "sentence_review_items",
        ["user_id"],
    )
    op.create_index(
        "idx_sentence_review_user_enrolled",
        "sentence_review_items",
        ["user_id", "enrolled_at"],
    )
    op.create_index(
        "idx_sentence_review_source",
        "sentence_review_items",
        ["source_id", "sentence_index"],
    )

    op.drop_column("sentence_learning_records", "scheduled_review")
    op.drop_column("sentence_learning_records", "review_count")


def downgrade() -> None:
    op.add_column(
        "sentence_learning_records",
        sa.Column("scheduled_review", sa.TIMESTAMP(timezone=True), nullable=True),
    )
    op.add_column(
        "sentence_learning_records",
        sa.Column(
            "review_count",
            sa.Integer(),
            server_default=sa.text("0"),
            nullable=False,
        ),
    )
    op.alter_column(
        "sentence_learning_records",
        "review_count",
        existing_type=sa.Integer(),
        existing_nullable=False,
        server_default=None,
    )

    op.add_column(
        "sentence_review_items",
        sa.Column(
            "easiness_factor",
            sa.Float(),
            server_default=sa.text("2.5"),
            nullable=False,
        ),
    )
    op.add_column(
        "sentence_review_items",
        sa.Column(
            "interval_days",
            sa.Float(),
            server_default=sa.text("1.0"),
            nullable=False,
        ),
    )
    op.add_column(
        "sentence_review_items",
        sa.Column(
            "repetition",
            sa.Integer(),
            server_default=sa.text("0"),
            nullable=False,
        ),
    )
    op.add_column(
        "sentence_review_items",
        sa.Column("next_review_at", sa.TIMESTAMP(timezone=True), nullable=True),
    )
    op.add_column(
        "sentence_review_items",
        sa.Column("last_reviewed_at", sa.TIMESTAMP(timezone=True), nullable=True),
    )
    op.execute(
        """
        UPDATE sentence_review_items sri
        SET next_review_at = rs.due_at,
            last_reviewed_at = rs.last_review_at,
            repetition = (
                SELECT count(*)
                FROM review_transitions rt
                WHERE rt.schedule_id = sri.schedule_id
                  AND rt.rating IN ('Good', 'Easy')
            )
        FROM review_schedules rs
        WHERE rs.id = sri.schedule_id
        """
    )
    op.alter_column(
        "sentence_review_items",
        "next_review_at",
        existing_type=sa.TIMESTAMP(timezone=True),
        nullable=False,
        server_default=sa.text("now()"),
    )

    op.create_table(
        "review_logs",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("review_item_id", sa.Integer(), nullable=False),
        sa.Column("quality", sa.Integer(), nullable=False),
        sa.Column("interval_at_review", sa.Float(), nullable=False),
        sa.Column(
            "reviewed_at",
            sa.TIMESTAMP(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column(
            "duration_ms",
            sa.Integer(),
            server_default=sa.text("0"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["review_item_id"],
            ["sentence_review_items.id"],
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("idx_log_item", "review_logs", ["review_item_id"])
    op.create_index("idx_log_reviewed_at", "review_logs", ["reviewed_at"])
    op.execute(
        """
        INSERT INTO review_logs (
            review_item_id, quality, interval_at_review, reviewed_at, duration_ms
        )
        SELECT
            sri.id,
            CASE rt.rating
                WHEN 'Again' THEN 1
                WHEN 'Hard' THEN 2
                WHEN 'Good' THEN 3
                WHEN 'Easy' THEN 5
            END,
            1.0,
            rt.answered_at,
            COALESCE((
                SELECT max(uae.duration_ms)
                FROM user_action_events uae
                WHERE uae.user_id = sri.user_id
                  AND uae.content_id = CAST(sri.id AS text)
                  AND uae.occurred_at = rt.answered_at
                  AND uae.dedupe_key LIKE 'sentence-review-migration:%'
            ), 0)
        FROM sentence_review_items sri
        JOIN review_transitions rt ON rt.schedule_id = sri.schedule_id
        ORDER BY sri.id, rt.answered_at, rt.id
        """
    )
    op.execute(
        "DELETE FROM user_action_events "
        "WHERE dedupe_key LIKE 'sentence-review-migration:%'"
    )

    op.drop_index(
        "idx_sentence_review_source",
        table_name="sentence_review_items",
    )
    op.drop_index(
        "idx_sentence_review_user_enrolled",
        table_name="sentence_review_items",
    )
    op.drop_index(
        "ix_sentence_review_items_user_id",
        table_name="sentence_review_items",
    )
    op.drop_constraint(
        "uq_sentence_review_user_source_sentence",
        "sentence_review_items",
        type_="unique",
    )
    op.drop_constraint(
        "uq_sentence_review_schedule",
        "sentence_review_items",
        type_="unique",
    )
    op.drop_constraint(
        "fk_sentence_review_schedule",
        "sentence_review_items",
        type_="foreignkey",
    )

    op.execute(
        "DELETE FROM review_transitions WHERE schedule_id IN "
        "(SELECT schedule_id FROM sentence_review_items)"
    )
    op.execute(
        "DELETE FROM review_schedules WHERE id IN "
        "(SELECT schedule_id FROM sentence_review_items)"
    )
    op.drop_column("sentence_review_items", "schedule_id")
    op.alter_column(
        "sentence_review_items",
        "enrolled_at",
        new_column_name="created_at",
        existing_type=sa.TIMESTAMP(timezone=True),
        existing_nullable=False,
        server_default=sa.text("now()"),
    )
    op.alter_column(
        "sentence_review_items",
        "easiness_factor",
        existing_type=sa.Float(),
        existing_nullable=False,
        server_default=None,
    )
    op.alter_column(
        "sentence_review_items",
        "interval_days",
        existing_type=sa.Float(),
        existing_nullable=False,
        server_default=None,
    )
    op.alter_column(
        "sentence_review_items",
        "repetition",
        existing_type=sa.Integer(),
        existing_nullable=False,
        server_default=None,
    )
    op.create_unique_constraint(
        "uq_review_item_user_source_sentence",
        "sentence_review_items",
        ["user_id", "source_id", "sentence_index"],
    )
    op.create_index(
        "ix_review_items_user_id",
        "sentence_review_items",
        ["user_id"],
    )
    op.create_index(
        "idx_review_user_next",
        "sentence_review_items",
        ["user_id", "next_review_at"],
    )
    op.create_index(
        "idx_review_user_created",
        "sentence_review_items",
        ["user_id", "created_at"],
    )
    op.create_index(
        "idx_review_source",
        "sentence_review_items",
        ["source_id", "sentence_index"],
    )
    op.rename_table("sentence_review_items", "review_items")
