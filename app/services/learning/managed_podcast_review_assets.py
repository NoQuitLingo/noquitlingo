"""Owner-scoped Podcast Asset links over shared immutable managed bytes.

An Asset (not its Clips or Episode) owns the audio reference. This module never
prunes Assets, changes review state, serves legacy paths, or resumes HTTP uploads.
The caller retains its input until save_upload returns, including drained cancel.
"""

from __future__ import annotations

import asyncio
from functools import partial
import math
import re
from typing import BinaryIO
from uuid import uuid4

import anyio
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.core.db import AsyncSessionFactory
from app.db.pragmas import begin_sqlite_write
from app.db.upsert import with_for_update_if_supported
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.models.learning.podcast_review_orm import (
    PodcastReviewClip as Clip,
    PodcastReviewClipAsset as Asset,
)
from app.services.core.managed_byte_response import ManagedByteRead
from app.services.core.managed_files import ManagedFiles, PublishedFile
from app.services.core.managed_storage import ObjectReceipt, StorageError
from app.services.core.observability import ApplicationError
from app.services.core.process_isolation import run_in_fresh_process
from app.services.core.storage_work import drain_task
from app.services.learning.podcast_review_asset_preparation import (
    MAX_UPLOADED_CLIP_BYTES,
    ClipPreparationError,
    PreparedClipAudio,
    prepare_clip,
    stage_clip,
)

CLIP_WORKSPACE_BYTES = 64 * 1024**2
CANONICAL_MIME_TYPE = "audio/mp4"
_OPERATION = re.compile(r"podcast-review-upload:[0-9a-f]{32}")
_DIGEST = re.compile(r"[0-9a-f]{64}")
_UNIQUE_ASSET_KEYS = frozenset(
    {"uq_podcast_review_clip_asset_hash", "uq_podcast_review_clip_asset_source_hash"}
)
_MESSAGES = {
    "clip_not_found": "This Podcast Clip is not available.",
    "asset_not_found": "This Podcast audio is not available.",
    "asset_not_ready": "This Podcast audio is not ready.",
    "upload_conflict": "This Clip already has different audio.",
    "upload_hash_mismatch": "The uploaded audio does not match its checksum.",
    "upload_size_invalid": "Choose nonempty audio no larger than 16 MB.",
    "upload_decode_unsupported": "Choose valid Clip audio.",
    "upload_duration_invalid": "Choose Clip audio no longer than 30 seconds.",
    "upload_duration_mismatch": "The audio does not match the selected Clip duration.",
    "clip_busy": "Clip audio is busy. Try again shortly.",
    "clip_unavailable": "Clip audio is unavailable. Try again shortly.",
    "ffmpeg_unavailable": "Clip audio preparation is unavailable. Try again later.",
    "ffprobe_unavailable": "Clip audio validation is unavailable. Try again later.",
    "normalize_failed": "Clip audio preparation failed. Try again.",
}


def clip_asset_error(
    code: str, status: int = 503, *, retryable: bool = False
) -> ApplicationError:
    """Finite safe HTTP factory. Public codes use the podcast.clip namespace."""
    if code not in _MESSAGES:
        raise ValueError("Unknown Clip asset error code")
    return ApplicationError(
        code=f"podcast.clip.{code}",
        status_code=status,
        safe_message=_MESSAGES[code],
        retryable=retryable,
        headers={"Cache-Control": "private, no-store"},
    )


_UPLOAD_ERRORS = {"podcast.clip." + code.replace("_", "."): code for code in _MESSAGES}


def _safe_error(exc: Exception) -> ApplicationError:
    if isinstance(exc, ApplicationError) and exc.code in _UPLOAD_ERRORS:
        return exc
    if isinstance(exc, ClipPreparationError) and exc.code in _MESSAGES:
        validation = exc.code.startswith("upload_")
        return clip_asset_error(
            exc.code, 422 if validation else 503, retryable=not validation
        )
    # Capacity, IO, native limits/tool availability and SQL failures may be retried,
    # but never transport arbitrary exception messages (including driver SQL).
    return clip_asset_error("clip_unavailable", retryable=True)


async def _finish(operation):
    """Shield/drain checkout, driver initialization, commit/rollback AND exit."""
    with anyio.CancelScope(shield=True):
        task = asyncio.create_task(operation)
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            try:
                await drain_task(task)
            except Exception:
                pass
            raise


async def _write(db: AsyncSession) -> None:
    if db.get_bind().dialect.name == "sqlite":
        await begin_sqlite_write(db)


def _asset_unique_race(exc: IntegrityError) -> bool:
    # asyncpg exposes constraint_name on the wrapped cause; psycopg on diag.
    original = exc.orig
    for error in (original, getattr(original, "__cause__", None)):
        if error is None:
            continue
        name = getattr(error, "constraint_name", None) or getattr(
            getattr(error, "diag", None), "constraint_name", None
        )
        if name in _UNIQUE_ASSET_KEYS:
            return True
    # SQLite reports columns instead of the named constraint. Match exactly;
    # an unrelated FK, CHECK, PK or another domain's uniqueness is NOT a retry.
    return str(original) in {
        "UNIQUE constraint failed: podcast_review_clip_assets.owner_user_id, "
        "podcast_review_clip_assets.sha256",
        "UNIQUE constraint failed: podcast_review_clip_assets.owner_user_id, "
        "podcast_review_clip_assets.source_sha256",
    }


def _expected_duration(clip: Clip) -> float:
    if not all(math.isfinite(v) for v in (clip.start_seconds, clip.end_seconds)):
        raise clip_asset_error("upload_duration_invalid", 422)
    expected = clip.end_seconds - clip.start_seconds
    if not 0 < expected <= 30.001:
        raise clip_asset_error("upload_duration_invalid", 422)
    return expected


def _validate_duration(duration: float, expected: float) -> None:
    if not math.isfinite(duration) or not 0 < duration <= 30.5:
        raise clip_asset_error("upload_duration_invalid", 422)
    if abs(duration - expected) > max(1.25, expected * 0.1):
        raise clip_asset_error("upload_duration_mismatch", 422)


def _check_clip_state(clip: Clip, source_sha256: str) -> None:
    if clip.asset_id is not None:
        if clip.source_sha256 != source_sha256:
            raise clip_asset_error("upload_conflict", 409)
        if clip.status not in {"ready_new", "scheduled"} or clip.ready_at is None:
            raise clip_asset_error("asset_not_ready", 409)
    else:
        if clip.ready_at is not None or clip.status not in {
            "awaiting_upload",
            "upload_failed",
        }:
            raise clip_asset_error("asset_not_ready", 409)
        if clip.origin == "recent_capture":
            # Recent captures freeze the expected source at creation, before
            # any Asset exists. Only those exact bytes may fill the upload slot.
            if clip.source_sha256 != source_sha256:
                raise clip_asset_error("upload_conflict", 409)
        elif clip.source_sha256 is not None:
            # A lost/incomplete Plan asset link still requires repair.
            raise clip_asset_error("asset_not_ready", 409)


class ManagedPodcastReviewAssets:
    def __init__(self, files: ManagedFiles, session_factory: AsyncSessionFactory):
        self.files, self._sessions = files, session_factory
        self._operations: set[asyncio.Task] = set()
        self._uploads = 0
        self._closed = False
        self._shutdown: asyncio.Task | None = None
        self._recovery: asyncio.Task | None = None

    async def _request(self, operation, *, upload: bool = False):
        task = asyncio.create_task(operation)
        self._operations.add(task)
        if upload:
            self._uploads += 1
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            task.cancel()
            with anyio.CancelScope(shield=True):
                try:
                    await drain_task(task)
                except (asyncio.CancelledError, Exception):
                    pass
            raise
        except Exception as exc:
            raise _safe_error(exc) from None
        finally:
            self._operations.discard(task)
            if upload:
                self._uploads -= 1

    async def save_upload(
        self,
        *,
        clip_id: int,
        user_id: str,
        source: BinaryIO,
        declared_source_sha256: str,
    ) -> bool:
        """Return reused; accept at most two upload owners, with no wait queue."""
        if self._closed or self._recovery is not None or self._uploads >= 2:
            raise clip_asset_error("clip_busy", retryable=True)
        return await self._request(
            self._save(clip_id, user_id, source, declared_source_sha256), upload=True
        )

    async def _preflight(self, clip_id: int, user_id: str) -> float:
        async with self._sessions() as db:
            clip = await db.scalar(
                select(Clip).where(Clip.id == clip_id, Clip.user_id == user_id)
            )
            if clip is None:
                raise clip_asset_error("clip_not_found", 404)
            return _expected_duration(clip)

    async def _save(self, clip_id, user_id, source, declared_source_sha256) -> bool:
        expected = await _finish(self._preflight(clip_id, user_id))
        try:
            if self.files.workspaces is None:
                raise StorageError("storage.workspaces_unconfigured")
            async with self.files.workspaces.acquire(CLIP_WORKSPACE_BYTES) as workspace:
                staged = workspace.root / "upload.audio"
                # Staging reads <=64 KiB; account for input/output buffering too.
                with self.files.read_cache.reserve(3 * 64 * 1024):
                    identity = await self.files.work.run(stage_clip, source, staged)
                if (
                    not isinstance(declared_source_sha256, str)
                    or declared_source_sha256.lower() != identity.sha256
                ):
                    raise clip_asset_error("upload_hash_mismatch", 422)
                # Previously validated SOURCE bytes need no native work. This is
                # still final, locked SQL admission, never trust in a declaration.
                reused = await _finish(
                    self._activate(clip_id, user_id, identity.sha256)
                )
                if reused is not None:
                    return reused
                prepared = await run_in_fresh_process(
                    partial(prepare_clip, expected_duration=expected),
                    staged,
                    workspace.root / "clip.m4a",
                    timeout_seconds=180,
                    max_rss_bytes=768 * 1024**2,
                    workspace=workspace,
                )
                _validate_duration(prepared.duration_seconds, expected)
                if (
                    not 0 < prepared.identity.size_bytes <= MAX_UPLOADED_CLIP_BYTES
                    or not _DIGEST.fullmatch(prepared.identity.sha256)
                    or prepared.path not in (staged, workspace.root / "clip.m4a")
                    or (prepared.canonical_direct and prepared.identity != identity)
                ):
                    raise StorageError("storage.integrity_failed")
                # Resolve known canonical mappings before publication can revive
                # a retired byte dedup claim. Known broken Assets fail closed.
                reused = await _finish(
                    self._activate(clip_id, user_id, identity.sha256, prepared)
                )
                if reused is not None:
                    return reused
                operation = f"podcast-review-upload:{uuid4().hex}"
                try:
                    published = await self.files.publish(
                        prepared.path,
                        operation_key=operation,
                        content_type=CANONICAL_MIME_TYPE,
                    )
                    if (
                        published.receipt.size_bytes,
                        published.receipt.sha256,
                    ) != (
                        prepared.identity.size_bytes,
                        prepared.identity.sha256,
                    ):
                        raise StorageError("storage.source_changed")
                    result = await _finish(
                        self._activate(
                            clip_id,
                            user_id,
                            identity.sha256,
                            prepared,
                            published,
                            operation,
                        )
                    )
                    assert result is not None
                    return result
                finally:
                    # publish/native work has drained; an ambiguous SQL commit
                    # must retain any committed Asset reference, never detach it.
                    await _finish(self._abandon(operation))
        except Exception as exc:
            error = _safe_error(exc)
            code = _UPLOAD_ERRORS[error.code]
            # Retain existing persistence vocabulary, not dotted HTTP codes.
            code = {
                "clip_unavailable": "normalize_failed",
                "asset_not_ready": "upload_conflict",
                "asset_not_found": "upload_conflict",
            }.get(code, code)
            await _finish(self._mark_failed(clip_id, user_id, code))
            raise error from None

    async def _find_asset(self, db, user_id, source_sha256, canonical_sha256):
        asset = await db.scalar(
            select(Asset).where(
                Asset.owner_user_id == user_id, Asset.source_sha256 == source_sha256
            )
        )
        if asset is not None or canonical_sha256 is None:
            return asset
        return await db.scalar(
            select(Asset).where(
                Asset.owner_user_id == user_id, Asset.sha256 == canonical_sha256
            )
        )

    async def _activate(
        self,
        clip_id: int,
        user_id: str,
        source_sha256: str,
        prepared: PreparedClipAudio | None = None,
        published: PublishedFile | None = None,
        operation: str | None = None,
    ) -> bool | None:
        for attempt in range(3):
            try:
                async with self._sessions() as db:
                    await _write(db)  # Must precede even provisional checkout.
                    clip = await db.scalar(
                        with_for_update_if_supported(
                            select(Clip).where(
                                Clip.id == clip_id, Clip.user_id == user_id
                            ),
                            db,
                        )
                    )
                    if clip is None:
                        raise clip_asset_error("clip_not_found", 404)
                    _check_clip_state(clip, source_sha256)
                    expected = _expected_duration(clip)
                    asset = (
                        await db.get(Asset, clip.asset_id)
                        if clip.asset_id is not None
                        else await self._find_asset(
                            db,
                            user_id,
                            source_sha256,
                            prepared.identity.sha256 if prepared else None,
                        )
                    )
                    if clip.asset_id is not None and asset is None:
                        raise clip_asset_error("asset_not_ready", 409)
                    if asset is None and published is None:
                        return None
                    ids = {published.object_id} if published else set()
                    if asset is not None:
                        if asset.managed_object_id:
                            ids.add(asset.managed_object_id)
                        reference = await db.scalar(
                            select(ManagedObjectReference.object_id).where(
                                ManagedObjectReference.owner_kind
                                == "podcast_review_audio",
                                ManagedObjectReference.owner_id == str(asset.id),
                                ManagedObjectReference.role == "audio",
                            )
                        )
                        if reference:
                            ids.add(reference)
                    await db.execute(
                        with_for_update_if_supported(
                            select(ManagedObject.id)
                            .where(ManagedObject.id.in_(sorted(ids)))
                            .order_by(ManagedObject.id),
                            db,
                        )
                    )
                    reused = asset is not None
                    if asset is not None:
                        if asset.owner_user_id != user_id:
                            raise clip_asset_error("asset_not_ready", 409)
                        await self._admit_asset(db, asset.id, user_id)
                        # The SELECTED mapping can differ from today's encoder
                        # candidate. Never validate only that discarded candidate.
                        _validate_duration(asset.duration_seconds, expected)
                    else:
                        assert prepared is not None and published is not None
                        _validate_duration(prepared.duration_seconds, expected)
                        asset = Asset(
                            owner_user_id=user_id,
                            source_sha256=source_sha256,
                            sha256=prepared.identity.sha256,
                            managed_object_id=published.object_id,
                            relative_path=None,
                            mime_type=CANONICAL_MIME_TYPE,
                            byte_size=prepared.identity.size_bytes,
                            duration_seconds=prepared.duration_seconds,
                        )
                        db.add(asset)
                        await db.flush()
                        await self.files.attach(
                            db,
                            published.object_id,
                            owner_kind="podcast_review_audio",
                            owner_id=str(asset.id),
                            role="audio",
                        )
                        await db.flush()
                        await self._admit_asset(db, asset.id, user_id)
                    if clip.asset_id is None:
                        clip.asset_id = asset.id
                        # Canonical second-source reuse does NOT change Asset.source.
                        clip.source_sha256 = source_sha256
                        clip.status = "ready_new"
                        clip.ready_at = utc_now()
                        clip.upload_error = None
                        clip.upload_attempts += 1
                    # Ready/scheduled replays leave every review/attempt field alone.
                    await db.flush()
                    if operation is not None:
                        await self.files.release_publication(db, operation)
                    await db.commit()
                    return reused
            except IntegrityError as exc:
                # The context has rolled back the WHOLE transaction. Discover
                # the winner afresh after Clip lock, BEFORE ordered object locks.
                if not _asset_unique_race(exc) or attempt == 2:
                    raise
        raise AssertionError("Unreachable activation retry")

    async def _mark_failed(self, clip_id: int, user_id: str, code: str) -> None:
        async with self._sessions() as db:
            await _write(db)
            clip = await db.scalar(
                with_for_update_if_supported(
                    select(Clip).where(Clip.id == clip_id, Clip.user_id == user_id), db
                )
            )
            if (
                clip is not None
                and clip.asset_id is None
                and clip.ready_at is None
                and clip.status in {"awaiting_upload", "upload_failed"}
            ):
                clip.status = "upload_failed"
                clip.upload_error = code
                clip.upload_attempts += 1
                await db.commit()

    async def _abandon(self, operation: str) -> None:
        async with self._sessions() as db:
            await _write(db)
            await self.files.abandon_publication(db, operation)
            await db.commit()

    async def _admit_asset(self, db, asset_id: int, user_id: str) -> ManagedByteRead:
        row = (
            await db.execute(
                select(
                    Asset.managed_object_id,
                    Asset.relative_path,
                    Asset.mime_type,
                    Asset.sha256,
                    Asset.source_sha256,
                    Asset.byte_size,
                    ManagedObject.state,
                    ManagedObject.sha256.label("object_hash"),
                    ManagedObject.size_bytes,
                    ManagedObject.receipt_json,
                    ManagedObjectReference.object_id.label("reference_id"),
                )
                .outerjoin(ManagedObject, ManagedObject.id == Asset.managed_object_id)
                .outerjoin(
                    ManagedObjectReference,
                    (ManagedObjectReference.owner_kind == "podcast_review_audio")
                    & (ManagedObjectReference.owner_id == str(asset_id))
                    & (ManagedObjectReference.role == "audio"),
                )
                .where(Asset.id == asset_id, Asset.owner_user_id == user_id)
            )
        ).one_or_none()
        if row is None:
            raise clip_asset_error("asset_not_found", 404)
        if (
            not row.managed_object_id
            or row.relative_path is not None
            or row.mime_type != CANONICAL_MIME_TYPE
            or row.state != "ready"
            or row.reference_id != row.managed_object_id
            or type(row.byte_size) is not int
            or not 0 < row.byte_size <= MAX_UPLOADED_CLIP_BYTES
            or not isinstance(row.sha256, str)
            or not _DIGEST.fullmatch(row.sha256)
            or not isinstance(row.source_sha256, str)
            or not _DIGEST.fullmatch(row.source_sha256)
            or (row.size_bytes, row.object_hash) != (row.byte_size, row.sha256)
        ):
            raise clip_asset_error("asset_not_ready", 409)
        try:
            receipt = ObjectReceipt.from_dict(row.receipt_json)
            # A different domain may have published these identical immutable
            # bytes first with another media type. Asset metadata owns the public
            # representation; the shared receipt proves only byte identity.
            if (receipt.size_bytes, receipt.sha256) != (
                row.byte_size,
                row.sha256,
            ):
                raise StorageError("storage.integrity_failed")
        except StorageError:
            raise clip_asset_error("asset_not_ready", 409) from None
        return ManagedByteRead(
            object_id=row.managed_object_id,
            size_bytes=row.byte_size,
            sha256=row.sha256,
            media_type=CANONICAL_MIME_TYPE,
            validator=(
                "podcast-review-audio",
                asset_id,
                user_id,
                row.managed_object_id,
                row.sha256,
                row.byte_size,
                CANONICAL_MIME_TYPE,
            ),
        )

    async def resolve(self, *, asset_id: int, user_id: str) -> ManagedByteRead:
        """Fresh SQL-only admission, required for HEAD/304 as well as GET."""
        if self._closed:
            raise clip_asset_error("clip_unavailable", retryable=True)
        return await self._request(_finish(self._resolve(asset_id, user_id)))

    async def _resolve(self, asset_id: int, user_id: str) -> ManagedByteRead:
        async with self._sessions() as db:
            return await self._admit_asset(db, asset_id, user_id)

    async def recover(self) -> int:
        """Startup only, BEFORE generic recovery; never resume HTTP operations."""
        if self._closed or self._operations or self._recovery is not None:
            raise clip_asset_error("clip_busy", retryable=True)
        self._recovery = asyncio.create_task(self._recover())
        try:
            with anyio.CancelScope(shield=True):
                try:
                    return await asyncio.shield(self._recovery)
                except asyncio.CancelledError:
                    try:
                        await drain_task(self._recovery)
                    except Exception:
                        pass
                    raise
        except Exception as exc:
            raise _safe_error(exc) from None
        finally:
            self._recovery = None

    async def _recover(self) -> int:
        after = None
        released = 0
        while not self._closed:
            async with self._sessions() as db:
                await _write(db)
                query = select(
                    ManagedObjectPublication.operation_key,
                    ManagedObjectPublication.object_id,
                ).where(
                    ManagedObjectPublication.operation_key.startswith(
                        "podcast-review-upload:"
                    ),
                    ManagedObjectPublication.state.in_(("pending", "ready")),
                )
                if after is not None:
                    query = query.where(ManagedObjectPublication.operation_key > after)
                rows = (
                    await db.execute(
                        query.order_by(ManagedObjectPublication.operation_key).limit(
                            128
                        )
                    )
                ).all()
                if not rows:
                    return released
                after = rows[-1].operation_key
                exact = [row for row in rows if _OPERATION.fullmatch(row.operation_key)]
                # Acquire the complete page's objects in one global order before
                # abandon_publication takes its already-owned object lock again.
                ids = sorted({row.object_id for row in exact})
                if ids:
                    await db.execute(
                        with_for_update_if_supported(
                            select(ManagedObject.id)
                            .where(ManagedObject.id.in_(ids))
                            .order_by(ManagedObject.id),
                            db,
                        )
                    )
                for row in exact:
                    await self.files.abandon_publication(db, row.operation_key)
                    released += 1
                await db.commit()
        return released

    async def _stop(self) -> None:
        tasks = list(self._operations)
        for task in tasks:
            task.cancel()
        if self._recovery is not None:
            tasks.append(self._recovery)  # Drain current page, do not start another.
        await asyncio.gather(*tasks, return_exceptions=True)

    async def aclose(self) -> None:
        """Drain domain owners only; the parent closes shared ManagedFiles next."""
        self._closed = True
        if self._shutdown is None:
            self._shutdown = asyncio.create_task(self._stop())
        with anyio.CancelScope(shield=True):
            try:
                await asyncio.shield(self._shutdown)
            except asyncio.CancelledError:
                await drain_task(self._shutdown)
                raise
