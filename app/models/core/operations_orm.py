"""Low-cardinality fleet counters, never per-account activity records."""

from sqlalchemy import BigInteger, CheckConstraint, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base


class OperationsBucket(Base):
    __tablename__ = "operations_buckets"
    __table_args__ = (
        CheckConstraint("count >= 0", name="ck_operations_count_nonnegative"),
        Index("ix_operations_bucket_retention", "minute"),
    )

    minute: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    operation: Mapped[str] = mapped_column(String(32), primary_key=True)
    outcome: Mapped[str] = mapped_column(String(16), primary_key=True)
    release: Mapped[str] = mapped_column(String(128), primary_key=True)
    count: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)


class OperationsProducer(Base):
    __tablename__ = "operations_producers"
    __table_args__ = (Index("ix_operations_producer_freshness", "last_seen"),)

    # Random process-lifetime identifier; neither hostname nor account identity.
    id: Mapped[str] = mapped_column(String(32), primary_key=True)
    started_at: Mapped[int] = mapped_column(BigInteger, nullable=False)
    last_seen: Mapped[int] = mapped_column(BigInteger, nullable=False)
    last_gap: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    settled_until: Mapped[int] = mapped_column(BigInteger, nullable=False)
    stopped_at: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    release: Mapped[str] = mapped_column(String(128), nullable=False)
    # Old producers retain zero after the additive migration. Their presence
    # prevents an exporter from claiming fleet-wide LLM instrumentation.
    llm_version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
