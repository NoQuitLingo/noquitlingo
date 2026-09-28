"""Leased preparation directories sharing the materialization volume budget.

Only the owner may clean these paths. Keep the lease across native work and
publication, not merely until an awaiter is canceled. The complete reservation
remains unwritten (conservative free-space accounting) while arbitrary native
work can still grow; this service does not claim to impose an OS disk quota.
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from pathlib import Path
import shutil
from uuid import uuid4

from app.services.core.managed_storage import StorageError
from app.services.core.process_workspace import ProcessWorkspace
from app.services.core.storage_materialization import (
    DiskBudget,
    StorageMaterializations,
)
from app.services.core.storage_work import StorageWork, drain_task


class StorageWorkspaces:
    def __init__(
        self,
        root: Path,
        budget: DiskBudget,
        work: StorageWork,
        *,
        materializations: StorageMaterializations | None = None,
    ):
        if not root.resolve().is_relative_to(budget.root):
            raise StorageError("storage.invalid_configuration")
        self.root = root.resolve() / ("session-" + uuid4().hex)
        self.root.mkdir(parents=True, exist_ok=False, mode=0o700)
        self.budget, self.work = budget, work
        self._materializations = materializations
        self._owned = {}
        self._users = 0
        self._idle = asyncio.Event()
        self._idle.set()
        self._closed = False
        self._shutdown: asyncio.Task | None = None

    def _create(self, max_bytes: int) -> ProcessWorkspace:
        reservation = self.budget.reserve(max_bytes)
        path = self.root / uuid4().hex
        try:
            workspace = ProcessWorkspace(
                path, max_bytes=max_bytes, min_free_bytes=self.budget.min_free_bytes
            )
            path.mkdir(exist_ok=False, mode=0o700)
        except BaseException:
            reservation.release()
            raise
        self._owned[path] = reservation
        return workspace

    def _delete(self, workspace: ProcessWorkspace) -> None:
        path = workspace.root
        reservation = self._owned.get(path)
        if reservation is None:
            return
        try:
            shutil.rmtree(path)
        except FileNotFoundError:
            if path.exists():
                raise StorageError("storage.local_io_failed") from None
        except OSError:
            # Capacity is not reusable until the bytes have actually gone.
            raise StorageError("storage.local_io_failed") from None
        reservation.release()
        self._owned.pop(path, None)

    @asynccontextmanager
    async def acquire(self, max_bytes: int):
        if self._closed:
            raise StorageError("storage.closed")
        self._users += 1
        self._idle.clear()
        workspace = None
        try:
            try:
                workspace = await self.work.run(
                    self._create, max_bytes, discard=self._delete
                )
            except StorageError as exc:
                if (
                    exc.code != "storage.capacity_exhausted"
                    or self._materializations is None
                ):
                    raise
                # Only idle cache files are disposable. Never evict another
                # preparation/intake or a leased file to admit this job.
                await self._materializations.evict_idle()
                workspace = await self.work.run(
                    self._create, max_bytes, discard=self._delete
                )
            yield workspace
        finally:
            try:
                if workspace is not None:
                    cleanup = asyncio.create_task(
                        self.work.run(self._delete, workspace)
                    )
                    try:
                        await asyncio.shield(cleanup)
                    except asyncio.CancelledError:
                        await drain_task(cleanup)
                        raise
            finally:
                self._users -= 1
                if self._users == 0:
                    self._idle.set()

    async def _stop(self) -> None:
        await self._idle.wait()
        for path, reservation in list(self._owned.items()):
            await self.work.run(
                self._delete, ProcessWorkspace(path, max_bytes=reservation.size)
            )
        await self.work.run(self.root.rmdir)

    async def aclose(self) -> None:
        self._closed = True
        if self._shutdown is None:
            self._shutdown = asyncio.create_task(self._stop())
        try:
            await asyncio.shield(self._shutdown)
        except asyncio.CancelledError:
            await drain_task(self._shutdown)
            raise
