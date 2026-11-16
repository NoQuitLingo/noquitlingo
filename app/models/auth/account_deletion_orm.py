"""A restart-safe erasure receipt; never stores credentials or account email."""

from datetime import datetime

from sqlalchemy import Integer, JSON, String, event
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.db.reading_target_review_v1 import install_account_write_fences
from app.db.types import AppDateTime


class AccountDeletion(Base):
    __tablename__ = "account_deletions"

    request_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    subject: Mapped[int] = mapped_column(Integer, unique=True, nullable=False)
    state: Mapped[str] = mapped_column(String(20), nullable=False)
    private_paths: Mapped[list[str]] = mapped_column(JSON, nullable=False, default=list)
    created_at: Mapped[datetime] = mapped_column(AppDateTime, nullable=False)


@event.listens_for(Base.metadata, "after_create")
def _install_fresh_database_fences(_metadata, connection, **_kw):
    # Fresh test/embedded schemas need the same invariants as upgraded databases.
    install_account_write_fences(connection)
