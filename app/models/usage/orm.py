"""Durable portable ledger; retained accounting has no personal account key."""

from datetime import datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.db.types import AppDateTime, AppJSON


class UsageSubject(Base):
    __tablename__ = "usage_subjects"
    __table_args__ = (
        CheckConstraint(
            "active_operations >= 0 AND active_attempts >= 0 AND active_voice >= 0 AND queued_jobs >= 0",
            name="ck_usage_subject_capacity",
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    active_operations: Mapped[int] = mapped_column(Integer, default=0)
    active_attempts: Mapped[int] = mapped_column(Integer, default=0)
    active_voice: Mapped[int] = mapped_column(Integer, default=0)
    queued_jobs: Mapped[int] = mapped_column(Integer, default=0)


class UsageAccount(Base):
    """Erase this identity mapping on account erasure; preserve the ledger."""

    __tablename__ = "usage_accounts"
    account_key: Mapped[str] = mapped_column(String(160), primary_key=True)
    subject_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("usage_subjects.id"), unique=True
    )


class UsageBucket(Base):
    __tablename__ = "usage_buckets"
    __table_args__ = (
        UniqueConstraint(
            "subject_id", "meter", "period_start", name="uq_usage_bucket_window"
        ),
        CheckConstraint(
            "used >= 0 AND reserved >= 0", name="ck_usage_bucket_nonnegative"
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    subject_id: Mapped[str] = mapped_column(String(36), ForeignKey("usage_subjects.id"))
    meter: Mapped[str] = mapped_column(String(100))
    unit: Mapped[str] = mapped_column(String(24))
    period_start: Mapped[datetime] = mapped_column(AppDateTime)
    period_end: Mapped[datetime] = mapped_column(AppDateTime)
    used: Mapped[int] = mapped_column(BigInteger, default=0)
    reserved: Mapped[int] = mapped_column(BigInteger, default=0)


class UsageOperation(Base):
    __tablename__ = "usage_operations"
    __table_args__ = (
        UniqueConstraint(
            "subject_id", "feature", "idempotency_hash", name="uq_usage_operation_key"
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    subject_id: Mapped[str] = mapped_column(String(36), ForeignKey("usage_subjects.id"))
    feature: Mapped[str] = mapped_column(String(40))
    idempotency_hash: Mapped[str] = mapped_column(String(64))
    fingerprint: Mapped[str] = mapped_column(String(64))
    policy_version: Mapped[str] = mapped_column(String(128))
    state: Mapped[str] = mapped_column(String(24), index=True)
    capacity_state: Mapped[str] = mapped_column(String(16))
    voice: Mapped[bool] = mapped_column(Boolean, default=False)
    action_consumed: Mapped[bool] = mapped_column(Boolean, default=False)
    result_ref: Mapped[str | None] = mapped_column(String(512), nullable=True)
    created_at: Mapped[datetime] = mapped_column(AppDateTime)
    updated_at: Mapped[datetime] = mapped_column(AppDateTime)


class UsageAttempt(Base):
    __tablename__ = "usage_attempts"
    __table_args__ = (
        UniqueConstraint("operation_id", "attempt_key", name="uq_usage_attempt_key"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    operation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("usage_operations.id"), index=True
    )
    attempt_key: Mapped[str] = mapped_column(String(128))
    profile_id: Mapped[str] = mapped_column(String(128))
    state: Mapped[str] = mapped_column(String(24), index=True)
    capacity_held: Mapped[bool] = mapped_column(Boolean, default=True)
    price_snapshot: Mapped[dict] = mapped_column(AppJSON)
    submission_deadline: Mapped[datetime | None] = mapped_column(
        AppDateTime, nullable=True
    )
    bounded_quantities: Mapped[dict] = mapped_column(AppJSON)
    observed_quantities: Mapped[dict | None] = mapped_column(AppJSON, nullable=True)
    observed_cost: Mapped[dict | None] = mapped_column(AppJSON, nullable=True)
    evidence: Mapped[str | None] = mapped_column(String(40), nullable=True)
    provider_request_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    reserved_micro_usd: Mapped[int] = mapped_column(BigInteger)
    settled_micro_usd: Mapped[int] = mapped_column(BigInteger, default=0)
    product_units: Mapped[int] = mapped_column(BigInteger, default=0)
    created_at: Mapped[datetime] = mapped_column(AppDateTime)
    updated_at: Mapped[datetime] = mapped_column(AppDateTime)


class UsageReservation(Base):
    __tablename__ = "usage_reservations"
    __table_args__ = (
        CheckConstraint(
            "reserved >= 0 AND settled >= 0", name="ck_usage_reservation_nonnegative"
        ),
        Index("ix_usage_reservation_operation", "operation_id"),
        Index("ix_usage_reservation_attempt", "attempt_id"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    operation_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("usage_operations.id")
    )
    attempt_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("usage_attempts.id"), nullable=True
    )
    bucket_id: Mapped[str] = mapped_column(String(36), ForeignKey("usage_buckets.id"))
    kind: Mapped[str] = mapped_column(String(16))
    reserved: Mapped[int] = mapped_column(BigInteger)
    settled: Mapped[int] = mapped_column(BigInteger, default=0)


class UsageAdjustment(Base):
    """Immutable evidence for an explicit correction to a final receipt."""

    __tablename__ = "usage_adjustments"
    __table_args__ = (
        UniqueConstraint(
            "attempt_id", "receipt_hash", name="uq_usage_adjustment_receipt"
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    attempt_id: Mapped[str] = mapped_column(String(36), ForeignKey("usage_attempts.id"))
    receipt_hash: Mapped[str] = mapped_column(String(64))
    payload_hash: Mapped[str] = mapped_column(String(64))
    previous_cost: Mapped[dict] = mapped_column(AppJSON)
    corrected_cost: Mapped[dict] = mapped_column(AppJSON)
    evidence: Mapped[str] = mapped_column(String(40))
    created_at: Mapped[datetime] = mapped_column(AppDateTime)


class UsagePause(Base):
    __tablename__ = "usage_pauses"
    profile_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    reason: Mapped[str] = mapped_column(String(40))
    created_at: Mapped[datetime] = mapped_column(AppDateTime)
