"""Shared lifetime of import component intents, not another processing state machine.

Domain workers build verified inputs outside transactions. Their durable import
operation owns this scope; typed publication acquires liveness before it exits.
Original acquisition/workspace files remain caller-owned, including on failure.
"""

import asyncio
from contextlib import asynccontextmanager
import hashlib

from sqlalchemy import select

from app.db.pragmas import begin_sqlite_write
from app.models.core.managed_storage_orm import ManagedObjectPublication
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import StorageError
from app.services.core.storage_work import drain_task


@asynccontextmanager
async def prepare_content_files(
    files: ManagedFiles, session_factory, *, kind: str, operation_key: str
):
    """Yield one receipt-checking component publisher; release intent on scope exit.

    The caller serializes one immutable logical import operation across completion
    and recovery. Operation IDs are internal journal identities, not user input or
    account permission. A failed upload requires a new intake/operation, not retry.
    Process crashes leave component intents for explicit reconciliation.
    """
    if kind not in {"epub", "pdf", "comic", "audiobook"} or (
        not isinstance(operation_key, str) or not 1 <= len(operation_key) <= 120
    ):
        raise StorageError("storage.invalid_request")
    operations = []
    open_scope = True

    async def publish(component, path, media_type, expected_sha256, expected_size=None):
        if not open_scope:
            raise StorageError("storage.closed")
        if not isinstance(component, str) or not component or len(operations) >= 20_000:
            raise StorageError("storage.invalid_request")
        operation = (
            f"{kind}-import:{operation_key}:"
            + hashlib.sha256(component.encode()).hexdigest()
        )
        operations.append(operation)  # before reserve/PUT, including ambiguous failure
        result = await files.publish(
            path, operation_key=operation, content_type=media_type
        )
        if result.receipt.sha256 != expected_sha256 or (
            expected_size is not None and result.receipt.size_bytes != expected_size
        ):
            raise StorageError("storage.source_changed")
        return result.object_id

    async def release():
        async with session_factory() as db:
            if db.get_bind().dialect.name == "sqlite":
                await begin_sqlite_write(db)
            # Item -> sorted-object is the domain mutation order. This cleanup has
            # no item lock, but must keep several shared object locks sorted too.
            keys = await db.scalars(
                select(ManagedObjectPublication.operation_key)
                .where(ManagedObjectPublication.operation_key.in_(operations))
                .order_by(
                    ManagedObjectPublication.object_id,
                    ManagedObjectPublication.operation_key,
                )
            )
            for key in keys:
                await files.abandon_publication(db, key)
            await db.commit()

    try:
        yield publish
    finally:
        open_scope = False
        if operations:
            # ManagedFiles.publish drains issued work before returning/canceling.
            # Don't release a workspace or leave half-cleaned intent on repeated cancel.
            cleanup = asyncio.create_task(release())
            try:
                await asyncio.shield(cleanup)
            except asyncio.CancelledError:
                await drain_task(cleanup)
                raise
