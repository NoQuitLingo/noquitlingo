"""Leased preparation directories sharing the materialization volume budget.

Only the owner may clean these paths. Keep the lease across native work and
publication, not merely until an awaiter is canceled. The complete reservation
remains unwritten (conservative free-space accounting) while arbitrary native
work can still grow; this service does not claim to impose an OS disk quota.
"""

from __future__ import annotations

import asyncio
from contextlib import AsyncExitStack, asynccontextmanager
from pathlib import Path
import shutil
from uuid import uuid4

from app.services.core.managed_storage import StorageError
from app.services.core.process_workspace import ProcessWorkspace
from app.services.core.storage_materialization import (
    DiskBudget,
    StorageMaterializations,
)
from app.services.core.storage_scratch import ScratchSession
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
        self._scratch = ScratchSession(root, "preparation")
        self.root = self._scratch.root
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
            try:
                exposure = self._scratch.expose()
            except BaseException:
                path.rmdir()
                raise
        except BaseException:
            reservation.release()
            raise
        self._owned[path] = (reservation, exposure)
        return workspace

    def _delete(self, workspace: ProcessWorkspace) -> None:
        path = workspace.root
        owned = self._owned.get(path)
        if owned is None:
            return
        reservation, exposure = owned
        # The caller has drained native work before returning the workspace.
        # Once that evidence is recorded, a failed deletion is restart-cleanable.
        if exposure is not None:
            self._scratch.unexpose(exposure)
            self._owned[path] = (reservation, None)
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
        try:
            async with AsyncExitStack() as owners:

                async def acquire():
                    return await owners.enter_async_context(
                        self.work.resource(self._create, max_bytes, close=self._delete)
                    )

                try:
                    workspace = await acquire()
                except StorageError as exc:
                    if (
                        exc.code != "storage.capacity_exhausted"
                        or self._materializations is None
                    ):
                        raise
                    # Only idle caches may be evicted; foreground/preparation
                    # leases stay protected. Retry acquisition, never the job.
                    await self._materializations.evict_idle()
                    workspace = await acquire()
                # Teardown capacity was reserved before creating the directory.
                # A saturated foreground queue cannot abandon its bytes/budget.
                yield workspace
        finally:
            self._users -= 1
            if self._users == 0:
                self._idle.set()

    async def _stop(self) -> None:
        await self._idle.wait()
        for path, (reservation, _) in list(self._owned.items()):
            await self.work.run(
                self._delete, ProcessWorkspace(path, max_bytes=reservation.size)
            )
        await self.work.run(self._scratch.close)

    async def aclose(self) -> None:
        self._closed = True
        if self._shutdown is None:
            self._shutdown = asyncio.create_task(self._stop())
        try:
            await asyncio.shield(self._shutdown)
        except asyncio.CancelledError:
            await drain_task(self._shutdown)
            raise
