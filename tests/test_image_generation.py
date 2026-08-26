import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from sqlalchemy.exc import IntegrityError

from app.services.ai_tools.image_generation import (
    CachedGeneratedImage,
    ImageGenerationService,
)


class _TrackedSession:
    def __init__(self, tracker):
        self._tracker = tracker

    async def __aenter__(self):
        self._tracker.active += 1
        self._tracker.opened += 1
        self._tracker.max_active = max(
            self._tracker.max_active,
            self._tracker.active,
        )
        return self

    async def __aexit__(self, _exc_type, _exc, _tb):
        self._tracker.active -= 1

    async def connection(self):
        return object()


class _TrackedSessionFactory:
    def __init__(self):
        self.active = 0
        self.opened = 0
        self.max_active = 0

    def __call__(self):
        return _TrackedSession(self)


@pytest.fixture
def image_service():
    return ImageGenerationService()


def test_compute_and_context_hash(image_service):
    first = image_service._compute_hash("Hello World")
    second = image_service._compute_hash("Hello World")
    assert first == second
    assert len(first) == 64
    assert (
        image_service.get_context_hash("Test Sentence")
        == image_service._compute_hash("Test Sentence")[:16]
    )


@pytest.mark.asyncio
async def test_get_cached_image_returns_detached_value(image_service):
    result = MagicMock()
    result.scalar_one_or_none.return_value = SimpleNamespace(
        image_data=b"fake_data",
        mime_type="image/webp",
    )
    db = SimpleNamespace(execute=AsyncMock(return_value=result))

    cached = await image_service.get_cached("test", "abc", db)

    assert cached == CachedGeneratedImage(
        image_data=b"fake_data",
        mime_type="image/webp",
    )


@pytest.mark.asyncio
async def test_get_or_generate_image_cached_without_provider(image_service):
    factory = _TrackedSessionFactory()
    image_service.get_cached = AsyncMock(
        return_value=CachedGeneratedImage(b"cached_data", "image/png")
    )
    image_service._call_zhipu_api = AsyncMock()

    result = await image_service.get_or_generate_image(
        "word", "sentence", "prompt", factory
    )

    assert result == b"cached_data"
    assert factory.active == 0
    assert factory.opened == 1
    image_service._call_zhipu_api.assert_not_awaited()


@pytest.mark.asyncio
async def test_duplicate_requests_share_provider_and_hold_no_session(image_service):
    factory = _TrackedSessionFactory()
    provider_started = asyncio.Event()
    release_provider = asyncio.Event()

    image_service.get_cached = AsyncMock(return_value=None)
    image_service.persist_generated_image = AsyncMock(
        return_value=CachedGeneratedImage(b"new_data", "image/png")
    )

    async def blocked_provider(_prompt):
        assert factory.active == 0
        provider_started.set()
        await release_provider.wait()
        assert factory.active == 0
        return b"new_data"

    image_service._call_zhipu_api = AsyncMock(side_effect=blocked_provider)

    first = asyncio.create_task(
        image_service.get_or_generate_image("word", "sentence", "p1", factory)
    )
    await provider_started.wait()
    second = asyncio.create_task(
        image_service.get_or_generate_image("word", "sentence", "p2", factory)
    )
    await asyncio.sleep(0)
    release_provider.set()

    assert await first == b"new_data"
    assert await second == b"new_data"
    image_service._call_zhipu_api.assert_awaited_once_with("p1")
    image_service.persist_generated_image.assert_awaited_once()
    assert factory.active == 0
    assert image_service._flights == {}


@pytest.mark.asyncio
async def test_cancelled_waiter_does_not_cancel_shared_generation(image_service):
    factory = _TrackedSessionFactory()
    provider_started = asyncio.Event()
    release_provider = asyncio.Event()
    image_service.get_cached = AsyncMock(return_value=None)
    image_service.persist_generated_image = AsyncMock(
        return_value=CachedGeneratedImage(b"new_data", "image/png")
    )

    async def blocked_provider(_prompt):
        provider_started.set()
        await release_provider.wait()
        return b"new_data"

    image_service._call_zhipu_api = AsyncMock(side_effect=blocked_provider)
    cancelled = asyncio.create_task(
        image_service.get_or_generate_image("word", "sentence", "prompt", factory)
    )
    await provider_started.wait()
    survivor = asyncio.create_task(
        image_service.get_or_generate_image("word", "sentence", "prompt", factory)
    )
    await asyncio.sleep(0)

    cancelled.cancel()
    with pytest.raises(asyncio.CancelledError):
        await cancelled
    release_provider.set()

    assert await survivor == b"new_data"
    image_service._call_zhipu_api.assert_awaited_once()


class _DuplicateOriginal(Exception):
    def __init__(self):
        super().__init__("duplicate key")
        self.diag = SimpleNamespace(constraint_name="ux_generated_images_word_context")


class _AsyncpgWrappedDuplicateOriginal(Exception):
    def __init__(self):
        super().__init__(
            "duplicate key value violates unique constraint "
            '"ux_generated_images_word_context"'
        )


@pytest.mark.asyncio
async def test_losing_unique_writer_returns_committed_winner(image_service):
    db = SimpleNamespace(
        add=MagicMock(),
        commit=AsyncMock(
            side_effect=IntegrityError("insert", {}, _DuplicateOriginal())
        ),
        rollback=AsyncMock(),
    )
    winner = CachedGeneratedImage(b"winner", "image/webp")
    image_service.get_cached = AsyncMock(return_value=winner)

    result = await image_service.persist_generated_image(
        word="run",
        context_hash="ctx",
        sentence="I run.",
        image_prompt="runner",
        image_data=b"loser",
        db=db,
    )

    assert result is winner
    db.rollback.assert_awaited_once()
    image_service.get_cached.assert_awaited_once_with("run", "ctx", db)


def test_asyncpg_wrapped_unique_constraint_is_recognized(image_service):
    error = IntegrityError("insert", {}, _AsyncpgWrappedDuplicateOriginal())

    assert image_service._is_image_unique_conflict(error) is True


@pytest.mark.asyncio
async def test_unrelated_persistence_error_is_not_swallowed(image_service):
    original = RuntimeError("disk failure")
    db = SimpleNamespace(
        add=MagicMock(),
        commit=AsyncMock(side_effect=IntegrityError("insert", {}, original)),
        rollback=AsyncMock(),
    )

    with pytest.raises(IntegrityError):
        await image_service.persist_generated_image(
            word="run",
            context_hash="ctx",
            sentence="I run.",
            image_prompt="runner",
            image_data=b"image",
            db=db,
        )

    db.rollback.assert_awaited_once()
