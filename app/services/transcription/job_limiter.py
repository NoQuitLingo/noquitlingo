from __future__ import annotations

import asyncio
import time
from collections import deque

from app.config import settings


class JobReservation:
    def __init__(self, limiter: "BoundedJobLimiter") -> None:
        self._limiter = limiter
        self._started = False
        self._released = False
        self._host_reserved = None
        self._host_active = None

    async def wait_for_start(self) -> None:
        await self._limiter._wait_for_start(self)

    async def release(self) -> None:
        await self._limiter._release(self)


class BoundedJobLimiter:
    """In-memory cap for accepted background jobs and active workers."""

    def __init__(
        self,
        *,
        max_concurrent: int,
        max_queued: int,
        deployment_name: str | None = None,
    ) -> None:
        self._deployment_name = deployment_name
        self._max_concurrent = max(1, int(max_concurrent))
        self._max_queued = max(0, int(max_queued))
        self._condition = asyncio.Condition()
        self._queue: deque[JobReservation] = deque()
        self._reserved = 0
        self._active = 0
        self._queued = 0
        self._idle_since: float | None = time.monotonic()

    @property
    def max_concurrent(self) -> int:
        return self._max_concurrent

    @property
    def max_queued(self) -> int:
        return self._max_queued

    @property
    def reserved_count(self) -> int:
        return self._reserved

    @property
    def active_count(self) -> int:
        return self._active

    @property
    def queued_count(self) -> int:
        return self._queued

    @property
    def idle_since(self) -> float | None:
        """Monotonic time the queue last emptied, or None while work is reserved."""
        return self._idle_since

    def try_reserve(self) -> JobReservation | None:
        from app.services.core.deployment_runtime import current, try_capacity

        host_reserved = None
        if current() is not None and self._deployment_name:
            host_reserved = try_capacity(
                self._deployment_name + ":accepted",
                self._max_concurrent + self._max_queued,
            )
            if host_reserved is None:
                return None
        if self._reserved >= self._max_concurrent + self._max_queued:
            if host_reserved is not None:
                host_reserved.close()
            return None
        self._idle_since = None
        self._reserved += 1
        self._queued += 1
        reservation = JobReservation(self)
        reservation._host_reserved = host_reserved
        self._queue.append(reservation)
        return reservation

    async def _wait_for_start(self, reservation: JobReservation) -> None:
        async with self._condition:
            if reservation._released or reservation._started:
                return
            while (
                self._active >= self._max_concurrent
                or not self._queue
                or self._queue[0] is not reservation
            ):
                await self._condition.wait()
                if reservation._released:
                    return
            reservation._started = True
            self._queue.popleft()
            self._queued = max(0, self._queued - 1)
            self._active += 1
        if reservation._host_reserved is not None:
            from app.services.core.deployment_runtime import try_capacity

            while not reservation._released:
                reservation._host_active = try_capacity(
                    self._deployment_name + ":active", self._max_concurrent
                )
                if reservation._host_active is not None:
                    return
                await asyncio.sleep(0.05)

    async def _release(self, reservation: JobReservation) -> None:
        async with self._condition:
            if reservation._released:
                return
            reservation._released = True
            for lock in (reservation._host_active, reservation._host_reserved):
                if lock is not None:
                    lock.close()
            self._reserved = max(0, self._reserved - 1)
            if reservation._started:
                self._active = max(0, self._active - 1)
            else:
                try:
                    self._queue.remove(reservation)
                except ValueError:
                    pass
                self._queued = max(0, self._queued - 1)
            if self._reserved == 0:
                self._idle_since = time.monotonic()
            self._condition.notify_all()


transcription_job_limiter = BoundedJobLimiter(
    deployment_name="transcription",
    max_concurrent=settings.TRANSCRIPTION_MAX_CONCURRENT_JOBS,
    max_queued=settings.TRANSCRIPTION_MAX_QUEUED_JOBS,
)
