import pytest

from app.services.core import cache_invalidation


@pytest.mark.asyncio
async def test_invalidate_statistics_only_bumps_user_statistics(monkeypatch):
    calls = []

    async def capture(domain, user_id):
        calls.append((domain, user_id))

    monkeypatch.setattr(cache_invalidation.cache_service, "bump_version", capture)
    await cache_invalidation.invalidate_statistics("u2")
    assert calls == [("stats", "u2")]


@pytest.mark.asyncio
async def test_invalidate_content_only_bumps_user_content(monkeypatch):
    calls = []

    async def capture(domain, user_id):
        calls.append((domain, user_id))

    monkeypatch.setattr(cache_invalidation.cache_service, "bump_version", capture)
    await cache_invalidation.invalidate_content("u1")
    assert calls == [("content", "u1")]


@pytest.mark.asyncio
async def test_invalidate_learning_mutation_bumps_vocab_review_content(monkeypatch):
    calls = []

    async def _capture_bump(domain, user_id):
        calls.append((domain, user_id))

    monkeypatch.setattr(
        cache_invalidation.cache_service,
        "bump_version",
        _capture_bump,
    )

    await cache_invalidation.invalidate_vocab_review_content("u1")

    assert calls == [
        ("vocab", "u1"),
        ("review", "u1"),
        ("content", "u1"),
        ("highlight", "u1"),
    ]


@pytest.mark.asyncio
async def test_invalidate_review_study_time_throttles_performance_cache_bumps(
    monkeypatch,
):
    calls = []

    async def _capture_bump(domain, user_id, min_interval_seconds):
        calls.append((domain, user_id, min_interval_seconds))
        return 1

    monkeypatch.setattr(
        cache_invalidation.cache_service,
        "bump_version_throttled",
        _capture_bump,
    )

    await cache_invalidation.invalidate_review_study_time("u1")

    assert calls == [("review", "u1", 45)]


@pytest.mark.asyncio
async def test_invalidate_vocab_only_does_not_bump_review(monkeypatch):
    calls = []

    async def _capture_bump(domain, user_id):
        calls.append((domain, user_id))

    monkeypatch.setattr(
        cache_invalidation.cache_service,
        "bump_version",
        _capture_bump,
    )

    await cache_invalidation.invalidate_vocab_and_content("u1")

    assert calls == [
        ("vocab", "u1"),
        ("content", "u1"),
        ("highlight", "u1"),
    ]


@pytest.mark.asyncio
async def test_invalidate_review_mutation_bumps_vocab_and_review(monkeypatch):
    calls = []

    async def _capture_bump(domain, user_id):
        calls.append((domain, user_id))

    monkeypatch.setattr(
        cache_invalidation.cache_service,
        "bump_version",
        _capture_bump,
    )

    await cache_invalidation.invalidate_vocab_and_review("u1")

    assert calls == [
        ("vocab", "u1"),
        ("review", "u1"),
        ("highlight", "u1"),
    ]
