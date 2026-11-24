"""Durable first import of a shared podcast feed, independent of its subscribers."""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from datetime import timedelta
from uuid import uuid4

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.datetime_utils import utc_now
from app.models.content.podcast_orm import PodcastFeed, PodcastFeedSubscription
from app.services.content.podcast.podcast_feed_refresh_runner import (
    PodcastFeedRefreshRunner,
    RefreshBudget,
)
from app.services.core.deployment_runtime import producer_sleep

logger = logging.getLogger(__name__)
_IMPORT_BUDGET = RefreshBudget()
_LEASE_SECONDS = _IMPORT_BUDGET.max_elapsed_seconds + 15
_POLL_SECONDS = 2


async def retry_episode_import(
    db: AsyncSession, *, user_id: str, feed_id: int
) -> PodcastFeed | None:
    """Requeue a failed import for a subscriber without disturbing a live claim."""
    owns_subscription = (
        select(PodcastFeedSubscription.feed_id)
        .where(
            PodcastFeedSubscription.feed_id == feed_id,
            PodcastFeedSubscription.user_id == user_id,
        )
        .exists()
    )
    await db.execute(
        update(PodcastFeed)
        .where(
            PodcastFeed.id == feed_id,
            PodcastFeed.episode_import_status == "failed",
            owns_subscription,
        )
        .values(
            episode_import_status="pending",
            episode_import_due_at=utc_now(),
            episode_import_token=None,
        )
    )
    return await db.scalar(
        select(PodcastFeed).where(PodcastFeed.id == feed_id, owns_subscription)
    )


@dataclass(frozen=True)
class _Claim:
    feed_id: int
    token: str


class PodcastEpisodeImportWorker:
    def __init__(
        self,
        session_factory: async_sessionmaker[AsyncSession],
        runner: PodcastFeedRefreshRunner,
        *,
        clock=utc_now,
    ) -> None:
        self._session_factory = session_factory
        self._runner = runner
        self._clock = clock

    async def _claim_next(self) -> _Claim | None:
        now = self._clock()
        due = (
            PodcastFeed.episode_import_status == "pending",
            PodcastFeed.episode_import_due_at <= now,
        )
        # The idle path only reads. End the read transaction before competing
        # for a write, including on SQLite (which cannot upgrade a stale read).
        async with self._session_factory() as db:
            feed_id = await db.scalar(
                select(PodcastFeed.id)
                .where(*due)
                .order_by(PodcastFeed.episode_import_due_at, PodcastFeed.id)
                .limit(1)
            )
        if feed_id is None:
            return None

        token = uuid4().hex
        async with self._session_factory() as db:
            claimed = await db.scalar(
                update(PodcastFeed)
                .where(PodcastFeed.id == feed_id, *due)
                .values(
                    episode_import_due_at=now + timedelta(seconds=_LEASE_SECONDS),
                    episode_import_token=token,
                )
                .returning(PodcastFeed.id)
            )
            await db.commit()
        return _Claim(claimed, token) if claimed is not None else None

    async def _finish_without_episodes(
        self, claim: _Claim, *, interrupted: bool
    ) -> None:
        async with self._session_factory() as db:
            await db.execute(
                update(PodcastFeed)
                .where(
                    PodcastFeed.id == claim.feed_id,
                    PodcastFeed.episode_import_token == claim.token,
                )
                .values(
                    episode_import_status="pending" if interrupted else "failed",
                    episode_import_due_at=self._clock() if interrupted else None,
                    episode_import_token=None,
                )
            )
            await db.commit()

    async def run_next(self) -> bool:
        claim = await self._claim_next()
        if claim is None:
            return False
        try:
            result = await self._runner.refresh_one(
                claim.feed_id,
                reason="initial_import",
                budget=_IMPORT_BUDGET,
                import_token=claim.token,
            )
        except asyncio.CancelledError:
            # Graceful shutdown can resume immediately. A crash still leaves a
            # claim the next owner can take once its bounded lease expires.
            try:
                await self._finish_without_episodes(claim, interrupted=True)
            except Exception as exc:
                logger.warning("Podcast import release failed: %s", type(exc).__name__)
            raise
        if result.status != "refreshed":
            await self._finish_without_episodes(claim, interrupted=False)
        return True

    async def run(self) -> None:
        while True:
            try:
                processed = await self.run_next()
            except Exception as exc:
                logger.warning(
                    "Podcast import iteration failed: %s", type(exc).__name__
                )
                processed = False
            # Respect a rolling deployment's drain boundary between claims.
            await producer_sleep(0 if processed else _POLL_SECONDS)
