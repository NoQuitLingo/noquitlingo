"""Durable, bounded acquisition of immutable RSS audiobook audio assets."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, replace
from datetime import timedelta
import os
from pathlib import Path
import shutil
import uuid

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app.config import settings
from app.core.datetime_utils import ensure_utc_datetime, utc_now
from app.core.db import AsyncSessionFactory, open_async_session
from app.models.orm import (
    AudiobookAudioAsset,
    AudiobookAudioSource,
    AudiobookPreparedTranscript,
)
from app.services.content.audiobook.feed_module import RssAudiobookTrackSource
from app.services.content.audiobook.remote_media import (
    RemoteMediaChangedError,
    RemoteMediaTooLargeError,
    download_remote_audio,
)
from app.services.content.core.resource_paths import content_paths

from app.services.transcription.job_limiter import BoundedJobLimiter

_ACQUISITION_LIMITER = BoundedJobLimiter(
    max_concurrent=settings.AUDIOBOOK_RSS_ACQUISITION_CONCURRENCY,
    max_queued=settings.AUDIOBOOK_RSS_ACQUISITION_MAX_QUEUED,
)
_POLL_SECONDS = 0.25


class AudiobookAudioAssetError(RuntimeError):
    def __init__(self, code: str, message: str, *, retryable: bool = False) -> None:
        super().__init__(message)
        self.code = code
        self.retryable = retryable


@dataclass(frozen=True, slots=True)
class PreparedAudiobookAudio:
    asset_id: str
    book_id: str
    track_id: str
    source_revision: str
    media_revision: str
    path: Path
    byte_size: int
    content_type: str


class AudiobookAudioAssetService:
    """Owns acquisition leases and exact-byte identity for remote chapters."""

    def __init__(self, session_factory: AsyncSessionFactory) -> None:
        self._session_factory = session_factory

    async def ready_for_source(
        self, *, book_id: str, track_id: str, source_revision: str
    ) -> PreparedAudiobookAudio | None:
        async with open_async_session(self._session_factory) as db:
            asset = await db.scalar(
                select(AudiobookAudioAsset)
                .join(AudiobookAudioSource)
                .where(
                    AudiobookAudioSource.book_id == book_id,
                    AudiobookAudioSource.track_id == track_id,
                    AudiobookAudioSource.source_revision == source_revision,
                    AudiobookAudioAsset.status == "ready",
                )
                .order_by(AudiobookAudioAsset.created_at.desc())
            )
        ready = await self._project_ready(asset)
        if ready is not None:
            await self.touch(ready.asset_id)
            return replace(ready, source_revision=source_revision)
        return None

    async def ready_for_revision(
        self, *, book_id: str, track_id: str, media_revision: str
    ) -> PreparedAudiobookAudio | None:
        async with open_async_session(self._session_factory) as db:
            asset = await db.scalar(
                select(AudiobookAudioAsset).where(
                    AudiobookAudioAsset.book_id == book_id,
                    AudiobookAudioAsset.track_id == track_id,
                    AudiobookAudioAsset.media_revision == media_revision,
                    AudiobookAudioAsset.status == "ready",
                )
            )
        ready = await self._project_ready(asset)
        if ready is not None:
            await self.touch(ready.asset_id)
        return ready

    async def prepare(
        self,
        source: RssAudiobookTrackSource,
        *,
        force: bool = False,
    ) -> PreparedAudiobookAudio:
        if source.media_revision is None:
            raise AudiobookAudioAssetError(
                "audiobook_audio_revision_missing",
                "The chapter does not have a verified source revision.",
            )
        if source.content_length is not None and (
            source.content_length > settings.AUDIOBOOK_RSS_AUDIO_MAX_BYTES
        ):
            raise AudiobookAudioAssetError(
                "audiobook_audio_too_large",
                "The chapter exceeds the configured download limit.",
            )
        if not force:
            ready = await self.ready_for_source(
                book_id=source.book_id,
                track_id=source.track_id,
                source_revision=source.media_revision,
            )
            if ready is not None:
                return ready

        reservation = _ACQUISITION_LIMITER.try_reserve()
        if reservation is None:
            raise AudiobookAudioAssetError(
                "audiobook_audio_busy",
                "Audio preparation is busy. Try again later.",
                retryable=True,
            )
        try:
            try:
                async with asyncio.timeout(
                    settings.AUDIOBOOK_RSS_ACQUISITION_QUEUE_TIMEOUT_SECONDS
                ):
                    await reservation.wait_for_start()
            except TimeoutError as error:
                raise AudiobookAudioAssetError(
                    "audiobook_audio_busy",
                    "Audio preparation is busy. Try again later.",
                    retryable=True,
                ) from error
            # Queued requests hold neither a database transaction nor a lease.
            if not force:
                ready = await self.ready_for_source(
                    book_id=source.book_id,
                    track_id=source.track_id,
                    source_revision=source.media_revision,
                )
                if ready is not None:
                    return ready
            return await self._prepare_admitted(source)
        finally:
            await reservation.release()

    async def _prepare_admitted(
        self, source: RssAudiobookTrackSource
    ) -> PreparedAudiobookAudio:
        assert source.media_revision is not None
        asset_id, lease_token, owns_lease = await self._claim(source)
        if not owns_lease:
            return await self._wait_for_asset(asset_id)

        suffix = self._audio_suffix(source)
        root = content_paths.rss_audiobook_audio.resolve()
        staging = (root / source.track_id / source.media_revision).resolve()
        if not staging.is_relative_to(root):
            await self._fail(asset_id, lease_token, "invalid_storage_path")
            raise AudiobookAudioAssetError(
                "audiobook_audio_storage_failed", "Audio storage path is invalid."
            )
        staging.mkdir(parents=True, exist_ok=True)
        temporary_path = staging / f".{asset_id}{suffix}.partial"

        try:
            await self._check_budget(source.content_length)
            async with asyncio.timeout(
                settings.AUDIOBOOK_RSS_ACQUISITION_LEASE_SECONDS
            ):
                downloaded = await download_remote_audio(
                    upstream_url=source.enclosure_url,
                    resource_id=source.track_id,
                    expected_revision=source.media_revision,
                    destination=temporary_path,
                    max_bytes=settings.AUDIOBOOK_RSS_AUDIO_MAX_BYTES,
                )
            final_path = staging / f"{downloaded.sha256}{suffix}"
            owns_final_path = final_path == downloaded.path
            if final_path != downloaded.path:
                if final_path.is_file():
                    owns_final_path = False
                    await run_in_threadpool(downloaded.path.unlink, missing_ok=True)
                else:
                    await run_in_threadpool(os.replace, downloaded.path, final_path)
                    owns_final_path = True
            try:
                return await self._complete(
                    asset_id=asset_id,
                    lease_token=lease_token,
                    media_revision=downloaded.sha256,
                    path=final_path,
                    byte_size=downloaded.byte_size,
                    content_type=downloaded.content_type,
                )
            except Exception:
                if owns_final_path:
                    await run_in_threadpool(final_path.unlink, missing_ok=True)
                    await run_in_threadpool(
                        self._remove_empty_parents, final_path.parent
                    )
                raise
        except RemoteMediaChangedError as error:
            await self._fail(asset_id, lease_token, "upstream_changed")
            raise AudiobookAudioAssetError(
                "audiobook_audio_changed",
                "The chapter changed while it was being prepared.",
                retryable=True,
            ) from error
        except RemoteMediaTooLargeError as error:
            await self._fail(asset_id, lease_token, "too_large")
            raise AudiobookAudioAssetError(
                "audiobook_audio_too_large",
                "The chapter exceeds the configured download limit.",
            ) from error
        except AudiobookAudioAssetError:
            await self._fail(asset_id, lease_token, "budget_exceeded")
            raise
        except BaseException:
            await self._fail(asset_id, lease_token, "acquisition_failed")
            raise
        finally:
            await run_in_threadpool(temporary_path.unlink, missing_ok=True)

    async def touch(self, asset_id: str) -> None:
        async with open_async_session(self._session_factory) as db:
            asset = await db.get(AudiobookAudioAsset, asset_id)
            if asset is None or asset.status != "ready":
                return
            asset.last_used_at = utc_now()
            asset.updated_at = utc_now()
            await db.commit()

    async def _claim(self, source: RssAudiobookTrackSource) -> tuple[str, str, bool]:
        assert source.media_revision is not None
        now = utc_now()
        lease_token = uuid.uuid4().hex
        lease_expires = now + timedelta(
            seconds=settings.AUDIOBOOK_RSS_ACQUISITION_LEASE_SECONDS
        )
        async with open_async_session(self._session_factory) as db:
            active = await db.scalar(
                select(AudiobookAudioAsset).where(
                    AudiobookAudioAsset.book_id == source.book_id,
                    AudiobookAudioAsset.track_id == source.track_id,
                    AudiobookAudioAsset.source_revision == source.media_revision,
                    AudiobookAudioAsset.status == "preparing",
                )
            )
            if active is not None:
                expires = ensure_utc_datetime(active.lease_expires_at)
                if expires is not None and expires > now:
                    return active.id, active.lease_token or "", False
                active.status = "failed"
                active.failure_code = "lease_expired"
                active.lease_token = None
                active.lease_expires_at = None
                active.updated_at = now
                await db.flush()

            asset = AudiobookAudioAsset(
                book_id=source.book_id,
                track_id=source.track_id,
                source_revision=source.media_revision,
                status="preparing",
                lease_token=lease_token,
                lease_expires_at=lease_expires,
                content_type=source.content_type,
                updated_at=now,
            )
            db.add(asset)
            try:
                await db.commit()
            except IntegrityError:
                await db.rollback()
                winner = await db.scalar(
                    select(AudiobookAudioAsset).where(
                        AudiobookAudioAsset.book_id == source.book_id,
                        AudiobookAudioAsset.track_id == source.track_id,
                        AudiobookAudioAsset.source_revision == source.media_revision,
                        AudiobookAudioAsset.status == "preparing",
                    )
                )
                if winner is None:
                    raise
                return winner.id, winner.lease_token or "", False
            return asset.id, lease_token, True

    async def _wait_for_asset(self, asset_id: str) -> PreparedAudiobookAudio:
        deadline = asyncio.get_running_loop().time() + (
            settings.AUDIOBOOK_RSS_ACQUISITION_LEASE_SECONDS + 5
        )
        while asyncio.get_running_loop().time() < deadline:
            async with open_async_session(self._session_factory) as db:
                asset = await db.get(AudiobookAudioAsset, asset_id)
            ready = await self._project_ready(asset)
            if ready is not None:
                return ready
            if asset is not None and asset.failure_code == "duplicate_revision":
                ready = await self.ready_for_source(
                    book_id=asset.book_id,
                    track_id=asset.track_id,
                    source_revision=asset.source_revision,
                )
                if ready is not None:
                    return ready
            if asset is None or asset.status == "failed":
                raise AudiobookAudioAssetError(
                    "audiobook_audio_preparation_failed",
                    "The chapter could not be prepared.",
                    retryable=True,
                )
            await asyncio.sleep(_POLL_SECONDS)
        raise AudiobookAudioAssetError(
            "audiobook_audio_preparation_timeout",
            "Preparing the chapter timed out.",
            retryable=True,
        )

    async def _complete(
        self,
        *,
        asset_id: str,
        lease_token: str,
        media_revision: str,
        path: Path,
        byte_size: int,
        content_type: str,
    ) -> PreparedAudiobookAudio:
        relative = self._relative_storage_key(path)
        # Competing source revisions can discover identical bytes concurrently.
        # The exact-revision unique index chooses a winner; retry to associate
        # the losing source with that winner, rather than failing its download.
        for attempt in range(2):
            try:
                selected, source_revision = await self._record_completion(
                    asset_id=asset_id,
                    lease_token=lease_token,
                    media_revision=media_revision,
                    storage_key=relative,
                    byte_size=byte_size,
                    content_type=content_type,
                )
                break
            except IntegrityError:
                if attempt:
                    raise
        projected = await self._project_ready(selected)
        if projected is None:
            raise AudiobookAudioAssetError(
                "audiobook_audio_storage_failed", "The prepared chapter is unavailable."
            )
        if path.resolve() != projected.path.resolve():
            await run_in_threadpool(path.unlink, missing_ok=True)
            await run_in_threadpool(self._remove_empty_parents, path.parent)
        return replace(projected, source_revision=source_revision)

    async def _record_completion(
        self,
        *,
        asset_id: str,
        lease_token: str,
        media_revision: str,
        storage_key: str,
        byte_size: int,
        content_type: str,
    ) -> tuple[AudiobookAudioAsset, str]:
        now = utc_now()
        async with open_async_session(self._session_factory) as db:
            asset = await db.scalar(
                select(AudiobookAudioAsset)
                .where(AudiobookAudioAsset.id == asset_id)
                .with_for_update()
            )
            if asset is None or asset.status != "preparing":
                raise AudiobookAudioAssetError(
                    "audiobook_audio_lease_lost",
                    "The chapter preparation lease was lost.",
                    retryable=True,
                )
            if asset.lease_token != lease_token:
                raise AudiobookAudioAssetError(
                    "audiobook_audio_lease_lost",
                    "The chapter preparation lease was lost.",
                    retryable=True,
                )
            duplicate = await db.scalar(
                select(AudiobookAudioAsset).where(
                    AudiobookAudioAsset.id != asset_id,
                    AudiobookAudioAsset.book_id == asset.book_id,
                    AudiobookAudioAsset.track_id == asset.track_id,
                    AudiobookAudioAsset.media_revision == media_revision,
                    AudiobookAudioAsset.status == "ready",
                )
            )
            if duplicate is not None:
                asset.status = "failed"
                asset.failure_code = "duplicate_revision"
                asset.lease_token = None
                asset.lease_expires_at = None
                asset.updated_at = now
                selected = duplicate
            else:
                asset.media_revision = media_revision
                asset.status = "ready"
                asset.storage_key = storage_key
                asset.byte_size = byte_size
                asset.content_type = content_type[:160]
                asset.failure_code = None
                asset.lease_token = None
                asset.lease_expires_at = None
                selected = asset
            selected.last_used_at = now
            selected.updated_at = now
            for revision in {selected.source_revision, asset.source_revision}:
                await db.merge(
                    AudiobookAudioSource(
                        book_id=asset.book_id,
                        track_id=asset.track_id,
                        source_revision=revision,
                        audio_asset_id=selected.id,
                    )
                )
            await db.commit()
            return selected, asset.source_revision

    async def _fail(self, asset_id: str, lease_token: str, code: str) -> None:
        async with open_async_session(self._session_factory) as db:
            asset = await db.get(AudiobookAudioAsset, asset_id)
            if (
                asset is None
                or asset.status != "preparing"
                or asset.lease_token != lease_token
            ):
                return
            asset.status = "failed"
            asset.failure_code = code[:80]
            asset.lease_token = None
            asset.lease_expires_at = None
            asset.updated_at = utc_now()
            await db.commit()

    async def _project_ready(
        self, asset: AudiobookAudioAsset | None
    ) -> PreparedAudiobookAudio | None:
        if (
            asset is None
            or asset.status != "ready"
            or not asset.media_revision
            or not asset.storage_key
            or asset.byte_size is None
        ):
            return None
        try:
            path = self._resolve_storage_key(asset.storage_key)
        except ValueError:
            return None
        exists = await run_in_threadpool(path.is_file)
        if not exists:
            return None
        return PreparedAudiobookAudio(
            asset_id=asset.id,
            book_id=asset.book_id,
            track_id=asset.track_id,
            source_revision=asset.source_revision,
            media_revision=asset.media_revision,
            path=path,
            byte_size=asset.byte_size,
            content_type=asset.content_type or "audio/mpeg",
        )

    async def _check_budget(self, expected_bytes: int | None) -> None:
        root = content_paths.rss_audiobook_audio.resolve()
        reserve = expected_bytes or settings.AUDIOBOOK_RSS_AUDIO_MAX_BYTES
        free_bytes = (await run_in_threadpool(shutil.disk_usage, root)).free
        used = await self._ready_bytes()
        reclaim_target = max(
            reserve - free_bytes,
            used + reserve - settings.AUDIOBOOK_RSS_AUDIO_CACHE_MAX_BYTES,
            0,
        )
        if reclaim_target > 0:
            await self._reclaim_unreferenced(reclaim_target)
            free_bytes = (await run_in_threadpool(shutil.disk_usage, root)).free
            used = await self._ready_bytes()
        if reserve > free_bytes:
            raise AudiobookAudioAssetError(
                "audiobook_audio_insufficient_storage",
                "There is not enough backend storage to prepare this chapter.",
            )
        if used + reserve > settings.AUDIOBOOK_RSS_AUDIO_CACHE_MAX_BYTES:
            raise AudiobookAudioAssetError(
                "audiobook_audio_cache_budget_exceeded",
                "The backend audiobook audio cache is full.",
            )

    async def _ready_bytes(self) -> int:
        async with open_async_session(self._session_factory) as db:
            used = await db.scalar(
                select(func.coalesce(func.sum(AudiobookAudioAsset.byte_size), 0)).where(
                    AudiobookAudioAsset.status == "ready",
                    AudiobookAudioAsset.storage_key.is_not(None),
                )
            )
        return int(used or 0)

    async def _reclaim_unreferenced(self, target_bytes: int) -> int:
        """Evict old LRU audio only when no published transcript depends on it."""

        if target_bytes <= 0:
            return 0
        cutoff = utc_now() - timedelta(
            seconds=settings.AUDIOBOOK_RSS_AUDIO_CACHE_MIN_RETENTION_SECONDS
        )
        reclaimed = 0
        storage_keys: list[str] = []
        async with open_async_session(self._session_factory) as db:
            statement = (
                select(AudiobookAudioAsset)
                .where(
                    AudiobookAudioAsset.status == "ready",
                    AudiobookAudioAsset.storage_key.is_not(None),
                    AudiobookAudioAsset.last_used_at.is_not(None),
                    AudiobookAudioAsset.last_used_at <= cutoff,
                    ~select(AudiobookPreparedTranscript.id)
                    .where(
                        AudiobookPreparedTranscript.audio_asset_id
                        == AudiobookAudioAsset.id
                    )
                    .exists(),
                )
                .order_by(
                    AudiobookAudioAsset.last_used_at.asc(),
                    AudiobookAudioAsset.created_at.asc(),
                )
                .limit(1000)
                .with_for_update(skip_locked=True)
            )
            assets = list((await db.scalars(statement)).all())
            now = utc_now()
            for asset in assets:
                if reclaimed >= target_bytes:
                    break
                if asset.storage_key:
                    storage_keys.append(asset.storage_key)
                reclaimed += int(asset.byte_size or 0)
                asset.status = "failed"
                asset.failure_code = "cache_evicted"
                asset.lease_token = None
                asset.lease_expires_at = None
                asset.updated_at = now
            await db.commit()
        for storage_key in storage_keys:
            try:
                path = self._resolve_storage_key(storage_key)
            except ValueError:
                continue
            await run_in_threadpool(path.unlink, missing_ok=True)
            await run_in_threadpool(self._remove_empty_parents, path.parent)
        return reclaimed

    @staticmethod
    def _remove_empty_parents(directory: Path) -> None:
        root = content_paths.rss_audiobook_audio.resolve()
        current = directory.resolve()
        while current != root and current.is_relative_to(root):
            try:
                current.rmdir()
            except OSError:
                break
            current = current.parent

    @staticmethod
    def _audio_suffix(source: RssAudiobookTrackSource) -> str:
        value = (source.content_type or "").lower()
        if "mp4" in value or "m4" in value:
            return ".m4a"
        if "ogg" in value:
            return ".ogg"
        if "wav" in value:
            return ".wav"
        return ".mp3"

    @staticmethod
    def _relative_storage_key(path: Path) -> str:
        root = content_paths.root.resolve()
        resolved = path.resolve(strict=True)
        if not resolved.is_relative_to(root):
            raise ValueError("Audiobook audio escaped content storage")
        return resolved.relative_to(root).as_posix()

    @staticmethod
    def _resolve_storage_key(storage_key: str) -> Path:
        root = content_paths.root.resolve()
        resolved = (root / storage_key).resolve()
        if not resolved.is_relative_to(root):
            raise ValueError("Audiobook audio escaped content storage")
        return resolved
