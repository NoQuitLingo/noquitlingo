"""Background download + LRU disk-cache for podcast audio.

Architecture:
- Playback never blocks on download. First play uses passthrough to upstream;
  a background download task fetches the full file to disk independently.
- On cache hit (complete ``.bin`` file exists), the client is served from disk
  with full Range/seek support.
- LRU eviction based on file atime keeps storage under budget.
- Download tasks retry on failure with exponential backoff.

Contrast with the previous ``podcast_proxy_cache_service`` which coupled
playback and download through a single TCP connection + reader Condition locks.
"""

from __future__ import annotations

import asyncio
import logging
from pathlib import Path

from app.config import settings
from app.services.content.podcast.podcast_upstream import (
    BROWSER_USER_AGENT,
    CONTENT_RANGE_TOTAL_RE,
    build_upstream_client,
    content_type_for_audio_url,
    get_header,
    upstream_host,
)
from app.services.content.core.resource_paths import content_paths

logger = logging.getLogger(__name__)

_DOWNLOAD_CHUNK_BYTES = 65536
_PARTIAL_SUFFIX = ".partial"
_BIN_SUFFIX = ".bin"

# Retry config
_DEFAULT_MAX_RETRIES = 4
_DEFAULT_BASE_DELAY = 15.0
_DEFAULT_MAX_DELAY = 300.0


class _DownloadFailed(Exception):
    """Raised when a single download attempt cannot succeed (eg. 4xx/5xx)."""


class PodcastFileStore:
    """Singleton: disk-cache registry + background download orchestration.

    Public API
    ----------
    - ``is_complete(episode_id)`` — fast file-existence check.
    - ``need_download(episode_id, upstream_url)`` — idempotent trigger.
    - ``purge_on_startup()`` — remove orphaned .partial files from previous runs.
    - ``evict_lru(required_bytes)`` — free space via atime-based LRU.
    """

    def __init__(self):
        self._dir: Path = content_paths.podcast_proxy_cache
        self._lock = asyncio.Lock()
        self._download_tasks: dict[int, asyncio.Task] = {}
        self._retries: dict[int, int] = {}
        self._download_byte_reservations: dict[int, int] = {}

    # ------------------------------------------------------------------ public

    def is_complete(self, episode_id: int) -> bool:
        """Return True if the complete cache file exists on disk."""
        return self._bin_path(episode_id).is_file()

    async def need_download(self, episode_id: int, upstream_url: str) -> None:
        """Idempotent trigger: start downloading if not already complete or running."""
        if self.is_complete(episode_id):
            return
        async with self._lock:
            if self.is_complete(episode_id):
                return
            if episode_id in self._download_tasks:
                return
            max_downloads = max(0, settings.PODCAST_PROXY_CACHE_MAX_CONCURRENT_DOWNLOADS)
            if max_downloads <= 0 or len(self._download_tasks) >= max_downloads:
                logger.info(
                    "Podcast cache warm skipped: active_downloads=%s max_downloads=%s",
                    len(self._download_tasks),
                    max_downloads,
                )
                return
            self._retries[episode_id] = 0
            self._download_tasks[episode_id] = asyncio.create_task(
                self._download_loop(episode_id, upstream_url),
                name=f"pcast-dl-{episode_id}",
            )

    def purge_on_startup(self) -> None:
        """Delete .partial files from previous runs. Keep .bin files."""
        try:
            if not self._dir.exists():
                return
            for entry in self._dir.iterdir():
                if entry.name.endswith(_PARTIAL_SUFFIX):
                    try:
                        entry.unlink()
                        logger.info(
                            "Podcast cache purged partial: %s", entry.name
                        )
                    except OSError as exc:
                        logger.warning(
                            "Failed to purge partial %s: %s", entry.name, exc
                        )
        except OSError as exc:
            logger.warning("Podcast cache purge_on_startup failed: %s", exc)

    async def evict_lru(self, required_bytes: int) -> bool:
        """Delete oldest .bin files until ``required_bytes`` are free."""
        async with self._lock:
            return await self._evict_lru_locked(required_bytes)

    # --------------------------------------------------------------- internal

    def _bin_path(self, episode_id: int) -> Path:
        return self._dir / f"{episode_id}{_BIN_SUFFIX}"

    def _partial_path(self, episode_id: int) -> Path:
        return self._dir / f"{episode_id}{_PARTIAL_SUFFIX}"

    @staticmethod
    def _metadata_path(bin_path: Path) -> Path:
        return Path(str(bin_path) + ".meta")

    async def _download_loop(
        self, episode_id: int, upstream_url: str
    ) -> None:
        """Download with retry and exponential backoff.

        ``_download_one`` returns False when warming is intentionally skipped,
        and raises when the attempt should fail or retry.
        """
        host = upstream_host(upstream_url)

        while True:
            exc_info: BaseException | None = None
            failed = False
            cached = False
            try:
                cached = await self._download_one(episode_id, upstream_url)
            except _DownloadFailed as exc:
                # Non-retryable: upstream refuses us. Give up immediately.
                logger.warning(
                    "Podcast cache download failed (non-retryable):"
                    " episode_id=%s host=%s error=%s",
                    episode_id,
                    host,
                    exc,
                )
                failed = True
                exc_info = exc
            except asyncio.CancelledError:
                self._clean_partial(episode_id)
                async with self._lock:
                    self._download_tasks.pop(episode_id, None)
                    self._retries.pop(episode_id, None)
                raise
            except Exception as exc:
                exc_info = exc
                failed = True

            if failed:
                assert exc_info is not None
                async with self._lock:
                    retry_count = self._retries.get(episode_id, 0) + 1
                    self._retries[episode_id] = retry_count

                if isinstance(exc_info, _DownloadFailed) or retry_count > _DEFAULT_MAX_RETRIES:
                    logger.warning(
                        "Podcast cache download exhausted:"
                        " episode_id=%s host=%s retries=%s error=%s",
                        episode_id,
                        host,
                        retry_count,
                        type(exc_info).__name__,
                    )
                    self._clean_partial(episode_id)
                    async with self._lock:
                        self._download_tasks.pop(episode_id, None)
                        self._retries.pop(episode_id, None)
                    return

                delay = min(
                    _DEFAULT_BASE_DELAY * (2 ** (retry_count - 1)),
                    _DEFAULT_MAX_DELAY,
                )
                logger.warning(
                    "Podcast cache download retry %s/%s in %ss:"
                    " episode_id=%s host=%s error=%s",
                    retry_count,
                    _DEFAULT_MAX_RETRIES,
                    delay,
                    episode_id,
                    host,
                    type(exc_info).__name__,
                )
                self._clean_partial(episode_id)
                await asyncio.sleep(delay)
                continue

            if cached:
                logger.info(
                    "Podcast cache download complete: episode_id=%s host=%s",
                    episode_id,
                    host,
                )
            else:
                logger.info(
                    "Podcast cache download skipped: episode_id=%s host=%s",
                    episode_id,
                    host,
                )
            async with self._lock:
                self._download_tasks.pop(episode_id, None)
                self._retries.pop(episode_id, None)
            return

    async def _download_one(
        self, episode_id: int, upstream_url: str
    ) -> bool:
        """Single attempt: stream upstream to .partial, rename on success.

        Raises:
            _DownloadFailed: upstream returned an error status or invalid body size.
            Exception: any network-level error — caller should retry.
        """
        partial_path = self._partial_path(episode_id)
        bin_path = self._bin_path(episode_id)
        meta_path = self._metadata_path(bin_path)

        headers: dict[str, str] = {
            "User-Agent": BROWSER_USER_AGENT,
            "Range": "bytes=0-",
        }
        client = build_upstream_client(upstream_url)
        host = upstream_host(upstream_url)

        logger.info(
            "Podcast cache download start: episode_id=%s host=%s",
            episode_id,
            host,
        )
        try:
            req = client.build_request("GET", upstream_url, headers=headers)
            resp = await client.send(req, stream=True)
            try:
                if resp.status_code >= 400:
                    raise _DownloadFailed(
                        f"Upstream returned {resp.status_code} for"
                        f" episode {episode_id} host={host}"
                    )

                total_size: int | None = None
                if resp.status_code == 206:
                    cr = get_header(resp.headers, "Content-Range")
                    if cr:
                        m = CONTENT_RANGE_TOTAL_RE.match(cr.strip())
                        if m and m.group(1) != "*":
                            total_size = int(m.group(1))
                if total_size is None:
                    raw = get_header(resp.headers, "Content-Length")
                    if raw and raw.isdigit():
                        total_size = int(raw)

                if total_size is None:
                    logger.info(
                        "Podcast cache warm dropped: missing content length"
                        " episode_id=%s host=%s",
                        episode_id,
                        host,
                    )
                    return False

                reserved_bytes = await self._try_reserve_download_bytes(
                    episode_id,
                    total_size,
                )
                if not reserved_bytes:
                    logger.info(
                        "Podcast cache warm dropped: episode_id=%s host=%s"
                        " required_bytes=%s max_bytes=%s",
                        episode_id,
                        host,
                        total_size,
                        settings.PODCAST_PROXY_CACHE_MAX_BYTES,
                    )
                    return False

                try:
                    content_type = (
                        get_header(resp.headers, "Content-Type")
                        or content_type_for_audio_url(upstream_url)
                    )

                    # Stream body to .partial
                    downloaded = 0
                    with partial_path.open("wb") as fp:
                        async for chunk in resp.aiter_bytes(
                            chunk_size=_DOWNLOAD_CHUNK_BYTES
                        ):
                            if not chunk:
                                continue
                            if downloaded + len(chunk) > total_size:
                                partial_path.unlink(missing_ok=True)
                                raise _DownloadFailed(
                                    f"Size mismatch: expected {total_size} got more"
                                    f" than declared for episode {episode_id}"
                                )
                            fp.write(chunk)
                            downloaded += len(chunk)

                    if downloaded != total_size and total_size > 0:
                        partial_path.unlink(missing_ok=True)
                        raise _DownloadFailed(
                            f"Size mismatch: expected {total_size} got"
                            f" {downloaded} for episode {episode_id}"
                        )

                    # Write metadata companion file
                    if content_type:
                        meta_path.write_text(content_type)

                    # Atomic rename: .partial → .bin
                    partial_path.rename(bin_path)
                    logger.info(
                        "Podcast cache download finished: episode_id=%s"
                        " bytes=%s",
                        episode_id,
                        downloaded,
                    )
                    return True
                finally:
                    await self._release_download_byte_reservation(episode_id)
            finally:
                await resp.aclose()
        finally:
            await client.aclose()

    # ----------------------------------------------------------- LRU eviction

    async def _evict_lru_locked(self, required_bytes: int) -> bool:
        """Must be called inside ``self._lock``."""
        current = self._current_usage_locked(exclude_reserved_partials=True)
        reserved = sum(self._download_byte_reservations.values())
        limit = settings.PODCAST_PROXY_CACHE_MAX_BYTES
        if current + reserved + required_bytes <= limit:
            return True

        downloading_ids = set(self._download_tasks.keys())
        entries: list[tuple[float, Path]] = []
        try:
            for entry in self._dir.iterdir():
                if not entry.name.endswith(_BIN_SUFFIX):
                    continue
                try:
                    eid = int(entry.name[: -len(_BIN_SUFFIX)])
                except ValueError:
                    continue
                if eid in downloading_ids:
                    continue
                try:
                    stat = entry.stat()
                except OSError:
                    continue
                entries.append((stat.st_atime, entry))
        except OSError:
            pass

        entries.sort(key=lambda x: x[0])

        to_free = current + reserved + required_bytes - limit
        freed = 0
        for _atime, path in entries:
            try:
                size = path.stat().st_size
            except OSError:
                continue
            try:
                path.unlink()
                meta = self._metadata_path(path)
                meta.unlink(missing_ok=True)
            except OSError as exc:
                logger.warning(
                    "Podcast cache LRU failed to evict %s: %s",
                    path.name,
                    exc,
                )
                continue
            freed += size
            logger.info(
                "Podcast cache LRU evicted: %s bytes=%s",
                path.name,
                size,
            )
            if freed >= to_free:
                break

        return freed >= to_free

    async def _try_reserve_download_bytes(
        self,
        episode_id: int,
        required_bytes: int,
    ) -> bool:
        async with self._lock:
            self._download_byte_reservations.pop(episode_id, None)
            if not await self._evict_lru_locked(required_bytes):
                return False
            self._download_byte_reservations[episode_id] = required_bytes
            return True

    async def _release_download_byte_reservation(self, episode_id: int) -> None:
        async with self._lock:
            self._download_byte_reservations.pop(episode_id, None)

    def _current_usage_locked(
        self,
        *,
        exclude_reserved_partials: bool = False,
    ) -> int:
        total = 0
        try:
            for entry in self._dir.iterdir():
                if not (
                    entry.name.endswith(_BIN_SUFFIX)
                    or entry.name.endswith(_PARTIAL_SUFFIX)
                ):
                    continue
                if exclude_reserved_partials and entry.name.endswith(_PARTIAL_SUFFIX):
                    try:
                        episode_id = int(entry.name[: -len(_PARTIAL_SUFFIX)])
                    except ValueError:
                        episode_id = None
                    if episode_id in self._download_byte_reservations:
                        continue
                try:
                    total += entry.stat().st_size
                except OSError:
                    continue
        except OSError:
            pass
        return total

    def _clean_partial(self, episode_id: int) -> None:
        p = self._partial_path(episode_id)
        try:
            p.unlink()
        except FileNotFoundError:
            pass
        except OSError as exc:
            logger.warning(
                "Failed to clean partial %s: %s", p.name, exc
            )


podcast_file_store = PodcastFileStore()
