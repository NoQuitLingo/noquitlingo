"""Frozen additive usage-ledger schema for Alembic and Local-Only compatibility."""

import sqlalchemy as sa


def usage_metadata():
    metadata = sa.MetaData()
    sa.Table(
        "usage_subjects",
        metadata,
        sa.Column("id", sa.String(36), primary_key=True),
        *(
            sa.Column(name, sa.Integer(), nullable=False)
            for name in (
                "active_operations",
                "active_attempts",
                "active_voice",
                "queued_jobs",
            )
        ),
        sa.CheckConstraint(
            "active_operations >= 0 AND active_attempts >= 0 AND active_voice >= 0 AND queued_jobs >= 0",
            name="ck_usage_subject_capacity",
        ),
    )
    sa.Table(
        "usage_accounts",
        metadata,
        sa.Column("account_key", sa.String(160), primary_key=True),
        sa.Column(
            "subject_id",
            sa.String(36),
            sa.ForeignKey("usage_subjects.id"),
            nullable=False,
            unique=True,
        ),
    )
    sa.Table(
        "usage_buckets",
        metadata,
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "subject_id",
            sa.String(36),
            sa.ForeignKey("usage_subjects.id"),
            nullable=False,
        ),
        sa.Column("meter", sa.String(100), nullable=False),
        sa.Column("unit", sa.String(24), nullable=False),
        sa.Column("period_start", sa.DateTime(timezone=True), nullable=False),
        sa.Column("period_end", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used", sa.BigInteger(), nullable=False),
        sa.Column("reserved", sa.BigInteger(), nullable=False),
        sa.UniqueConstraint(
            "subject_id", "meter", "period_start", name="uq_usage_bucket_window"
        ),
        sa.CheckConstraint(
            "used >= 0 AND reserved >= 0", name="ck_usage_bucket_nonnegative"
        ),
    )
    sa.Table(
        "usage_operations",
        metadata,
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "subject_id",
            sa.String(36),
            sa.ForeignKey("usage_subjects.id"),
            nullable=False,
        ),
        sa.Column("feature", sa.String(40), nullable=False),
        sa.Column("idempotency_hash", sa.String(64), nullable=False),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("policy_version", sa.String(128), nullable=False),
        sa.Column("state", sa.String(24), nullable=False, index=True),
        sa.Column("capacity_state", sa.String(16), nullable=False),
        sa.Column("voice", sa.Boolean(), nullable=False),
        sa.Column("action_consumed", sa.Boolean(), nullable=False),
        sa.Column("result_ref", sa.String(512), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "subject_id", "feature", "idempotency_hash", name="uq_usage_operation_key"
        ),
    )
    sa.Table(
        "usage_attempts",
        metadata,
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "operation_id",
            sa.String(36),
            sa.ForeignKey("usage_operations.id"),
            nullable=False,
            index=True,
        ),
        sa.Column("attempt_key", sa.String(128), nullable=False),
        sa.Column("profile_id", sa.String(128), nullable=False),
        sa.Column("state", sa.String(24), nullable=False, index=True),
        sa.Column("capacity_held", sa.Boolean(), nullable=False),
        sa.Column("price_snapshot", sa.JSON(), nullable=False),
        sa.Column("submission_deadline", sa.DateTime(timezone=True), nullable=True),
        sa.Column("bounded_quantities", sa.JSON(), nullable=False),
        sa.Column("observed_quantities", sa.JSON(), nullable=True),
        sa.Column("observed_cost", sa.JSON(), nullable=True),
        sa.Column("evidence", sa.String(40), nullable=True),
        sa.Column("provider_request_id", sa.String(255), nullable=True),
        sa.Column("reserved_micro_usd", sa.BigInteger(), nullable=False),
        sa.Column("settled_micro_usd", sa.BigInteger(), nullable=False),
        sa.Column("product_units", sa.BigInteger(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("operation_id", "attempt_key", name="uq_usage_attempt_key"),
    )
    sa.Table(
        "usage_reservations",
        metadata,
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "operation_id",
            sa.String(36),
            sa.ForeignKey("usage_operations.id"),
            nullable=False,
            index=True,
        ),
        sa.Column(
            "attempt_id",
            sa.String(36),
            sa.ForeignKey("usage_attempts.id"),
            nullable=True,
            index=True,
        ),
        sa.Column(
            "bucket_id",
            sa.String(36),
            sa.ForeignKey("usage_buckets.id"),
            nullable=False,
        ),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("reserved", sa.BigInteger(), nullable=False),
        sa.Column("settled", sa.BigInteger(), nullable=False),
        sa.CheckConstraint(
            "reserved >= 0 AND settled >= 0", name="ck_usage_reservation_nonnegative"
        ),
    )
    sa.Table(
        "usage_adjustments",
        metadata,
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "attempt_id",
            sa.String(36),
            sa.ForeignKey("usage_attempts.id"),
            nullable=False,
        ),
        sa.Column("receipt_hash", sa.String(64), nullable=False),
        sa.Column("payload_hash", sa.String(64), nullable=False),
        sa.Column("previous_cost", sa.JSON(), nullable=False),
        sa.Column("corrected_cost", sa.JSON(), nullable=False),
        sa.Column("evidence", sa.String(40), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint(
            "attempt_id", "receipt_hash", name="uq_usage_adjustment_receipt"
        ),
    )
    sa.Table(
        "usage_pauses",
        metadata,
        sa.Column("profile_id", sa.String(128), primary_key=True),
        sa.Column("reason", sa.String(40), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    return metadata


def upgrade_usage_v1(connection):
    usage_metadata().create_all(connection, checkfirst=True)


def downgrade_usage_v1(connection):
    usage_metadata().drop_all(connection, checkfirst=True)
