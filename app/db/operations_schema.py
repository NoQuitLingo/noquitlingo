"""Frozen additive fleet-health schema. Never alter account/content tables."""

import sqlalchemy as sa


def _metadata() -> sa.MetaData:
    metadata = sa.MetaData()
    counters = sa.Table(
        "operations_buckets",
        metadata,
        sa.Column("minute", sa.BigInteger(), primary_key=True),
        sa.Column("operation", sa.String(32), primary_key=True),
        sa.Column("outcome", sa.String(16), primary_key=True),
        sa.Column("release", sa.String(128), primary_key=True),
        sa.Column("count", sa.BigInteger(), nullable=False),
        sa.CheckConstraint("count >= 0", name="ck_operations_count_nonnegative"),
    )
    sa.Index("ix_operations_bucket_retention", counters.c.minute)
    producers = sa.Table(
        "operations_producers",
        metadata,
        sa.Column("id", sa.String(32), primary_key=True),
        sa.Column("started_at", sa.BigInteger(), nullable=False),
        sa.Column("last_seen", sa.BigInteger(), nullable=False),
        sa.Column("last_gap", sa.BigInteger(), nullable=False),
        sa.Column("settled_until", sa.BigInteger(), nullable=False),
        sa.Column("stopped_at", sa.BigInteger(), nullable=True),
        sa.Column("release", sa.String(128), nullable=False),
    )
    sa.Index("ix_operations_producer_freshness", producers.c.last_seen)
    return metadata


def upgrade_operations(connection) -> None:
    _metadata().create_all(connection, checkfirst=True)


def downgrade_operations(connection) -> None:
    _metadata().drop_all(connection, checkfirst=True)
