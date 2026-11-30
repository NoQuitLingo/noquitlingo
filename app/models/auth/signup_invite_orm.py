from datetime import datetime

from sqlalchemy import String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base
from app.db.types import AppDateTime


class SignupInvite(Base):
    """Unredeemed invitations only; no plaintext code, address or account link."""

    __tablename__ = "signup_invites"

    code_digest: Mapped[str] = mapped_column(String(64), primary_key=True)
    expires_at: Mapped[datetime] = mapped_column(AppDateTime)
