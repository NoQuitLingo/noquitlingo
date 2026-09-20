"""Add RSS audiobook feeds and user subscriptions.

Revision ID: d1a4b7c9e203
Revises: c9d2e5f7a031
Create Date: 2026-09-19
"""

from alembic import op
import sqlalchemy as sa

revision = "d1a4b7c9e203"
down_revision = "c9d2e5f7a031"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("audiobook_transcription_jobs") as batch_op:
        batch_op.add_column(sa.Column("track_id", sa.String(length=80), nullable=True))
        batch_op.add_column(
            sa.Column("media_revision", sa.String(length=64), nullable=True)
        )
        batch_op.add_column(
            sa.Column(
                "source_kind",
                sa.String(length=20),
                server_default="local",
                nullable=False,
            )
        )

    with op.batch_alter_table("study_basket_states") as batch_op:
        batch_op.add_column(
            sa.Column("version", sa.Integer(), server_default="0", nullable=False)
        )
        batch_op.add_column(
            sa.Column("tombstones", sa.JSON(), server_default="{}", nullable=False)
        )
        batch_op.add_column(
            sa.Column(
                "applied_mutation_ids", sa.JSON(), server_default="[]", nullable=False
            )
        )

    op.create_table(
        "audiobook_feeds",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("source_item_id", sa.Integer(), nullable=False),
        sa.Column("canonical_url", sa.Text(), nullable=False),
        sa.Column("canonical_identity", sa.Text(), nullable=False),
        sa.Column("request_url", sa.Text(), nullable=False),
        sa.Column("title", sa.String(length=300), nullable=False),
        sa.Column("feed_revision", sa.String(length=64), nullable=False),
        sa.Column("etag", sa.String(length=500), nullable=True),
        sa.Column("last_modified", sa.String(length=500), nullable=True),
        sa.Column(
            "refresh_generation", sa.Integer(), server_default="0", nullable=False
        ),
        sa.Column("refresh_lease_token", sa.String(length=64), nullable=True),
        sa.Column(
            "refresh_lease_expires_at", sa.DateTime(timezone=True), nullable=True
        ),
        sa.Column("next_refresh_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_checked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_success_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_failure_code", sa.String(length=80), nullable=True),
        sa.Column(
            "status", sa.String(length=20), server_default="active", nullable=False
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "status IN ('active', 'unavailable')",
            name="ck_audiobook_feeds_status",
        ),
        sa.ForeignKeyConstraint(
            ["source_item_id"], ["source_items.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("source_item_id", name="uq_audiobook_feeds_source_item"),
    )
    op.create_index(
        "idx_audiobook_feeds_next_refresh",
        "audiobook_feeds",
        ["next_refresh_at", "id"],
        unique=False,
    )
    op.create_index(
        "idx_audiobook_feeds_refresh_lease",
        "audiobook_feeds",
        ["refresh_lease_expires_at"],
        unique=False,
    )

    op.create_table(
        "audiobook_feed_aliases",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("feed_id", sa.Integer(), nullable=False),
        sa.Column("alias_url", sa.Text(), nullable=False),
        sa.Column("alias_identity", sa.Text(), nullable=False),
        sa.Column("alias_kind", sa.String(length=24), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "alias_kind IN ('requested', 'redirect_final', 'canonical', 'historical')",
            name="ck_audiobook_feed_aliases_kind",
        ),
        sa.ForeignKeyConstraint(
            ["feed_id"], ["audiobook_feeds.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "alias_identity", name="uq_audiobook_feed_aliases_identity"
        ),
    )
    op.create_index(
        "idx_audiobook_feed_aliases_feed",
        "audiobook_feed_aliases",
        ["feed_id"],
        unique=False,
    )

    op.create_table(
        "audiobook_subscriptions",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("feed_id", sa.Integer(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["feed_id"], ["audiobook_feeds.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id", "feed_id", name="uq_audiobook_subscriptions_user_feed"
        ),
    )
    op.create_index(
        "idx_audiobook_subscriptions_user_created",
        "audiobook_subscriptions",
        ["user_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "idx_audiobook_subscriptions_feed",
        "audiobook_subscriptions",
        ["feed_id"],
        unique=False,
    )

    op.create_table(
        "audiobook_audio_assets",
        sa.Column("id", sa.Text(), nullable=False),
        sa.Column("book_id", sa.String(length=80), nullable=False),
        sa.Column("track_id", sa.String(length=80), nullable=False),
        sa.Column("source_revision", sa.String(length=64), nullable=False),
        sa.Column("media_revision", sa.String(length=64), nullable=True),
        sa.Column(
            "status",
            sa.String(length=20),
            server_default="preparing",
            nullable=False,
        ),
        sa.Column("storage_key", sa.Text(), nullable=True),
        sa.Column("byte_size", sa.BigInteger(), nullable=True),
        sa.Column("content_type", sa.String(length=160), nullable=True),
        sa.Column("failure_code", sa.String(length=80), nullable=True),
        sa.Column("lease_token", sa.String(length=64), nullable=True),
        sa.Column("lease_expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.CheckConstraint(
            "status IN ('preparing', 'ready', 'failed')",
            name="ck_audiobook_audio_assets_status",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "uq_audiobook_audio_assets_active_source",
        "audiobook_audio_assets",
        ["book_id", "track_id", "source_revision"],
        unique=True,
        postgresql_where=sa.text("status = 'preparing'"),
        sqlite_where=sa.text("status = 'preparing'"),
    )
    op.create_index(
        "uq_audiobook_audio_assets_exact_revision",
        "audiobook_audio_assets",
        ["book_id", "track_id", "media_revision"],
        unique=True,
        postgresql_where=sa.text("status = 'ready' AND media_revision IS NOT NULL"),
        sqlite_where=sa.text("status = 'ready' AND media_revision IS NOT NULL"),
    )
    op.create_index(
        "idx_audiobook_audio_assets_source",
        "audiobook_audio_assets",
        ["book_id", "track_id", "source_revision", "created_at"],
        unique=False,
    )
    op.create_index(
        "idx_audiobook_audio_assets_last_used",
        "audiobook_audio_assets",
        ["last_used_at"],
        unique=False,
    )

    op.create_table(
        "audiobook_audio_sources",
        sa.Column("book_id", sa.String(length=80), nullable=False),
        sa.Column("track_id", sa.String(length=80), nullable=False),
        sa.Column("source_revision", sa.String(length=64), nullable=False),
        sa.Column("audio_asset_id", sa.Text(), nullable=False),
        sa.ForeignKeyConstraint(
            ["audio_asset_id"], ["audiobook_audio_assets.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("book_id", "track_id", "source_revision"),
    )
    op.create_index(
        "ix_audiobook_audio_sources_audio_asset_id",
        "audiobook_audio_sources",
        ["audio_asset_id"],
    )

    op.create_table(
        "audiobook_prepared_transcripts",
        sa.Column("id", sa.Text(), nullable=False),
        sa.Column("audio_asset_id", sa.Text(), nullable=False),
        sa.Column("book_id", sa.String(length=80), nullable=False),
        sa.Column("track_id", sa.String(length=80), nullable=False),
        sa.Column("media_revision", sa.String(length=64), nullable=False),
        sa.Column("transcript_revision", sa.String(length=64), nullable=False),
        sa.Column(
            "language", sa.String(length=35), server_default="und", nullable=False
        ),
        sa.Column("storage_key", sa.Text(), nullable=False),
        sa.Column("segment_count", sa.Integer(), server_default="0", nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(
            ["audio_asset_id"], ["audiobook_audio_assets.id"], ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "audio_asset_id",
            "language",
            name="uq_audiobook_prepared_transcripts_asset_language",
        ),
    )
    op.create_index(
        "idx_audiobook_prepared_transcripts_track",
        "audiobook_prepared_transcripts",
        ["book_id", "track_id", "created_at"],
        unique=False,
    )
    op.create_index(
        "uq_audiobook_prepared_transcripts_revision",
        "audiobook_prepared_transcripts",
        ["book_id", "track_id", "media_revision", "transcript_revision"],
        unique=True,
    )

    op.create_table(
        "audiobook_progress_mutations",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("content_id", sa.Text(), nullable=False),
        sa.Column("event_id", sa.String(length=80), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "user_id",
            "content_id",
            "event_id",
            name="uq_audiobook_progress_mutations_scope_event",
        ),
    )
    op.create_index(
        "idx_audiobook_progress_mutations_created",
        "audiobook_progress_mutations",
        ["created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_table("audiobook_progress_mutations")
    op.drop_table("audiobook_prepared_transcripts")
    op.drop_table("audiobook_audio_sources")
    op.drop_table("audiobook_audio_assets")
    op.drop_table("audiobook_subscriptions")
    op.drop_table("audiobook_feed_aliases")
    op.drop_table("audiobook_feeds")
    with op.batch_alter_table("study_basket_states") as batch_op:
        batch_op.drop_column("applied_mutation_ids")
        batch_op.drop_column("tombstones")
        batch_op.drop_column("version")
    with op.batch_alter_table("audiobook_transcription_jobs") as batch_op:
        batch_op.drop_column("source_kind")
        batch_op.drop_column("media_revision")
        batch_op.drop_column("track_id")
