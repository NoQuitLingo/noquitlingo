"""Explicit, offline relocation of key-only avatars; never a runtime fallback.

A capped, private temporary inventory binds account/key/size/SHA to the reviewed
fingerprint. Only one image is staged at a time. Originals are never reencoded or
removed. After a partial run, review a fresh dry-run of the remaining accounts;
existing publication journals resume nonterminal work without another PUT. Failed
journals stay terminal. An explicit operator-supplied attempt UUID and its own
reviewed fingerprint authorize a NEW operation, never a reset of an old journal.
"""

from __future__ import annotations

import asyncio
from dataclasses import asdict, dataclass, field
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import stat
from uuid import UUID
import warnings

import anyio
from PIL import Image, UnidentifiedImageError
from sqlalchemy import func, select

from app.core.db import AsyncSessionFactory, open_async_session
from app.db.pragmas import begin_sqlite_write
from app.models.auth.user_orm import User
from app.models.core.managed_storage_orm import ManagedObject, ManagedObjectPublication
from app.services.core.avatar_preparation import (
    AVATAR_SIZE,
    AVATAR_WORKSPACE_BYTES,
    MAX_NORMALIZED_AVATAR_BYTES,
)
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import FileIdentity, StorageError
from app.services.core.managed_user_avatar import ManagedUserAvatars
from app.services.core.observability import ApplicationError
from app.services.core.process_isolation import run_in_fresh_process
from app.services.core.storage_work import drain_task

_INVENTORY_BYTES = 8 * 1024 * 1024
_DIGEST = re.compile(r"[0-9a-f]{64}")


class AvatarMigrationError(ValueError):
    """Only finite, operator-safe codes; never native/provider exception text."""

    def __init__(self, code: str):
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


def _canonical_key(key: str) -> bool:
    try:
        return str(UUID(key)) == key
    except (ValueError, AttributeError, TypeError):
        return False


def _no_links(path: Path) -> os.stat_result:
    # Check the operator root and its ancestors too, including Windows junctions.
    for part in (*reversed(path.parents), path):
        info = part.lstat()
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
            raise AvatarMigrationError("unsafe")
    return info


def _signature(info: os.stat_result) -> tuple[int, ...]:
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def snapshot_legacy_avatar(root: Path, key: str, destination: Path) -> FileIdentity:
    """Run in an admitted native worker. Validate/copy exact bytes, never encode."""
    if not _canonical_key(key):
        raise AvatarMigrationError("unsafe")
    source = root / f"{key}.webp"
    try:
        before = _no_links(source)
        if not stat.S_ISREG(before.st_mode):
            raise AvatarMigrationError("unsafe")
        if not 0 < before.st_size <= MAX_NORMALIZED_AVATAR_BYTES:
            raise AvatarMigrationError("invalid")
        flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
        flags |= getattr(os, "O_NONBLOCK", 0)
        with os.fdopen(os.open(source, flags), "rb") as stream:
            opened = os.fstat(stream.fileno())
            # Windows lstat may expose creation time as ctime while fstat exposes
            # change time. Compare ctime only within the same API, not across it.
            if _signature(before)[:4] != _signature(opened)[:4]:
                raise AvatarMigrationError("changed")
            digest, size = hashlib.sha256(), 0
            with destination.open("xb") as output:
                while chunk := stream.read(
                    min(64 * 1024, MAX_NORMALIZED_AVATAR_BYTES + 1 - size)
                ):
                    size += len(chunk)
                    if size > MAX_NORMALIZED_AVATAR_BYTES:
                        raise AvatarMigrationError("invalid")
                    digest.update(chunk)
                    output.write(chunk)
            if _signature(opened) != _signature(os.fstat(stream.fileno())):
                raise AvatarMigrationError("changed")
        if size != before.st_size or _signature(before) != _signature(
            _no_links(source)
        ):
            raise AvatarMigrationError("changed")
        # Pillow may accept trailing bytes; normalized WebP must have an exact RIFF.
        with destination.open("rb") as staged:
            header = staged.read(12)
        if (
            header[:4] != b"RIFF"
            or header[8:] != b"WEBP"
            or int.from_bytes(header[4:8], "little") + 8 != size
        ):
            raise AvatarMigrationError("invalid")
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(destination) as image:
                if (
                    image.format != "WEBP"
                    or image.size != (AVATAR_SIZE, AVATAR_SIZE)
                    or image.n_frames != 1
                ):
                    raise AvatarMigrationError("invalid")
                image.load()
        return FileIdentity(size, digest.hexdigest())
    except FileNotFoundError:
        raise AvatarMigrationError("missing") from None
    except (
        UnidentifiedImageError,
        Image.DecompressionBombError,
        Image.DecompressionBombWarning,
        OSError,
        ValueError,
    ) as exc:
        if isinstance(exc, AvatarMigrationError):
            raise
        raise AvatarMigrationError("invalid") from None


def _encode(record: tuple | list) -> bytes:
    return json.dumps(record, separators=(",", ":"), ensure_ascii=True).encode() + b"\n"


def _append_inventory(path: Path, payload: bytes) -> None:
    with path.open("ab") as output:
        if output.tell() + len(payload) > _INVENTORY_BYTES:
            raise AvatarMigrationError("avatar_migration.inventory_too_large")
        output.write(payload)


def _read_inventory(path: Path, offset: int, limit: int) -> tuple[list, int]:
    with path.open("rb") as source:
        source.seek(offset)
        records = []
        for _ in range(limit):
            line = source.readline(512)
            if not line:
                break
            if not line.endswith(b"\n"):
                raise AvatarMigrationError("avatar_migration.invalid_inventory")
            records.append(json.loads(line))
        return records, source.tell()


async def _finish(operation):
    """Own short SQL phases/cleanup through provisional checkout and repeated cancel."""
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


class UserAvatarMigration:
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
            raise AvatarMigrationError("avatar_migration.invalid_page_size")
        if attempt_id is not None and not _canonical_key(attempt_id):
            raise AvatarMigrationError("avatar_migration.invalid_attempt_id")
        self._attempt_id = attempt_id
        self.files, self._sessions = files, session_factory
        # Do not resolve away symlinks before the native worker rejects them.
        self.root = Path(os.path.abspath(legacy_root.expanduser()))
        self.page_size = page_size
        self.avatars = ManagedUserAvatars(files, session_factory)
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
            raise AvatarMigrationError("avatar_migration.approval_required")
        if not apply and expected_fingerprint is not None:
            raise AvatarMigrationError("avatar_migration.invalid_arguments")
        if self._running:
            raise AvatarMigrationError("avatar_migration.busy")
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
        finally:
            self._running = False

    async def _page(self, after: int, upper: int) -> list[tuple[int, str]]:
        async with open_async_session(self._sessions) as db:
            rows = (
                await db.execute(
                    select(User.id, User.avatar_key)
                    .where(
                        User.id > after,
                        User.id <= upper,
                        User.avatar_key.is_not(None),
                        User.avatar_object_id.is_(None),
                    )
                    .order_by(User.id)
                    .limit(self.page_size)
                )
            ).all()
            return [(row.id, row.avatar_key) for row in rows]

    async def _bounds(self) -> tuple[int, int]:
        async with open_async_session(self._sessions) as db:
            upper = await db.scalar(select(func.max(User.id)))
            remaining = await db.scalar(
                select(func.count())
                .select_from(User)
                .where(
                    User.avatar_key.is_not(None),
                    User.avatar_object_id.is_(None),
                )
            )
            return upper or 0, remaining

    async def _snapshot(self, key: str, workspace) -> FileIdentity:
        return await run_in_fresh_process(
            snapshot_legacy_avatar,
            self.root,
            key,
            workspace.root / "avatar.webp",
            timeout_seconds=30,
            max_rss_bytes=512 * 1024 * 1024,
            workspace=workspace,
        )

    def _inventory_digest(self):
        storage = self.files.storage
        destination = (
            (storage.local.location,)
            if storage.default == "local"
            else (
                storage.s3.config.endpoint_url,
                storage.s3.config.bucket,
            )
        )
        digest = hashlib.sha256(
            _encode(
                (
                    "user-avatar-migration-v1",
                    str(self.root),
                    storage.default,
                    destination,
                )
            )
        )
        if self._attempt_id is not None:
            digest.update(_encode(("attempt", self._attempt_id)))
        return digest

    async def _run(self, apply: bool, expected: str | None) -> MigrationReport:
        if self.files.workspaces is None:
            raise AvatarMigrationError("avatar_migration.workspace_required")
        report = MigrationReport()
        upper, _ = await _finish(self._bounds())
        digest, after = self._inventory_digest(), 0
        async with self.files.workspaces.acquire(_INVENTORY_BYTES) as inventory:
            path = inventory.root / "inventory.jsonl"
            await self.files.work.run(_append_inventory, path, b"")
            while rows := await _finish(self._page(after, upper)):
                payload = bytearray()
                for user_id, key in rows:
                    report.counts.candidates += 1
                    try:
                        async with self.files.workspaces.acquire(
                            AVATAR_WORKSPACE_BYTES
                        ) as workspace:
                            identity = await self._snapshot(key, workspace)
                    except AvatarMigrationError as exc:
                        if exc.code not in {"missing", "invalid", "unsafe", "changed"}:
                            raise
                        setattr(
                            report.counts,
                            exc.code,
                            getattr(report.counts, exc.code) + 1,
                        )
                        digest.update(_encode((user_id, key, exc.code)))
                        continue
                    report.counts.verified += 1
                    line = _encode((user_id, key, identity.size_bytes, identity.sha256))
                    digest.update(line)
                    payload.extend(line)
                await self.files.work.run(_append_inventory, path, bytes(payload))
                after = rows[-1][0]
            report.fingerprint = digest.hexdigest()
            _, report.counts.remaining = await _finish(self._bounds())
            if not apply:
                return report
            if not hmac.compare_digest(expected, report.fingerprint):
                raise AvatarMigrationError("avatar_migration.inventory_changed")
            if report.counts.blocked:
                return report
            offset = 0
            while True:
                records, offset = await self.files.work.run(
                    _read_inventory, path, offset, self.page_size
                )
                if not records:
                    break
                for user_id, key, size, sha256 in records:
                    try:
                        await self._relocate(user_id, key, FileIdentity(size, sha256))
                    except (AvatarMigrationError, StorageError, ApplicationError):
                        report.counts.failed += 1
                    else:
                        report.counts.migrated += 1
            _, report.counts.remaining = await _finish(self._bounds())
            report.complete = not report.counts.blocked and report.counts.remaining == 0
            return report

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
                    .where(
                        ManagedObjectPublication.operation_key == operation,
                    )
                )
            ).one_or_none()
            return tuple(row) if row else None

    async def _abandon(self, operation: str) -> None:
        async with self._sessions() as db:
            if db.get_bind().dialect.name == "sqlite":
                await begin_sqlite_write(db)
            await self.files.abandon_publication(db, operation)
            await db.commit()

    async def _relocate(self, user_id: int, key: str, identity: FileIdentity) -> None:
        operation = f"user-avatar-migration:{user_id}:{UUID(key).hex}:{identity.sha256}"
        if self._attempt_id is not None:
            operation += f":{UUID(self._attempt_id).hex}"
        try:
            async with self.files.workspaces.acquire(
                AVATAR_WORKSPACE_BYTES
            ) as workspace:
                if await self._snapshot(key, workspace) != identity:
                    raise AvatarMigrationError("avatar_migration.source_changed")
                known = await _finish(self._operation(operation))
                if known:
                    object_id, state, object_state = known
                    if object_state in {"pending", "failed"}:
                        await self.files.reconcile(object_id)
                    if state == "failed":
                        # Recovery may retire an ambiguous orphan, never retry its PUT.
                        raise AvatarMigrationError(
                            "avatar_migration.publication_failed"
                        )
                published = await self.files.publish(
                    workspace.root / "avatar.webp",
                    operation_key=operation,
                    content_type="image/webp",
                )
                if (published.receipt.size_bytes, published.receipt.sha256) != (
                    identity.size_bytes,
                    identity.sha256,
                ):
                    raise AvatarMigrationError("avatar_migration.source_changed")
                await self.avatars.adopt_legacy(
                    user_id=user_id,
                    avatar_key=key,
                    object_id=published.object_id,
                    operation_key=operation,
                )
        finally:
            # publish/native work drain before their workspace is removed; this
            # exact operation is ours even if cancellation hid a successful PUT.
            await _finish(self._abandon(operation))
