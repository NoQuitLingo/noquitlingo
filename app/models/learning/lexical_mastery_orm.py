from datetime import datetime

from sqlalchemy import CheckConstraint, Index, Integer, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func

from app.core.db import Base
from app.db.types import AppDateTime


class UserMasteredLexicalItem(Base):
    """An account-level explicit Mark Known override for one canonical item."""

    __tablename__ = "user_mastered_lexical_items"
    __table_args__ = (
        UniqueConstraint(
            "user_id",
            "item_type",
            "canonical_text",
            name="uq_mastered_lexical_item_identity",
        ),
        CheckConstraint(
            "item_type IN ('word', 'phrase')",
            name="ck_mastered_lexical_item_type",
        ),
        Index("idx_mastered_lexical_items_user", "user_id"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[str] = mapped_column(Text, nullable=False)
    item_type: Mapped[str] = mapped_column(Text, nullable=False)
    canonical_text: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        AppDateTime,
        nullable=False,
        server_default=func.now(),
    )
    updated_at: Mapped[datetime] = mapped_column(
        AppDateTime,
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )
