from __future__ import annotations

import asyncio
import logging
import time
from collections import Counter, deque
from dataclasses import dataclass, field
from typing import Any

from app.config import settings
from app.core.db import AsyncSessionFactory, open_async_session
from app.services.core.ai_consent import consent_required
from app.services.core.runtime_metrics import runtime_metrics
from app.services.learning.sentence_study_service import (
    SentenceStudyService,
    sentence_study_service,
)
from app.services.usage import runtime as usage_runtime


logger = logging.getLogger(__name__)

_OVERLOAD_LOG_INTERVAL_SECONDS = 30.0


class CollocationOverloadedError(RuntimeError):
    def __init__(self, *, reason: str, retry_after_seconds: int) -> None:
        super().__init__(reason)
        self.reason = reason
        self.retry_after_seconds = retry_after_seconds


@dataclass(eq=False, slots=True)
class _Reservation:
    admission: "CollocationAdmission"
    active: bool = False
    released: bool = False
    queued_started: float | None = None
    queue_owner: str | None = field(default=None, repr=False)
    ready: asyncio.Event = field(default_factory=asyncio.Event)

    async def wait_for_start(self) -> None:
        if self.active or self.released:
            return
        try:
            await asyncio.wait_for(
                self.ready.wait(),
                timeout=self.admission.queue_wait_timeout_seconds,
            )
        except TimeoutError as exc:
            if self.admission.expire_queued(self):
                raise CollocationOverloadedError(
                    reason="queue_timeout",
                    retry_after_seconds=self.admission.retry_after_seconds,
                ) from exc
        except asyncio.CancelledError:
            self.admission.cancel_queued(self)
            raise

    async def release(self) -> None:
        self.admission.release(self)


class CollocationAdmission:
    """Finite, FIFO, process-local admission for provider work."""

    def __init__(
        self,
        *,
        max_concurrent: int,
        max_queued: int,
        queue_wait_timeout_seconds: float,
        retry_after_seconds: int,
    ) -> None:
        self.max_concurrent = max(1, int(max_concurrent))
        self.max_queued = max(0, int(max_queued))
        self.queue_wait_timeout_seconds = max(float(queue_wait_timeout_seconds), 0.001)
        self.retry_after_seconds = max(int(retry_after_seconds), 1)
        self._active = 0
        self._queue: deque[_Reservation] = deque()
        self._waiting: Counter[str | None] = Counter()
        self._last_overload_log_at: dict[str, float] = {}

    @property
    def active_count(self) -> int:
        return self._active

    @property
    def queued_count(self) -> int:
        return len(self._queue)

    def reserve(self, *, allow_queue: bool) -> _Reservation | None:
        reservation = _Reservation(admission=self)
        if self._active < self.max_concurrent and not self._queue:
            self._activate(reservation)
            return reservation

        if not allow_queue:
            return None

        # Only a new cache miss that actually waits takes a slot. Authentication
        # binds the account to the same scope used for provider admission.
        runtime = usage_runtime.get_usage_runtime()
        scope = usage_runtime.current_scope.get() if runtime.hosted else None
        owner = scope.account_key if scope else None
        user_limit = (
            runtime.service.capacity.user_collocation_waiting_sentences
            if owner is not None
            else None
        )
        full = (
            len(self._queue) >= self.max_queued
            if user_limit is None
            else self._waiting[owner] >= user_limit
        )
        if full:
            runtime_metrics.record_collocation_rejected()
            self._log_overload("queue_full")
            raise CollocationOverloadedError(
                reason="queue_full",
                retry_after_seconds=self.retry_after_seconds,
            )

        # Track owners even under the shared limit: a reload keeps existing waits.
        reservation.queue_owner = owner
        self._waiting[owner] += 1
        reservation.queued_started = time.perf_counter()
        self._queue.append(reservation)
        runtime_metrics.collocation_wait_started()
        return reservation

    def _activate(self, reservation: _Reservation) -> None:
        reservation.active = True
        self._active += 1
        runtime_metrics.collocation_active_started()
        reservation.ready.set()

    def _finish_queue_wait(self, reservation: _Reservation) -> None:
        if reservation.queued_started is None:
            return
        owner = reservation.queue_owner
        self._waiting[owner] -= 1
        if not self._waiting[owner]:
            del self._waiting[owner]
        runtime_metrics.collocation_wait_finished(
            time.perf_counter() - reservation.queued_started
        )
        reservation.queued_started = None

    def _promote_next(self) -> None:
        while self._queue and self._active < self.max_concurrent:
            reservation = self._queue.popleft()
            if reservation.released:
                continue
            self._finish_queue_wait(reservation)
            self._activate(reservation)

    def expire_queued(self, reservation: _Reservation) -> bool:
        if reservation.active or reservation.released:
            return False
        try:
            self._queue.remove(reservation)
        except ValueError:
            return False
        reservation.released = True
        self._finish_queue_wait(reservation)
        runtime_metrics.record_collocation_queue_timeout()
        self._log_overload("queue_timeout")
        return True

    def cancel_queued(self, reservation: _Reservation) -> bool:
        if reservation.active or reservation.released:
            return False
        try:
            self._queue.remove(reservation)
        except ValueError:
            return False
        reservation.released = True
        self._finish_queue_wait(reservation)
        runtime_metrics.record_collocation_cancelled()
        reservation.ready.set()
        return True

    def release(self, reservation: _Reservation) -> None:
        if reservation.released:
            return
        reservation.released = True
        if reservation.active:
            reservation.active = False
            self._active = max(self._active - 1, 0)
            runtime_metrics.collocation_active_finished()
        else:
            try:
                self._queue.remove(reservation)
            except ValueError:
                pass
            self._finish_queue_wait(reservation)
        self._promote_next()

    def _log_overload(self, reason: str) -> None:
        now = time.monotonic()
        last_logged_at = self._last_overload_log_at.get(reason)
        if (
            last_logged_at is not None
            and now - last_logged_at < _OVERLOAD_LOG_INTERVAL_SECONDS
        ):
            return
        self._last_overload_log_at[reason] = now
        logger.warning(
            "Collocation admission overload: reason=%s active=%s queued=%s "
            "max_active=%s retry_after_seconds=%s",
            reason,
            self._active,
            len(self._queue),
            self.max_concurrent,
            self.retry_after_seconds,
        )


@dataclass(slots=True)
class _Flight:
    reservation: _Reservation
    task: asyncio.Task[list[dict[str, Any]]] | None = None
    waiters: int = 0
    active: bool = False


class CollocationDetectionCoordinator:
    """Read/generate/write Collocations with finite admission and single-flight."""

    def __init__(
        self,
        service: SentenceStudyService,
        admission: CollocationAdmission,
    ) -> None:
        self._service = service
        self._admission = admission
        self._flights: dict[str, _Flight] = {}

    @property
    def in_flight_keys(self) -> set[str]:
        return set(self._flights)

    def reset_for_tests(self) -> None:
        for flight in self._flights.values():
            if flight.task is not None and not flight.task.done():
                flight.task.cancel()
        self._flights.clear()

    async def get_or_detect(
        self,
        sentence: str,
        session_factory: AsyncSessionFactory,
        *,
        cache_only: bool = False,
    ) -> list[dict[str, Any]]:
        cached = self._service.get_collocations_from_memory(sentence)
        if cached is not None:
            return cached

        async with open_async_session(session_factory) as db:
            cached = await self._service.load_collocations_from_db(db, sentence)
        if cached is not None:
            return cached

        if cache_only:
            raise consent_required()

        flight = self._get_or_start_flight(
            sentence,
            session_factory,
            allow_queue=True,
        )
        return await self._await_flight(flight)

    async def prefetch(
        self,
        sentence: str,
        session_factory: AsyncSessionFactory,
    ) -> list[dict[str, Any]] | None:
        cached = self._service.get_collocations_from_memory(sentence)
        if cached is not None:
            return cached

        async with open_async_session(session_factory) as db:
            cached = await self._service.load_collocations_from_db(db, sentence)
        if cached is not None:
            return cached

        cache_key = self._service.get_collocation_cache_key(sentence)
        flight = self._flights.get(cache_key)
        if flight is None:
            reservation = self._admission.reserve(allow_queue=False)
            if reservation is None:
                return None
            flight = self._start_flight(
                cache_key,
                sentence,
                session_factory,
                reservation,
            )
        return await self._await_flight(flight)

    def _get_or_start_flight(
        self,
        sentence: str,
        session_factory: AsyncSessionFactory,
        *,
        allow_queue: bool,
    ) -> _Flight:
        cache_key = self._service.get_collocation_cache_key(sentence)
        existing = self._flights.get(cache_key)
        if existing is not None:
            return existing

        reservation = self._admission.reserve(allow_queue=allow_queue)
        if reservation is None:
            raise CollocationOverloadedError(
                reason="prefetch_busy",
                retry_after_seconds=self._admission.retry_after_seconds,
            )
        return self._start_flight(
            cache_key,
            sentence,
            session_factory,
            reservation,
        )

    def _start_flight(
        self,
        cache_key: str,
        sentence: str,
        session_factory: AsyncSessionFactory,
        reservation: _Reservation,
    ) -> _Flight:
        flight = _Flight(reservation)
        task = asyncio.create_task(self._run_flight(flight, sentence, session_factory))
        flight.task = task
        self._flights[cache_key] = flight
        task.add_done_callback(
            lambda done, key=cache_key, current=flight: self._finish_flight(
                key, current, done
            )
        )
        return flight

    def _finish_flight(
        self,
        cache_key: str,
        flight: _Flight,
        task: asyncio.Task[list[dict[str, Any]]],
    ) -> None:
        if self._flights.get(cache_key) is flight:
            self._flights.pop(cache_key, None)
        if task.cancelled():
            # A task cancelled before its first step never runs its finally block.
            self._admission.release(flight.reservation)
            return
        try:
            task.exception()
        except asyncio.CancelledError:
            pass

    async def _await_flight(self, flight: _Flight) -> list[dict[str, Any]]:
        task = flight.task
        if task is None:
            raise RuntimeError("Collocation flight did not start")
        owns_wait = flight.waiters == 0 and flight.reservation.queue_owner is not None
        flight.waiters += 1
        try:
            return await asyncio.shield(task)
        finally:
            flight.waiters -= 1
            if not flight.active and not task.done():
                # A queued flight cannot outlive its initiating usage scope.
                # Let joiners retry rather than charging a different account.
                if owns_wait:
                    self._admission.cancel_queued(flight.reservation)
                if not flight.waiters:
                    task.cancel()

    async def _run_flight(
        self,
        flight: _Flight,
        sentence: str,
        session_factory: AsyncSessionFactory,
    ) -> list[dict[str, Any]]:
        reservation = flight.reservation
        try:
            await reservation.wait_for_start()
            if reservation.released:
                raise CollocationOverloadedError(
                    reason="queue_cancelled",
                    retry_after_seconds=self._admission.retry_after_seconds,
                )
            flight.active = True

            cached = self._service.get_collocations_from_memory(sentence)
            if cached is not None:
                return cached

            async with open_async_session(session_factory) as db:
                cached = await self._service.load_collocations_from_db(db, sentence)
            if cached is not None:
                return cached

            provider_started = time.perf_counter()
            try:
                generated = await self._service.generate_collocations(sentence)
            finally:
                runtime_metrics.record_collocation_provider_duration(
                    time.perf_counter() - provider_started
                )

            async with open_async_session(session_factory) as db:
                return await self._service.persist_collocations(
                    db,
                    sentence,
                    generated,
                )
        finally:
            await reservation.release()
            scope = usage_runtime.current_scope.get()
            if scope is not None and scope.closed:
                # An active shared flight can outlive its HTTP waiter. Once it
                # ends, retry finalization that could not release submitted work
                # when the request closed. Other unfinished/uncertain attempts
                # keep their existing holds.
                runtime = usage_runtime.get_usage_runtime()
                if runtime.hosted:
                    await runtime.close_scope(scope)


collocation_admission = CollocationAdmission(
    max_concurrent=settings.COLLOCATION_MAX_CONCURRENT_DETECTIONS,
    max_queued=settings.COLLOCATION_MAX_QUEUED_DETECTIONS,
    queue_wait_timeout_seconds=settings.COLLOCATION_QUEUE_WAIT_TIMEOUT_SECONDS,
    retry_after_seconds=settings.COLLOCATION_RETRY_AFTER_SECONDS,
)
collocation_detection_coordinator = CollocationDetectionCoordinator(
    sentence_study_service,
    collocation_admission,
)
