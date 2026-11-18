import asyncio
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Protocol

from app.services.core.observability import log_event
from app.services.core.storage_work import drain_task


logger = logging.getLogger(__name__)
CONTENT_INDEX_FAILURE = "Content index rebuild failed. Please retry."
_COUNT_FIELDS = (
    "scanned",
    "candidates",
    "considered",
    "claimed",
    "rebuilt",
    "indexed",
    "indexed_items",
    "indexed_units",
    "skipped",
    "suppressed",
    "failed",
    "stale_items",
    "stale_units",
)


def content_index_counts(stats: dict[str, Any]) -> dict[str, int]:
    """Keep only aggregate counts, never item identities or provider diagnostics."""
    return {
        key: stats[key]
        for key in _COUNT_FIELDS
        if type(stats.get(key)) is int and stats[key] >= 0
    }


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
        self._tasks: dict[str, asyncio.Task[dict[str, Any]]] = {}
        self._rerun_reasons: dict[str, str] = {}
        self._closing = False
        self._shutdown: asyncio.Task[None] | None = None

    def register_scanner(self, scope: str, scanner: ContentIndexScanner) -> None:
        self._ensure_open()
        self._scanners[scope] = scanner

    async def trigger(self, scope: str, *, reason: str) -> None:
        self._schedule(scope, reason=reason)

    async def run_now(self, scope: str, *, reason: str) -> dict[str, Any]:
        return await self._wait(self._schedule(scope, reason=reason))

    def _schedule(self, scope: str, *, reason: str) -> asyncio.Task[dict[str, Any]]:
        self._ensure_open()
        scanner = self._scanner_for(scope)
        task = self._tasks.get(scope)
        if task is not None and not task.done():
            # Coalesce without starting a task/session for every caller. Only the
            # private scope owner writes the durable rerun state at its next phase.
            self._rerun_reasons[scope] = reason
            return task

        self._rerun_reasons.pop(scope, None)
        task = asyncio.create_task(self._run(scope, scanner, reason=reason))
        self._tasks[scope] = task
        task.add_done_callback(lambda done_task: self._clear_task(scope, done_task))
        return task

    async def _run(
        self, scope: str, scanner: ContentIndexScanner, *, reason: str
    ) -> dict[str, Any]:
        runs = 0
        last_stats: dict[str, int] = {}
        completed_with_failures = False
        run_reason = reason
        while not self._closing:
            generation = await self._state_call(
                self._state_repository.allocate_generation(scope, run_reason)
            )
            if self._closing:
                break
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
                last_stats = content_index_counts(await scanner(context))
                await self._state_call(
                    self._state_repository.finish_generation(
                        scope, generation, last_stats
                    )
                )
            except Exception as exc:
                log_event(
                    logger,
                    "content.index.run_failed",
                    level=logging.WARNING,
                    fields={
                        "scope": scope,
                        "generation": generation,
                        "exception_class": type(exc).__name__,
                    },
                )
                await self._state_call(
                    self._state_repository.fail_generation(
                        scope, generation, CONTENT_INDEX_FAILURE
                    )
                )
                raise

            run_outcome = (
                "completed_with_failures" if last_stats.get("failed") else "completed"
            )
            completed_with_failures |= run_outcome == "completed_with_failures"
            logger.info(
                "Content index scan completed: scope=%s generation=%s outcome=%s",
                scope,
                generation,
                run_outcome,
            )
            runs += 1
            if self._closing:
                break
            rerun_reason = self._rerun_reasons.get(scope)
            if rerun_reason is not None:
                await self._state_call(
                    self._state_repository.request_rerun(scope, rerun_reason)
                )
            if self._closing:
                break
            rerun = await self._state_call(self._state_repository.consume_rerun(scope))
            # Include triggers arriving while a state transaction was draining.
            rerun = self._rerun_reasons.pop(scope, None) is not None or rerun
            if self._closing or not rerun:
                break
            run_reason = "rerun"

        return {
            "status": (
                "completed_with_failures" if completed_with_failures else "completed"
            ),
            "runs": runs,
            "stats": last_stats,
        }

    @staticmethod
    async def _wait(task):
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            # A canceled waiter does not cancel shared work. It must still retain
            # ownership until checkout/native work drains, including repeat cancel.
            try:
                await drain_task(task)
            except (Exception, asyncio.CancelledError):
                pass
            raise

    async def _state_call(self, operation):
        # Do not inject cancellation into provisional driver checkout or commit.
        # The scope owner keeps this one short SQL phase until it has drained.
        return await self._wait(asyncio.create_task(operation))

    async def wait_for_idle(self, scope: str) -> None:
        task = self._tasks.get(scope)
        if task is not None:
            await self._wait(task)

    def is_running(self, scope: str) -> bool:
        task = self._tasks.get(scope)
        return task is not None and not task.done()

    async def aclose(self) -> None:
        self._closing = True
        if self._shutdown is None:
            self._shutdown = asyncio.create_task(self._close_tasks())
        await self._wait(self._shutdown)

    async def _close_tasks(self) -> None:
        tasks = tuple(self._tasks.values())
        for task in tasks:
            if not task.done() and not task.cancelling():
                task.cancel()
        for task in tasks:
            try:
                await drain_task(task)
            except (Exception, asyncio.CancelledError):
                pass
        self._rerun_reasons.clear()

    def _ensure_open(self) -> None:
        if self._closing:
            raise RuntimeError("Content index service is closed.")

    def _scanner_for(self, scope: str) -> ContentIndexScanner:
        scanner = self._scanners.get(scope)
        if scanner is None:
            raise KeyError("No content index scanner registered for scope")
        return scanner

    def _clear_task(self, scope: str, done_task: asyncio.Task[dict[str, Any]]) -> None:
        if self._tasks.get(scope) is done_task:
            self._tasks.pop(scope, None)
            self._rerun_reasons.pop(scope, None)

        try:
            exc = done_task.exception()
        except asyncio.CancelledError:
            return

        if exc is not None:
            log_event(
                logger,
                "content.index.task_failed",
                level=logging.WARNING,
                fields={"scope": scope, "exception_class": type(exc).__name__},
            )
