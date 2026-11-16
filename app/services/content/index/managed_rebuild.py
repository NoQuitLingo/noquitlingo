"""App-owned, DB-selected maintenance over the existing import/worker machinery.

One active rebuild and at most three scope owners; no provider operation retains
SQL. Current publications serve until fenced atomic activation. Failed work is
recorded, never automatically retried for the same input/policy, and never resumes
an old PUT. Startup recovery runs only after the previous App has stopped.
"""

from __future__ import annotations

import asyncio
import logging
import re
from uuid import uuid4

from sqlalchemy import or_, select
from sqlalchemy.exc import SQLAlchemyError

from app.core.datetime_utils import utc_now
from app.db.pragmas import begin_sqlite_write
from app.services.core.cache_invalidation import invalidate_content
from app.services.core.managed_storage import StorageError
from app.services.core.observability import log_event
from app.services.core.storage_work import drain_task
from app.models.content.content_orm import SourceItem
from app.models.content.library_entry_orm import LibraryEntry
from app.models.core.managed_storage_orm import ManagedObjectPublication
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.library_entries import (
    LibraryEntryError,
    lock_imported_item,
)
from app.services.content.index.managed_build_candidates import stale_managed_builds
from app.services.content.index.managed_rebuild_repository import (
    ATTEMPT_KEY,
    RebuildClaim,
    activate_rebuild,
    claim_managed_rebuild,
    finish_attempt,
    load_rebuild_input,
    rebuild_kinds,
)

logger = logging.getLogger(__name__)
_COMPONENT = re.compile(
    r"(?:epub|pdf|comic|audiobook)-import:rebuild:[0-9a-f]{32}:[0-9a-f]{64}"
)


class ManagedRebuilds:
    def __init__(self, files, session_factory, config):
        self._files, self._sessions, self._config = files, session_factory, config
        self._serial = asyncio.Lock()
        self._tasks: set[asyncio.Task] = set()
        self._closing = False
        self._recovering = False
        self._shutdown = None

    async def _sql(self, call, *, write=False):
        async def phase():
            async with self._sessions() as db:
                if write and db.get_bind().dialect.name == "sqlite":
                    await begin_sqlite_write(db)
                result = await call(db)
                if write:
                    await db.commit()
                return result

        task = asyncio.create_task(phase())
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            # Provisional driver checkout and commit must finish before the owner
            # proceeds to failure cleanup or closes shared files/session pools.
            await drain_task(task)
            raise

    async def run(self, *, scope="all", item_id=None, retry_failed=False):
        rebuild_kinds(scope)
        if item_id is not None and (type(item_id) is not int or item_id <= 0):
            raise ValueError("Invalid managed rebuild item")
        if type(retry_failed) is not bool or (retry_failed and item_id is None):
            raise ValueError("Retry requires one explicit managed item")
        if self._closing or self._recovering:
            raise StorageError("storage.closed")
        if len(self._tasks) >= 3:
            raise StorageError("storage.busy", retryable=True)
        task = asyncio.create_task(self._run(scope, item_id, retry_failed))
        self._tasks.add(task)
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            task.cancel()
            try:
                await drain_task(task)
            except asyncio.CancelledError:
                pass
            raise
        finally:
            self._tasks.discard(task)

    async def _run(self, scope, item_id, retry_failed):
        from app.services.core.deployment_runtime import resource_lock

        stats = {"considered": 0, "rebuilt": 0, "failed": 0, "skipped": 0}
        async with self._serial, resource_lock("managed-rebuild", "global"):
            after = 0
            while not self._closing:
                page = await self._sql(
                    lambda db: stale_managed_builds(
                        db,
                        scope=scope,
                        after_item_id=after,
                        item_id=item_id,
                    )
                )
                for candidate in page.candidates:
                    if self._closing:
                        return stats
                    stats["considered"] += 1
                    outcome = await self._one(candidate, retry_failed)
                    stats[outcome] += 1
                if not page.has_more:
                    break
                after = page.after_item_id
        return stats

    async def _one(self, candidate, retry_failed):
        from app.services.content.index.managed_rebuild_preparation import (
            prepare_managed_rebuild,
        )

        operation = "rebuild:" + uuid4().hex
        # Enough identity to retire a claim whose commit completed while its
        # caller was canceled. No stale snapshot is used to activate anything.
        cleanup_claim = RebuildClaim(candidate, operation, "", "", None, None)
        should_finish = True
        try:
            claim = await self._sql(
                lambda db: claim_managed_rebuild(
                    db,
                    candidate=candidate,
                    operation_key=operation,
                    retry_failed=retry_failed,
                ),
                write=True,
            )
            if claim is None:
                should_finish = False
                return "skipped"
            source = await self._sql(
                lambda db: load_rebuild_input(db, claim), write=True
            )

            async def retain_failure(report):
                await self._sql(
                    lambda db: finish_attempt(
                        db, claim=claim, status="failed", parse_report=report
                    ),
                    write=True,
                )

            async with prepare_managed_rebuild(
                self._files,
                self._sessions,
                operation_key=operation,
                source=source,
                config=self._config,
                on_parse_failure=retain_failure,
            ) as prepared:
                try:
                    await self._sql(
                        lambda db: activate_rebuild(
                            db,
                            claim=claim,
                            candidate=prepared,
                        ),
                        write=True,
                    )
                finally:
                    # Drop the consumer reference before preparation releases its
                    # charged candidate metadata and workspace.
                    prepared = None
            await self._invalidate(candidate.item_id)
            return "rebuilt"
        except SQLAlchemyError:
            raise  # Database-wide failure is not a successfully completed pass.
        except Exception as exc:
            log_event(
                logger,
                "content.rebuild.failed",
                level=logging.WARNING,
                fields={"kind": candidate.kind, "exception_class": type(exc).__name__},
            )
            return "failed"
        finally:
            if should_finish:
                # Called after preparation/native/provider teardown. A completed
                # record is left unchanged, including an ambiguous commit result.
                cleanup = asyncio.create_task(
                    self._sql(
                        lambda db: finish_attempt(
                            db,
                            claim=cleanup_claim,
                            status="failed",
                        ),
                        write=True,
                    )
                )
                await drain_task(cleanup)

    async def _invalidate(self, item_id):
        after = ""
        while True:

            async def users(db):
                return list(
                    await db.scalars(
                        select(LibraryEntry.user_id)
                        .where(
                            LibraryEntry.source_item_id == item_id,
                            LibraryEntry.status == "active",
                            LibraryEntry.user_id > after,
                        )
                        .order_by(LibraryEntry.user_id)
                        .limit(128)
                    )
                )

            page = await self._sql(users)
            for user_id in page:
                try:
                    await invalidate_content(user_id)
                except Exception as exc:
                    log_event(
                        logger,
                        "content.rebuild.invalidation_failed",
                        level=logging.WARNING,
                        fields={"exception_class": type(exc).__name__},
                    )
            if len(page) < 128:
                return
            after = page[-1]

    async def recover(self):
        """Startup only, before admission: abandon exact interrupted work, not retry."""
        if self._closing or self._tasks or self._recovering:
            raise StorageError("storage.busy", retryable=True)
        self._recovering = True
        task = asyncio.create_task(self._recover())
        self._tasks.add(task)
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            await drain_task(task)
            raise
        finally:
            self._tasks.discard(task)
            self._recovering = False

    async def _recover(self):
        # Exact prefix belongs exclusively to this App's rebuild owner. No age,
        # native PID, upload claim or arbitrary operator operation is inferred.
        after = ""
        released = 0
        while not self._closing:

            async def release(db):
                rows = (
                    await db.execute(
                        select(
                            ManagedObjectPublication.operation_key,
                            ManagedObjectPublication.object_id,
                        )
                        .where(
                            ManagedObjectPublication.operation_key > after,
                            ManagedObjectPublication.state.in_(("pending", "ready")),
                            or_(
                                *(
                                    ManagedObjectPublication.operation_key.startswith(
                                        f"{kind}-import:rebuild:"
                                    )
                                    for kind in rebuild_kinds("all")
                                )
                            ),
                        )
                        .order_by(ManagedObjectPublication.operation_key)
                        .limit(128)
                    )
                ).all()
                count = 0
                for row in sorted(
                    rows, key=lambda row: (row.object_id, row.operation_key)
                ):
                    if _COMPONENT.fullmatch(row.operation_key):
                        await self._files.abandon_publication(db, row.operation_key)
                        count += 1
                return (rows[-1].operation_key if rows else None), count

            next_after, count = await self._sql(release, write=True)
            released += count
            if next_after is None:
                break
            after = next_after
        after_id = 0
        while not self._closing:

            async def interrupt(db):
                ids = list(
                    await db.scalars(
                        select(SourceItem.id)
                        .where(
                            SourceItem.id > after_id,
                            SourceItem.detail_json[ATTEMPT_KEY]["status"].as_string()
                            == "running",
                        )
                        .order_by(SourceItem.id)
                        .limit(128)
                    )
                )
                for item_id in ids:
                    try:
                        item = await lock_imported_item(db, item_id)
                    except LibraryEntryError:
                        continue
                    await get_source_item_content(db, item.id)
                    attempt = (item.detail_json or {}).get(ATTEMPT_KEY)
                    if (
                        isinstance(attempt, dict)
                        and attempt.get("version") == 1
                        and attempt.get("status") == "running"
                        and isinstance(attempt.get("operation_key"), str)
                        and re.fullmatch(
                            r"rebuild:[0-9a-f]{32}", attempt["operation_key"]
                        )
                    ):
                        item.detail_json = {
                            **item.detail_json,
                            ATTEMPT_KEY: {
                                **attempt,
                                "status": "failed",
                                "completed_at": utc_now().isoformat(),
                            },
                        }
                return ids[-1] if ids else None

            next_id = await self._sql(interrupt, write=True)
            if next_id is None:
                break
            after_id = next_id
        return released

    async def _stop(self):
        self._closing = True
        # Startup SQL phases are allowed to finish; no later page will start.
        for task in tuple(self._tasks):
            if not self._recovering:
                task.cancel()
        if self._tasks:
            await asyncio.gather(*tuple(self._tasks), return_exceptions=True)

    async def aclose(self):
        if self._shutdown is None:
            self._closing = True
            self._shutdown = asyncio.create_task(self._stop())
        try:
            await asyncio.shield(self._shutdown)
        except asyncio.CancelledError:
            await drain_task(self._shutdown)
            raise
