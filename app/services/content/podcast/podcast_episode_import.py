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
from app.services.core.deployment_runtime import ProducerPaused, producer_wait

logger = logging.getLogger(__name__)
_IMPORT_BUDGET = RefreshBudget()
_LEASE_SECONDS = _IMPORT_BUDGET.max_elapsed_seconds + 15
_IMPORT_SLOTS = 2
_DATABASE_ERROR_RETRY_SECONDS = 5.0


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


class PodcastEpisodeImporter:
    """Run first imports for committed pending feeds, without scanning on an idle timer."""

    def __init__(
        self,
        session_factory: async_sessionmaker[AsyncSession],
        runner: PodcastFeedRefreshRunner,
    ) -> None:
        self._session_factory = session_factory
        self._runner = runner
        self._wake = asyncio.Event()

    def wake(self) -> None:
        """Signal that a pending feed is committed and can be picked up."""
        self._wake.set()

    async def _claim_next(self, active: set[int]) -> tuple[_Claim | None, float | None]:
        pending = PodcastFeed.episode_import_status == "pending"
        due_at = PodcastFeed.episode_import_due_at
        statement = (
            select(PodcastFeed.id, due_at)
            .where(pending, due_at.is_not(None))
            .order_by(due_at, PodcastFeed.id)
            .limit(1)
        )
        if active:
            statement = statement.where(PodcastFeed.id.not_in(active))
        # Close the read before competing for a write, including on SQLite.
        async with self._session_factory() as db:
            row = (await db.execute(statement)).one_or_none()
        if row is None:
            return None, None

        feed_id, next_due = row
        now = utc_now()
        delay = (next_due - now).total_seconds()
        if delay > 0:
            # Recover an unfinished claim at its expiry, not on a poll interval.
            return None, delay

        token = uuid4().hex
        async with self._session_factory() as db:
            claimed = await db.scalar(
                update(PodcastFeed)
                .where(PodcastFeed.id == feed_id, pending, due_at <= now)
                .values(
                    episode_import_due_at=now + timedelta(seconds=_LEASE_SECONDS),
                    episode_import_token=token,
                )
                .returning(PodcastFeed.id)
            )
            await db.commit()
        # Even if we lost this claim, a different pending feed may be due.
        return (_Claim(claimed, token) if claimed is not None else None), 0.0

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
                    episode_import_due_at=utc_now() if interrupted else None,
                    episode_import_token=None,
                )
            )
            await db.commit()

    async def _import(self, claim: _Claim, active: set[int]) -> None:
        try:
            result = await self._runner.refresh_one(
                claim.feed_id,
                reason="initial_import",
                budget=_IMPORT_BUDGET,
                import_token=claim.token,
            )
            if result.status != "refreshed":
                await self._finish_without_episodes(claim, interrupted=False)
        except asyncio.CancelledError:
            # Release on clean shutdown; an abrupt stop falls back to lease expiry.
            try:
                await self._finish_without_episodes(claim, interrupted=True)
            except Exception as exc:
                logger.warning("Podcast import release failed: %s", type(exc).__name__)
            raise
        except Exception as exc:
            logger.warning("Podcast import attempt failed: %s", type(exc).__name__)
        finally:
            active.remove(claim.feed_id)
            self.wake()

    async def run(self) -> None:
        active: set[int] = set()
        delay: float | None = 0.0  # Recover committed work on startup or handoff.
        async with asyncio.TaskGroup() as imports:
            while True:
                try:
                    await producer_wait(self._wake, timeout=delay)
                except ProducerPaused:
                    # Finish admitted imports, without taking any more work.
                    break
                # Clear before the DB read: commits during it signal another pass.
                self._wake.clear()
                if len(active) >= _IMPORT_SLOTS:
                    delay = None
                    continue
                try:
                    claim, delay = await self._claim_next(active)
                except Exception as exc:
                    logger.warning(
                        "Podcast import claim failed: %s", type(exc).__name__
                    )
                    delay = _DATABASE_ERROR_RETRY_SECONDS
                    continue
                if claim is not None:
                    active.add(claim.feed_id)
                    imports.create_task(self._import(claim, active))
