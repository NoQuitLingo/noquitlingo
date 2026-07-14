import pytest

from app.services.core import cache_invalidation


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
