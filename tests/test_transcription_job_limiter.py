import asyncio

import pytest

from app.services.transcription.job_limiter import BoundedJobLimiter


@pytest.mark.asyncio
async def test_bounded_job_limiter_caps_reserved_and_releases_slots():
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=1)

    first = limiter.try_reserve()
    second = limiter.try_reserve()

    assert first is not None
    assert second is not None
    assert limiter.try_reserve() is None
    assert limiter.reserved_count == 2
    assert limiter.queued_count == 2
    assert limiter.idle_since is None

    await first.wait_for_start()
    assert limiter.active_count == 1
    assert limiter.queued_count == 1

    second_started = asyncio.create_task(second.wait_for_start())
    await asyncio.sleep(0)
    assert second_started.done() is False

    await first.release()
    await second_started

    assert limiter.active_count == 1
    assert limiter.queued_count == 0

    await second.release()
    assert limiter.active_count == 0
    assert limiter.queued_count == 0
    assert limiter.reserved_count == 0
    assert limiter.idle_since is not None


@pytest.mark.asyncio
async def test_bounded_job_limiter_releases_unstarted_reservation():
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=0)
    reservation = limiter.try_reserve()

    assert reservation is not None
    assert limiter.try_reserve() is None

    await reservation.release()

    assert limiter.reserved_count == 0
    assert limiter.try_reserve() is not None


@pytest.mark.asyncio
async def test_bounded_job_limiter_starts_waiters_fifo():
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=2)
    first = limiter.try_reserve()
    second = limiter.try_reserve()
    third = limiter.try_reserve()
    assert first is not None
    assert second is not None
    assert third is not None

    order = []
    await first.wait_for_start()

    async def wait_for_slot(name, reservation):
        await reservation.wait_for_start()
        order.append(name)

    second_task = asyncio.create_task(wait_for_slot("second", second))
    third_task = asyncio.create_task(wait_for_slot("third", third))
    await asyncio.sleep(0)
    assert order == []

    await first.release()
    for _ in range(20):
        if order:
            break
        await asyncio.sleep(0.01)
    assert order == ["second"]

    await second.release()
    await third_task
    assert order == ["second", "third"]

    await third.release()
    await second_task


@pytest.mark.asyncio
async def test_bounded_job_limiter_waiter_can_be_released_before_starting():
    limiter = BoundedJobLimiter(max_concurrent=1, max_queued=1)
    first = limiter.try_reserve()
    second = limiter.try_reserve()
    assert first is not None
    assert second is not None

    await first.wait_for_start()
    wait_task = asyncio.create_task(second.wait_for_start())
    await asyncio.sleep(0)
    await second.release()
    await wait_task

    assert limiter.reserved_count == 1
    assert limiter.active_count == 1
    assert limiter.queued_count == 0

    await first.release()
