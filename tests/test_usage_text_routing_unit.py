"""Public synthetic chat lanes, with the real scoped admission and SQLite ledger."""

from dataclasses import replace
import json
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock

import httpx
from openai import APIStatusError
import pytest
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.config import Settings
from app.models.auth.user_orm import User
from app.models.core.ai_consent_schemas import AiConsentUpdate
from app.models.usage.orm import UsageAttempt, UsageBucket
from app.models.usage.pricing import WorkLimits
from app.services.core import ai_consent, llm
from app.services.core.llm_routing import LLMUnavailable, UnusableLLMResponse
from app.services.core.observability import ApplicationError
from app.services.usage import chat, runtime, workflow
from app.services.usage.pricing import calculate_cost, snapshot_price
from app.services.usage.service import UsageService, usage_error
from tests.helpers.usage import TEST_NOW, usage_config

MESSAGES = [{"role": "user", "content": "synthetic-private-prompt"}]


def response(model, content):
    return NS(
        model=model,
        choices=[NS(message=NS(content=content), finish_reason="stop")],
        usage={"prompt_tokens": 3, "completion_tokens": 2},
    )


def provider_error(status, code):
    return APIStatusError(
        "synthetic-private-error",
        response=httpx.Response(
            status, request=httpx.Request("POST", "https://fixture.invalid")
        ),
        body={"error": {"code": code}},
    )


def test_cache_split_funds_two_independently_rounded_input_meters():
    config = usage_config()
    profile = config.catalog.profiles[0]
    rounded = tuple(
        m.model_copy(update={"rate": "1", "quantity_increment": "11"})
        if m.name.endswith("input_tokens")
        else m
        for m in profile.meters
    )
    profile = profile.model_copy(update={"meters": rounded})
    snapshot = snapshot_price(
        profile,
        config.fx,
        now=TEST_NOW,
        catalog_version="fixture",
        bundle_hash="fixture",
    )
    # A two-token prompt split across the meters costs two blocks, not one.
    bound = chat.chat_reservation_bound(profile, 2, 0)
    assert calculate_cost(snapshot, bound, reservation=True).micro_usd == 22


@pytest.fixture
async def lanes(db_session, monkeypatch):
    sessions = async_sessionmaker(
        bind=await db_session.connection(),
        join_transaction_mode="create_savepoint",
        expire_on_commit=False,
    )
    db_session.add(
        User(
            id=1,
            email="fixture@example.invalid",
            hashed_password="fixture",
            is_active=True,
            is_verified=True,
        )
    )
    await db_session.flush()
    base = usage_config(budget="1")
    template = base.catalog.profiles[0]
    clients, profiles, options = {}, [], {}
    for role in ("primary", "fallback"):
        endpoint = f"https://{role}.invalid/v1"
        model = f"{role}-fixture"
        binding = template.binding.model_copy(
            update={
                "provider": role,
                "endpoint": endpoint,
                "requested_model": model,
                "returned_models": (model,),
            }
        )
        profiles.append(template.model_copy(update={"id": role, "binding": binding}))
        for key, value in {
            "PROVIDER": role,
            "BASE_URL": endpoint,
            "MODEL": model,
            "API_KEY": f"fixture-{role}",
        }.items():
            options[f"LLM_{role.upper()}_{key}"] = value
        clients[endpoint] = AsyncMock(return_value=response(model, role))

    def sdk(*, base_url, **_):
        raw = NS(chat=NS(completions=NS(create=clients[base_url])))
        raw.with_options = lambda **_: raw
        return raw

    monkeypatch.setattr(llm, "AsyncOpenAI", sdk)
    monkeypatch.setattr(llm, "DefaultAsyncHttpxClient", NS)
    monkeypatch.setattr(
        llm,
        "settings",
        Settings(
            _env_file=None,
            **options,
            LLM_REQUEST_BODY_LOGGING_ENABLED=True,
            GEMINI_API_KEY="",
            DASHSCOPE_API_KEY="",
            LLM_PRIMARY_EXTRA_BODY={},
            LLM_FALLBACK_EXTRA_BODY={},
        ),
    )
    service = llm.LLMService()
    monkeypatch.setattr(llm, "llm_service", service)
    recipients = {service.base_url: "primary", service.fallback_base_url: "fallback"}
    monkeypatch.setattr(ai_consent, "_chat_recipient", recipients.get)
    usage = runtime.UsageRuntime(
        NS(USAGE_ENFORCEMENT="on", USAGE_PROVIDER_ACCOUNT_REF="test")
    )
    for module in (runtime, chat, workflow):
        monkeypatch.setattr(module, "get_usage_runtime", lambda: usage)

    def configure(routes=("fallback", "primary"), *, attempts=2, workflows=None):
        limits = base.policy.features["text_ai"].model_copy(
            update={
                "profile_ids": ("primary", "fallback"),
                "daily": 1,
                "max_attempts_per_operation": attempts,
                "workflows": workflows
                if workflows is not None
                else {
                    "example": WorkLimits(
                        max_input_units=1024, max_output_units=32, max_attempts=1
                    )
                },
            }
        )
        policy = base.policy.model_copy(
            update={"features": {"text_ai": limits}, "text_routes": routes}
        )
        usage._service = UsageService(
            sessions,
            replace(
                base,
                catalog=base.catalog.model_copy(update={"profiles": tuple(profiles)}),
                policy=policy,
            ),
            enabled_features=["text_ai"],
            paid_enabled=True,
            clock=lambda: TEST_NOW,
        )

    configure()
    async with runtime.owned_usage_scope("1", "request", "synthetic", runtime=usage):
        yield NS(
            service=service,
            usage=usage,
            configure=configure,
            primary=clients[service.base_url],
            fallback=clients[service.fallback_base_url],
        )


@pytest.mark.parametrize("preflight", [False, True])
async def test_reverse_priority_preserves_consent_order_and_one_action(
    lanes, db_session, caplog, preflight
):
    disclosure = ai_consent.current_disclosures()["phrase"]
    assert disclosure.recipients == ("primary", "fallback")
    action = lanes.service.chat_complete
    if preflight:
        action = workflow.funded_workflow("example")(action)
    lanes.fallback.side_effect = provider_error(503, "overloaded")
    with caplog.at_level("INFO"):
        assert await action(MESSAGES) == "primary"
    assert ai_consent.current_disclosures()["phrase"] == disclosure
    assert "synthetic-private" not in caplog.text
    assert lanes.fallback.call_args.kwargs["model"] == "fallback-fixture"
    assert lanes.primary.call_args.kwargs["model"] == "primary-fixture"
    attempts = list(await db_session.scalars(sa.select(UsageAttempt)))
    assert len({a.operation_id for a in attempts}) == 1
    assert sorted((a.profile_id, a.state) for a in attempts) == [
        ("fallback", "uncertain"),
        ("primary", "settled"),
    ]
    bucket = await db_session.scalar(
        sa.select(UsageBucket).where(UsageBucket.meter == "text_ai:daily")
    )
    assert (bucket.used, bucket.reserved) == (1, 0)


@pytest.mark.parametrize("book_count, calls", [(80, 4), (81, 6), (161, 8), (300, 10)])
async def test_library_policy_funds_repair_and_two_assignment_passes(
    lanes, db_session, monkeypatch, book_count, calls
):
    from app.services.content.subscription import (
        library_collection_intent_service as library,
    )

    example = (
        Path(__file__).parents[1] / "config/usage-examples/library-collections.json"
    )
    patch = json.loads(example.read_text(encoding="utf-8"))
    lanes.configure(
        attempts=patch["max_attempts_per_operation"],
        workflows={
            k: WorkLimits.model_validate(v) for k, v in patch["workflows"].items()
        },
    )
    ledger = lanes.usage.service
    # The test ledger shares one SQLite connection between the assignment tasks.
    ledger.capacity = replace(ledger.capacity, user_attempts=1)
    monkeypatch.setattr(library, "get_usage_runtime", lambda: lanes.usage)
    monkeypatch.setattr(library, "llm_service", lanes.service)
    books = [
        library._CollectionBook(i, str(i), "book", f"Novel 小说 {i}", None, {})
        for i in range(book_count)
    ]
    monkeypatch.setattr(library, "_load_source", AsyncMock())
    monkeypatch.setattr(library, "_load_visible_books", AsyncMock(return_value=books))

    def classify(*, messages, tool_choice, model, **_):
        payload = json.loads(messages[1]["content"])
        if "available_collections" in payload:
            key = payload["available_collections"][0]["collection_key"]
            result = {
                "assignments": [
                    {"i": b["item_id"], "c": [key]} for b in payload["books"]
                ]
            }
        elif lanes.fallback.await_count == 1:
            result = {"collections": []}  # force the single taxonomy repair
        else:
            result = {"collections": [{"title": "Novels", "summary": "Fiction"}]}
        reply = response(model, None)
        function = NS(
            name=tool_choice["function"]["name"], arguments=json.dumps(result)
        )
        reply.choices[0].message.tool_calls = [NS(function=function)]
        return reply

    lanes.fallback.side_effect = classify
    preview = await library.preview_library_collections(
        ledger.sessions,
        user_id="1",
        source_id="builtin:reading:local",
        instruction="Group by genre",
    )
    assert set(preview.collections[0].item_ids) == {str(i) for i in range(book_count)}
    attempts = list(await db_session.scalars(sa.select(UsageAttempt)))
    assert sum(a.state == "settled" for a in attempts) == calls
    assert sum(a.state == "cancelled" for a in attempts) == calls
    assert all(
        bucket.reserved == 0
        for bucket in await db_session.scalars(sa.select(UsageBucket))
    )


@pytest.mark.parametrize("pending", [False, True])
async def test_missing_library_workflow_rejects_before_reading_shelf(lanes, pending):
    from app.services.content.subscription import (
        library_collection_intent_service as library,
    )

    preview = (
        library.preview_pending_library_collections
        if pending
        else library.preview_library_collections
    )
    with pytest.raises(ApplicationError) as denied:
        await preview(
            lambda: pytest.fail("shelf read before workflow check"),
            user_id="1",
            source_id="builtin:reading:local",
            **({} if pending else {"instruction": "Group by genre"}),
        )
    assert (denied.value.status_code, denied.value.code) == (
        503,
        "usage.temporarily_unavailable",
    )


async def test_revocation_on_first_lane_prevents_second_submission(lanes):
    sessions = lanes.usage.service.sessions
    disclosure = ai_consent.current_disclosures()["phrase"]
    async with sessions() as db:
        await ai_consent.update_ai_consent(
            db,
            "1",
            AiConsentUpdate(
                feature="phrase", enabled=True, disclosure_version=disclosure.version
            ),
        )
    decision = await ai_consent.capture_consent("phrase", "1", sessions)

    async def revoke(**_):
        async with sessions() as db:
            await ai_consent.update_ai_consent(
                db, "1", AiConsentUpdate(feature="phrase", enabled=False)
            )
        raise provider_error(429, "rate_limit_exceeded")

    lanes.fallback.side_effect = revoke
    with ai_consent.bind_consent(decision), pytest.raises(ApplicationError) as denied:
        await lanes.service.chat_complete(MESSAGES)
    assert denied.value.code == "ai.consent.required"
    lanes.fallback.assert_awaited_once()
    lanes.primary.assert_not_awaited()


async def test_workflow_only_funds_selected_lane_and_legacy_accessor_cannot_bypass_it(
    lanes, db_session
):
    lanes.configure(("fallback",), attempts=1)
    with pytest.raises(ApplicationError):
        await chat.create_metered_chat(
            lanes.service.fallback_client.raw,
            provider="fallback",
            endpoint=lanes.service.fallback_base_url,
            model="fallback-fixture",
            messages=MESSAGES,
        )
    with pytest.raises(ApplicationError):
        await lanes.service.get_async_client().chat.completions.create(
            messages=MESSAGES, model="primary-fixture"
        )

    @workflow.funded_workflow("example")
    async def action():
        return await lanes.service.chat_complete(MESSAGES)

    assert await action() == "fallback"
    lanes.primary.assert_not_awaited()
    assert list(await db_session.scalars(sa.select(UsageAttempt.profile_id))) == [
        "fallback"
    ]


async def test_legacy_single_endpoint_must_fund_in_place_retries(lanes):
    lanes.configure(routes=None, attempts=1)
    lanes.service.fallback_client = None
    plan = workflow.TextWorkflow("example")
    with pytest.raises(ApplicationError) as denied:
        async with plan.fund((32,), empty_content_retries=1):
            pytest.fail("The workflow cannot cover a retry")
    assert denied.value.code == "usage.temporarily_unavailable"


async def test_unfunded_alternate_is_not_submitted(lanes):
    lanes.configure(attempts=1)
    lanes.fallback.side_effect = TimeoutError()
    with pytest.raises(ApplicationError) as denied:
        await lanes.service.chat_complete(MESSAGES)
    assert denied.value.code == "usage.temporarily_unavailable"
    lanes.fallback.assert_awaited_once()
    lanes.primary.assert_not_awaited()


async def test_missing_lane_fails_closed_instead_of_using_an_unlisted_endpoint(lanes):
    lanes.service.fallback_client = None
    with pytest.raises(ApplicationError) as denied:
        await lanes.service.chat_complete(MESSAGES)
    assert denied.value.code == "usage.temporarily_unavailable"
    lanes.primary.assert_not_awaited()


async def test_endpoint_option_override_still_requires_hosted_approval(
    lanes, db_session
):
    lanes.service.fallback_extra_body = {"enable_thinking": True}
    with pytest.raises(ApplicationError) as denied:
        await lanes.service.chat_complete(MESSAGES)
    assert denied.value.code == "usage.temporarily_unavailable"
    lanes.primary.assert_not_awaited()
    lanes.fallback.assert_not_awaited()
    assert await db_session.scalar(sa.select(UsageAttempt.id)) is None


async def test_quota_denial_does_not_try_another_lane(lanes, monkeypatch):
    reserve = AsyncMock(side_effect=usage_error("quota_exhausted", feature="text_ai"))
    monkeypatch.setattr(lanes.usage.service, "reserve", reserve)
    with pytest.raises(ApplicationError) as denied:
        await lanes.service.chat_complete(MESSAGES)
    assert denied.value.code == "usage.quota_exhausted"
    reserve.assert_awaited_once()
    lanes.fallback.assert_not_awaited()
    lanes.primary.assert_not_awaited()


@pytest.mark.parametrize(
    "failure",
    [
        provider_error(429, "insufficient_quota"),
        provider_error(401, "invalid_key"),
        "settlement_timeout",
    ],
)
async def test_permanent_or_local_failure_never_retries_or_returns_provider_details(
    lanes, monkeypatch, failure
):
    if failure == "settlement_timeout":
        monkeypatch.setattr(
            lanes.usage.service,
            "settle",
            AsyncMock(side_effect=TimeoutError("synthetic-private-error")),
        )
    else:
        lanes.fallback.side_effect = failure
    with pytest.raises(LLMUnavailable) as denied:
        await lanes.service.chat_complete(MESSAGES)
    assert "synthetic-private" not in str(denied.value)
    lanes.fallback.assert_awaited_once()
    lanes.primary.assert_not_awaited()


async def test_length_stop_is_settled_but_not_accepted_or_retried(lanes, db_session):
    truncated = response("fallback-fixture", "-")
    truncated.choices[0].finish_reason = "length"
    truncated.usage["completion_tokens"] = 160
    lanes.fallback.return_value = truncated
    with pytest.raises(UnusableLLMResponse, match="incomplete_response"):
        await lanes.service.create_primary_chat_completion(
            messages=MESSAGES, max_tokens=160, empty_content_retries=1
        )
    lanes.primary.assert_not_awaited()
    lanes.fallback.assert_awaited_once()
    attempt = (await db_session.scalars(sa.select(UsageAttempt))).one()
    assert attempt.state == "settled"
    assert attempt.observed_quantities["output_tokens"] == 160


async def test_empty_output_does_not_duplicate_a_policy_lane(lanes):
    lanes.configure(("fallback",))
    lanes.fallback.return_value = response("fallback-fixture", "")
    with pytest.raises(UnusableLLMResponse):
        await lanes.service.create_primary_chat_completion(
            messages=MESSAGES, empty_content_retries=1
        )
    lanes.fallback.assert_awaited_once()
    lanes.primary.assert_not_awaited()


@pytest.mark.parametrize("partial", [False, True])
async def test_stream_can_switch_only_before_visible_output(lanes, partial):
    class Stream:
        def __init__(self, model, text):
            self.model, self.text, self.close = model, text, AsyncMock()

        async def __aiter__(self):
            chunk = response(self.model, self.text)
            chunk.choices[0].delta = chunk.choices[0].message
            yield chunk
            if self.model == "fallback-fixture":
                raise TimeoutError()

    first = Stream("fallback-fixture", "partial" if partial else None)
    lanes.fallback.return_value = first
    lanes.primary.return_value = Stream("primary-fixture", "answer")
    stream = await lanes.service.create_primary_chat_completion(
        messages=MESSAGES, stream=True
    )
    if partial:
        with pytest.raises(LLMUnavailable):
            _ = [chunk async for chunk in stream]
        lanes.primary.assert_not_awaited()
    else:
        assert [chunk.choices[0].delta.content async for chunk in stream] == [
            None,
            "answer",
        ]
        lanes.primary.assert_awaited_once()
    first.close.assert_awaited_once()
