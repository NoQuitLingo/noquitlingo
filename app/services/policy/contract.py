"""Version 1 of the optional, operator-installed admission interface."""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Protocol

from sqlalchemy.ext.asyncio import AsyncSession


@dataclass(frozen=True, slots=True)
class PolicyContext:
    client_ip: str | None


@dataclass(frozen=True, slots=True)
class Decision:
    """Allow by default; a positive wait requests a retry instead."""

    retry_after_seconds: int | None = None


class Policy(Protocol):
    async def admit(
        self, *, event: str, context: PolicyContext, db: AsyncSession
    ) -> Decision:
        """Use only the caller's transaction. Never commit, roll back or call a provider."""
        ...


Admission = Callable[[AsyncSession], Awaitable[None]]
