# ruff: noqa: F811 -- shared parameterized SQL fixture
"""Hosted adapter contracts against the same real SQLite/PostgreSQL ledger."""

import asyncio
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


async def test_revocation_during_hosted_admission_cannot_submit_or_charge(
    ledger, monkeypatch
):
    service, sessions, engine = ledger
    runtime = runtime_for(service)
    client, create = fake_client()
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
    decision = await ai_consent.capture_consent("phrase", "1", sessions)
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
        assert attempt.state == "settled"
        assert attempt.settled_micro_usd == 0 and not attempt.capacity_held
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
    service.configuration = usage_config(budget="0.01")
    runtime = runtime_for(service)
    monkeypatch.setattr("app.services.usage.runtime.get_usage_runtime", lambda: runtime)
    monkeypatch.setattr(routes, "_collocation_prefetch_running", [])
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
                json={"sentences": ["first sentence", "second sentence"]},
                headers=headers,
            )
        tasks = list(routes._collocation_prefetch_running)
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
    runtime = runtime_for(service)
    monkeypatch.setattr("app.services.usage.runtime.get_usage_runtime", lambda: runtime)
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
                    json={"sentences": ["held sentence", "denied sentence"]},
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


def configured_fallback(service, monkeypatch, *, attempts=4, workflow=False):
    import json
    from decimal import Decimal
    from dataclasses import replace
    from app.config import Settings
    from app.models.usage.pricing import PriceCatalog, UsagePolicy
    from app.services.core import llm
    from tests.helpers.usage import text_profile, usage_config

    base = usage_config(budget="0.1")
    backup = text_profile()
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


async def test_image_owner_funds_one_shared_flight_and_off_switch_preserves_cache(
    ledger, tmp_path, monkeypatch
):
    import asyncio
    import json
    from dataclasses import replace
    import httpx
    from app.models.usage.pricing import PriceCatalog, UsagePolicy
    from app.services.ai_tools import image_generation as images
    from app.services.usage.runtime import current_scope
    from tests.helpers.generated_images import IMAGE_TABLES, make_owner, raster
    from tests.helpers.usage import text_profile

    service, sessions, engine = ledger
    profile = text_profile()
    profile.update(
        id="test_image",
        feature="image_generation",
        usage_contract="glm_image_request_v1",
    )
    profile["binding"].update(
        provider="zhipu",
        endpoint="https://open.bigmodel.cn/api/paas/v4/images/generations",
        protocol="images_generations",
        requested_model="glm-image",
        returned_models=["glm-image"],
        allowed_options={"size": ["1024x1024"]},
    )
    profile["meters"] = [
        {
            "name": "generation_requests",
            "unit": "requests",
            "rate": "0.001",
            "per_units": 1,
            "quantity_increment": "1",
            "minimum_quantity": "0",
        }
    ]
    policy = {
        "version": "images-test",
        "budgets": {
            k: "0.01" for k in service.configuration.policy.budgets.model_dump()
        },
        "features": {
            "image_generation": {
                "profile_ids": ["test_image"],
                "unit": "images",
                "daily": 10,
                "monthly": 10,
                "starts_per_minute": 10,
                "max_input_units": 1000,
                "max_output_units": 1,
                "max_attempts_per_operation": 1,
            }
        },
    }
    service.configuration = replace(
        service.configuration,
        catalog=PriceCatalog.model_validate_json(
            json.dumps({"version": "images-test", "profiles": [profile]})
        ),
        policy=UsagePolicy.model_validate_json(json.dumps(policy)),
    )
    service.enabled_features = frozenset(["image_generation"])
    runtime = runtime_for(service)
    # Resolve submission first so its import captures the real getter, not the mock.
    monkeypatch.setattr(
        "app.services.usage.submission.get_usage_runtime", lambda: runtime
    )
    monkeypatch.setattr("app.services.usage.runtime.get_usage_runtime", lambda: runtime)
    async with engine.begin() as conn:
        for table in IMAGE_TABLES[1:]:
            await conn.run_sync(table.create)
    owner, files, _ = make_owner(tmp_path, sessions)
    posts = []
    payload = raster()
    checkout_accounts = {}
    pool = engine.sync_engine.pool

    def record_checkout(_connection, record, _proxy):
        scope = current_scope.get()
        checkout_accounts[record] = scope.account_key if scope else None

    def record_checkin(_connection, record):
        checkout_accounts.pop(record, None)

    class RawBody(httpx.AsyncByteStream):
        def __init__(self, body):
            self.body = body

        async def __aiter__(self):
            yield self.body

    async def upstream(request):
        # The other account's cache lookup can legitimately overlap provider I/O.
        # Only the generating account must have released its own SQL connections.
        assert current_scope.get().account_key not in checkout_accounts.values(), (
            "image provider I/O held a connection for the generating account"
        )
        if request.method == "POST":
            posts.append(request)
            await asyncio.sleep(0)
            return httpx.Response(
                200,
                stream=RawBody(
                    json.dumps(
                        {
                            "id": "fake-image",
                            "data": [{"url": "https://images.example.invalid/image"}],
                        }
                    ).encode()
                ),
            )
        return httpx.Response(200, stream=RawBody(payload))

    real_client = httpx.AsyncClient
    monkeypatch.setattr(
        images.httpx,
        "AsyncClient",
        lambda **kwargs: real_client(transport=httpx.MockTransport(upstream), **kwargs),
    )

    async def native(function, path, **kwargs):
        return await files.work.run(function, path)

    monkeypatch.setattr(images, "run_in_fresh_process", native)

    async def generate(account, key):
        async with owned_usage_scope(account, key, "image-request", runtime=runtime):
            return await owner.get_or_generate_image(
                "hello", "Say hello", "A person waving", user_id=account
            )

    sa.event.listen(pool, "checkout", record_checkout)
    sa.event.listen(pool, "checkin", record_checkin)
    try:
        first, second = await asyncio.gather(
            generate("1", "first"), generate("2", "second")
        )
        assert first == second and len(posts) == 1
        service.enabled_features = frozenset()
        assert await generate("2", "cached") == first
        with pytest.raises(ApplicationError):
            async with owned_usage_scope(
                "1", "disabled-image", "new-image", runtime=runtime
            ):
                await owner.get_or_generate_image(
                    "new", "New sentence", "New image", user_id="1"
                )
        assert len(posts) == 1
        async with sessions() as db:
            attempts = list(await db.scalars(sa.select(UsageAttempt)))
            assert len(attempts) == 1 and attempts[0].settled_micro_usd == 1000
            bucket = await db.scalar(
                sa.select(UsageBucket).where(
                    UsageBucket.meter == "image_generation:daily"
                )
            )
            assert (bucket.used, bucket.reserved) == (1, 0)
    finally:
        await owner.aclose()
        await files.aclose()
        sa.event.remove(pool, "checkout", record_checkout)
        sa.event.remove(pool, "checkin", record_checkin)


def test_invalid_cache_partition_and_unknown_contract_are_rejected():
    from tests.helpers.usage import usage_config

    profile = usage_config().profile("test_text")
    with pytest.raises(ValueError):
        normalize_chat_usage(
            {
                "prompt_tokens": 10,
                "prompt_cache_hit_tokens": 11,
                "completion_tokens": 5,
            },
            profile,
        )
    assert normalize_chat_usage(receipt().usage, profile)["output_tokens"] == 300
