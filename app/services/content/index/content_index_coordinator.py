import asyncio
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Protocol


logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ContentIndexRunContext:
    scope: str
    generation: int
    reason: str


ContentIndexScanner = Callable[[ContentIndexRunContext], Awaitable[dict[str, Any]]]


class ContentIndexStateRepository(Protocol):
    async def allocate_generation(self, scope: str, reason: str) -> int: ...

    async def finish_generation(
        self, scope: str, generation: int, stats: dict[str, Any]
    ) -> None: ...

    async def fail_generation(
        self, scope: str, generation: int, error: str
    ) -> None: ...

    async def request_rerun(self, scope: str, reason: str) -> None: ...

    async def consume_rerun(self, scope: str) -> bool: ...


class ContentIndexCoordinator:
    def __init__(self, state_repository: ContentIndexStateRepository) -> None:
        self._state_repository = state_repository
        self._scanners: dict[str, ContentIndexScanner] = {}
        self._locks: dict[str, asyncio.Lock] = {}
        self._tasks: dict[str, asyncio.Task[dict[str, Any]]] = {}

    def register_scanner(self, scope: str, scanner: ContentIndexScanner) -> None:
        self._scanners[scope] = scanner

    async def trigger(self, scope: str, *, reason: str) -> None:
        self._scanner_for(scope)
        lock = self._lock_for(scope)
        task = self._tasks.get(scope)
        if lock.locked() or (task is not None and not task.done()):
            logger.info(
                "Content index scan already running; rerun requested: scope=%s reason=%s",
                scope,
                reason,
            )
            await self._state_repository.request_rerun(scope, reason)
            return

        logger.info("Content index scan scheduled: scope=%s reason=%s", scope, reason)
        task = asyncio.create_task(self.run_now(scope, reason=reason))
        self._tasks[scope] = task
        task.add_done_callback(lambda done_task: self._clear_task(scope, done_task))

    async def run_now(self, scope: str, *, reason: str) -> dict[str, Any]:
        scanner = self._scanner_for(scope)
        lock = self._lock_for(scope)
        if lock.locked():
            logger.info(
                "Content index scan already running; waiting run requested: scope=%s reason=%s",
                scope,
                reason,
            )
            await self._state_repository.request_rerun(scope, reason)
            task = self._tasks.get(scope)
            if task is not None and task is not asyncio.current_task():
                return await task
            return {"status": "rerun_requested"}

        async with lock:
            runs = 0
            last_stats: dict[str, Any] = {}
            completed_with_failures = False
            run_reason = reason
            while True:
                generation = await self._state_repository.allocate_generation(
                    scope, run_reason
                )
                context = ContentIndexRunContext(
                    scope=scope, generation=generation, reason=run_reason
                )
                try:
                    logger.info(
                        "Content index scan started: scope=%s generation=%s reason=%s",
                        scope,
                        generation,
                        run_reason,
                    )
                    last_stats = await scanner(context)
                except Exception as exc:
                    logger.warning(
                        "Content index scan failed: scope=%s generation=%s error=%s",
                        scope,
                        generation,
                        exc,
                        exc_info=True,
                    )
                    await self._state_repository.fail_generation(
                        scope, generation, str(exc)
                    )
                    raise

                await self._state_repository.finish_generation(
                    scope, generation, last_stats
                )
                run_outcome = (
                    "completed_with_failures"
                    if last_stats.get("failed")
                    else "completed"
                )
                completed_with_failures = (
                    completed_with_failures or run_outcome == "completed_with_failures"
                )
                logger.info(
                    "Content index scan completed: scope=%s generation=%s "
                    "outcome=%s stats=%s",
                    scope,
                    generation,
                    run_outcome,
                    last_stats,
                )
                runs += 1
                if not await self._state_repository.consume_rerun(scope):
                    break
                logger.info(
                    "Content index rerun consumed: scope=%s previous_generation=%s",
                    scope,
                    generation,
                )
                run_reason = "rerun"

            return {
                "status": (
                    "completed_with_failures"
                    if completed_with_failures
                    else "completed"
                ),
                "runs": runs,
                "stats": last_stats,
            }

    async def wait_for_idle(self, scope: str) -> None:
        task = self._tasks.get(scope)
        if task is not None:
            await task

    def is_running(self, scope: str) -> bool:
        task = self._tasks.get(scope)
        if task is not None and not task.done():
            return True
        lock = self._locks.get(scope)
        return bool(lock and lock.locked())

    def _scanner_for(self, scope: str) -> ContentIndexScanner:
        scanner = self._scanners.get(scope)
        if scanner is None:
            raise KeyError(f"No content index scanner registered for scope '{scope}'")
        return scanner

    def _lock_for(self, scope: str) -> asyncio.Lock:
        lock = self._locks.get(scope)
        if lock is None:
            lock = asyncio.Lock()
            self._locks[scope] = lock
        return lock

    def _clear_task(self, scope: str, done_task: asyncio.Task[dict[str, Any]]) -> None:
        if self._tasks.get(scope) is done_task:
            self._tasks.pop(scope, None)

        try:
            exc = done_task.exception()
        except asyncio.CancelledError:
            return

        if exc is not None:
            logger.warning(
                "Content index background task failed: scope=%s error=%s",
                scope,
                exc,
            )
