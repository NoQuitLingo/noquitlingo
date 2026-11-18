import asyncio
from contextlib import asynccontextmanager, nullcontext
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.exc import IntegrityError

from app.services.ai_tools.image_generation import ImageGenerationService
from app.services.core.managed_byte_response import ManagedByteRead
from app.services.core.observability import ApplicationError, StructuredJsonFormatter

READ = ManagedByteRead("a" * 32, 10, "b" * 64, "image/png", ("image",))


@pytest.fixture
def service():
    owner = ImageGenerationService(
        None, None, SimpleNamespace(ENABLE_IMAGE_GENERATION=True)
    )
    owner._cached = AsyncMock(return_value=None)
    return owner


def test_compute_and_context_hash(service):
    assert service._compute_hash(" Hello World ") == service._compute_hash(
        "hello world"
    )
    assert len(service._compute_hash("x")) == 64
    assert (
        service.get_context_hash("Test Sentence")
        == service._compute_hash("Test Sentence")[:16]
    )


@pytest.mark.asyncio
async def test_cached_metadata_stays_available_when_generation_disabled(service):
    service.config.ENABLE_IMAGE_GENERATION = False
    service._cached.return_value = READ
    service._generate = AsyncMock()
    assert await service.get_or_generate_image("word", "sentence", "prompt") is READ
    service._generate.assert_not_awaited()
    service._cached.return_value = None
    with pytest.raises(ApplicationError) as raised:
        await service.get_or_generate_image("word", "sentence", "prompt")
    assert raised.value.code == "image.disabled"
    service._generate.assert_not_awaited()


@pytest.mark.asyncio
async def test_shared_generation_survives_one_waiter_retirement(service):
    started, release, joined = asyncio.Event(), asyncio.Event(), asyncio.Event()
    calls = []

    async def generate(key, sentence, prompt):
        calls.append(prompt)
        started.set()
        await release.wait()
        return READ

    cached_calls = 0

    async def cached(*_):
        nonlocal cached_calls
        cached_calls += 1
        if cached_calls == 2:
            joined.set()
        return None

    service._cached.side_effect = cached
    service._generate = generate
    first = asyncio.create_task(
        service.get_or_generate_image("word", "sentence", "first")
    )
    await started.wait()
    second = asyncio.create_task(
        service.get_or_generate_image("word", "sentence", "second")
    )
    await joined.wait()
    # The second admission resumes after its shielded SQL-phase task finishes.
    while next(iter(service._flights.values())).waiters != 2:
        await asyncio.sleep(0)
    first.cancel()
    with pytest.raises(asyncio.CancelledError):
        await first
    assert not next(iter(service._flights.values())).task.cancelled()
    release.set()
    assert await second is READ
    assert calls == ["first"] and service._flights == {}


@pytest.mark.asyncio
async def test_last_waiter_cancellation_drains_before_return_even_repeated(service):
    started, draining, release = asyncio.Event(), asyncio.Event(), asyncio.Event()

    async def generate(*_):
        started.set()
        try:
            await asyncio.Future()
        finally:
            draining.set()
            await release.wait()

    service._generate = generate
    request = asyncio.create_task(
        service.get_or_generate_image("word", "sentence", "p")
    )
    await started.wait()
    request.cancel()
    await draining.wait()
    request.cancel()
    await asyncio.sleep(0)
    assert not request.done()
    release.set()
    with pytest.raises(asyncio.CancelledError):
        await request
    assert not service._flights


@pytest.mark.asyncio
async def test_distinct_flight_capacity_and_shutdown_are_bounded(service):
    entered = asyncio.Queue()

    async def generate(key, *_):
        entered.put_nowait(key)
        await asyncio.Future()

    service._generate = generate
    pending = [
        asyncio.create_task(service.get_or_generate_image(w, "sentence", "p"))
        for w in ("one", "two")
    ]
    await entered.get()
    await entered.get()
    with pytest.raises(ApplicationError) as raised:
        await service.get_or_generate_image("three", "sentence", "p")
    assert raised.value.code == "image.busy" and len(service._flights) == 2
    await service.aclose()
    await asyncio.gather(*pending, return_exceptions=True)
    assert not service._flights
    with pytest.raises(ApplicationError):
        await service.get_or_generate_image("late", "sentence", "p")


@pytest.mark.asyncio
async def test_unknown_provider_failure_is_safe_and_new_request_can_try_again(service):
    service._generate = AsyncMock(side_effect=RuntimeError("private credential/path"))
    with pytest.raises(ApplicationError) as raised:
        await service.get_or_generate_image("word", "sentence", "p")
    assert raised.value.code == "image.unavailable"
    assert "private credential" not in str(raised.value)
    assert service._flights == {}
    service._generate.side_effect = None
    service._generate.return_value = READ
    assert await service.get_or_generate_image("word", "sentence", "p") is READ


@pytest.mark.asyncio
@pytest.mark.parametrize("cancelled", [False, True])
async def test_abandonment_failure_keeps_primary_error_and_safe_phase_evidence(
    service, tmp_path, caplog, cancelled
):
    @asynccontextmanager
    async def workspace():
        yield SimpleNamespace(root=tmp_path)

    service.files = SimpleNamespace(
        workspaces=SimpleNamespace(acquire=lambda *_: workspace()),
        read_cache=SimpleNamespace(reserve=lambda *_: nullcontext()),
    )
    primary = (asyncio.CancelledError if cancelled else RuntimeError)(
        "private primary URL"
    )
    secondary = OSError(5, "private abandonment SQL")
    service._call_zhipu_api = AsyncMock(side_effect=primary)
    service._abandon = AsyncMock(side_effect=secondary)
    caplog.set_level("INFO", logger="app.services.ai_tools.image_generation")
    with pytest.raises(type(primary)) as caught:
        await service._generate(
            ("private word", "private context"), "private sentence", "private prompt"
        )
    assert caught.value is primary
    records = [
        r for r in caplog.records if r.name == "app.services.ai_tools.image_generation"
    ]
    assert [r.event for r in records] == [
        "image.generation.failed",
        "image.generation.cleanup_failed",
    ]
    assert [r.diagnostic_fields["phase"] for r in records] == [
        "provider",
        "abandonment",
    ]
    assert records[1].diagnostic_fields["failure_chain"][0]["errno"] == 5
    assert all(
        r.exc_info is None and "private" not in StructuredJsonFormatter().format(r)
        for r in records
    )
    service._abandon.assert_awaited_once()


@pytest.mark.asyncio
async def test_successful_generation_does_not_hide_cleanup_failure(service):
    service._cached.return_value = READ
    failure = OSError(5, "private cleanup")
    service._abandon = AsyncMock(side_effect=failure)
    with pytest.raises(OSError) as caught:
        await service._generate(("word", "context"), "sentence", "prompt")
    assert caught.value is failure


@pytest.mark.parametrize("wrapped", [False, True])
def test_only_cache_identity_uniqueness_is_recoverable(service, wrapped):
    original = RuntimeError("duplicate")
    original.diag = SimpleNamespace(constraint_name="ux_generated_images_word_context")
    if wrapped:
        wrapper = RuntimeError("wrapped")
        wrapper.__cause__ = original
        original = wrapper
    assert service._is_image_unique_conflict(IntegrityError("insert", {}, original))
    assert not service._is_image_unique_conflict(
        IntegrityError("insert", {}, RuntimeError("unrelated FK"))
    )
    assert service._is_image_unique_conflict(
        IntegrityError(
            "insert",
            {},
            RuntimeError(
                "UNIQUE constraint failed: generated_images.word, generated_images.context_hash"
            ),
        )
    )
