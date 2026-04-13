"""convert_remaining_server_instants_to_timestamptz

Revision ID: 1b6a8e4c2d11
Revises: 3aa7c1e9d442
Create Date: 2026-04-13 16:10:00.000000

"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "1b6a8e4c2d11"
down_revision: Union[str, Sequence[str], None] = "3aa7c1e9d442"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _alter_to_timestamptz(*, table: str, column: str, source_timezone: str) -> None:
    op.alter_column(
        table,
        column,
        type_=sa.TIMESTAMP(timezone=True),
        existing_type=sa.TIMESTAMP(),
        postgresql_using=f"timezone('{source_timezone}', {column})",
    )


def _alter_to_timestamp(*, table: str, column: str) -> None:
    op.alter_column(
        table,
        column,
        type_=sa.TIMESTAMP(),
        existing_type=sa.TIMESTAMP(timezone=True),
        postgresql_using=f"timezone('UTC', {column})",
    )


ASIA_SHANGHAI_COLUMNS = [
    ("users", "created_at"),
    ("users", "updated_at"),
    ("article_overview_cache", "created_at"),
    ("article_analysis_failures", "created_at"),
    ("article_analysis_failures", "updated_at"),
    ("sentence_collocation_cache", "created_at"),
    ("context_explanation_cache", "created_at"),
    ("generated_images", "created_at"),
    ("aui_inputs", "created_at"),
    ("aui_inputs", "processed_at"),
    ("context_resources", "created_at"),
    ("context_learning_records", "last_practiced_at"),
    ("content_sources", "created_at"),
    ("content_sources", "updated_at"),
    ("user_source_subscriptions", "created_at"),
    ("user_source_subscriptions", "updated_at"),
    ("source_items", "created_at"),
    ("source_items", "updated_at"),
    ("download_records", "created_at"),
    ("download_records", "updated_at"),
    ("podcast_feeds", "created_at"),
    ("podcast_feeds", "updated_at"),
    ("podcast_feed_subscriptions", "created_at"),
    ("podcast_episodes", "created_at"),
    ("podcast_favorite_episodes", "created_at"),
    ("user_episode_states", "created_at"),
    ("user_episode_states", "updated_at"),
    ("podcast_listening_deltas", "created_at"),
    ("user_comprehension_profiles", "created_at"),
    ("user_comprehension_profiles", "updated_at"),
    ("user_calibrations", "created_at"),
    ("user_calibrations", "updated_at"),
    ("sentence_learning_records", "updated_at"),
    ("study_basket_states", "created_at"),
    ("study_basket_states", "updated_at"),
    ("user_action_events", "received_at"),
    ("user_wordbooks", "created_at"),
    ("user_wordbooks", "updated_at"),
    ("user_wordbook_entries", "created_at"),
    ("review_items", "created_at"),
    ("voice_sessions", "ended_at"),
    ("word_proficiency", "first_seen_at"),
    ("word_proficiency", "last_seen_at"),
]


UTC_COLUMNS = [
    ("users", "locked_until"),
    ("users", "last_login_at"),
    ("users", "deleted_at"),
    ("user_source_subscriptions", "last_opened_at"),
    ("download_records", "last_verified_at"),
    ("podcast_feeds", "last_fetched_at"),
    ("podcast_episodes", "published_at"),
    ("vocab_learning_logs", "created_at"),
    ("reading_sessions", "ended_at"),
    ("reading_sessions", "last_active_at"),
    ("sentence_learning_records", "scheduled_review"),
    ("user_action_events", "occurred_at"),
    ("review_items", "next_review_at"),
    ("review_items", "last_reviewed_at"),
]


def upgrade() -> None:
    # Historical server_default(func.now()) / onupdate(func.now()) columns in legacy
    # app code were persisted as server-local wall-clock timestamps.
    for table, column in ASIA_SHANGHAI_COLUMNS:
        _alter_to_timestamptz(
            table=table,
            column=column,
            source_timezone="Asia/Shanghai",
        )

    # Explicit app writes that historically used datetime.utcnow() or UTC-derived
    # external timestamps must preserve UTC instant semantics.
    for table, column in UTC_COLUMNS:
        _alter_to_timestamptz(table=table, column=column, source_timezone="UTC")


def downgrade() -> None:
    for table, column in reversed(UTC_COLUMNS):
        _alter_to_timestamp(table=table, column=column)

    for table, column in reversed(ASIA_SHANGHAI_COLUMNS):
        _alter_to_timestamp(table=table, column=column)
