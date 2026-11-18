"""Durable immutable-file lifecycle with short-session database phases.

Domain services own permissions and typed links. This service owns byte identity,
publication intent/receipt, liveness and provider-aware collection. One App
process owns its reader leases; database uniqueness/row locks also serialize
competing publishers.
"""

from __future__ import annotations

from app.services.core.deployment_runtime import resource_lock, try_resource_lock

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path
from time import monotonic
from typing import Literal
from uuid import uuid4

from sqlalchemy import delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import AsyncSessionFactory, open_async_session
from app.core.datetime_utils import utc_now
from app.db.upsert import insert_for_session, with_for_update_if_supported
from app.models.core.managed_storage_orm import (
    ManagedObject as Object,
    ManagedObjectPublication as Publication,
    ManagedObjectReference as Reference,
)
from app.services.core.managed_storage import (
    FileIdentity,
    MAX_READ_BYTES,
    ManagedStorage,
    ObjectReceipt,
    StorageError,
    fingerprint,
)
from app.services.core.storage_work import StorageWork, drain_task
from app.services.core.storage_read_cache import StorageReadCache
from app.services.core.storage_materialization import StorageMaterializations
from app.services.core.storage_workspace import StorageWorkspaces

OwnerKind = Literal[
    "content_publication", "user_avatar", "podcast_review_audio", "generated_image"
]
_GRACE = timedelta(days=30)


@dataclass(frozen=True, repr=False)
class PublishedFile:
    object_id: str
    receipt: ObjectReceipt

    def __repr__(self) -> str:
        return "PublishedFile(<redacted>)"


@dataclass(frozen=True)
class ReconciliationBatch:
    """One bounded journal page; the private cursor is not diagnostic output."""

    scanned: int
    failed: int
    last_id: str | None = field(repr=False)


class _ReservationRace(Exception):
    pass


async def _locked_object(db: AsyncSession, object_id: str) -> Object:
    row = await db.scalar(
        with_for_update_if_supported(
            select(Object)
            .where(Object.id == object_id)
            .execution_options(populate_existing=True),
            db,
        )
    )
    if row is None:
        raise StorageError("storage.not_found")
    return row


async def _referenced(db: AsyncSession, object_id: str) -> bool:
    if await db.scalar(
        select(Reference.object_id).where(Reference.object_id == object_id).limit(1)
    ):
        return True
    return bool(
        await db.scalar(
            select(Publication.object_id)
            .where(
                Publication.object_id == object_id,
                Publication.state.in_(("pending", "ready")),
            )
            .limit(1)
        )
    )


def _retirement_grace(row: Object) -> timedelta:
    if row.backend == "s3" and row.receipt_json:
        try:
            receipt = ObjectReceipt.from_dict(row.receipt_json)
        except StorageError:
            # Keep malformed receipts for the collector's row-local validation;
            # releasing a domain reference must not gain a new failure boundary.
            pass
        else:
            if receipt.retains_versions_on_cleanup:
                return timedelta(0)
    return _GRACE


async def _retire_if_unused(db: AsyncSession, row: Object, now: datetime) -> None:
    if row.state in {"ready", "retired"} and not await _referenced(db, row.id):
        row.state = "retired"
        row.retire_after = row.retire_after or now + _retirement_grace(row)


class ManagedFiles:
    def __init__(
        self,
        session_factory: AsyncSessionFactory,
        storage: ManagedStorage,
        *,
        work: StorageWork | None = None,
        pending_timeout: float = 60.0,
        max_publications: int = 16,
        read_cache: StorageReadCache | None = None,
        materializations: StorageMaterializations | None = None,
        workspaces: StorageWorkspaces | None = None,
    ):
        if pending_timeout <= 0 or max_publications < 1:
            raise ValueError("Invalid publication limits")
        self._sessions = session_factory
        self.storage = storage
        self.work = work or StorageWork()
        self.read_cache = read_cache or StorageReadCache()
        self.materializations = materializations
        self.workspaces = workspaces
        self._pending_timeout = pending_timeout
        self._max_publications = max_publications
        self._publications: set[asyncio.Task] = set()
        self._maintenance: set[asyncio.Task] = set()
        self._reconciling = False
        # Private, per-App sweep progress. Freeze eligibility while walking so
        # newly due objects cannot indefinitely postpone retrying older failures.
        self._collect_after: tuple[datetime, str] | None = None
        self._collect_until: datetime | None = None
        self._reader_lock = asyncio.Lock()
        self._readers: dict[str, int] = {}
        self._readers_idle = asyncio.Event()
        self._readers_idle.set()
        self._closed = False
        self._shutdown: asyncio.Task | None = None

    async def _reserve(
        self,
        operation: str,
        identity: FileIdentity,
        content_type: str,
    ) -> tuple[str, bool, ObjectReceipt]:
        intent = self.storage.prepare(identity, content_type)
        for _ in range(3):
            try:
                async with open_async_session(self._sessions) as db:
                    known = await db.get(Publication, operation)
                    if known is not None:
                        row = await _locked_object(db, known.object_id)
                        if (row.sha256, row.size_bytes, known.content_type) != (
                            identity.sha256,
                            identity.size_bytes,
                            content_type,
                        ):
                            raise StorageError("storage.operation_conflict")
                        return row.id, False, ObjectReceipt.from_dict(row.intent_json)
                    candidate_id = uuid4().hex
                    insert = (
                        insert_for_session(db, Object)
                        .values(
                            id=candidate_id,
                            sha256=identity.sha256,
                            size_bytes=identity.size_bytes,
                            dedupe_key=identity.sha256,
                            backend=intent.backend,
                            intent_json=intent.to_dict(),
                            state="pending",
                        )
                        .on_conflict_do_nothing(index_elements=[Object.dedupe_key])
                        .returning(Object.id)
                    )
                    created = await db.scalar(insert)
                    row = await db.scalar(
                        with_for_update_if_supported(
                            select(Object).where(Object.dedupe_key == identity.sha256),
                            db,
                        )
                    )
                    if row is None:
                        raise _ReservationRace
                    if row.size_bytes != identity.size_bytes:
                        raise StorageError("storage.integrity_failed")
                    ready = row.state in {"ready", "retired"}
                    inserted = await db.scalar(
                        insert_for_session(db, Publication)
                        .values(
                            operation_key=operation,
                            object_id=row.id,
                            content_type=content_type,
                            state="ready" if ready else "pending",
                        )
                        .on_conflict_do_nothing(
                            index_elements=[Publication.operation_key]
                        )
                        .returning(Publication.operation_key)
                    )
                    if inserted is None:
                        # Roll back a losing candidate as well as the operation insert.
                        raise _ReservationRace
                    if ready:
                        row.state = "ready"
                        row.retire_after = None
                    result = (
                        row.id,
                        created is not None,
                        ObjectReceipt.from_dict(row.intent_json),
                    )
                    await db.commit()
                    return result
            except _ReservationRace:
                continue
        raise StorageError("storage.busy", retryable=True)

    async def _result(self, operation: str) -> PublishedFile:
        deadline = monotonic() + self._pending_timeout
        while True:
            async with open_async_session(self._sessions) as db:
                value = (
                    await db.execute(
                        select(
                            Publication.state,
                            Object.id,
                            Object.state,
                            Object.receipt_json,
                        )
                        .join(Object, Object.id == Publication.object_id)
                        .where(Publication.operation_key == operation)
                    )
                ).one_or_none()
            if value is None:
                raise StorageError("storage.not_found")
            pub_state, object_id, state, receipt = value
            if pub_state == "failed" or state in {"failed", "deleting", "deleted"}:
                raise StorageError("storage.publication_failed")
            if (
                pub_state in {"ready", "released"}
                and state in {"ready", "retired"}
                and receipt
            ):
                return PublishedFile(object_id, ObjectReceipt.from_dict(receipt))
            if monotonic() >= deadline:
                raise StorageError("storage.pending", retryable=True)
            await asyncio.sleep(0.02)

    async def _save_receipt(self, object_id: str, receipt: ObjectReceipt) -> None:
        async with open_async_session(self._sessions) as db:
            row = await _locked_object(db, object_id)
            row.receipt_json = receipt.to_dict()
            await db.commit()

    async def _finish(self, object_id: str) -> None:
        async with open_async_session(self._sessions) as db:
            row = await _locked_object(db, object_id)
            if row.state != "pending" or row.receipt_json is None:
                raise StorageError("storage.publication_failed")
            receipt = ObjectReceipt.from_dict(row.receipt_json)
            intent = ObjectReceipt.from_dict(row.intent_json)
            if (receipt.sha256, receipt.size_bytes) != (row.sha256, row.size_bytes) or (
                receipt.backend,
                receipt.location,
                receipt.bucket,
                receipt.key,
            ) != (intent.backend, intent.location, intent.bucket, intent.key):
                raise StorageError("storage.integrity_failed")
            row.state = "ready"
            row.error_code = None
            await db.execute(
                update(Publication)
                .where(
                    Publication.object_id == object_id, Publication.state == "pending"
                )
                .values(state="ready")
            )
            await _retire_if_unused(db, row, utc_now())
            await db.commit()

    async def _fail(self, object_id: str, code: str) -> None:
        async with open_async_session(self._sessions) as db:
            row = await _locked_object(db, object_id)
            if row.state == "pending":
                row.state = "failed"
                row.dedupe_key = None
                row.error_code = code
                await db.execute(
                    update(Publication)
                    .where(
                        Publication.object_id == object_id,
                        Publication.state == "pending",
                    )
                    .values(state="failed")
                )
                await db.commit()

    async def _publish(
        self, path: Path, operation: str, content_type: str
    ) -> PublishedFile:
        identity = await self.work.run(fingerprint, path)
        object_id, created, intent = await self._reserve(
            operation, identity, content_type
        )
        if created:
            try:
                receipt = await self.work.run(self.storage.publish, path, intent)
                # Preserve the exact receipt even when a later verification fails.
                await self._save_receipt(object_id, receipt)
                if (receipt.size_bytes, receipt.sha256) != (
                    intent.size_bytes,
                    intent.sha256,
                ):
                    raise StorageError("storage.source_changed")
                await self.work.run(self.storage.verify, receipt)
                await self._finish(object_id)
            except StorageError as exc:
                await self._fail(object_id, exc.code)
                raise
            except Exception:
                await self._fail(object_id, "storage.publication_failed")
                raise StorageError("storage.publication_failed") from None
        return await self._result(operation)

    async def publish(
        self,
        path: Path,
        *,
        operation_key: str,
        content_type: str = "application/octet-stream",
    ) -> PublishedFile:
        if self._closed:
            raise StorageError("storage.closed")
        if not isinstance(operation_key, str) or not 1 <= len(operation_key) <= 200:
            raise StorageError("storage.invalid_request")
        if self._reconciling or len(self._publications) >= self._max_publications:
            raise StorageError("storage.busy", retryable=True)
        # Cancellation must not discard a committed PUT receipt or release the
        # caller's staged input while its worker still reads it.
        task = asyncio.create_task(self._publish(path, operation_key, content_type))
        self._publications.add(task)
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            try:
                await drain_task(task)
            except Exception:
                pass
            raise
        finally:
            self._publications.discard(task)

    @staticmethod
    async def attach(
        db: AsyncSession,
        object_id: str,
        *,
        owner_kind: OwnerKind,
        owner_id: str,
        role: str,
    ) -> None:
        """Commit with the typed domain link, under that domain's mutation lock."""
        if (
            owner_kind
            not in {
                "content_publication",
                "user_avatar",
                "podcast_review_audio",
                "generated_image",
            }
            or not 1 <= len(owner_id) <= 120
            or not 1 <= len(role) <= 120
        ):
            raise StorageError("storage.invalid_request")
        row = await _locked_object(db, object_id)
        if row.state not in {"ready", "retired"} or not row.receipt_json:
            raise StorageError("storage.not_ready")
        await db.execute(
            insert_for_session(db, Reference)
            .values(
                owner_kind=owner_kind,
                owner_id=owner_id,
                role=role,
                object_id=object_id,
            )
            .on_conflict_do_nothing(
                index_elements=[
                    Reference.owner_kind,
                    Reference.owner_id,
                    Reference.role,
                ]
            )
        )
        actual = await db.scalar(
            select(Reference.object_id).where(
                Reference.owner_kind == owner_kind,
                Reference.owner_id == owner_id,
                Reference.role == role,
            )
        )
        if actual != object_id:
            raise StorageError("storage.reference_conflict")
        row.state = "ready"
        row.retire_after = None

    @staticmethod
    async def detach(
        db: AsyncSession,
        object_id: str,
        *,
        owner_kind: OwnerKind,
        owner_id: str,
        role: str,
        now: datetime | None = None,
    ) -> None:
        row = await _locked_object(db, object_id)
        await db.execute(
            delete(Reference).where(
                Reference.owner_kind == owner_kind,
                Reference.owner_id == owner_id,
                Reference.role == role,
                Reference.object_id == object_id,
            )
        )
        await _retire_if_unused(db, row, now or utc_now())

    @staticmethod
    async def release_publication(
        db: AsyncSession, operation_key: str, *, now: datetime | None = None
    ) -> None:
        pub = await db.get(Publication, operation_key)
        if pub is None:
            raise StorageError("storage.not_found")
        row = await _locked_object(db, pub.object_id)
        await db.refresh(pub)
        if pub.state == "pending":
            raise StorageError("storage.pending", retryable=True)
        if pub.state == "ready":
            pub.state = "released"
            await db.flush()
        await _retire_if_unused(db, row, now or utc_now())

    @staticmethod
    async def abandon_publication(db: AsyncSession, operation_key: str) -> None:
        """Release one failed/canceled domain preparation after its workers drain.

        Missing intent is harmless (failure may precede reservation). Do not fail
        a shared byte object or another operation. Ambiguous provider writes stay
        journaled for explicit reconciliation, never automatic upload retry.
        Caller must own this operation; it is not an account permission command.
        """
        pub = await db.get(Publication, operation_key)
        if pub is None:
            return
        row = await _locked_object(db, pub.object_id)
        await db.refresh(pub)
        if pub.state == "pending":
            pub.state = "failed"
        elif pub.state == "ready":
            pub.state = "released"
        await db.flush()
        await _retire_if_unused(db, row, utc_now())

    @asynccontextmanager
    async def lease(self, object_id: str) -> AsyncIterator[ObjectReceipt]:
        async with resource_lock("managed-reader", object_id, shared=True):
            async with self._local_lease(object_id) as receipt:
                yield receipt

    @asynccontextmanager
    async def _local_lease(self, object_id: str) -> AsyncIterator[ObjectReceipt]:
        if self._closed:
            raise StorageError("storage.closed")
        async with self._reader_lock:
            if self._closed:
                raise StorageError("storage.closed")
            if sum(self._readers.values()) >= 16:
                raise StorageError("storage.busy", retryable=True)
            async with open_async_session(self._sessions) as db:
                row = await _locked_object(db, object_id)
                if row.state not in {"ready", "retired"} or not row.receipt_json:
                    raise StorageError("storage.not_ready")
                receipt = ObjectReceipt.from_dict(row.receipt_json)
            self._readers[object_id] = self._readers.get(object_id, 0) + 1
            self._readers_idle.clear()
        try:
            yield receipt
        finally:
            count = self._readers[object_id] - 1
            if count:
                self._readers[object_id] = count
            else:
                del self._readers[object_id]
            if not self._readers:
                self._readers_idle.set()

    @asynccontextmanager
    async def stream(
        self, object_id: str, *, start: int | None = None, end: int | None = None
    ):
        async with self.lease(object_id) as receipt:
            async with self.work.resource(
                self.storage.open_read,
                receipt,
                start=start,
                end=end,
                close=lambda value: value.close(),
            ) as stream:
                yield _AsyncStream(self.work, stream, receipt)

    async def read_range(self, object_id: str, *, start: int, end: int) -> bytes:
        async with self.lease(object_id) as receipt:
            return await self.work.run(
                self.storage.read_range, receipt, start=start, end=end
            )

    @asynccontextmanager
    async def cached_range(
        self,
        object_id: str,
        *,
        start: int,
        end: int,
        speculative: bool = False,
    ):
        """Hold raw immutable bytes through decode; overlays never enter this cache."""
        async with self.lease(object_id) as receipt:
            if (
                type(start) is not int
                or type(end) is not int
                or not 0 <= start <= end < receipt.size_bytes
                or end - start + 1 > MAX_READ_BYTES
            ):
                raise StorageError("storage.invalid_range")
            async with self.read_cache.read(
                (receipt, start, end),
                end - start + 1,
                lambda: self.work.run(
                    self.storage.read_range, receipt, start=start, end=end
                ),
                speculative=speculative,
            ) as payload:
                yield payload

    @asynccontextmanager
    async def borrow_range(
        self,
        object_id: str,
        *,
        start: int,
        end: int,
        batch_end: int | None = None,
    ):
        """Borrow one exact immutable span, optionally filling a bounded neighbor span.

        Domain owners authorize every member and choose any forward-only proposal
        before closing SQL. The cache owns physical coalescing, never permission.
        Only the requested subview escapes; its lease must cover decoding and any
        worker drain. Ordinary bytes-returning ``cached_range`` stays unchanged.
        """
        async with self.lease(object_id) as receipt:
            if (
                type(start) is not int
                or type(end) is not int
                or not 0 <= start <= end < receipt.size_bytes
                or end - start + 1 > MAX_READ_BYTES
            ):
                raise StorageError("storage.invalid_range")
            # An unserviceable optional proposal cannot make an exact read fail.
            # It also cannot expand beyond this immutable receipt or SDK bound.
            if batch_end is not None and (
                type(batch_end) is not int
                or not end <= batch_end < receipt.size_bytes
                or batch_end - start + 1 > MAX_READ_BYTES
            ):
                batch_end = None
            async with self.read_cache.borrow_range(
                receipt,
                start,
                end,
                lambda first, last: self.work.run(
                    self.storage.read_range, receipt, start=first, end=last
                ),
                batch_end=batch_end,
            ) as payload:
                yield payload

    @asynccontextmanager
    async def materialize(self, object_id: str):
        async with self.lease(object_id) as receipt:
            if receipt.backend == "local":
                yield await self.work.run(self.storage.local.local_path, receipt)
            elif self.materializations is not None:
                async with self.materializations.acquire(receipt) as path:
                    yield path
            else:
                raise StorageError("storage.materialization_unconfigured")

    async def _run_maintenance(self, operation, *, reconciling: bool = False):
        if self._closed:
            raise StorageError("storage.closed")
        if self._maintenance or (reconciling and self._publications):
            raise StorageError("storage.busy", retryable=True)
        # Admission and publication exclusion are atomic on this event loop.
        # Only recovery excludes publishers; collection keeps its row-lock rules.
        self._reconciling = reconciling
        task = asyncio.create_task(operation())
        self._maintenance.add(task)
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            try:
                await drain_task(task)
            except Exception:
                pass
            raise
        finally:
            self._maintenance.discard(task)
            self._reconciling = False

    async def reconcile(self, object_id: str) -> None:
        await self._run_maintenance(
            lambda: self._reconcile(object_id), reconciling=True
        )

    async def reconcile_batch(
        self, *, after_id: str | None = None, limit: int = 32
    ) -> ReconciliationBatch:
        """Recover one keyset page after publishers drain, without repeating PUT.

        Advance using last_id even when a row fails unchanged. Only per-object
        StorageError failures are counted; database-wide failures propagate.
        """
        return await self._run_maintenance(
            lambda: self._reconcile_batch(after_id=after_id, limit=limit),
            reconciling=True,
        )

    async def _reconcile_batch(
        self, *, after_id: str | None, limit: int
    ) -> ReconciliationBatch:
        if (
            type(limit) is not int
            or not 1 <= limit <= 256
            or (after_id is not None and not isinstance(after_id, str))
        ):
            raise StorageError("storage.invalid_request")
        statement = (
            select(Object.id)
            .where(Object.state.in_(("pending", "failed")))
            .order_by(Object.id)
            .limit(limit)
        )
        if after_id is not None:
            statement = statement.where(Object.id > after_id)
        async with open_async_session(self._sessions) as db:
            ids = list((await db.scalars(statement)).all())
        failed = 0
        for object_id in ids:
            try:
                await self._reconcile(object_id)
            except StorageError:
                # Keep no exception/receipt inventory or private diagnostic data.
                failed += 1
        return ReconciliationBatch(len(ids), failed, ids[-1] if ids else None)

    async def _reconcile(self, object_id: str) -> None:
        """Startup/operator recovery, never a retry of a failed user upload.

        A recovered failed PUT is retained only for cleanup; it cannot turn the
        terminal failed operation into Ready. Call after publication workers drain.
        """
        async with open_async_session(self._sessions) as db:
            try:
                row = await _locked_object(db, object_id)
            except (TypeError, ValueError):
                # Malformed persisted JSON/typed values are row-local failures,
                # not SQLAlchemy connection/query failures (which must escape).
                raise StorageError("storage.invalid_reference") from None
            if row.state not in {"pending", "failed"}:
                return
            previous_state = row.state
            intent = ObjectReceipt.from_dict(
                row.receipt_json if row.receipt_json is not None else row.intent_json
            )
        try:
            receipt = await self.work.run(self.storage.recover, intent)
        except StorageError as exc:
            if previous_state == "pending":
                await self._fail(object_id, exc.code)
            if exc.code == "storage.not_found":
                return
            raise
        await self._save_receipt(object_id, receipt)
        if previous_state == "pending":
            try:
                await self._finish(object_id)
            except StorageError as exc:
                await self._fail(object_id, exc.code)
                raise
        else:
            async with open_async_session(self._sessions) as db:
                row = await _locked_object(db, object_id)
                if row.state == "failed":
                    row.state = "retired"
                    row.retire_after = utc_now() + _retirement_grace(row)
                    await db.commit()

    async def collect(self, *, now: datetime | None = None, limit: int = 32) -> int:
        """Visit one bounded page, advancing past failures and retrying next sweep.

        Progress belongs to this App owner, not persisted authorization or a
        deletion claim. A restart begins a new sweep. Each candidate is still
        rechecked under the existing reader/reference locks before provider I/O.
        """
        return await self._run_maintenance(lambda: self._collect(now=now, limit=limit))

    async def _collection_page(
        self, *, now: datetime, limit: int
    ) -> list[tuple[datetime, str]]:
        statement = (
            select(Object.retire_after, Object.id)
            .where(
                Object.state.in_(("retired", "deleting")),
                Object.retire_after <= min(now, self._collect_until or now),
            )
            .order_by(Object.retire_after, Object.id)
            .limit(limit)
        )
        if self._collect_after is not None:
            deadline, object_id = self._collect_after
            statement = statement.where(
                or_(
                    Object.retire_after > deadline,
                    (Object.retire_after == deadline) & (Object.id > object_id),
                )
            )
        async with open_async_session(self._sessions) as db:
            return [
                (deadline, object_id)
                for deadline, object_id in await db.execute(statement)
            ]

    async def _collect(self, *, now: datetime | None, limit: int) -> int:
        if type(limit) is not int or not 1 <= limit <= 256:
            raise StorageError("storage.invalid_request")
        now = now or utc_now()
        if self._collect_after is None:
            self._collect_until = now
        candidates = await self._collection_page(now=now, limit=limit)
        if not candidates and self._collect_after is not None:
            # At most one empty-tail lookup before a fresh bounded page. No
            # candidate is visited twice or extra provider work admitted here.
            self._collect_after = None
            self._collect_until = now
            candidates = await self._collection_page(now=now, limit=limit)
        removed = 0
        for deadline, object_id in candidates:
            try:
                removed += await self._collect_one(object_id, now=now)
            except StorageError:
                # Bad/missing exact receipts are row-local. Never discard them
                # or substitute intent; SQL/driver failures must still propagate.
                pass
            # Advance only after the owned row work settles. A DB failure leaves
            # the failing candidate eligible for the next call, not skipped.
            self._collect_after = (deadline, object_id)
        if len(candidates) < limit:
            self._collect_after = None
            self._collect_until = None
        return removed

    async def _collect_one(self, object_id: str, *, now: datetime) -> bool:
        """Never delete bytes leased by another App during a release overlap."""
        async with try_resource_lock("managed-reader", object_id) as acquired:
            if not acquired:
                return False
            return await self._collect_one_locked(object_id, now=now)

    async def _collect_one_locked(self, object_id: str, *, now: datetime) -> bool:
        async with self._reader_lock:
            if self._readers.get(object_id):
                return False
            async with open_async_session(self._sessions) as db:
                try:
                    row = await _locked_object(db, object_id)
                except (TypeError, ValueError):
                    raise StorageError("storage.invalid_reference") from None
                if (
                    row.state not in {"retired", "deleting"}
                    or not row.retire_after
                    or row.retire_after > now
                    or await _referenced(db, object_id)
                ):
                    return False
                if not row.receipt_json:
                    return False
                receipt = ObjectReceipt.from_dict(row.receipt_json)
                row.state = "deleting"
                row.dedupe_key = None
                await db.commit()
        try:
            await self.work.run(self.storage.cleanup, receipt)
        except StorageError as exc:
            async with open_async_session(self._sessions) as db:
                row = await _locked_object(db, object_id)
                row.error_code = exc.code
                await db.commit()
            return False
        async with open_async_session(self._sessions) as db:
            row = await _locked_object(db, object_id)
            row.state = "deleted"
            row.deleted_at = now
            row.error_code = None
            await db.commit()
        return True

    async def _stop(self) -> None:
        tasks = self._publications | self._maintenance
        if tasks:
            await asyncio.gather(*tuple(tasks), return_exceptions=True)
        async with self._reader_lock:
            pass
        await self._readers_idle.wait()
        try:
            await self.read_cache.aclose()
        finally:
            try:
                if self.workspaces is not None:
                    await self.workspaces.aclose()
            finally:
                try:
                    if self.materializations is not None:
                        await self.materializations.aclose()
                finally:
                    try:
                        await self.work.run(self.storage.close)
                    finally:
                        await self.work.aclose()

    async def aclose(self) -> None:
        self._closed = True
        if self._shutdown is None:
            self._shutdown = asyncio.create_task(self._stop())
        try:
            await asyncio.shield(self._shutdown)
        except asyncio.CancelledError:
            await drain_task(self._shutdown)
            raise


class _AsyncStream:
    def __init__(self, work, stream, receipt):
        self._work = work
        self._stream = stream
        self.receipt = receipt
        self.length = stream.length

    async def read(self, size: int = 64 * 1024) -> bytes:
        return await self._work.run(self._stream.read, size)
