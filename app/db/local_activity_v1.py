"""Frozen additive DDL shared by Alembic and the Desktop SQLite schema owner."""

import sqlalchemy as sa


def tables():
    metadata = sa.MetaData()
    receipts = sa.Table(
        "content_activity_receipts",
        metadata,
        sa.Column("user_id", sa.Text(), primary_key=True),
        sa.Column("event_id", sa.String(128), primary_key=True),
        sa.Column("payload_hash", sa.String(64), nullable=False),
        sa.Column("local_date", sa.Date(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    sa.Index(
        "idx_activity_receipts_owner_date",
        receipts.c.user_id,
        receipts.c.local_date,
        receipts.c.event_id,
    )
    snapshots = sa.Table(
        "performance_snapshots",
        metadata,
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("user_id", sa.Text(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("payload", sa.JSON(), nullable=False),
    )
    sa.Index(
        "idx_performance_snapshots_owner_expiry",
        snapshots.c.user_id,
        snapshots.c.expires_at,
    )
    feeds = sa.Table(
        "performance_snapshot_feeds",
        metadata,
        sa.Column(
            "snapshot_id",
            sa.String(36),
            sa.ForeignKey("performance_snapshots.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("position", sa.Integer(), primary_key=True),
        sa.Column("payload", sa.JSON(), nullable=False),
    )
    events = sa.Table(
        "performance_snapshot_events",
        metadata,
        sa.Column(
            "snapshot_id",
            sa.String(36),
            sa.ForeignKey("performance_snapshots.id", ondelete="CASCADE"),
            primary_key=True,
        ),
        sa.Column("position", sa.Integer(), primary_key=True),
        sa.Column("event_id", sa.String(200), nullable=False),
    )
    return receipts, snapshots, feeds, events


def upgrade_local_activity_v1(connection):
    for table in tables():
        table.create(connection, checkfirst=True)
