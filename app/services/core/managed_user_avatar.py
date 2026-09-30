"""Account-owned avatar links over shared immutable bytes.

Normalization/publication never hold SQL. Replacement locks the active account,
then old/new objects in sorted order, and commits the typed link with its liveness
reference. A random avatar key is a revision identifier, never an access grant.
"""

from __future__ import annotations

import asyncio
import re
from typing import BinaryIO
from uuid import UUID, uuid4

import anyio
from sqlalchemy import select, update

from app.core.db import AsyncSessionFactory, open_async_session
from app.db.pragmas import begin_sqlite_write
from app.db.upsert import with_for_update_if_supported
from app.models.auth.auth_schemas import UserResponse
from app.models.auth.user_orm import User
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.services.core.avatar_preparation import (
    AVATAR_WORKSPACE_BYTES,
    MAX_NORMALIZED_AVATAR_BYTES,
    AvatarPreparationError,
    prepare_avatar,
    stage_avatar,
)
from app.services.core.managed_byte_response import ManagedByteRead
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import StorageError
from app.services.core.observability import ApplicationError
from app.services.core.process_isolation import (
    FreshProcessLimitError,
    FreshProcessWorkerError,
    run_in_fresh_process,
)
from app.services.core.storage_work import drain_task

_OPERATION = re.compile(r"user-avatar:[0-9a-f]{32}")
_HEADERS = {"Cache-Control": "private, no-store"}


def avatar_error(code: str, status: int = 503, *, retryable: bool = False):
    messages = {
        "auth.avatar.not_found": "This profile picture is not available.",
        "auth.avatar.invalid_image": "Choose a valid JPEG, PNG, or WebP image.",
        "auth.avatar.too_large": "Choose an image that is 5 MB or smaller.",
        "auth.avatar.not_ready": "This profile picture is not ready. Try again later.",
    }
    return ApplicationError(
        code=code,
        status_code=status,
        safe_message=messages.get(
            code, "The profile picture could not be updated. Try again."
        ),
        retryable=retryable,
        headers=_HEADERS,
    )


async def _finish(operation):
    """Drain a complete short SQL phase, including provisional driver checkout."""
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


class ManagedUserAvatars:
    def __init__(self, files: ManagedFiles, session_factory: AsyncSessionFactory):
        self.files, self._sessions = files, session_factory
        self._operations: set[asyncio.Task] = set()
        self._closed = False
        self._shutdown: asyncio.Task | None = None
        self._recovery: asyncio.Task | None = None

    async def replace(self, *, user_id: int, source: BinaryIO) -> UserResponse:
        """Caller retains the UploadFile through return, failure or drained cancel."""
        if self._closed or self._recovery is not None or len(self._operations) >= 2:
            raise avatar_error("auth.avatar.busy", retryable=True)
        task = asyncio.create_task(self._replace(user_id, source))
        self._operations.add(task)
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
        except AvatarPreparationError as exc:
            code = str(exc)
            if code == "avatar.too_large":
                raise avatar_error("auth.avatar.too_large", 413) from None
            raise avatar_error("auth.avatar.invalid_image", 400) from None
        except (StorageError, FreshProcessLimitError, FreshProcessWorkerError, OSError):
            raise avatar_error("auth.avatar.unavailable", retryable=True) from None
        finally:
            self._operations.discard(task)

    async def _require_active_account(self, user_id: int) -> None:
        async with open_async_session(self._sessions) as db:
            active = await db.scalar(
                select(User.id).where(
                    User.id == user_id,
                    User.is_active.is_(True),
                    User.deleted_at.is_(None),
                )
            )
        if active is None:
            raise avatar_error("auth.avatar.not_found", 404)

    async def _replace(self, user_id: int, source: BinaryIO) -> UserResponse:
        if self.files.workspaces is None:
            raise StorageError("storage.workspaces_unconfigured")
        # The preflight is not final authorization; the mutation rechecks under
        # the same account lock after every queue/native/provider wait. Drain even
        # provisional SQL-driver initialization when the request is canceled.
        await _finish(self._require_active_account(user_id))
        avatar_key = str(uuid4())
        operation = f"user-avatar:{UUID(avatar_key).hex}"
        async with self.files.workspaces.acquire(AVATAR_WORKSPACE_BYTES) as workspace:
            staged = workspace.root / "input"
            normalized = workspace.root / "avatar.webp"
            with self.files.read_cache.reserve(3 * 64 * 1024):
                await self.files.work.run(stage_avatar, source, staged)
            # Keep raster allocations out of the API process and bounded by the
            # domain's two active workers. Resource pressure is retryable.
            identity = await run_in_fresh_process(
                prepare_avatar,
                staged,
                normalized,
                timeout_seconds=60,
                max_rss_bytes=768 * 1024 * 1024,
                workspace=workspace,
            )
            try:
                published = await self.files.publish(
                    normalized, operation_key=operation, content_type="image/webp"
                )
                if (published.receipt.size_bytes, published.receipt.sha256) != (
                    identity.size_bytes,
                    identity.sha256,
                ):
                    raise StorageError("storage.source_changed")
                # Once the SQL mutation starts, cancellation must not abandon
                # checkout/commit or claim an ambiguous commit did not happen.
                return await _finish(
                    self._activate(user_id, avatar_key, published.object_id, operation)
                )
            finally:
                # ManagedFiles.publish drains even an ambiguous PUT before this.
                # An already committed typed reference prevents retirement.
                await _finish(self._abandon(operation))

    async def adopt_legacy(
        self, *, user_id: int, avatar_key: str, object_id: str, operation_key: str
    ) -> UserResponse:
        """Migration-only activation of verified, unchanged legacy normalized bytes.

        The explicit migration owner validates and journals bytes first; it owns
        preparation cleanup. This preserves even inactive account metadata, but
        never grants read access or replaces a concurrently changed avatar.
        """
        return await _finish(
            self._activate(
                user_id,
                avatar_key,
                object_id,
                operation_key,
                expected_legacy_key=avatar_key,
            )
        )

    async def _activate(
        self,
        user_id: int,
        avatar_key: str,
        object_id: str,
        operation: str,
        *,
        expected_legacy_key: str | None = None,
    ) -> UserResponse:
        async with self._sessions() as db:
            if db.get_bind().dialect.name == "sqlite":
                await begin_sqlite_write(db)
            user = await db.scalar(
                with_for_update_if_supported(
                    select(User)
                    .where(User.id == user_id)
                    .execution_options(populate_existing=True),
                    db,
                )
            )
            if user is None or (
                expected_legacy_key is None
                and (not user.is_active or user.deleted_at is not None)
            ):
                raise avatar_error("auth.avatar.not_found", 404)
            if expected_legacy_key is not None and (
                user.avatar_key != expected_legacy_key
                or user.avatar_object_id not in (None, object_id)
            ):
                raise avatar_error("auth.avatar.changed", 409)
            previous = user.avatar_object_id
            ids = sorted({value for value in (previous, object_id) if value})
            await db.execute(
                with_for_update_if_supported(
                    select(ManagedObject.id)
                    .where(ManagedObject.id.in_(ids))
                    .order_by(ManagedObject.id),
                    db,
                )
            )
            if previous and previous != object_id:
                await self.files.detach(
                    db,
                    previous,
                    owner_kind="user_avatar",
                    owner_id=str(user_id),
                    role="avatar",
                )
            await self.files.attach(
                db,
                object_id,
                owner_kind="user_avatar",
                owner_id=str(user_id),
                role="avatar",
            )
            if expected_legacy_key is None:
                user.avatar_key, user.avatar_object_id = avatar_key, object_id
            else:
                # Relocation is not a profile edit. Supply the old timestamp
                # explicitly so the ORM onupdate cannot rewrite account history.
                await db.execute(
                    update(User)
                    .where(User.id == user_id)
                    .values(
                        avatar_object_id=object_id,
                        updated_at=user.updated_at,
                    )
                )
            await db.flush()
            await self.files.release_publication(db, operation)
            response = UserResponse.model_validate(user)
            await db.commit()
            return response

    async def _abandon(self, operation: str) -> None:
        async with self._sessions() as db:
            if db.get_bind().dialect.name == "sqlite":
                await begin_sqlite_write(db)
            await self.files.abandon_publication(db, operation)
            await db.commit()

    async def resolve(self, *, user_id: int, avatar_key: str) -> ManagedByteRead:
        """Fresh SQL-only account admission for every GET, HEAD and conditional."""
        if self._closed:
            raise avatar_error("auth.avatar.unavailable", retryable=True)
        return await _finish(self._resolve(user_id, avatar_key))

    async def _resolve(self, user_id: int, avatar_key: str) -> ManagedByteRead:
        try:
            if str(UUID(avatar_key)) != avatar_key:
                raise ValueError
        except (ValueError, AttributeError):
            raise avatar_error("auth.avatar.not_found", 404) from None
        async with open_async_session(self._sessions) as db:
            row = (
                await db.execute(
                    select(
                        User.avatar_object_id,
                        ManagedObject.size_bytes,
                        ManagedObject.sha256,
                        ManagedObject.state,
                        ManagedObjectReference.object_id.label("reference_id"),
                    )
                    .outerjoin(ManagedObject, ManagedObject.id == User.avatar_object_id)
                    .outerjoin(
                        ManagedObjectReference,
                        (ManagedObjectReference.object_id == User.avatar_object_id)
                        & (ManagedObjectReference.owner_kind == "user_avatar")
                        & (ManagedObjectReference.owner_id == str(user_id))
                        & (ManagedObjectReference.role == "avatar"),
                    )
                    .where(
                        User.id == user_id,
                        User.avatar_key == avatar_key,
                        User.is_active.is_(True),
                        User.deleted_at.is_(None),
                    )
                )
            ).one_or_none()
        if row is None:
            raise avatar_error("auth.avatar.not_found", 404)
        if (
            not row.avatar_object_id
            or row.reference_id != row.avatar_object_id
            or row.state != "ready"
            or not isinstance(row.size_bytes, int)
            or not 0 < row.size_bytes <= MAX_NORMALIZED_AVATAR_BYTES
            or not isinstance(row.sha256, str)
            or not re.fullmatch(r"[0-9a-f]{64}", row.sha256)
        ):
            # A known legacy or broken managed avatar must never fall through to
            # anonymous mutable-path serving. Explicit conversion repairs it.
            raise avatar_error("auth.avatar.not_ready", 409)
        return ManagedByteRead(
            object_id=row.avatar_object_id,
            size_bytes=row.size_bytes,
            sha256=row.sha256,
            media_type="image/webp",
            validator=(
                "user-avatar",
                user_id,
                avatar_key,
                row.avatar_object_id,
                "image/webp",
                row.size_bytes,
                row.sha256,
            ),
        )

    async def recover(self) -> int:
        """Startup-only release of interrupted request-owned preparation holds.

        Run before request admission and before generic provider reconciliation.
        Never resume an HTTP replacement or touch a migration/operator operation.
        """
        if self._closed or self._operations or self._recovery is not None:
            raise StorageError("storage.busy", retryable=True)
        self._recovery = asyncio.create_task(self._recover())
        try:
            with anyio.CancelScope(shield=True):
                try:
                    return await asyncio.shield(self._recovery)
                except asyncio.CancelledError:
                    await drain_task(self._recovery)
                    raise
        finally:
            self._recovery = None

    async def _recover(self) -> int:
        after = None
        released = 0
        while not self._closed:
            async with self._sessions() as db:
                if db.get_bind().dialect.name == "sqlite":
                    await begin_sqlite_write(db)
                query = select(
                    ManagedObjectPublication.operation_key,
                    ManagedObjectPublication.object_id,
                ).where(
                    ManagedObjectPublication.operation_key.startswith("user-avatar:"),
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
                for row in sorted(
                    rows, key=lambda value: (value.object_id, value.operation_key)
                ):
                    if _OPERATION.fullmatch(row.operation_key):
                        await self.files.abandon_publication(db, row.operation_key)
                        released += 1
                await db.commit()
        return released

    async def _stop(self) -> None:
        self._closed = True
        tasks = list(self._operations)
        for task in tasks:
            task.cancel()
        if self._recovery is not None:
            tasks.append(
                self._recovery
            )  # Finish the current SQL page, never abandon it.
        await asyncio.gather(*tasks, return_exceptions=True)

    async def aclose(self) -> None:
        self._closed = True
        if self._shutdown is None:
            self._shutdown = asyncio.create_task(self._stop())
        with anyio.CancelScope(shield=True):
            try:
                await asyncio.shield(self._shutdown)
            except asyncio.CancelledError:
                await drain_task(self._shutdown)
                raise
