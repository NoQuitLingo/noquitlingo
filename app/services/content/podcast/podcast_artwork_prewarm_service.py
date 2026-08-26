from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Iterable
from typing import Awaitable, Callable

logger = logging.getLogger(__name__)

# Media3's pinned default bitmap loader currently gives an artwork request about
# eight seconds.  Prewarm is deliberately shorter so a slow origin cannot turn
# into a user-visible playback wait; the feed artwork remains the fallback.
PODCAST_ARTWORK_PREWARM_TIMEOUT_SECONDS = 6.0
PODCAST_ARTWORK_PREWARM_MAX_CONCURRENCY = 2
PODCAST_ARTWORK_PREWARM_MAX_EPISODES = 30
PODCAST_TRENDING_ARTWORK_PREWARM_MAX_SOURCES = 50

ArtworkLoader = Callable[..., Awaitable[tuple[bytes, str] | None]]


class PodcastArtworkPrewarmCoordinator:
    """Schedule bounded, best-effort thumb generation outside feed refresh."""

    def __init__(
        self,
        *,
        loader: ArtworkLoader | None = None,
        max_concurrency: int = PODCAST_ARTWORK_PREWARM_MAX_CONCURRENCY,
        timeout_seconds: float = PODCAST_ARTWORK_PREWARM_TIMEOUT_SECONDS,
        max_episode_sources: int = PODCAST_ARTWORK_PREWARM_MAX_EPISODES,
    ) -> None:
        self._loader = loader or self._load_thumbnail
        self._semaphore = asyncio.Semaphore(max(int(max_concurrency), 1))
        self._timeout_seconds = max(float(timeout_seconds), 0.1)
        self._max_episode_sources = max(int(max_episode_sources), 0)
        self._active_sources: set[str] = set()
        self._tasks: set[asyncio.Task[None]] = set()

    def schedule(
        self,
        *,
        feed_source_url: str | None = None,
        episode_source_urls: Iterable[str | None] = (),
    ) -> int:
        """Start prewarm tasks and return the number newly scheduled.

        The feed source is inserted first so the fallback cover gets the first
        available worker.  Scheduling itself contains no await and therefore
        cannot delay the caller's feed transaction or playback path.
        """

        sources: list[str] = []
        seen: set[str] = set()

        def add_source(value: str | None) -> None:
            if not isinstance(value, str):
                return
            source = value.strip()
            if not source or source in seen:
                return
            seen.add(source)
            sources.append(source)

        add_source(feed_source_url)
        for value in episode_source_urls:
            if (
                len(sources) - (1 if feed_source_url and feed_source_url.strip() else 0)
                >= self._max_episode_sources
            ):
                break
            add_source(value)

        return self._schedule_sources(sources)

    def schedule_sources(
        self,
        source_urls: Iterable[str | None],
        *,
        max_sources: int,
    ) -> int:
        """Schedule a bounded, deduplicated source batch without Feed semantics."""

        limit = max(int(max_sources), 0)
        sources: list[str] = []
        seen: set[str] = set()
        for value in source_urls:
            if len(sources) >= limit:
                break
            if not isinstance(value, str):
                continue
            source = value.strip()
            if not source or source in seen:
                continue
            seen.add(source)
            sources.append(source)
        return self._schedule_sources(sources)

    def _schedule_sources(self, sources: Iterable[str]) -> int:
        scheduled = 0
        for source_url in sources:
            if source_url in self._active_sources:
                continue
            self._active_sources.add(source_url)
            try:
                task = asyncio.create_task(self._run(source_url))
            except BaseException:
                self._active_sources.discard(source_url)
                raise
            self._tasks.add(task)
            task.add_done_callback(
                lambda completed, source=source_url: self._finish(source, completed)
            )
            scheduled += 1
        return scheduled

    async def wait_for_idle(self) -> None:
        """Wait until tasks currently known to the coordinator have finished."""

        while self._tasks:
            await asyncio.gather(*tuple(self._tasks), return_exceptions=True)

    async def shutdown(self) -> None:
        """Cancel pending prewarm work during application shutdown/tests."""

        tasks = tuple(self._tasks)
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        self._tasks.clear()
        self._active_sources.clear()

    async def _run(self, source_url: str) -> None:
        started = time.perf_counter()
        try:
            async with self._semaphore:
                result = await asyncio.wait_for(
                    self._loader(source_url, variant="thumb"),
                    timeout=self._timeout_seconds,
                )
            logger.info(
                "Podcast artwork prewarm finished: source_host=%s result=%s elapsed_ms=%.1f",
                _safe_host(source_url),
                "ready" if result is not None else "unavailable",
                (time.perf_counter() - started) * 1000,
            )
        except asyncio.CancelledError:
            raise
        except TimeoutError:
            logger.warning(
                "Podcast artwork prewarm timed out: source_host=%s elapsed_ms=%.1f",
                _safe_host(source_url),
                (time.perf_counter() - started) * 1000,
            )
        except Exception as exc:
            logger.warning(
                "Podcast artwork prewarm failed: source_host=%s error_type=%s elapsed_ms=%.1f",
                _safe_host(source_url),
                type(exc).__name__,
                (time.perf_counter() - started) * 1000,
            )

    async def _load_thumbnail(
        self,
        source_url: str,
        *,
        variant: str = "thumb",
    ) -> tuple[bytes, str] | None:
        from app.services.content.podcast.podcast_artwork_cache_service import (
            get_or_create_podcast_artwork_variant,
        )

        return await get_or_create_podcast_artwork_variant(
            source_url,
            variant=variant,
        )

    def _finish(self, source_url: str, task: asyncio.Task[None]) -> None:
        self._active_sources.discard(source_url)
        self._tasks.discard(task)
        if not task.cancelled():
            # _run handles expected failures, but consume an unexpected task
            # exception so fire-and-forget work never produces an unhandled-task
            # warning in the app process.
            try:
                task.exception()
            except Exception:
                pass


def _safe_host(source_url: str) -> str:
    from urllib.parse import urlsplit

    try:
        return urlsplit(source_url).hostname or "unknown"
    except ValueError:
        return "unknown"


podcast_artwork_prewarm_coordinator = PodcastArtworkPrewarmCoordinator()


def schedule_podcast_artwork_prewarm(
    *,
    feed_source_url: str | None = None,
    episode_source_urls: Iterable[str | None] = (),
) -> int:
    return podcast_artwork_prewarm_coordinator.schedule(
        feed_source_url=feed_source_url,
        episode_source_urls=episode_source_urls,
    )


def schedule_podcast_trending_artwork_prewarm(
    source_urls: Iterable[str | None],
) -> int:
    return podcast_artwork_prewarm_coordinator.schedule_sources(
        source_urls,
        max_sources=PODCAST_TRENDING_ARTWORK_PREWARM_MAX_SOURCES,
    )
