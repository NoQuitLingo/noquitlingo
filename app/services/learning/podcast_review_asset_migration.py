"""Explicit offline retained-Asset relocation, never request/startup recovery.

Assets own their bytes even without Clips. A bounded private inventory binds every
activation guard field, exact source identity/bytes, root, target and optional
operator attempt. No normalization, history mutation, inferred ownership, pruning
or original deletion is permitted. Quiescence is the operator's assertion, not a
distributed lock. Failed journals stay terminal; a new reviewed attempt is a new
operation, never a reset of an old one.
"""

from __future__ import annotations

import asyncio
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
import hashlib
import hmac
import json
import math
import os
from pathlib import Path, PurePosixPath
import re
import stat
from uuid import UUID

import anyio
from sqlalchemy import LargeBinary, String, case, cast, func, select

from app.core.db import AsyncSessionFactory, open_async_session
from app.db.pragmas import begin_sqlite_write
from app.db.upsert import with_for_update_if_supported
from app.models.core.managed_storage_orm import ManagedObject, ManagedObjectPublication
from app.models.learning.podcast_review_orm import PodcastReviewClipAsset as Asset
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import FileIdentity, ObjectReceipt, StorageError
from app.services.core.process_isolation import run_in_fresh_process
from app.services.core.storage_work import drain_task
from app.services.learning.podcast_review_asset_preparation import (
    MAX_UPLOADED_CLIP_BYTES,
    ClipPreparationError,
    validate_retained_clip,
)

_INVENTORY_BYTES = 8 * 1024**2
_RECORD_BYTES = 32 * 1024
_WORKSPACE_BYTES = 64 * 1024**2
_DIGEST = re.compile(r"[0-9a-f]{64}")
_MIME = "audio/mp4"
# Bound in SQL BEFORE hydrating unconstrained legacy TEXT (including SQLite's
# dynamically typed numeric columns), then validate the exact retained values.
_LIMITS = {
    "owner_user_id": 1024,
    "source_sha256": 64,
    "sha256": 64,
    "relative_path": 2048,
    "managed_object_id": 32,
    "mime_type": 128,
    "byte_size": 32,
    "duration_seconds": 64,
    "created_at": 64,
}
_CATEGORIES = frozenset({"missing", "invalid", "unsafe", "changed"})
_CODES = _CATEGORIES | {
    "podcast_review_migration.invalid_page_size",
    "podcast_review_migration.invalid_attempt_id",
    "podcast_review_migration.invalid_arguments",
    "podcast_review_migration.approval_required",
    "podcast_review_migration.busy",
    "podcast_review_migration.workspace_required",
    "podcast_review_migration.inventory_too_large",
    "podcast_review_migration.invalid_inventory",
    "podcast_review_migration.inventory_changed",
    "podcast_review_migration.source_changed",
    "podcast_review_migration.publication_failed",
    "podcast_review_migration.operation_failed",
    "podcast_review_migration.database_not_initialized",
    "podcast_review_migration.schema_upgrade_required",
}


class PodcastReviewAssetMigrationError(ValueError):
    """Finite, pickle-safe codes only; no source/native/provider exception text."""

    def __init__(self, code: str):
        if code not in _CODES:
            raise ValueError("Unknown Podcast review migration error code")
        super().__init__(code)
        self.code = code


@dataclass
class MigrationCounts:
    candidates: int = 0
    verified: int = 0
    missing: int = 0
    invalid: int = 0
    unsafe: int = 0
    changed: int = 0
    migrated: int = 0
    failed: int = 0
    remaining: int = 0

    @property
    def blocked(self) -> bool:
        return bool(
            self.missing + self.invalid + self.unsafe + self.changed + self.failed
        )


@dataclass
class MigrationReport:
    fingerprint: str = ""
    counts: MigrationCounts = field(default_factory=MigrationCounts)
    complete: bool = False

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass(frozen=True, repr=False)
class LegacyAsset:
    """Complete immutable row identity; never expose this private inventory."""

    id: int
    owner_user_id: str
    source_sha256: str
    sha256: str
    relative_path: str
    managed_object_id: None
    mime_type: str
    byte_size: int
    duration_seconds: float
    created_at: str


@dataclass(frozen=True, repr=False)
class LegacySnapshot:
    identity: FileIdentity
    signature: tuple[int, ...]
    ancestors: tuple[tuple[int, int], ...]


def _canonical_uuid(value: str) -> bool:
    try:
        return str(UUID(value)) == value
    except (ValueError, AttributeError, TypeError):
        return False


def _within_limit(column, maximum: int, db):
    text_value = cast(column, String)
    allowed = func.length(text_value) <= maximum
    if db.get_bind().dialect.name == "sqlite":
        # SQLite length(TEXT) stops at NUL. Also bound actual stored bytes so a
        # short prefix cannot hide arbitrarily large malformed legacy metadata.
        allowed &= func.length(cast(text_value, LargeBinary)) <= maximum * 4
    return allowed


def _metadata(row) -> LegacyAsset:
    """Project all unchanged-row guard fields, without changing owner semantics."""
    for name, maximum in _LIMITS.items():
        value = getattr(row, name)
        if name == "managed_object_id":
            if value is not None:
                raise PodcastReviewAssetMigrationError("changed")
        elif name not in {"byte_size", "duration_seconds", "created_at"}:
            if not isinstance(value, str) or not 0 < len(value) <= maximum:
                raise PodcastReviewAssetMigrationError("invalid")
    if (
        type(row.id) is not int
        or not -(2**63) <= row.id < 2**63
        or not _DIGEST.fullmatch(row.sha256)
        or not _DIGEST.fullmatch(row.source_sha256)
        or row.mime_type != _MIME
        or type(row.byte_size) is not int
        or not 0 < row.byte_size <= MAX_UPLOADED_CLIP_BYTES
        or type(row.duration_seconds) not in (int, float)
        or not math.isfinite(row.duration_seconds)
        or not 0 < row.duration_seconds <= 30.5
        or not isinstance(row.created_at, datetime)
    ):
        raise PodcastReviewAssetMigrationError("invalid")
    # AppDateTime defines SQLite's naive physical values as UTC, not local time.
    stamp = row.created_at
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    return LegacyAsset(
        row.id,
        row.owner_user_id,
        row.source_sha256,
        row.sha256,
        row.relative_path,
        None,
        row.mime_type,
        row.byte_size,
        float(row.duration_seconds),
        stamp.astimezone(timezone.utc).isoformat(),
    )


def _safe_relative_path(value: str) -> PurePosixPath:
    if (
        not isinstance(value, str)
        or not 0 < len(value) <= _LIMITS["relative_path"]
        or "\\" in value
        or ":" in value
        or any(ord(c) < 32 or ord(c) == 127 for c in value)
    ):
        raise PodcastReviewAssetMigrationError("unsafe")
    path = PurePosixPath(value)
    if (
        path.is_absolute()
        or path.as_posix() != value
        or not path.parts
        or len(path.parts) > 128
        or any(part in {".", ".."} or part.rstrip(" .") != part for part in path.parts)
        or any(
            re.fullmatch(r"con|prn|aux|nul|com[1-9]|lpt[1-9]", part.split(".")[0], re.I)
            for part in path.parts
        )
    ):
        raise PodcastReviewAssetMigrationError("unsafe")
    return path


def _no_links(path: Path) -> tuple[os.stat_result, tuple[tuple[int, int], ...]]:
    ancestors = []
    for part in (*reversed(path.parents), path):
        info = part.lstat()
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
            raise PodcastReviewAssetMigrationError("unsafe")
        if part != path:
            if not stat.S_ISDIR(info.st_mode):
                raise PodcastReviewAssetMigrationError("unsafe")
            ancestors.append((info.st_dev, info.st_ino))
    return info, tuple(ancestors)


def _signature(info: os.stat_result) -> tuple[int, ...]:
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def snapshot_legacy_asset(
    root: Path, asset: LegacyAsset, destination: Path
) -> LegacySnapshot:
    """Stable exact-byte copy/validation ONLY in a fresh owned native workspace."""
    source = root / _safe_relative_path(asset.relative_path)
    try:
        before, ancestors = _no_links(source)
        if not stat.S_ISREG(before.st_mode):
            raise PodcastReviewAssetMigrationError("unsafe")
        if not 0 < before.st_size <= MAX_UPLOADED_CLIP_BYTES:
            raise PodcastReviewAssetMigrationError("invalid")
        if before.st_size != asset.byte_size:
            raise PodcastReviewAssetMigrationError("invalid")
        flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
        flags |= getattr(os, "O_NONBLOCK", 0)
        with os.fdopen(os.open(source, flags), "rb") as stream:
            opened = os.fstat(stream.fileno())
            # Windows lstat/fstat disagree about ctime (creation/change time).
            # Compare it only within the same API, never across the two APIs.
            if (
                not stat.S_ISREG(opened.st_mode)
                or _signature(before)[:4] != _signature(opened)[:4]
            ):
                raise PodcastReviewAssetMigrationError("changed")
            digest, size = hashlib.sha256(), 0
            with destination.open("xb") as output:
                while chunk := stream.read(
                    min(64 * 1024, MAX_UPLOADED_CLIP_BYTES + 1 - size)
                ):
                    size += len(chunk)
                    if size > MAX_UPLOADED_CLIP_BYTES:
                        raise PodcastReviewAssetMigrationError("invalid")
                    digest.update(chunk)
                    output.write(chunk)
            if _signature(opened) != _signature(os.fstat(stream.fileno())):
                raise PodcastReviewAssetMigrationError("changed")
        after, after_ancestors = _no_links(source)
        if _signature(before) != _signature(after) or ancestors != after_ancestors:
            raise PodcastReviewAssetMigrationError("changed")
        identity = FileIdentity(size, digest.hexdigest())
        if identity != FileIdentity(asset.byte_size, asset.sha256):
            raise PodcastReviewAssetMigrationError("invalid")
        if (
            validate_retained_clip(
                destination, expected_duration=asset.duration_seconds
            )
            != identity
        ):
            raise PodcastReviewAssetMigrationError("changed")
        after, after_ancestors = _no_links(source)
        if _signature(before) != _signature(after) or ancestors != after_ancestors:
            raise PodcastReviewAssetMigrationError("changed")
        return LegacySnapshot(identity, _signature(before), ancestors)
    except FileNotFoundError:
        raise PodcastReviewAssetMigrationError("missing") from None
    except (ClipPreparationError, OSError, ValueError) as exc:
        if isinstance(exc, PodcastReviewAssetMigrationError):
            raise
        raise PodcastReviewAssetMigrationError("invalid") from None


def _encode(value) -> bytes:
    payload = (
        json.dumps(
            value, separators=(",", ":"), ensure_ascii=True, allow_nan=False
        ).encode()
        + b"\n"
    )
    if len(payload) > _RECORD_BYTES:
        raise PodcastReviewAssetMigrationError(
            "podcast_review_migration.invalid_inventory"
        )
    return payload


def _append_inventory(path: Path, payload: bytes) -> None:
    with path.open("ab") as output:
        if output.tell() + len(payload) > _INVENTORY_BYTES:
            raise PodcastReviewAssetMigrationError(
                "podcast_review_migration.inventory_too_large"
            )
        output.write(payload)


def _read_inventory(path: Path, offset: int, limit: int) -> tuple[list, int]:
    records = []
    with path.open("rb") as source:
        source.seek(offset)
        for _ in range(limit):
            line = source.readline(_RECORD_BYTES + 1)
            if not line:
                break
            if len(line) > _RECORD_BYTES or not line.endswith(b"\n"):
                raise PodcastReviewAssetMigrationError(
                    "podcast_review_migration.invalid_inventory"
                )
            try:
                asset, snapshot = json.loads(line)
                records.append(
                    (
                        LegacyAsset(**asset),
                        LegacySnapshot(
                            FileIdentity(**snapshot["identity"]),
                            tuple(snapshot["signature"]),
                            tuple(tuple(pair) for pair in snapshot["ancestors"]),
                        ),
                    )
                )
            except (ValueError, KeyError, TypeError):
                raise PodcastReviewAssetMigrationError(
                    "podcast_review_migration.invalid_inventory"
                ) from None
        return records, source.tell()


async def _finish(operation):
    """Own checkout, commit/rollback AND exit through repeated cancellation."""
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


class PodcastReviewAssetMigration:
    def __init__(
        self,
        files: ManagedFiles,
        session_factory: AsyncSessionFactory,
        legacy_root: Path,
        *,
        page_size: int = 128,
        attempt_id: str | None = None,
    ):
        if type(page_size) is not int or not 1 <= page_size <= 256:
            raise PodcastReviewAssetMigrationError(
                "podcast_review_migration.invalid_page_size"
            )
        if attempt_id is not None and not _canonical_uuid(attempt_id):
            raise PodcastReviewAssetMigrationError(
                "podcast_review_migration.invalid_attempt_id"
            )
        self._attempt_id = attempt_id
        self.files, self._sessions = files, session_factory
        # Never resolve away symlinks/junctions (even via '..') before validation.
        if ".." in legacy_root.parts:
            raise PodcastReviewAssetMigrationError(
                "podcast_review_migration.invalid_arguments"
            )
        self.root = Path(os.path.abspath(legacy_root.expanduser()))
        if len(str(self.root)) > 4096:
            raise PodcastReviewAssetMigrationError(
                "podcast_review_migration.invalid_arguments"
            )
        self.page_size = page_size
        self._running = False

    async def run(
        self,
        *,
        apply: bool = False,
        expected_fingerprint: str | None = None,
        acknowledge_offline: bool = False,
    ) -> MigrationReport:
        if apply and (
            not acknowledge_offline
            or not isinstance(expected_fingerprint, str)
            or not _DIGEST.fullmatch(expected_fingerprint)
        ):
            raise PodcastReviewAssetMigrationError(
                "podcast_review_migration.approval_required"
            )
        if not apply and (expected_fingerprint is not None or acknowledge_offline):
            raise PodcastReviewAssetMigrationError(
                "podcast_review_migration.invalid_arguments"
            )
        if self._running:
            raise PodcastReviewAssetMigrationError("podcast_review_migration.busy")
        self._running = True
        task = asyncio.create_task(self._run(apply, expected_fingerprint))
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
        except PodcastReviewAssetMigrationError:
            raise
        except Exception:
            raise PodcastReviewAssetMigrationError(
                "podcast_review_migration.operation_failed"
            ) from None
        finally:
            self._running = False

    async def _bounds(self) -> tuple[int | None, int]:
        async with open_async_session(self._sessions) as db:
            row = (
                await db.execute(
                    select(func.max(Asset.id), func.count()).where(
                        Asset.managed_object_id.is_(None)
                    )
                )
            ).one()
            return tuple(row)

    async def _page(self, after: int | None, upper: int) -> list:
        async with open_async_session(self._sessions) as db:
            fields = [Asset.id]
            for name, maximum in _LIMITS.items():
                column = getattr(Asset, name)
                fields.append(
                    case(
                        (_within_limit(column, maximum, db), column), else_=None
                    ).label(name)
                )
            statement = select(*fields).where(
                Asset.id <= upper, Asset.managed_object_id.is_(None)
            )
            if after is not None:
                statement = statement.where(Asset.id > after)
            return list(
                (
                    await db.execute(statement.order_by(Asset.id).limit(self.page_size))
                ).all()
            )

    async def _snapshot(self, asset: LegacyAsset, workspace) -> LegacySnapshot:
        return await run_in_fresh_process(
            snapshot_legacy_asset,
            self.root,
            asset,
            workspace.root / "clip.m4a",
            timeout_seconds=180,
            max_rss_bytes=768 * 1024**2,
            workspace=workspace,
        )

    def _inventory_digest(self):
        storage = self.files.storage
        destination = (
            (storage.local.location,)
            if storage.default == "local"
            else (storage.s3.config.endpoint_url, storage.s3.config.bucket)
        )
        return hashlib.sha256(
            _encode(
                (
                    "podcast-review-asset-migration-v1",
                    str(self.root),
                    storage.default,
                    destination,
                    self._attempt_id,
                )
            )
        )

    async def _run(self, apply: bool, expected: str | None) -> MigrationReport:
        if self.files.workspaces is None:
            raise PodcastReviewAssetMigrationError(
                "podcast_review_migration.workspace_required"
            )
        report = MigrationReport()
        upper, _ = await _finish(self._bounds())
        digest, after = self._inventory_digest(), None
        async with self.files.workspaces.acquire(_INVENTORY_BYTES) as inventory:
            path = inventory.root / "inventory.jsonl"
            await self.files.work.run(_append_inventory, path, b"")
            while upper is not None and (
                rows := await _finish(self._page(after, upper))
            ):
                payload = bytearray()
                for row in rows:
                    report.counts.candidates += 1
                    try:
                        asset = _metadata(row)
                        async with self.files.workspaces.acquire(
                            _WORKSPACE_BYTES
                        ) as workspace:
                            snapshot = await self._snapshot(asset, workspace)
                    except PodcastReviewAssetMigrationError as exc:
                        if exc.code not in _CATEGORIES:
                            raise
                        setattr(
                            report.counts,
                            exc.code,
                            getattr(report.counts, exc.code) + 1,
                        )
                        digest.update(_encode((row.id, exc.code)))
                        continue
                    report.counts.verified += 1
                    line = _encode((asdict(asset), asdict(snapshot)))
                    digest.update(line)
                    payload.extend(line)
                await self.files.work.run(_append_inventory, path, bytes(payload))
                after = rows[-1].id
            report.fingerprint = digest.hexdigest()
            _, report.counts.remaining = await _finish(self._bounds())
            if not apply:
                return report
            if not hmac.compare_digest(expected, report.fingerprint):
                raise PodcastReviewAssetMigrationError(
                    "podcast_review_migration.inventory_changed"
                )
            if report.counts.blocked:
                return report
            offset = 0
            while True:
                records, offset = await self.files.work.run(
                    _read_inventory, path, offset, self.page_size
                )
                if not records:
                    break
                for asset, snapshot in records:
                    try:
                        await self._relocate(asset, snapshot)
                    except (PodcastReviewAssetMigrationError, StorageError):
                        report.counts.failed += 1
                    else:
                        report.counts.migrated += 1
            _, report.counts.remaining = await _finish(self._bounds())
            report.complete = not report.counts.blocked and report.counts.remaining == 0
            return report

    def _operation_key(self, asset: LegacyAsset) -> str:
        operation = f"podcast-review-migration:{asset.id}:{asset.sha256}"
        if self._attempt_id is not None:
            operation += f":{UUID(self._attempt_id).hex}"
        return operation

    async def _operation(self, operation: str):
        async with open_async_session(self._sessions) as db:
            row = (
                await db.execute(
                    select(
                        ManagedObjectPublication.object_id,
                        ManagedObjectPublication.state,
                        ManagedObject.state.label("object_state"),
                    )
                    .join(
                        ManagedObject,
                        ManagedObject.id == ManagedObjectPublication.object_id,
                    )
                    .where(ManagedObjectPublication.operation_key == operation)
                )
            ).one_or_none()
            return tuple(row) if row else None

    async def _abandon(self, operation: str) -> None:
        async with self._sessions() as db:
            if db.get_bind().dialect.name == "sqlite":
                await begin_sqlite_write(db)
            await self.files.abandon_publication(db, operation)
            await db.commit()

    async def _relocate(self, asset: LegacyAsset, snapshot: LegacySnapshot) -> None:
        operation = self._operation_key(asset)
        try:
            async with self.files.workspaces.acquire(_WORKSPACE_BYTES) as workspace:
                if await self._snapshot(asset, workspace) != snapshot:
                    raise PodcastReviewAssetMigrationError(
                        "podcast_review_migration.source_changed"
                    )
                known = await _finish(self._operation(operation))
                if known:
                    object_id, state, object_state = known
                    if object_state in {"pending", "failed"}:
                        await self.files.reconcile(object_id)
                    if state == "failed":
                        raise PodcastReviewAssetMigrationError(
                            "podcast_review_migration.publication_failed"
                        )
                published = await self.files.publish(
                    workspace.root / "clip.m4a",
                    operation_key=operation,
                    content_type=asset.mime_type,
                )
                if (published.receipt.size_bytes, published.receipt.sha256) != (
                    asset.byte_size,
                    asset.sha256,
                ):
                    raise PodcastReviewAssetMigrationError(
                        "podcast_review_migration.source_changed"
                    )
                await _finish(self._activate(asset, published.object_id, operation))
        finally:
            # Native/provider owners drain before workspace removal. Never detach
            # a typed reference: even a failed commit response may have committed.
            await _finish(self._abandon(operation))

    async def _activate(
        self, asset: LegacyAsset, object_id: str, operation: str
    ) -> None:
        async with self._sessions() as db:
            if db.get_bind().dialect.name == "sqlite":
                await begin_sqlite_write(db)  # BEFORE provisional checkout/SELECT.
            statement = select(Asset).where(Asset.id == asset.id)
            for name, maximum in _LIMITS.items():
                column = getattr(Asset, name)
                statement = statement.where(
                    column.is_(None) | _within_limit(column, maximum, db)
                )
            current = await db.scalar(
                with_for_update_if_supported(
                    statement.execution_options(populate_existing=True),
                    db,
                )
            )
            if current is None or _metadata(current) != asset:
                raise PodcastReviewAssetMigrationError(
                    "podcast_review_migration.source_changed"
                )
            obj = await db.scalar(
                with_for_update_if_supported(
                    select(ManagedObject)
                    .where(ManagedObject.id == object_id)
                    .execution_options(populate_existing=True),
                    db,
                )
            )
            if (
                obj is None
                or obj.state not in {"ready", "retired"}
                or (obj.size_bytes, obj.sha256) != (asset.byte_size, asset.sha256)
            ):
                raise PodcastReviewAssetMigrationError(
                    "podcast_review_migration.publication_failed"
                )
            receipt = ObjectReceipt.from_dict(obj.receipt_json)
            # Equal bytes may carry a different domain's receipt content_type.
            if (receipt.size_bytes, receipt.sha256) != (asset.byte_size, asset.sha256):
                raise PodcastReviewAssetMigrationError(
                    "podcast_review_migration.publication_failed"
                )
            publication = await db.get(ManagedObjectPublication, operation)
            if (
                publication is None
                or publication.object_id != object_id
                or publication.state not in {"ready", "released"}
            ):
                raise PodcastReviewAssetMigrationError(
                    "podcast_review_migration.publication_failed"
                )
            await self.files.attach(
                db,
                object_id,
                owner_kind="podcast_review_audio",
                owner_id=str(asset.id),
                role="audio",
            )
            current.relative_path = None
            current.managed_object_id = object_id
            await db.flush()
            await self.files.release_publication(db, operation)
            await db.commit()
