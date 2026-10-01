"""App-owned task retirement shared by the two normalized ASR owners.

This only owns starts, tasks and terminal cleanup. Admission, durable jobs,
heartbeats, input policy and publication transactions stay with their owners.
"""

import asyncio
import logging

from app.services.core.observability import ApplicationError, log_event
from app.services.core.storage_work import drain_task

logger = logging.getLogger(__name__)


def transcription_unavailable():
    return ApplicationError(
        code="audiobook.transcription_runtime_unavailable",
        status_code=503,
        safe_message="Audiobook transcription is temporarily unavailable. Try again later.",
        retryable=True,
        headers={"Cache-Control": "private, no-store"},
    )


async def finish_transcription_phase(operation):
    task = asyncio.create_task(operation)
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        await drain_task(task)
        raise


class TranscriptionTasks:
    def __init__(self, jobs):
        self.jobs = jobs
        self._starts = set()
        self._tasks = set()
        self._cleanup = set()
        self._closed = False
        self._shutdown = None

    async def start_owned(self, operation, *args):
        if self._closed:
            raise transcription_unavailable()
        task = asyncio.create_task(operation(*args))
        self._starts.add(task)
        try:
            return await asyncio.shield(task)
        except asyncio.CancelledError:
            # A committed job must be scheduled or retired even if HTTP goes away.
            await drain_task(task)
            raise
        finally:
            self._starts.discard(task)

    async def schedule(self, accepted, operation, *args):
        if self._closed:
            await finish_transcription_phase(self._retire(accepted))
            raise transcription_unavailable()
        task = asyncio.create_task(operation(accepted, *args))
        self._tasks.add(task)
        task.add_done_callback(lambda done: self._done(done, accepted))

    def _done(self, task, accepted):
        self._tasks.discard(task)
        if not task.cancelled():
            task.exception()
        # Cancellation before the coroutine starts still owns a durable job/slot.
        cleanup = asyncio.create_task(self._retire(accepted))
        self._cleanup.add(cleanup)
        cleanup.add_done_callback(self._cleanup_done)

    def _cleanup_done(self, task):
        self._cleanup.discard(task)
        if not task.cancelled() and (failure := task.exception()) is not None:
            log_event(
                logger,
                "audiobook.transcription.cleanup_failed",
                level=logging.WARNING,
                fields={"exception_class": type(failure).__name__},
            )

    async def _retire(self, accepted):
        try:
            if accepted.job is not None:
                await self.jobs._fail(accepted.job.id, "interrupted")
        finally:
            if accepted.reservation is not None:
                await accepted.reservation.release()

    async def _stop(self):
        if self._starts:
            await asyncio.gather(*tuple(self._starts), return_exceptions=True)
        tasks = tuple(self._tasks)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        while self._cleanup:
            await asyncio.gather(*tuple(self._cleanup), return_exceptions=True)

    async def aclose(self):
        self._closed = True
        if self._shutdown is None:
            self._shutdown = asyncio.create_task(self._stop())
        try:
            await asyncio.shield(self._shutdown)
        except asyncio.CancelledError:
            await drain_task(self._shutdown)
            raise
