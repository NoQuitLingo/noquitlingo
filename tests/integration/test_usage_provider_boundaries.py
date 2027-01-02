# ruff: noqa: F811 -- shared parameterized SQL fixture
"""Hosted adapter contracts against the same real SQLite/PostgreSQL ledger."""

import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
import sqlalchemy as sa

from app.models.core.ai_consent_schemas import AiConsentUpdate
from app.models.core.preferences_orm import UserPreference
from app.models.usage.orm import UsageAccount, UsageAttempt, UsageBucket, UsageOperation
from app.services.core import ai_consent
from app.services.core.observability import ApplicationError
from app.services.usage.chat import create_metered_chat, normalize_chat_usage
from app.services.usage.runtime import UsageRuntime, owned_usage_scope
from app.services.usage.service import CapacityLimits
from app.services.usage.workflow import funded_workflow
from tests.integration.test_usage_ledger import ledger  # noqa: F401

pytestmark = [pytest.mark.integration, pytest.mark.asyncio(loop_scope="session")]


def runtime_for(service):
    runtime = UsageRuntime(
        SimpleNamespace(USAGE_ENFORCEMENT="on", USAGE_PROVIDER_ACCOUNT_REF="test")
    )
    runtime._service = service
    return runtime


def receipt(*, usage=None, choices=None):
    return SimpleNamespace(
        id="fake-receipt-1",
        model="fake-text",
        usage=usage
        or {
            "prompt_tokens": 1000,
            "prompt_cache_hit_tokens": 800,
            "prompt_cache_miss_tokens": 200,
            "completion_tokens": 300,
            "completion_tokens_details": {"reasoning_tokens": 100},
        },
        choices=choices
        if choices is not None
        else [SimpleNamespace(message=SimpleNamespace(content="hello"))],
    )


def fake_client(response=None):
    create = AsyncMock(return_value=response or receipt())
    client = SimpleNamespace(
        chat=SimpleNamespace(completions=SimpleNamespace(create=create))
    )

    def with_options(**kwargs):
        assert kwargs == {"max_retries": 0}
        return client

    client.with_options = with_options
    return client, create


async def call(runtime, client, **kwargs):
    return await create_metered_chat(
        client,
        provider="fake",
        endpoint="http://127.0.0.1:9191/v1",
        messages=[{"role": "user", "content": "Explain hello"}],
        model="fake-text",
        max_tokens=500,
        runtime=runtime,
        **kwargs,
    )


async def test_missing_owner_disabled_and_wrong_binding_never_submit(ledger):
    service, _, _ = ledger
    runtime = runtime_for(service)
    client, create = fake_client()
    with pytest.raises(ApplicationError):
        await call(runtime, client)
    async with owned_usage_scope("1", "disabled", "request", runtime=runtime):
        service.enabled_features = frozenset()
        with pytest.raises(ApplicationError):
            await call(runtime, client)
    service.enabled_features = frozenset(["text_ai"])
    runtime.settings.USAGE_PROVIDER_ACCOUNT_REF = "other-account"
    async with owned_usage_scope("1", "wrong-binding", "request", runtime=runtime):
        with pytest.raises(ApplicationError):
            await call(runtime, client)
    assert create.await_count == 0


async def test_chat_captures_cache_and_reasoning_before_return_and_replay_never_submits(
    ledger,
):
    service, sessions, _ = ledger
    runtime = runtime_for(service)
    client, create = fake_client()
    async with owned_usage_scope("1", "chat", "request", runtime=runtime):
        assert (await call(runtime, client)).choices[0].message.content == "hello"
    async with sessions() as db:
        attempt = await db.scalar(sa.select(UsageAttempt))
        assert attempt.settled_micro_usd == 425
        action = await db.scalar(
            sa.select(UsageBucket).where(UsageBucket.meter == "text_ai:daily")
        )
        assert (action.used, action.reserved) == (1, 0)
    async with owned_usage_scope("1", "chat", "request", runtime=runtime):
        with pytest.raises(ApplicationError) as replay:
            await call(runtime, client)
        assert replay.value.safe_params["operation_state"] == "complete"
    assert create.await_count == 1


async def grant_phrase_consent(ledger, monkeypatch):
    _, sessions, engine = ledger
    monkeypatch.setattr(
        ai_consent,
        "current_disclosures",
        lambda: {
            "phrase": ai_consent.Disclosure(
                "reviewed", ("Fixture",), (("http://127.0.0.1:9191/v1", "fake-text"),)
            )
        },
    )
    async with engine.begin() as connection:
        await connection.run_sync(UserPreference.__table__.create)
    async with sessions() as db:
        await ai_consent.update_ai_consent(
            db,
            "1",
            AiConsentUpdate(
                feature="phrase", enabled=True, disclosure_version="reviewed"
            ),
        )
    return await ai_consent.capture_consent("phrase", "1", sessions)


async def test_revocation_during_hosted_admission_cannot_submit_or_charge(
    ledger, monkeypatch
):
    service, sessions, _ = ledger
    runtime = runtime_for(service)
    client, create = fake_client()
    decision = await grant_phrase_consent(ledger, monkeypatch)
    start = service.start

    async def start_then_revoke(attempt_id):
        await start(attempt_id)
        async with sessions() as db:
            await ai_consent.update_ai_consent(
                db, "1", AiConsentUpdate(feature="phrase", enabled=False)
            )

    monkeypatch.setattr(service, "start", start_then_revoke)
    with ai_consent.bind_consent(decision):
        async with owned_usage_scope("1", "revoked", "request", runtime=runtime):
            with pytest.raises(ApplicationError, match="Turn on this feature"):
                await call(runtime, client)
    create.assert_not_awaited()
    async with sessions() as db:
        attempt = (await db.scalars(sa.select(UsageAttempt))).one()
        assert attempt.state == "cancelled" and not attempt.capacity_held
        daily = await db.scalar(
            sa.select(UsageBucket).where(UsageBucket.meter == "text_ai:daily")
        )
        assert (daily.used, daily.reserved) == (0, 0)
        assert all(b.reserved == 0 for b in await db.scalars(sa.select(UsageBucket)))


async def test_prefetch_owns_and_releases_usage_after_http_response(
    ledger, monkeypatch
):
    import httpx
    from fastapi import FastAPI

    from app.api.routers.learning import sentence_study as routes
    from app.core.db import get_async_session_factory
    from app.services.core.auth import create_access_token
    from app.services.usage.runtime import UsageContextMiddleware, current_scope
    from tests.helpers.usage import usage_config

    service, sessions, _ = ledger
    await grant_phrase_consent(ledger, monkeypatch)
    service.configuration = usage_config(budget="0.01")
    runtime = runtime_for(service)
    monkeypatch.setattr("app.services.usage.runtime.get_usage_runtime", lambda: runtime)
    monkeypatch.setattr(routes, "_collocation_prefetch_running", {})
    client, create = fake_client()
    release = asyncio.Event()
    request_scopes = []

    async def prefetch(_sentence, _sessions):
        # Admission starts only after the HTTP scope has been closed.
        await release.wait()
        await call(runtime, client)
        return []

    monkeypatch.setattr(routes.collocation_detection_coordinator, "prefetch", prefetch)
    app = FastAPI()
    app.add_middleware(UsageContextMiddleware)
    app.include_router(routes.router)

    async def session_factory():
        request_scopes.append(current_scope.get())
        return sessions

    app.dependency_overrides[get_async_session_factory] = session_factory
    headers = {
        "Authorization": "Bearer "
        + create_access_token({"sub": "1", "token_version": 0})[0],
        "Idempotency-Key": "background-prefetch",
    }
    tasks = []
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as http:
            response = await http.post(
                "/api/sentence-study/prefetch-collocations",
                json={
                    "learning_language": "en",
                    "sentences": ["first sentence", "second sentence"],
                },
                headers=headers,
            )
        tasks = list(routes._collocation_prefetch_running["1"])
        assert response.status_code == 200
        assert response.json() == {"status": "prefetching", "count": 2, "dropped": 0}
        assert request_scopes[0].closed
        with pytest.raises(ApplicationError):
            await runtime.context("text_ai", scope=request_scopes[0])
        release.set()
        await asyncio.wait_for(asyncio.gather(*tasks), timeout=5)
    finally:
        for task in tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    assert create.await_count == 2
    async with sessions() as db:
        operation = (await db.scalars(sa.select(UsageOperation))).one()
        assert operation.subject_id == (await db.get(UsageAccount, "1")).subject_id
        assert operation.state == "complete"
        assert operation.capacity_state == "released"
        attempts = list(await db.scalars(sa.select(UsageAttempt)))
        assert len(attempts) == 2
        assert all(a.state == "settled" and not a.capacity_held for a in attempts)
        assert all(b.reserved == 0 for b in await db.scalars(sa.select(UsageBucket)))


async def test_readers_prefetch_independently_without_narrowing_other_batches(
    ledger, monkeypatch
):
    from app.api.routers.learning import sentence_study as routes
    from app.services.usage.runtime import current_scope

    service, sessions, _ = ledger
    service.capacity = CapacityLimits(
        user_attempts=5, user_collocation_prefetch_batches=1
    )
    runtime = runtime_for(service)
    monkeypatch.setattr("app.services.usage.runtime.get_usage_runtime", lambda: runtime)
    running = {}
    monkeypatch.setattr(routes, "_collocation_prefetch_running", running)
    release = asyncio.Event()
    started = asyncio.Event()
    calls = []

    async def prefetch(sentence, _sessions):
        calls.append((current_scope.get().account_key, sentence))
        if len(calls) == 2:
            started.set()
        await release.wait()

    monkeypatch.setattr(routes.collocation_detection_coordinator, "prefetch", prefetch)

    async def start(owner):
        async with owned_usage_scope(owner, "reader-" + owner, []):
            request = routes.PrefetchCollocationsRequest(
                learning_language="en", sentences=["first", "second"]
            )
            return await routes.prefetch_collocations(
                request, user_id=owner, session_factory=sessions
            )

    try:
        assert (await start("1"))["count"] == 2
        assert (await start("1"))["dropped"] == 2
        async with owned_usage_scope("2", "foreground", []):
            assert routes._collocation_batch_width(10, cache_only=False) == 4
        assert (await start("2"))["count"] == 2
        async with owned_usage_scope("1", "foreground", []):
            assert routes._collocation_batch_width(10, cache_only=False) == 3
        # Both readers still count against a smaller global attempt pool.
        service.capacity = CapacityLimits(
            user_attempts=5, global_attempts=5, user_collocation_prefetch_batches=1
        )
        async with owned_usage_scope("1", "foreground", []):
            assert routes._collocation_batch_width(10, cache_only=False) == 2
        await asyncio.wait_for(started.wait(), timeout=1)
        assert sorted(calls) == [("1", "first"), ("2", "first")]
        task = running["1"][0]
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert (await start("1"))["count"] == 2
    finally:
        release.set()
        await asyncio.gather(*(task for tasks in running.values() for task in tasks))
    assert not running
    assert calls.count(("2", "second")) == 1


async def test_reading_batch_shares_hosted_capacity_with_wordwise(ledger, monkeypatch):
    from app.api.routers.learning import sentence_study as routes
    from tests.helpers.usage import usage_config
    from tests.integration.test_usage_ledger import begin, reserve

    service, sessions, _ = ledger
    service.configuration = usage_config(budget="0.1")
    service.capacity = CapacityLimits(user_attempts=3)
    runtime = runtime_for(service)
    monkeypatch.setattr("app.services.usage.runtime.get_usage_runtime", lambda: runtime)
    client, create = fake_client()
    sentences = [f"Carry on with task {i}." for i in range(6)]

    async def generate(sentence):
        await call(runtime, client)
        return [
            dict(text="Carry on", reasoning="phrase", start_word_idx=0, end_word_idx=1)
        ]

    detector = routes.sentence_study_service
    monkeypatch.setattr(detector, "get_collocations_from_memory", lambda _: None)
    monkeypatch.setattr(
        detector, "load_collocations_from_db", AsyncMock(return_value=None)
    )
    monkeypatch.setattr(detector, "generate_collocations", generate)
    monkeypatch.setattr(
        detector,
        "persist_collocations",
        AsyncMock(side_effect=lambda db, s, items: items),
    )

    # A hint for a visible word still holds a slot while the next screen loads.
    hints = await begin(service, key="wordwise")
    held = await reserve(service, hints)
    try:
        async with owned_usage_scope("1", "reading", sentences, runtime=runtime):
            batch = await routes.detect_collocations_batch(
                routes.DetectCollocationsBatchRequest(
                    learning_language="en",
                    sentences=sentences,
                    allow_partial_results=True,
                ),
                session_factory=sessions,
                allowed=True,
            )
        assert [batch.results[s][0].text for s in sentences] == ["Carry on"] * len(
            sentences
        )
        assert create.await_count == len(sentences)
    finally:
        await service.cancel_unsubmitted(held.id)
        await service.finish(hints.id)


async def test_failed_batch_releases_usage_when_surviving_shared_flight_settles(
    ledger, monkeypatch
):
    import httpx
    from fastapi import FastAPI

    from app.api.routers.learning import sentence_study as routes
    from app.app_factory import register_exception_handlers
    from app.core.db import get_async_session_factory
    from app.services.core.auth import create_access_token
    from app.services.learning.collocation_detection_service import (
        CollocationAdmission,
        CollocationDetectionCoordinator,
    )
    from app.services.usage.runtime import UsageContextMiddleware
    from app.services.usage.service import usage_error

    service, sessions, _ = ledger
    # This scenario needs two simultaneous detections plus the reader hint slot.
    service.capacity = CapacityLimits(user_attempts=3)
    runtime = runtime_for(service)
    monkeypatch.setattr("app.services.usage.runtime.get_usage_runtime", lambda: runtime)
    await grant_phrase_consent(ledger, monkeypatch)
    client, create = fake_client()
    submitted = asyncio.Event()
    release = asyncio.Event()

    async def complete(**_kwargs):
        submitted.set()
        await release.wait()
        return receipt()

    create.side_effect = complete

    async def generate(sentence):
        if sentence == "held sentence":
            await call(runtime, client)
            return []
        await submitted.wait()
        raise usage_error("quota_exhausted", feature="text_ai")

    cache = SimpleNamespace(
        get_collocation_cache_key=lambda sentence: sentence,
        get_collocations_from_memory=lambda _sentence: None,
        load_collocations_from_db=AsyncMock(return_value=None),
        generate_collocations=generate,
        persist_collocations=AsyncMock(return_value=[]),
    )
    coordinator = CollocationDetectionCoordinator(
        cache,
        CollocationAdmission(
            max_concurrent=2,
            max_queued=0,
            queue_wait_timeout_seconds=1,
            retry_after_seconds=1,
        ),
    )
    monkeypatch.setattr(routes, "collocation_detection_coordinator", coordinator)
    app = FastAPI()
    register_exception_handlers(app)
    app.add_middleware(UsageContextMiddleware)
    app.include_router(routes.router)
    app.dependency_overrides[get_async_session_factory] = lambda: sessions
    headers = {
        "Authorization": "Bearer "
        + create_access_token({"sub": "1", "token_version": 0})[0]
    }
    survivor = None
    try:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test"
        ) as http:
            response = await asyncio.wait_for(
                http.post(
                    "/api/sentence-study/detect-collocations-batch",
                    json={
                        "learning_language": "en",
                        "sentences": ["held sentence", "denied sentence"],
                    },
                    headers=headers,
                ),
                timeout=5,
            )
        survivor = coordinator._flights["held sentence"].task
        assert response.status_code == 429
        assert response.json()["error"] == "usage.quota_exhausted"
        async with sessions() as db:
            operation = (await db.scalars(sa.select(UsageOperation))).one()
            assert operation.capacity_state != "released"
            attempt = (await db.scalars(sa.select(UsageAttempt))).one()
            assert attempt.capacity_held
        release.set()
        await asyncio.wait_for(asyncio.shield(survivor), timeout=5)
        async with sessions() as db:
            assert (
                await db.get(UsageOperation, operation.id)
            ).capacity_state == "released"
            attempt = (await db.scalars(sa.select(UsageAttempt))).one()
            assert attempt.state == "settled" and not attempt.capacity_held
            assert all(
                b.reserved == 0 for b in await db.scalars(sa.select(UsageBucket))
            )
    finally:
        if survivor is not None and not survivor.done():
            survivor.cancel()
            await asyncio.gather(survivor, return_exceptions=True)
        coordinator.reset_for_tests()


async def test_timeout_keeps_possible_cost_and_capacity_and_blocks_redelivery(ledger):
    service, sessions, _ = ledger
    runtime = runtime_for(service)
    client, create = fake_client()
    create.side_effect = TimeoutError("fake upstream lost")
    async with owned_usage_scope("1", "lost", "request", runtime=runtime):
        with pytest.raises(TimeoutError):
            await call(runtime, client)
    async with owned_usage_scope("1", "lost", "request", runtime=runtime):
        with pytest.raises(ApplicationError):
            await call(runtime, client)
    assert create.await_count == 1
    async with sessions() as db:
        attempt = await db.scalar(sa.select(UsageAttempt))
        assert attempt.state == "uncertain" and attempt.capacity_held
        money = list(
            await db.scalars(
                sa.select(UsageBucket).where(UsageBucket.meter.like("money:%"))
            )
        )
        assert all(b.used == 0 and b.reserved > 0 for b in money)


async def test_final_receipts_resolve_only_their_own_pending_attempt(
    ledger, tmp_path, monkeypatch
):
    from scripts.reconcile_usage import run

    service, sessions, _ = ledger
    runtime = runtime_for(service)
    monkeypatch.setattr("app.services.usage.runtime.get_usage_runtime", lambda: runtime)
    op = await service.begin(
        account_key="1", feature="text_ai", idempotency_key="lost", fingerprint="lost"
    )
    qty = {"uncached_input_tokens": 0, "cached_input_tokens": 0, "output_tokens": 100}
    attempts = []
    for key in ("first", "second"):
        attempt = await service.reserve(
            op.id, attempt_key=key, profile_id="test_text", quantities=qty
        )
        await service.start(attempt.id)
        attempts.append(attempt.id)
    first, second = attempts
    args = SimpleNamespace(receipt=tmp_path / "receipt.json")

    async def record(attempt_id, *, terminated=True, evidence="invoice_adjusted"):
        data = dict(
            attempt_id=attempt_id,
            receipt_key=f"invoice-{attempt_id}",
            terminated=terminated,
            evidence=evidence,
            quantities=qty,
            product_units=0,
        )
        args.receipt.write_text(json.dumps(data), encoding="utf-8")
        await run(args)

    with pytest.raises(ApplicationError):
        await record(first)  # Still running.
    await service.uncertain(first)
    with pytest.raises(ValueError):
        await record(first, terminated=False)
    with pytest.raises(ApplicationError):
        await record(first, evidence="estimated")
    await record(first)
    await record(first)
    async with sessions() as db:
        assert (await db.get(UsageOperation, op.id)).capacity_state == "active"
        assert (await db.get(UsageAttempt, second)).capacity_held
        money = await db.scalar(
            sa.select(UsageBucket).where(UsageBucket.unit == "micro_usd")
        )
        assert (money.used, money.reserved) == (120, 120)

    # Known termination releases capacity, but does not imply a free response.
    await service.uncertain(second, terminated=True)
    await service.finish(op.id)
    assert [item["attempt_id"] for item in await service.pending()] == [second]
    await record(second)
    assert not await service.pending()
    async with sessions() as db:
        operation = await db.get(UsageOperation, op.id)
        assert (operation.state, operation.capacity_state) == ("complete", "released")
        money = await db.scalars(
            sa.select(UsageBucket).where(UsageBucket.unit == "micro_usd")
        )
        assert {(row.used, row.reserved) for row in money} == {(240, 0)}


async def test_stream_usage_only_events_are_cumulative_and_settle_once(ledger):
    service, sessions, _ = ledger
    runtime = runtime_for(service)

    class FakeStream:
        closed = False

        async def __aiter__(self):
            yield receipt(
                usage={"prompt_tokens": 0, "completion_tokens": 0}, choices=["text"]
            )
            yield receipt(choices=[])
            yield receipt(choices=[])

        async def close(self):
            self.closed = True

    stream = FakeStream()
    client, create = fake_client(stream)
    async with owned_usage_scope("1", "stream", "request", runtime=runtime):
        response = await call(runtime, client, stream=True)
        assert len([chunk async for chunk in response]) == 3
    assert create.call_args.kwargs["stream_options"] == {"include_usage": True}
    assert stream.closed
    async with sessions() as db:
        assert (await db.scalar(sa.select(UsageAttempt))).settled_micro_usd == 425


async def test_multi_call_preflight_rejects_before_any_submission(ledger, monkeypatch):
    service, sessions, _ = ledger
    policy = service.configuration.policy.model_dump()
    policy["features"]["text_ai"]["workflows"] = {
        "example": {"max_input_units": 1000, "max_output_units": 500, "max_attempts": 2}
    }
    from app.models.usage.pricing import UsagePolicy
    from dataclasses import replace

    service.configuration = replace(
        service.configuration, policy=UsagePolicy.model_validate(policy)
    )
    runtime = runtime_for(service)
    monkeypatch.setattr(
        "app.services.usage.workflow.get_usage_runtime", lambda: runtime
    )
    monkeypatch.setattr("app.services.core.llm.llm_service.provider", "fake")
    monkeypatch.setattr(
        "app.services.core.llm.llm_service.base_url", "http://127.0.0.1:9191/v1"
    )
    monkeypatch.setattr("app.services.core.llm.llm_service.model_name", "fake-text")
    client, create = fake_client()

    @funded_workflow("example")
    async def action():
        await call(runtime, client)
        await call(runtime, client)

    async with owned_usage_scope("1", "multi", "request", runtime=runtime):
        with pytest.raises(ApplicationError):
            await action()
    assert create.await_count == 0
    async with sessions() as db:
        money = list(
            await db.scalars(
                sa.select(UsageBucket).where(UsageBucket.meter.like("money:%"))
            )
        )
        assert all(b.used == b.reserved == 0 for b in money)


def configured_fallback(
    service, monkeypatch, *, attempts=4, workflow=False, budget="0.1"
):
    import json
    from decimal import Decimal
    from dataclasses import replace
    from app.config import Settings
    from app.models.usage.pricing import PriceCatalog, UsagePolicy
    from app.services.core import llm
    from tests.helpers.usage import fixed_estimate, text_profile, usage_config

    base = usage_config(budget=budget)
    backup = fixed_estimate(text_profile())
    backup["id"] = "test_backup"
    backup["binding"].update(
        provider="backup",
        endpoint="http://127.0.0.1:9192/v1",
        requested_model="fake-backup",
        returned_models=["fake-backup"],
    )
    for meter in backup["meters"]:
        # Twice the primary tariff; settlement must use this binding's snapshot.
        meter["rate"] = str(Decimal(meter["rate"]) * 2)
    policy = base.policy.model_dump()
    policy["features"]["text_ai"].update(
        profile_ids=["test_text", "test_backup"],
        max_attempts_per_operation=attempts,
    )
    if workflow:
        policy["features"]["text_ai"]["workflows"] = {
            "example": {
                "max_input_units": 2000,
                "max_output_units": 500,
                "max_attempts": 2,
            }
        }
    service.configuration = replace(
        base,
        catalog=PriceCatalog.model_validate_json(
            json.dumps(
                {
                    "version": "test-v1",
                    "profiles": [text_profile(), backup],
                }
            )
        ),
        policy=UsagePolicy.model_validate_json(json.dumps(policy)),
    )
    runtime = runtime_for(service)
    monkeypatch.setattr("app.services.usage.runtime.get_usage_runtime", lambda: runtime)
    monkeypatch.setattr("app.services.usage.chat.get_usage_runtime", lambda: runtime)
    monkeypatch.setattr(
        "app.services.usage.workflow.get_usage_runtime", lambda: runtime
    )
    first, create_first = fake_client()
    other_receipt = receipt()
    other_receipt.model = "fake-backup"
    other, create_other = fake_client(other_receipt)
    monkeypatch.setattr(
        llm,
        "AsyncOpenAI",
        lambda **kw: first if kw["api_key"] == "first-test" else other,
    )
    monkeypatch.setattr(
        llm,
        "settings",
        Settings(
            _env_file=None,
            LLM_PRIMARY_PROVIDER="fake",
            LLM_PRIMARY_BASE_URL="http://127.0.0.1:9191/v1",
            LLM_PRIMARY_MODEL="fake-text",
            LLM_PRIMARY_API_KEY="first-test",
            LLM_FALLBACK_PROVIDER="backup",
            LLM_FALLBACK_BASE_URL="http://127.0.0.1:9192/v1",
            LLM_FALLBACK_MODEL="fake-backup",
            LLM_FALLBACK_API_KEY="second-test",
            GEMINI_API_KEY="",
            DASHSCOPE_API_KEY="",
        ),
    )
    routed = llm.LLMService()
    monkeypatch.setattr(llm, "llm_service", routed)
    return routed, runtime, create_first, create_other


async def test_library_funds_only_pending_batches_before_submission(
    ledger, monkeypatch
):
    from dataclasses import replace

    from app.models.orm import (
        ContentSource,
        LibraryCollectionIntent,
        LibraryEntry,
        SourceItem,
        UserLibraryCollection,
    )
    from app.models.usage.pricing import UsagePolicy
    from app.services.content.subscription import (
        library_collection_intent_service as library,
    )

    service, sessions, engine = ledger
    # Both lanes together need $0.2592 for one batch, but $0.36 for two.
    routed, runtime, first, other = configured_fallback(
        service, monkeypatch, attempts=20, budget="0.28"
    )
    monkeypatch.setattr(library, "llm_service", routed)
    monkeypatch.setattr(library, "get_usage_runtime", lambda: runtime)
    policy = service.configuration.policy.model_dump()
    policy["text_routes"] = ("primary", "fallback")
    policy["features"]["text_ai"]["workflows"] = {
        "library_collections": {
            "max_input_units": 40000,
            "max_output_units": 12000,
            "max_attempts": 10,
        }
    }
    service.configuration = replace(
        service.configuration, policy=UsagePolicy.model_validate(policy)
    )
    async with engine.begin() as conn:
        for model in (
            ContentSource,
            SourceItem,
            LibraryEntry,
            LibraryCollectionIntent,
            UserLibraryCollection,
        ):
            await conn.run_sync(model.__table__.create)
    source_id = "builtin:audiobook:local"
    async with sessions.begin() as db:
        source = ContentSource(
            source_id=source_id, source_type="audiobook", title="Audio"
        )
        db.add(source)
        await db.flush()
        books = [
            SourceItem(
                source_db_id=source.id,
                item_id=str(i),
                item_type="audiobook_book",
                title=f"故事 {i}",
            )
            for i in range(81)
        ]
        db.add_all(books)
        await db.flush()
        db.add_all(LibraryEntry(user_id="1", source_item_id=b.id) for b in books)
        db.add(
            LibraryCollectionIntent(
                user_id="1",
                source_db_id=source.id,
                source_id=source_id,
                instruction="Group by genre",
                inventory_fingerprint="old",
            )
        )
        db.add(
            UserLibraryCollection(
                user_id="1",
                source_db_id=source.id,
                source_id=source_id,
                collection_key="stories",
                title="Stories",
                origin="intent_llm",
                match_rules_json={"item_ids": [b.item_id for b in books[:-1]]},
            )
        )

    async with owned_usage_scope("1", "full", "full", runtime=runtime):
        with pytest.raises(ApplicationError) as denied:
            await library.preview_library_collections(
                sessions, user_id="1", source_id=source_id, instruction="Group by genre"
            )
    assert denied.value.code == "usage.quota_exhausted"
    first.assert_not_awaited()
    other.assert_not_awaited()

    def classify(*, tool_choice, **_):
        name = tool_choice["function"]["name"]
        result = (
            {"collections": []}
            if name.endswith("proposals")
            else {"assignments": [{"i": "80", "c": ["stories"]}]}
        )
        reply = receipt()
        function = SimpleNamespace(name=name, arguments=json.dumps(result))
        reply.choices[0].message.tool_calls = [SimpleNamespace(function=function)]
        return reply

    first.side_effect = classify
    async with owned_usage_scope("1", "pending", "pending", runtime=runtime):
        preview = await library.preview_pending_library_collections(
            sessions, user_id="1", source_id=source_id
        )
    assert preview.existing_collections[0].item_ids == ["80"]
    assert first.await_count == 3
    other.assert_not_awaited()
    async with sessions() as db:
        buckets = list(await db.scalars(sa.select(UsageBucket)))
        assert all(b.reserved == 0 for b in buckets)
        assert next(b.used for b in buckets if b.meter == "text_ai:daily") == 1


@pytest.mark.parametrize("workflow", [False, True])
async def test_fallback_retains_primary_liability_and_settles_its_own_tariff(
    ledger, monkeypatch, workflow
):
    service, sessions, _ = ledger
    routed, runtime, first, other = configured_fallback(
        service, monkeypatch, workflow=workflow
    )
    first.side_effect = [TimeoutError("lost primary"), receipt()]

    async def action():
        assert (
            await routed.chat_complete([{"role": "user", "content": "Explain"}])
            == "hello"
        )
        if workflow:
            # Returning to the primary must not consume a leftover backup hold.
            assert (
                await routed.chat_complete([{"role": "user", "content": "Again"}])
                == "hello"
            )

    run = funded_workflow("example")(action) if workflow else action
    async with owned_usage_scope(
        "1", f"fallback-{workflow}", "request", runtime=runtime
    ):
        await run()
    assert first.await_count == (2 if workflow else 1)
    assert other.await_count == 1
    async with sessions() as db:
        attempts = list(await db.scalars(sa.select(UsageAttempt)))
        lost = [a for a in attempts if a.state == "uncertain"]
        assert len(lost) == 1 and lost[0].profile_id == "test_text"
        assert lost[0].capacity_held and lost[0].reserved_micro_usd > 0
        settled = [
            a
            for a in attempts
            if a.profile_id == "test_backup" and a.state == "settled"
        ]
        assert len(settled) == 1 and settled[0].settled_micro_usd == 850
        if workflow:
            assert sum(a.state == "cancelled" for a in attempts) == 1


async def test_fallback_cannot_bypass_the_operation_attempt_limit(ledger, monkeypatch):
    service, sessions, _ = ledger
    routed, runtime, first, other = configured_fallback(
        service, monkeypatch, attempts=1
    )
    first.side_effect = TimeoutError("lost primary")
    async with owned_usage_scope("1", "fallback-limit", "request", runtime=runtime):
        with pytest.raises(ApplicationError):
            await routed.chat_complete([{"role": "user", "content": "Explain"}])
    assert first.await_count == 1 and other.await_count == 0
    async with sessions() as db:
        assert len(list(await db.scalars(sa.select(UsageAttempt)))) == 1


async def test_receipt_accounting_error_is_a_failure_not_admission_or_a_paid_retry(
    ledger, monkeypatch
):
    service, sessions, _ = ledger
    routed, runtime, first, other = configured_fallback(service, monkeypatch)
    error = ApplicationError(
        code="usage.temporarily_unavailable",
        status_code=503,
        safe_message="Controlled accounting failure",
        expected=True,
    )
    monkeypatch.setattr(service, "settle", AsyncMock(side_effect=error))
    observed = AsyncMock()
    monkeypatch.setattr("app.services.core.operations_health.record_llm", observed)
    async with owned_usage_scope("1", "receipt-error", "request", runtime=runtime):
        with pytest.raises(ApplicationError):
            await routed.chat_complete([{"role": "user", "content": "Explain"}])
    assert first.await_count == 1 and other.await_count == 0
    assert observed.call_args.kwargs["outcome"] == "failure"
    assert dict(observed.call_args.args[0]) == {("llm_primary", "failure"): 1}
    async with sessions() as db:
        attempt = await db.scalar(sa.select(UsageAttempt))
        assert attempt.state == "uncertain" and attempt.reserved_micro_usd > 0


async def test_workflow_funds_all_routing_lanes_before_submitting(ledger, monkeypatch):
    service, _, _ = ledger
    routed, runtime, first, other = configured_fallback(
        service, monkeypatch, attempts=3, workflow=True
    )

    @funded_workflow("example")
    async def action():
        await routed.chat_complete([{"role": "user", "content": "Explain"}])

    async with owned_usage_scope(
        "1", "fallback-work-limit", "request", runtime=runtime
    ):
        with pytest.raises(ApplicationError):
            await action()
    first.assert_not_awaited()
    other.assert_not_awaited()


async def test_invalid_cache_partition_and_unknown_contract_are_rejected(ledger):
    service, _, _ = ledger
    profile = service.configuration.profile("test_text")
    assert normalize_chat_usage(receipt().usage, profile)["output_tokens"] == 300
    with pytest.raises(ValueError, match="unsupported usage contract"):
        normalize_chat_usage(
            receipt().usage, profile.model_copy(update={"usage_contract": "unknown"})
        )

    # A contradictory receipt must retain the hold.
    runtime = runtime_for(service)
    client, _ = fake_client(
        receipt(
            usage={
                "prompt_tokens": 10,
                "prompt_cache_hit_tokens": 11,
                "completion_tokens": 5,
            }
        )
    )
    async with owned_usage_scope("1", "bad-cache", "request", runtime=runtime):
        with pytest.raises(ValueError):
            await call(runtime, client)
    pending = await service.pending()
    assert len(pending) == 1 and pending[0]["reserved_micro_usd"] > 0
