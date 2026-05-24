"""Per-episode read-ahead disk cache for podcast audio proxy.

Architecture:
- One `EpisodeCache` per active episode_id, registered in the singleton.
- A single background `prefetch_task` opens a long-lived `Range: bytes=0-`
  request upstream and streams the full file to disk monotonically.
- Many concurrent reader generators tail the same file. When a reader
  catches up to `downloaded_bytes`, it awaits on a shared `asyncio.Condition`
  that the prefetcher notifies on every chunk written.
- When the prefetcher finishes (`state == "complete"`) and the last reader
  closes its handle (`readers == 0`), the file is deleted and the entry
  is removed from the registry. The "complete-then-delete" policy from
  the user-approved plan.

Admission is gated by `PODCAST_PROXY_CACHE_MAX_BYTES`. When the budget is
exhausted, `get_or_admit` returns None and callers fall back to plain
pass-through streaming.
"""

from __future__ import annotations

import asyncio
import logging
import shutil
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Literal, Optional

from app.config import settings
from app.services.content.podcast_upstream import (
    BROWSER_USER_AGENT,
    CONTENT_RANGE_TOTAL_RE,
    build_upstream_client,
    content_type_for_audio_url,
    get_header,
    upstream_host,
)
from app.services.content.resource_paths import content_paths

logger = logging.getLogger(__name__)

# Match the route's chunk size so reader↔prefetcher cadences line up.
_PREFETCH_CHUNK_BYTES = 65536
_READ_CHUNK_BYTES = 65536

CacheState = Literal["filling", "complete", "failed"]


class EpisodeCache:
    """State + coordination for a single episode's disk cache.

    Instances are created by `PodcastProxyCache.get_or_admit` and are not
    meant to be constructed directly. All mutating operations on
    `downloaded_bytes` / `state` are guarded by the cache's `Condition`.
    """

    def __init__(
        self,
        *,
        episode_id: int,
        upstream_url: str,
        file_path: Path,
        seek_passthrough_bytes: int,
        on_release: "callable[[EpisodeCache], None]",
    ):
        self.episode_id = episode_id
        self.upstream_url = upstream_url
        self.file_path = file_path
        self.total_size: Optional[int] = None
        self.content_type: Optional[str] = None
        self.downloaded_bytes: int = 0
        self.state: CacheState = "filling"
        self._readers: int = 0
        self._condition = asyncio.Condition()
        self._metadata_event = asyncio.Event()
        self._seek_passthrough_bytes = seek_passthrough_bytes
        self._on_release = on_release
        self._released = False
        self.prefetch_task: Optional[asyncio.Task] = None

    # --- metadata waiters ---------------------------------------------------

    async def wait_for_metadata(self) -> bool:
        """Block until `total_size` is known or prefetcher fails.

        Returns True if metadata is available, False if the prefetcher
        failed before resolving it.
        """
        await self._metadata_event.wait()
        return self.total_size is not None and self.state != "failed"

    # --- reader API ---------------------------------------------------------

    def should_passthrough_seek(self, start: int) -> bool:
        if start <= self.downloaded_bytes:
            return False
        return start - self.downloaded_bytes > self._seek_passthrough_bytes

    async def iter_range(
        self, start: int, end_inclusive: int
    ) -> AsyncIterator[bytes]:
        """Stream bytes [start, end_inclusive] from the cache file.

        Waits on `_condition` when the reader catches up to the prefetcher.
        Raises IOError if the prefetcher fails before producing the
        requested range.
        """
        position = start
        target = end_inclusive + 1
        # Reader uses its own file descriptor in non-blocking mode via
        # async-friendly read-through-thread; positional reads via os.pread
        # would be ideal but Path.open + run_in_executor keeps this simple
        # and the chunks are large enough that the overhead is negligible.
        with self.file_path.open("rb") as fp:
            while position < target:
                # Wait if we've caught up to the prefetcher.
                async with self._condition:
                    while (
                        position >= self.downloaded_bytes
                        and self.state == "filling"
                    ):
                        await self._condition.wait()
                    available = self.downloaded_bytes
                    state = self.state
                if state == "failed" and position >= available:
                    raise IOError(
                        f"Podcast proxy cache failed before reader reached"
                        f" byte {position} (episode {self.episode_id})"
                    )
                # available may have grown past `target` — clamp.
                read_until = min(target, available)
                if read_until <= position:
                    # state must be "complete" with no more bytes coming.
                    return
                fp.seek(position)
                while position < read_until:
                    chunk_size = min(_READ_CHUNK_BYTES, read_until - position)
                    chunk = fp.read(chunk_size)
                    if not chunk:
                        break
                    position += len(chunk)
                    yield chunk

    async def _release_reader(self) -> None:
        async with self._condition:
            if self._readers > 0:
                self._readers -= 1
            should_release = (
                self._readers == 0
                and self.state in ("complete", "failed")
                and not self._released
            )
            if should_release:
                self._released = True
        if should_release:
            self._on_release(self)

    # --- prefetcher-only API ------------------------------------------------

    async def _set_metadata(self, total_size: int, content_type: str) -> None:
        async with self._condition:
            self.total_size = total_size
            self.content_type = content_type
        self._metadata_event.set()

    async def _record_chunk(self, chunk_len: int) -> None:
        async with self._condition:
            self.downloaded_bytes += chunk_len
            self._condition.notify_all()

    async def _mark_complete(self) -> None:
        async with self._condition:
            self.state = "complete"
            if self.total_size is None:
                # Possible if upstream returned 200 with no Content-Length.
                self.total_size = self.downloaded_bytes
            self._condition.notify_all()
            should_release = self._readers == 0 and not self._released
            if should_release:
                self._released = True
        if not self._metadata_event.is_set():
            self._metadata_event.set()
        if should_release:
            self._on_release(self)

    async def _mark_failed(self) -> None:
        async with self._condition:
            self.state = "failed"
            self._condition.notify_all()
            should_release = self._readers == 0 and not self._released
            if should_release:
                self._released = True
        if not self._metadata_event.is_set():
            # Unblock any wait_for_metadata callers — they'll observe state.
            self._metadata_event.set()
        if should_release:
            self._on_release(self)


class EpisodeCacheReader:
    """Per-request handle that decrements the cache's reader refcount on close."""

    def __init__(self, cache: EpisodeCache):
        self._cache = cache
        self._closed = False

    @property
    def cache(self) -> EpisodeCache:
        return self._cache

    async def close(self) -> None:
        if self._closed:
            return
        self._closed = True
        await self._cache._release_reader()


class PodcastProxyCache:
    """Singleton registry of `EpisodeCache` instances."""

    def __init__(self):
        self._caches: dict[int, EpisodeCache] = {}
        self._admission_lock = asyncio.Lock()
        self._dir: Path = content_paths.podcast_proxy_cache

    # --- public API ---------------------------------------------------------

    async def acquire(
        self, *, episode_id: int, upstream_url: str
    ) -> Optional["EpisodeCacheReader"]:
        """Atomically admit-or-attach plus open a reader (refcount 1).

        Returns None when admission is refused (cache budget exhausted).
        The caller must close the returned reader exactly once — typically
        inside the streaming generator's `finally`, or before returning a
        pass-through response when the caller decides not to use the cache.

        Bundling admission and reader-open under one lock prevents the race
        where a tiny episode's prefetcher completes and triggers cleanup
        before the caller can open its first reader.
        """
        async with self._admission_lock:
            cache = self._caches.get(episode_id)
            if cache is None:
                if not self._budget_allows():
                    used = self._current_disk_usage()
                    logger.warning(
                        "Podcast proxy cache admission refused:"
                        " episode_id=%s used_bytes=%s limit=%s",
                        episode_id,
                        used,
                        settings.PODCAST_PROXY_CACHE_MAX_BYTES,
                    )
                    return None

                cache = EpisodeCache(
                    episode_id=episode_id,
                    upstream_url=upstream_url,
                    file_path=self._dir / f"{episode_id}.bin",
                    seek_passthrough_bytes=(
                        settings.PODCAST_PROXY_CACHE_SEEK_PASSTHROUGH_BYTES
                    ),
                    on_release=self._release,
                )
                try:
                    cache.file_path.unlink()
                except FileNotFoundError:
                    pass
                cache.file_path.touch()
                self._caches[episode_id] = cache
                cache.prefetch_task = asyncio.create_task(
                    self._run_prefetch(cache),
                    name=f"podcast-proxy-prefetch-{episode_id}",
                )

            # Increment refcount under the admission lock so the prefetcher
            # cannot release the cache before this caller's reader is live.
            async with cache._condition:
                cache._readers += 1
            return EpisodeCacheReader(cache)

    def purge_on_startup(self) -> None:
        """Wipe leftover cache files from previous process runs.

        In-memory state is gone, so any `.bin` files on disk are orphans.
        Safe to call before the first request lands.
        """
        try:
            if self._dir.exists():
                for entry in self._dir.iterdir():
                    try:
                        if entry.is_file():
                            entry.unlink()
                        elif entry.is_dir():
                            shutil.rmtree(entry, ignore_errors=True)
                    except OSError as exc:
                        logger.warning(
                            "Failed to remove podcast proxy cache entry"
                            " %s: %s",
                            entry,
                            exc,
                        )
            else:
                self._dir.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            logger.warning(
                "Podcast proxy cache purge_on_startup failed: %s", exc
            )

    # --- internals ----------------------------------------------------------

    def _budget_allows(self) -> bool:
        return self._current_disk_usage() < settings.PODCAST_PROXY_CACHE_MAX_BYTES

    def _current_disk_usage(self) -> int:
        total = 0
        try:
            for entry in self._dir.iterdir():
                if entry.is_file():
                    try:
                        total += entry.stat().st_size
                    except OSError:
                        continue
        except OSError:
            return 0
        return total

    def _release(self, cache: EpisodeCache) -> None:
        # Schedule cleanup in background so we don't block callers from
        # `notify_all` paths.
        asyncio.create_task(
            self._cleanup(cache),
            name=f"podcast-proxy-cleanup-{cache.episode_id}",
        )

    async def _cleanup(self, cache: EpisodeCache) -> None:
        async with self._admission_lock:
            current = self._caches.get(cache.episode_id)
            if current is cache:
                self._caches.pop(cache.episode_id, None)
        try:
            cache.file_path.unlink()
        except FileNotFoundError:
            pass
        except OSError as exc:
            logger.warning(
                "Failed to delete podcast proxy cache file %s: %s",
                cache.file_path,
                exc,
            )
        logger.info(
            "Podcast proxy cache evicted: episode_id=%s state=%s"
            " downloaded_bytes=%s",
            cache.episode_id,
            cache.state,
            cache.downloaded_bytes,
        )

    async def _run_prefetch(self, cache: EpisodeCache) -> None:
        episode_id = cache.episode_id
        audio_url = cache.upstream_url
        headers = {
            "User-Agent": BROWSER_USER_AGENT,
            # Match the route's "always send Range upstream" pattern —
            # CloudFront via SOCKS5 refuses no-Range requests.
            "Range": "bytes=0-",
        }
        client = build_upstream_client(audio_url)
        host = upstream_host(audio_url)
        logger.info(
            "Podcast proxy cache prefetch start: episode_id=%s host=%s",
            episode_id,
            host,
        )
        try:
            req = client.build_request("GET", audio_url, headers=headers)
            response = await client.send(req, stream=True)
            try:
                if response.status_code >= 400:
                    logger.warning(
                        "Podcast proxy cache prefetch upstream %s:"
                        " episode_id=%s host=%s",
                        response.status_code,
                        episode_id,
                        host,
                    )
                    await cache._mark_failed()
                    return

                total_size: Optional[int] = None
                if response.status_code == 206:
                    content_range = get_header(response.headers, "Content-Range")
                    if content_range:
                        match = CONTENT_RANGE_TOTAL_RE.match(
                            content_range.strip()
                        )
                        if match and match.group(1) != "*":
                            total_size = int(match.group(1))
                if total_size is None:
                    raw_len = get_header(response.headers, "Content-Length")
                    if raw_len and raw_len.isdigit():
                        total_size = int(raw_len)

                content_type = (
                    get_header(response.headers, "Content-Type")
                    or content_type_for_audio_url(audio_url)
                )

                if total_size is None:
                    # Upstream gave us no length — we'll still stream and
                    # mark complete when the body ends, but downstream
                    # callers won't be able to advertise Content-Length.
                    # That breaks ExoPlayer seek behavior, so fail and let
                    # the route pass through to upstream directly.
                    logger.warning(
                        "Podcast proxy cache prefetch missing length:"
                        " episode_id=%s host=%s",
                        episode_id,
                        host,
                    )
                    await cache._mark_failed()
                    return

                await cache._set_metadata(total_size, content_type)

                # Write streaming body to disk.
                with cache.file_path.open("wb") as fp:
                    async for chunk in response.aiter_bytes(
                        chunk_size=_PREFETCH_CHUNK_BYTES
                    ):
                        if not chunk:
                            continue
                        fp.write(chunk)
                        fp.flush()
                        await cache._record_chunk(len(chunk))
                await cache._mark_complete()
                logger.info(
                    "Podcast proxy cache prefetch complete: episode_id=%s"
                    " host=%s bytes=%s",
                    episode_id,
                    host,
                    cache.downloaded_bytes,
                )
            finally:
                await response.aclose()
        except asyncio.CancelledError:
            await cache._mark_failed()
            raise
        except Exception as exc:
            logger.warning(
                "Podcast proxy cache prefetch error: episode_id=%s host=%s"
                " error_type=%s",
                episode_id,
                host,
                type(exc).__name__,
            )
            await cache._mark_failed()
        finally:
            await client.aclose()


podcast_proxy_cache = PodcastProxyCache()
