"""Typed inputs and independent overrides for trusted, operator-installed plugins."""

from dataclasses import dataclass, field
from typing import Literal, Protocol

from sqlalchemy.ext.asyncio import AsyncSession

POLICY_API_VERSION = 2


@dataclass(frozen=True, slots=True, kw_only=True)
class OperationContext:
    client_ip: str | None
    actor_id: str | None = None


@dataclass(frozen=True, slots=True, kw_only=True)
class RegistrationContext(OperationContext):
    signup_method: Literal["email", "social"]
    provider: str | None
    invitation_applied: bool
    email_domain: str | None


@dataclass(frozen=True, slots=True, kw_only=True)
class WordbookContext(OperationContext):
    actor_id: str = field()
    learning_language: str


@dataclass(frozen=True, slots=True)
class Decision:
    """Allow by default; a positive wait requests a retry instead."""

    retry_after_seconds: int | None = None


class RegistrationPolicy(Protocol):
    async def admit(
        self, *, event: str, context: RegistrationContext, db: AsyncSession
    ) -> Decision:
        """Use only the caller's transaction. Never commit, roll back or call a provider."""
        ...


@dataclass(frozen=True, slots=True)
class WordbookLimits:
    max_books_per_user: int
    max_entries_per_book: int
    max_entries_per_user: int

    def validate_override(self) -> None:
        """Check plugin output without changing validation of public settings."""
        for value in (
            self.max_books_per_user,
            self.max_entries_per_book,
            self.max_entries_per_user,
        ):
            if type(value) is not int or not 0 <= value <= 2**31 - 1:
                raise ValueError("Invalid Wordbook limit")


class WordbookPolicy(Protocol):
    def limits(
        self, *, context: WordbookContext, defaults: WordbookLimits
    ) -> WordbookLimits:
        """Select an allowance from local state. The service owns counting and locking."""
        ...


UploadKind = Literal["reading", "audiobook", "comic"]


@dataclass(frozen=True, slots=True)
class UploadLimits:
    """Optional restrictions on new intake, never on access to existing items."""

    max_per_month: int | None = None
    max_bytes: int | None = None

    def validate_override(self) -> None:
        for value, minimum, maximum in (
            (self.max_per_month, 0, 2**31 - 1),
            (self.max_bytes, 1, 2**63 - 1),
        ):
            if value is not None and (
                type(value) is not int or not minimum <= value <= maximum
            ):
                raise ValueError("Invalid upload limit")


class UploadPolicy(Protocol):
    def upload_limits(self, *, actor_id: str, content_kind: UploadKind) -> UploadLimits:
        """Resolve from local state. The upload service owns locking and counting."""
        ...


@dataclass(frozen=True, slots=True)
class Policies:
    """Version 2 open_policy() yields just the overrides. Omitted operations keep defaults."""

    registration: RegistrationPolicy | None = None
    wordbook: WordbookPolicy | None = None
    uploads: UploadPolicy | None = None


class Admission(Protocol):
    async def __call__(
        self,
        db: AsyncSession,
        *,
        email: str,
        invitation_applied: bool,
        provider: str | None = None,
    ) -> None: ...
