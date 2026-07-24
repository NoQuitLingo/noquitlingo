from __future__ import annotations

import asyncio
import logging
import threading
import time
import weakref
from contextlib import asynccontextmanager
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from typing import Any, AsyncContextManager, AsyncIterator, Literal, Protocol

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import load_only

from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.db.upsert import with_for_update_if_supported
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastFeed,
    PodcastFeedSubscription,
)
from app.services.content.podcast.podcast_feed_fetch import (
    BoundedPodcastFeedFetcher,
    FeedFetchError,
)
from app.services.content.podcast.podcast_feed_parser import (
    FeedParseError,
    InProcessPodcastFeedParser,
    PodcastFeedParser,
)
from app.services.core.runtime_diagnostics import (
    ProcessMemorySnapshot,
    capture_process_memory_snapshot,
)

logger = logging.getLogger(__name__)

RefreshStatus = Literal["refreshed", "skipped", "failed"]
# Phase 1 operational guardrails remain internal until production measurements
# justify exposing a smaller reviewed configuration surface.
_MAX_RSS_BODY_BYTES = 32 * 1024 * 1024
_MAX_FEED_ELAPSED_SECONDS = 90.0
_EPISODE_QUERY_BATCH_SIZE = 400
_CIRCUIT_BREAKER_SWAP_GROWTH_BYTES = 32 * 1024 * 1024
_CIRCUIT_BREAKER_MAJOR_FAULT_GROWTH = 8192


@dataclass(frozen=True)
class RefreshBudget:
    max_body_bytes: int = _MAX_RSS_BODY_BYTES
    max_elapsed_seconds: float = _MAX_FEED_ELAPSED_SECONDS


@dataclass(frozen=True)
class FeedRefreshResult:
    feed_id: int
    reason: str
    status: RefreshStatus
    new_episodes: int = 0
    response_bytes: int = 0
    entries: int = 0
    incoming_unique_guids: int = 0
    matched_existing_rows: int = 0
    failure_code: str | None = None
    fetch_ms: float = 0.0
    parse_ms: float = 0.0
    query_ms: float = 0.0
    reconcile_ms: float = 0.0
    commit_ms: float = 0.0
    elapsed_ms: float = 0.0
    rss_before_bytes: int | None = None
    rss_after_bytes: int | None = None
    swap_before_bytes: int | None = None
    swap_after_bytes: int | None = None
    high_water_before_bytes: int | None = None
    high_water_after_bytes: int | None = None
    rss_delta_bytes: int | None = None
    swap_delta_bytes: int | None = None
    high_water_delta_bytes: int | None = None
    minor_fault_delta: int | None = None
    major_fault_delta: int | None = None


@dataclass(frozen=True)
class RefreshRunStats:
    feeds_checked: int
    feeds_refreshed: int
    feeds_skipped: int
    failed_feeds: int
    new_episodes: int
    response_bytes: int
    elapsed_ms: float
    results: tuple[FeedRefreshResult, ...]


@dataclass(frozen=True)
class _FeedSource:
    feed_id: int
    rss_url: str
    last_fetched_at: datetime | None


@dataclass(frozen=True)
class _ReconcileStats:
    new_episodes: int
    incoming_unique_guids: int
    matched_existing_rows: int
    query_ms: float
    reconcile_ms: float
    commit_ms: float
    skipped: bool = False


class FeedRefreshOwnership(Protocol):
    def acquire(self, feed_id: int) -> AsyncContextManager[bool]: ...


_LOCK_REGISTRY: weakref.WeakValueDictionary[int, asyncio.Lock] = (
    weakref.WeakValueDictionary()
)
_LOCK_REGISTRY_GUARD = threading.Lock()


def _in_process_lock(feed_id: int) -> asyncio.Lock:
    with _LOCK_REGISTRY_GUARD:
        lock = _LOCK_REGISTRY.get(feed_id)
        if lock is None:
            lock = asyncio.Lock()
            _LOCK_REGISTRY[feed_id] = lock
        return lock


class InProcessFeedRefreshOwnership:
    """Transitional single-App ownership guard for manual and scheduled refresh."""

    @asynccontextmanager
    async def acquire(self, feed_id: int) -> AsyncIterator[bool]:
        lock = _in_process_lock(feed_id)
        if lock.locked():
            yield False
            return
        await lock.acquire()
        try:
            yield True
        finally:
            lock.release()


def _duration_ms(started: float) -> float:
    return (time.perf_counter() - started) * 1000.0


def _delta(current: int | None, previous: int | None) -> int | None:
    if current is None or previous is None:
        return None
    return current - previous


def _safe_reason(reason: str) -> str:
    normalized = (reason or "").strip().lower()
    if normalized in {"scheduled", "manual", "silent"}:
        return normalized
    return "other"


def _deduplicate_episodes(episodes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    unique: dict[str, dict[str, Any]] = {}
    for episode in episodes:
        raw_guid = episode.get("guid")
        guid = str(raw_guid).strip() if raw_guid is not None else ""
        audio_url = episode.get("audio_url")
        if (
            not guid
            or guid in unique
            or not isinstance(audio_url, str)
            or not audio_url.strip()
        ):
            continue
        normalized = dict(episode)
        normalized["guid"] = guid
        normalized["audio_url"] = audio_url.strip()
        unique[guid] = normalized
    return list(unique.values())


class PodcastFeedRefreshRunner:
    """Bound one feed refresh by one RSS body and fixed Episode batches."""

    def __init__(
        self,
        *,
        session_factory: async_sessionmaker[AsyncSession] | Any | None = None,
        fetcher: BoundedPodcastFeedFetcher | Any | None = None,
        parser: PodcastFeedParser | None = None,
        ownership: FeedRefreshOwnership | None = None,
        clock: Any = utc_now,
        yield_control: Any = None,
    ) -> None:
        if session_factory is None:
            from app.core.db import AsyncSessionLocal

            session_factory = AsyncSessionLocal
        self._session_factory = session_factory
        self._fetcher = fetcher or BoundedPodcastFeedFetcher()
        self._parser = parser or InProcessPodcastFeedParser()
        self._ownership = ownership or InProcessFeedRefreshOwnership()
        self._clock = clock
        self._yield_control = yield_control or self._default_yield

    @staticmethod
    async def _default_yield() -> None:
        await asyncio.sleep(0)

    async def is_subscribed(self, *, user_id: str, feed_id: int) -> bool:
        async with self._session_factory() as db:
            result = await db.execute(
                select(PodcastFeedSubscription.feed_id).where(
                    PodcastFeedSubscription.user_id == user_id,
                    PodcastFeedSubscription.feed_id == feed_id,
                )
            )
            return result.scalar_one_or_none() is not None

    async def parse_url(
        self,
        rss_url: str,
        *,
        budget: RefreshBudget | None = None,
    ) -> dict[str, Any]:
        selected_budget = budget or RefreshBudget()
        async with self._fetcher.client() as client:
            fetched = await self._fetcher.fetch(
                client,
                rss_url,
                max_body_bytes=max(int(selected_budget.max_body_bytes), 1),
            )
        return await self._parser.parse(fetched.body)

    async def refresh_one(
        self,
        feed_id: int,
        *,
        reason: str,
        max_age_seconds: int | None = None,
        budget: RefreshBudget | None = None,
        http_client: Any | None = None,
    ) -> FeedRefreshResult:
        selected_budget = budget or RefreshBudget()
        if http_client is not None:
            return await self._refresh_one_with_client(
                int(feed_id),
                reason=_safe_reason(reason),
                max_age_seconds=max_age_seconds,
                budget=selected_budget,
                http_client=http_client,
            )
        async with self._fetcher.client() as client:
            return await self._refresh_one_with_client(
                int(feed_id),
                reason=_safe_reason(reason),
                max_age_seconds=max_age_seconds,
                budget=selected_budget,
                http_client=client,
            )

    async def _refresh_one_with_client(
        self,
        feed_id: int,
        *,
        reason: str,
        max_age_seconds: int | None,
        budget: RefreshBudget,
        http_client: Any,
    ) -> FeedRefreshResult:
        started = time.perf_counter()
        before = capture_process_memory_snapshot()
        failure: Exception | None = None
        try:
            async with asyncio.timeout(max(float(budget.max_elapsed_seconds), 0.01)):
                async with self._ownership.acquire(feed_id) as acquired:
                    if not acquired:
                        result = FeedRefreshResult(
                            feed_id=feed_id,
                            reason=reason,
                            status="skipped",
                            failure_code="rss_refresh_owned_elsewhere",
                        )
                    else:
                        result = await self._refresh_owned(
                            feed_id,
                            reason=reason,
                            max_age_seconds=max_age_seconds,
                            max_body_bytes=max(int(budget.max_body_bytes), 1),
                            http_client=http_client,
                        )
        except TimeoutError as exc:
            failure = exc
            result = FeedRefreshResult(
                feed_id=feed_id,
                reason=reason,
                status="failed",
                failure_code="rss_refresh_timeout",
            )
        except (FeedFetchError, FeedParseError) as exc:
            failure = exc
            result = FeedRefreshResult(
                feed_id=feed_id,
                reason=reason,
                status="failed",
                failure_code=exc.code,
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            failure = exc
            result = FeedRefreshResult(
                feed_id=feed_id,
                reason=reason,
                status="failed",
                failure_code="rss_refresh_failed",
            )

        after = capture_process_memory_snapshot()
        result = replace(
            result,
            elapsed_ms=_duration_ms(started),
            rss_before_bytes=before.rss_bytes,
            rss_after_bytes=after.rss_bytes,
            swap_before_bytes=before.swap_bytes,
            swap_after_bytes=after.swap_bytes,
            high_water_before_bytes=before.high_water_bytes,
            high_water_after_bytes=after.high_water_bytes,
            rss_delta_bytes=_delta(after.rss_bytes, before.rss_bytes),
            swap_delta_bytes=_delta(after.swap_bytes, before.swap_bytes),
            high_water_delta_bytes=_delta(
                after.high_water_bytes,
                before.high_water_bytes,
            ),
            minor_fault_delta=_delta(after.minor_faults, before.minor_faults),
            major_fault_delta=_delta(after.major_faults, before.major_faults),
        )
        self._log_feed_result(result, failure=failure)
        return result

    async def _refresh_owned(
        self,
        feed_id: int,
        *,
        reason: str,
        max_age_seconds: int | None,
        max_body_bytes: int,
        http_client: Any,
    ) -> FeedRefreshResult:
        source = await self._load_feed_source(feed_id)
        if source is None:
            return FeedRefreshResult(
                feed_id=feed_id,
                reason=reason,
                status="skipped",
                failure_code="rss_feed_not_found",
            )
        if self._is_fresh(source.last_fetched_at, max_age_seconds):
            return FeedRefreshResult(
                feed_id=feed_id,
                reason=reason,
                status="skipped",
                failure_code="rss_feed_fresh",
            )

        fetch_started = time.perf_counter()
        fetched = await self._fetcher.fetch(
            http_client,
            source.rss_url,
            max_body_bytes=max_body_bytes,
        )
        fetch_ms = _duration_ms(fetch_started)

        response_bytes = fetched.response_bytes
        parse_started = time.perf_counter()
        parsed = await self._parser.parse(fetched.body)
        parse_ms = _duration_ms(parse_started)
        del fetched
        episodes = parsed.get("episodes")
        if not isinstance(episodes, list):
            raise FeedParseError(
                "rss_parser_protocol_error",
                "RSS parser omitted its episode list",
            )

        reconcile = await self._reconcile(
            source,
            parsed=parsed,
            max_age_seconds=max_age_seconds,
        )
        if reconcile.skipped:
            return FeedRefreshResult(
                feed_id=feed_id,
                reason=reason,
                status="skipped",
                response_bytes=response_bytes,
                entries=int(parsed.get("source_entry_count") or len(episodes)),
                incoming_unique_guids=reconcile.incoming_unique_guids,
                failure_code="rss_feed_refreshed_concurrently",
                fetch_ms=fetch_ms,
                parse_ms=parse_ms,
                query_ms=reconcile.query_ms,
            )
        return FeedRefreshResult(
            feed_id=feed_id,
            reason=reason,
            status="refreshed",
            new_episodes=reconcile.new_episodes,
            response_bytes=response_bytes,
            entries=int(parsed.get("source_entry_count") or len(episodes)),
            incoming_unique_guids=reconcile.incoming_unique_guids,
            matched_existing_rows=reconcile.matched_existing_rows,
            fetch_ms=fetch_ms,
            parse_ms=parse_ms,
            query_ms=reconcile.query_ms,
            reconcile_ms=reconcile.reconcile_ms,
            commit_ms=reconcile.commit_ms,
        )

    async def _load_feed_source(self, feed_id: int) -> _FeedSource | None:
        async with self._session_factory() as db:
            result = await db.execute(
                select(
                    PodcastFeed.id,
                    PodcastFeed.rss_url,
                    PodcastFeed.last_fetched_at,
                ).where(PodcastFeed.id == feed_id)
            )
            row = result.one_or_none()
            if row is None:
                return None
            return _FeedSource(
                feed_id=int(row.id),
                rss_url=str(row.rss_url),
                last_fetched_at=row.last_fetched_at,
            )

    def _is_fresh(
        self,
        last_fetched_at: datetime | None,
        max_age_seconds: int | None,
    ) -> bool:
        if max_age_seconds is None:
            return False
        last_fetched = ensure_utc_datetime(last_fetched_at)
        if last_fetched is None:
            return False
        cutoff = self._clock() - timedelta(
            seconds=max(int(max_age_seconds), 1)
        )
        return last_fetched >= cutoff

    async def _reconcile(
        self,
        source: _FeedSource,
        *,
        parsed: dict[str, Any],
        max_age_seconds: int | None,
    ) -> _ReconcileStats:
        episodes = _deduplicate_episodes(parsed.get("episodes") or [])
        query_ms = 0.0
        reconcile_ms = 0.0
        matched_existing = 0
        inserted = 0

        async with self._session_factory() as db:
            try:
                query_started = time.perf_counter()
                feed_statement = (
                    select(PodcastFeed)
                    .options(
                        load_only(
                            PodcastFeed.id,
                            PodcastFeed.rss_url,
                            PodcastFeed.image_url,
                            PodcastFeed.episode_count,
                            PodcastFeed.last_fetched_at,
                        )
                    )
                    .where(PodcastFeed.id == source.feed_id)
                )
                feed_statement = with_for_update_if_supported(feed_statement, db)
                feed_result = await db.execute(feed_statement)
                feed = feed_result.scalar_one_or_none()
                query_ms += _duration_ms(query_started)
                if feed is None or feed.rss_url != source.rss_url:
                    await db.rollback()
                    return _ReconcileStats(
                        new_episodes=0,
                        incoming_unique_guids=len(episodes),
                        matched_existing_rows=0,
                        query_ms=query_ms,
                        reconcile_ms=0.0,
                        commit_ms=0.0,
                        skipped=True,
                    )
                if self._is_fresh(feed.last_fetched_at, max_age_seconds):
                    await db.rollback()
                    return _ReconcileStats(
                        new_episodes=0,
                        incoming_unique_guids=len(episodes),
                        matched_existing_rows=0,
                        query_ms=query_ms,
                        reconcile_ms=0.0,
                        commit_ms=0.0,
                        skipped=True,
                    )

                for start in range(0, len(episodes), _EPISODE_QUERY_BATCH_SIZE):
                    batch = episodes[start : start + _EPISODE_QUERY_BATCH_SIZE]
                    guids = [str(item["guid"]) for item in batch]
                    batch_query_started = time.perf_counter()
                    episode_statement = (
                        select(PodcastEpisode)
                        .options(
                            load_only(
                                PodcastEpisode.id,
                                PodcastEpisode.guid,
                                PodcastEpisode.file_size,
                                PodcastEpisode.duration_seconds,
                                PodcastEpisode.chapters,
                                PodcastEpisode.image_url,
                            )
                        )
                        .where(
                            PodcastEpisode.feed_id == source.feed_id,
                            PodcastEpisode.guid.in_(guids),
                        )
                        .order_by(PodcastEpisode.id)
                    )
                    episode_result = await db.execute(episode_statement)
                    existing_by_guid: dict[str, PodcastEpisode] = {}
                    for existing in episode_result.scalars().all():
                        existing_by_guid.setdefault(existing.guid, existing)
                    query_ms += _duration_ms(batch_query_started)

                    reconcile_started = time.perf_counter()
                    for episode_data in batch:
                        guid = str(episode_data["guid"])
                        existing = existing_by_guid.get(guid)
                        if existing is not None:
                            matched_existing += 1
                            existing.file_size = episode_data.get("file_size")
                            existing.chapters = episode_data.get("chapters")
                            existing.duration_seconds = episode_data.get(
                                "duration_seconds"
                            )
                            if episode_data.get("image_url"):
                                existing.image_url = episode_data["image_url"]
                            continue

                        db.add(
                            PodcastEpisode(
                                feed_id=source.feed_id,
                                guid=guid,
                                title=episode_data.get("title")
                                or "Untitled Episode",
                                description=episode_data.get("description"),
                                audio_url=episode_data["audio_url"],
                                file_size=episode_data.get("file_size"),
                                duration_seconds=episode_data.get(
                                    "duration_seconds"
                                ),
                                chapters=episode_data.get("chapters"),
                                image_url=episode_data.get("image_url"),
                                published_at=episode_data.get("published_at"),
                            )
                        )
                        inserted += 1
                    reconcile_ms += _duration_ms(reconcile_started)
                    await self._yield_control()

                reconcile_started = time.perf_counter()
                feed_data = parsed.get("feed") or {}
                image_url = feed_data.get("image_url")
                if isinstance(image_url, str) and image_url.strip():
                    feed.image_url = image_url.strip()
                feed.last_fetched_at = self._clock()
                await db.flush()
                reconcile_ms += _duration_ms(reconcile_started)

                count_query_started = time.perf_counter()
                count_result = await db.execute(
                    select(func.count(PodcastEpisode.id)).where(
                        PodcastEpisode.feed_id == source.feed_id
                    )
                )
                feed.episode_count = int(count_result.scalar_one() or 0)
                query_ms += _duration_ms(count_query_started)

                commit_started = time.perf_counter()
                await db.commit()
                commit_ms = _duration_ms(commit_started)
            except BaseException:
                await db.rollback()
                raise

        return _ReconcileStats(
            new_episodes=inserted,
            incoming_unique_guids=len(episodes),
            matched_existing_rows=matched_existing,
            query_ms=query_ms,
            reconcile_ms=reconcile_ms,
            commit_ms=commit_ms,
        )

    async def select_due_feed_ids(self, *, max_age_seconds: int) -> list[int]:
        max_age = max(int(max_age_seconds), 1)
        cutoff = self._clock() - timedelta(seconds=max_age)
        subscription_exists = (
            select(PodcastFeedSubscription.feed_id)
            .where(PodcastFeedSubscription.feed_id == PodcastFeed.id)
            .exists()
        )
        statement = (
            select(PodcastFeed.id)
            .where(
                subscription_exists,
                or_(
                    PodcastFeed.last_fetched_at.is_(None),
                    PodcastFeed.last_fetched_at < cutoff,
                ),
            )
            .order_by(PodcastFeed.last_fetched_at.asc().nullsfirst(), PodcastFeed.id)
        )
        async with self._session_factory() as db:
            result = await db.execute(statement)
            return [int(feed_id) for feed_id in result.scalars().all()]

    async def run_due(
        self,
        *,
        max_age_seconds: int,
        budget: RefreshBudget | None = None,
    ) -> RefreshRunStats:
        selected_budget = budget or RefreshBudget()
        run_started = time.perf_counter()
        run_memory = capture_process_memory_snapshot()
        feed_ids = await self.select_due_feed_ids(
            max_age_seconds=max_age_seconds
        )
        results: list[FeedRefreshResult] = []

        async with self._fetcher.client() as client:
            for feed_id in feed_ids:
                result = await self.refresh_one(
                    feed_id,
                    reason="scheduled",
                    max_age_seconds=max_age_seconds,
                    budget=selected_budget,
                    http_client=client,
                )
                results.append(result)
                if self._circuit_breaker_tripped(
                    run_memory,
                    capture_process_memory_snapshot(),
                ):
                    logger.warning(
                        "Podcast refresh circuit breaker opened: checked=%s due=%s",
                        len(results),
                        len(feed_ids),
                    )
                    break
                await self._yield_control()

        run_end_memory = capture_process_memory_snapshot()
        stats = RefreshRunStats(
            feeds_checked=len(results),
            feeds_refreshed=sum(item.status == "refreshed" for item in results),
            feeds_skipped=sum(item.status == "skipped" for item in results),
            failed_feeds=sum(item.status == "failed" for item in results),
            new_episodes=sum(item.new_episodes for item in results),
            response_bytes=sum(item.response_bytes for item in results),
            elapsed_ms=_duration_ms(run_started),
            results=tuple(results),
        )
        logger.info(
            "Podcast subscribed feed refresh run: due=%s checked=%s refreshed=%s "
            "skipped=%s failed=%s new_episodes=%s response_bytes=%s "
            "elapsed_ms=%.1f rss_start_bytes=%s rss_peak_bytes=%s rss_end_bytes=%s "
            "swap_start_bytes=%s swap_peak_bytes=%s swap_end_bytes=%s "
            "largest_response_bytes=%s largest_entries=%s "
            "largest_rss_delta_bytes=%s",
            len(feed_ids),
            stats.feeds_checked,
            stats.feeds_refreshed,
            stats.feeds_skipped,
            stats.failed_feeds,
            stats.new_episodes,
            stats.response_bytes,
            stats.elapsed_ms,
            run_memory.rss_bytes,
            max(
                [
                    value
                    for item in results
                    for value in (item.rss_before_bytes, item.rss_after_bytes)
                    if value is not None
                ],
                default=run_memory.rss_bytes,
            ),
            run_end_memory.rss_bytes,
            run_memory.swap_bytes,
            max(
                [
                    value
                    for item in results
                    for value in (item.swap_before_bytes, item.swap_after_bytes)
                    if value is not None
                ],
                default=run_memory.swap_bytes,
            ),
            run_end_memory.swap_bytes,
            max((item.response_bytes for item in results), default=0),
            max((item.entries for item in results), default=0),
            max((item.rss_delta_bytes or 0 for item in results), default=0),
        )
        return stats

    @staticmethod
    def _circuit_breaker_tripped(
        before: ProcessMemorySnapshot,
        after: ProcessMemorySnapshot,
    ) -> bool:
        swap_growth = _delta(after.swap_bytes, before.swap_bytes)
        major_fault_growth = _delta(after.major_faults, before.major_faults)
        return bool(
            (
                swap_growth is not None
                and swap_growth >= _CIRCUIT_BREAKER_SWAP_GROWTH_BYTES
            )
            or (
                major_fault_growth is not None
                and major_fault_growth >= _CIRCUIT_BREAKER_MAJOR_FAULT_GROWTH
            )
        )

    @staticmethod
    def _log_feed_result(
        result: FeedRefreshResult,
        *,
        failure: Exception | None,
    ) -> None:
        log = logger.warning if result.status == "failed" else logger.info
        log(
            "Podcast feed refresh: feed_id=%s reason=%s result=%s "
            "failure_code=%s response_bytes=%s entries=%s unique_guids=%s "
            "matched=%s inserted=%s fetch_ms=%.1f parse_ms=%.1f query_ms=%.1f "
            "reconcile_ms=%.1f commit_ms=%.1f elapsed_ms=%.1f "
            "rss_before_bytes=%s rss_after_bytes=%s rss_delta_bytes=%s "
            "swap_before_bytes=%s swap_after_bytes=%s swap_delta_bytes=%s "
            "hwm_before_bytes=%s hwm_after_bytes=%s hwm_delta_bytes=%s "
            "minor_fault_delta=%s major_fault_delta=%s error_type=%s",
            result.feed_id,
            result.reason,
            result.status,
            result.failure_code,
            result.response_bytes,
            result.entries,
            result.incoming_unique_guids,
            result.matched_existing_rows,
            result.new_episodes,
            result.fetch_ms,
            result.parse_ms,
            result.query_ms,
            result.reconcile_ms,
            result.commit_ms,
            result.elapsed_ms,
            result.rss_before_bytes,
            result.rss_after_bytes,
            result.rss_delta_bytes,
            result.swap_before_bytes,
            result.swap_after_bytes,
            result.swap_delta_bytes,
            result.high_water_before_bytes,
            result.high_water_after_bytes,
            result.high_water_delta_bytes,
            result.minor_fault_delta,
            result.major_fault_delta,
            type(failure).__name__ if failure is not None else None,
        )
