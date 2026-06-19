import asyncio

import pytest
from fastapi import HTTPException

from app.api.routers.learning import sentence_study as router


pytestmark = pytest.mark.asyncio


class _SessionCtx:
    async def __aenter__(self):
        return object()

    async def __aexit__(self, exc_type, exc, tb):
        return None


class _CompletedTask:
    def add_done_callback(self, callback):
        callback(self)

    def cancelled(self):
        return False

    def exception(self):
        return None


@pytest.fixture(autouse=True)
def _reset_collocation_backpressure_state():
    if hasattr(router, "_collocation_in_flight"):
        router._collocation_in_flight.clear()
    if hasattr(router, "_collocation_prefetch_running"):
        router._collocation_prefetch_running.clear()
    yield
    if hasattr(router, "_collocation_in_flight"):
        router._collocation_in_flight.clear()
    if hasattr(router, "_collocation_prefetch_running"):
        router._collocation_prefetch_running.clear()


def _patch_session(monkeypatch):
    monkeypatch.setattr(router, "AsyncSessionLocal", lambda: _SessionCtx())


def _collocation_payload():
    return [
        {
            "text": "useful phrase",
            "key_word": "phrase",
            "start_word_idx": 0,
            "end_word_idx": 1,
            "confidence": 0.9,
            "reasoning": "common expression",
            "difficulty": 2,
        }
    ]


async def test_detect_collocations_batch_shares_duplicate_sentence_detection(
    monkeypatch,
):
    _patch_session(monkeypatch)
    calls = []

    async def _detect(db, sentence):
        calls.append(sentence)
        return _collocation_payload()

    monkeypatch.setattr(
        router.sentence_study_service, "get_or_detect_collocations", _detect
    )

    batch = await router.detect_collocations_batch(
        router.DetectCollocationsBatchRequest(
            sentences=["Repeated sentence.", "Repeated sentence."]
        )
    )

    assert calls == ["Repeated sentence."]
    assert list(batch.results) == ["Repeated sentence."]
    assert batch.results["Repeated sentence."][0].text == "useful phrase"


async def test_cancelled_collocation_waiter_does_not_cancel_shared_detection(
    monkeypatch,
):
    _patch_session(monkeypatch)
    started = asyncio.Event()
    release = asyncio.Event()
    calls = []

    async def _detect(db, sentence):
        calls.append(sentence)
        started.set()
        await release.wait()
        return _collocation_payload()

    monkeypatch.setattr(
        router.sentence_study_service, "get_or_detect_collocations", _detect
    )

    first_waiter = asyncio.create_task(
        router._get_or_detect_collocations_bounded("Shared sentence.")
    )
    await asyncio.wait_for(started.wait(), timeout=1)

    second_waiter = asyncio.create_task(
        router._get_or_detect_collocations_bounded("Shared sentence.")
    )
    await asyncio.sleep(0)

    first_waiter.cancel()
    with pytest.raises(asyncio.CancelledError):
        await first_waiter

    release.set()
    result = await asyncio.wait_for(second_waiter, timeout=1)

    assert calls == ["Shared sentence."]
    assert result[0]["text"] == "useful phrase"


async def test_detect_collocations_uses_bounded_shared_foreground_helper(monkeypatch):
    calls = []

    async def _bounded(sentence):
        calls.append(sentence)
        return _collocation_payload()

    async def _direct_service(_db, _sentence):
        raise AssertionError("detect_collocations bypassed bounded helper")

    monkeypatch.setattr(router, "_get_or_detect_collocations_bounded", _bounded)
    monkeypatch.setattr(
        router.sentence_study_service,
        "get_or_detect_collocations",
        _direct_service,
    )

    response = await router.detect_collocations(
        router.DetectCollocationsRequest(sentence="They use a useful phrase."),
    )

    assert calls == ["They use a useful phrase."]
    assert response.collocations[0].text == "useful phrase"


async def test_detect_collocations_batch_limits_foreground_concurrency_without_dropping(
    monkeypatch,
):
    _patch_session(monkeypatch)
    expected_cap = 2
    monkeypatch.setattr(
        router,
        "_collocation_detection_semaphore",
        asyncio.Semaphore(expected_cap),
    )
    active = 0
    peak = 0
    sentences = [f"Sentence {index}." for index in range(6)]

    async def _detect(db, sentence):
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        try:
            await asyncio.sleep(0.01)
            return []
        finally:
            active -= 1

    monkeypatch.setattr(
        router.sentence_study_service, "get_or_detect_collocations", _detect
    )

    batch = await router.detect_collocations_batch(
        router.DetectCollocationsBatchRequest(sentences=sentences)
    )

    assert set(batch.results) == set(sentences)
    assert peak <= expected_cap


async def test_detect_collocations_batch_rejects_over_limit_foreground_batches():
    with pytest.raises(HTTPException) as exc:
        await router.detect_collocations_batch(
            router.DetectCollocationsBatchRequest(
                sentences=[f"Sentence {index}." for index in range(11)]
            )
        )

    assert exc.value.status_code == 400
    assert "max 10" in str(exc.value.detail)


async def test_prefetch_collocations_skips_duplicate_sentences_and_reports_dropped(
    monkeypatch,
):
    _patch_session(monkeypatch)

    async def _detect(db, sentence):
        return []

    monkeypatch.setattr(
        router.sentence_study_service, "get_or_detect_collocations", _detect
    )

    created = []

    def _create_task(coro):
        created.append(coro)
        coro.close()
        return _CompletedTask()

    monkeypatch.setattr(asyncio, "create_task", _create_task)

    response = await router.prefetch_collocations(
        router.PrefetchCollocationsRequest(
            sentences=["Same sentence.", "Same sentence.", "Other sentence."]
        )
    )

    assert response == {"status": "prefetching", "count": 2, "dropped": 1}


async def test_prefetch_collocations_drops_when_capacity_is_saturated(monkeypatch):
    _patch_session(monkeypatch)
    started = asyncio.Event()
    release = asyncio.Event()
    tasks = []

    async def _detect(db, sentence):
        started.set()
        await release.wait()
        return []

    monkeypatch.setattr(
        router.sentence_study_service, "get_or_detect_collocations", _detect
    )

    original_create_task = asyncio.create_task

    def _create_task(coro):
        task = original_create_task(coro)
        tasks.append(task)
        return task

    monkeypatch.setattr(asyncio, "create_task", _create_task)

    try:
        first = await router.prefetch_collocations(
            router.PrefetchCollocationsRequest(sentences=["Busy sentence."])
        )
        assert first == {"status": "prefetching", "count": 1, "dropped": 0}

        await asyncio.wait_for(started.wait(), timeout=1)

        second = await router.prefetch_collocations(
            router.PrefetchCollocationsRequest(
                sentences=["Dropped sentence 1.", "Dropped sentence 2."]
            )
        )
        assert second == {"status": "prefetching", "count": 0, "dropped": 2}
    finally:
        release.set()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
