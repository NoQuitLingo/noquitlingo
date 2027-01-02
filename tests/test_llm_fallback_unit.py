"""Endpoint-independent routing contracts; no credentials or network required."""

import asyncio
from types import SimpleNamespace as NS
from unittest.mock import AsyncMock, MagicMock

import httpx
from openai import APIConnectionError, APIStatusError
from pydantic import ValidationError
import pytest

from app.config import Settings
from app.services.core import llm
from app.services.core.llm_routing import UnusableLLMResponse
from app.services.core.observability import ApplicationError
from app.services.learning.sentence_study_service import SentenceStudyService

MESSAGES = [{"role": "user", "content": "PRIVATE-PROMPT-NEVER-LOG"}]


def response(content="ok", *, tool_calls=None):
    return NS(
        choices=[
            NS(message=NS(content=content, tool_calls=tool_calls), finish_reason="stop")
        ]
    )


def status_error(status):
    reply = httpx.Response(
        status, request=httpx.Request("POST", "https://upstream.invalid/v1")
    )
    return APIStatusError(
        "PRIVATE-UPSTREAM-ERROR", response=reply, body={"private": "body"}
    )


def configuration(**overrides):
    return Settings(
        _env_file=None,
        **{
            "LLM_PRIMARY_BASE_URL": "https://first.invalid/v1",
            "LLM_PRIMARY_API_KEY": "PRIVATE-FIRST-KEY",
            "LLM_PRIMARY_MODEL": "model-a",
            "LLM_PRIMARY_PROVIDER": "deepseek",
            "LLM_FALLBACK_BASE_URL": "https://second.invalid/v1",
            "LLM_FALLBACK_API_KEY": "PRIVATE-SECOND-KEY",
            "LLM_FALLBACK_MODEL": "model-b",
            "LLM_FALLBACK_PROVIDER": "minimax",
            "LLM_REQUEST_BODY_LOGGING_ENABLED": False,
            **overrides,
        },
    )


@pytest.fixture
def service(monkeypatch):
    monkeypatch.setattr(llm, "settings", configuration())
    monkeypatch.setattr(llm, "AsyncOpenAI", MagicMock())
    monkeypatch.setattr(llm, "DefaultAsyncHttpxClient", NS)
    monkeypatch.setattr(llm.genai, "Client", MagicMock())
    monkeypatch.setattr(
        "app.services.usage.runtime.get_usage_runtime", lambda: NS(hosted=False)
    )
    value = llm.LLMService()
    value.async_client = NS(
        chat=NS(completions=NS(create=AsyncMock(return_value=response())))
    )
    value.fallback_client = NS(
        chat=NS(completions=NS(create=AsyncMock(return_value=response("alternate"))))
    )
    return value


def primary(service):
    return service.async_client.chat.completions.create


def fallback(service):
    return service.fallback_client.chat.completions.create


def test_endpoint_keys_are_masked_in_settings():
    rendered = repr(configuration())
    assert "PRIVATE-FIRST-KEY" not in rendered
    assert "PRIVATE-SECOND-KEY" not in rendered


def test_endpoint_options_replace_dotenv_instead_of_merging(tmp_path, monkeypatch):
    dotenv = tmp_path / ".env"
    dotenv.write_text(
        "LLM_PRIMARY_EXTRA_BODY='{\"inherited\":true}'\n"
        "LLM_FALLBACK_EXTRA_BODY='{\"inherited\":true}'\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("LLM_PRIMARY_EXTRA_BODY", '{"selected":true}')
    monkeypatch.setenv("LLM_FALLBACK_EXTRA_BODY", "{}")
    settings = Settings(
        _env_file=dotenv,
        LLM_PRIMARY_BASE_URL="https://first.invalid/v1",
        LLM_PRIMARY_API_KEY="test-key",
        LLM_PRIMARY_MODEL="model-a",
    )
    assert settings.LLM_PRIMARY_EXTRA_BODY == {"selected": True}
    assert settings.LLM_FALLBACK_EXTRA_BODY == {}


def test_fallback_requires_a_configured_primary():
    with pytest.raises(ValidationError, match="LLM_FALLBACK requires LLM_PRIMARY"):
        configuration(
            LLM_PRIMARY_BASE_URL=" ", LLM_PRIMARY_API_KEY="", LLM_PRIMARY_MODEL=""
        )


@pytest.mark.parametrize(
    "values",
    [
        {"LLM_PRIMARY_API_KEY": " \t"},
        {"LLM_FALLBACK_MODEL": ""},
        {"LLM_FALLBACK_BASE_URL": " "},
        {"LLM_PRIMARY_BASE_URL": "https://user:PRIVATE-CREDENTIAL@host.invalid/v1"},
        {"LLM_PRIMARY_BASE_URL": "https://[PRIVATE-CREDENTIAL]/v1"},
        {"LLM_FALLBACK_BASE_URL": "https://host.invalid:PRIVATE-CREDENTIAL/v1"},
        {"LLM_PRIMARY_BASE_URL": "https://host.invalid/v1/chat/completions"},
        {"LLM_FALLBACK_BASE_URL": "https://host.invalid/v1?key=PRIVATE-CREDENTIAL"},
        {"LLM_TOTAL_TIMEOUT_SECONDS": 1},
        {"LLM_ATTEMPT_TIMEOUT_SECONDS": float("inf")},
    ],
)
def test_partial_or_unsafe_endpoints_fail_without_exposing_secrets(values):
    with pytest.raises(ValidationError) as error:
        configuration(**values)
    rendered = str(error.value)
    assert "PRIVATE-FIRST-KEY" not in rendered
    assert "PRIVATE-SECOND-KEY" not in rendered
    assert "PRIVATE-CREDENTIAL" not in rendered


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "error",
    [
        TimeoutError(),
        APIConnectionError(request=httpx.Request("POST", "https://upstream.invalid")),
        status_error(429),
        status_error(503),
    ],
)
async def test_provider_fault_switches_once_with_endpoint_local_options(
    service, error, caplog
):
    primary(service).side_effect = error
    service.primary_extra_body = {"primary_only": True}
    service.fallback_extra_body = {"fallback_only": True}
    with caplog.at_level("INFO"):
        result = await service.create_primary_chat_completion(
            messages=MESSAGES,
            model="primary-override",
            temperature=0,
            extra_body={"request_primary_only": True},
        )
    assert result.choices[0].message.content == "alternate"
    assert primary(service).await_count == fallback(service).await_count == 1
    assert primary(service).call_args.kwargs["model"] == "primary-override"
    kwargs = fallback(service).call_args.kwargs
    assert kwargs["model"] == "model-b"
    assert kwargs["temperature"] == 0.1
    assert kwargs["extra_body"] == {"reasoning_split": True, "fallback_only": True}
    events = [
        record
        for record in caplog.records
        if getattr(record, "event", "").startswith("llm.")
    ]
    assert sum(record.event == "llm.fallback.activated" for record in events) == 1
    final = [record for record in events if record.event == "llm.request.finished"]
    assert len(final) == 1 and final[0].diagnostic_fields["outcome"] == "success"
    assert final[0].diagnostic_fields["fallback_used"]
    rendered = " ".join(str(record.__dict__) for record in events)
    for secret in ("PRIVATE-PROMPT", "PRIVATE-FIRST-KEY", "PRIVATE-UPSTREAM-ERROR"):
        assert secret not in rendered


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "error",
    [
        status_error(400),
        status_error(401),
        ApplicationError(
            code="usage.quota_exceeded", status_code=429, safe_message="No allowance"
        ),
        asyncio.CancelledError(),
    ],
)
async def test_local_denial_invalid_request_and_cancellation_never_switch(
    service, error
):
    primary(service).side_effect = error
    with pytest.raises(type(error)):
        await service.chat_complete(MESSAGES)
    fallback(service).assert_not_awaited()


@pytest.mark.asyncio
async def test_compact_collocations_use_the_answer_budget_for_both_prompts(service):
    service.provider = "custom"
    service.base_url = "https://fixture.cn-beijing.maas.aliyuncs.com/compatible-mode/v1"
    service.model_name = "deepseek-v4.1-flash-1017"
    study = SentenceStudyService()
    study.llm = service

    async def complete(**kwargs):
        if kwargs.get("extra_body", {}).get("enable_thinking") is not False:
            truncated = response("")
            truncated.choices[0].finish_reason = "length"
            truncated.choices[0].message.reasoning_content = "unfinished reasoning"
            return truncated
        return response(
            "malformed" if kwargs["max_tokens"] == 160 else "hung up,hung,3"
        )

    primary(service).side_effect = complete
    result = await study.generate_collocations("She hung up the phone.")
    assert [item["text"] for item in result] == ["hung up"]
    assert [c.kwargs["max_tokens"] for c in primary(service).await_args_list] == [
        160,
        96,
    ]
    fallback(service).assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "url,model,expected",
    [
        (
            "https://api.deepseek.com/v1",
            "deepseek-flash",
            {"thinking": {"type": "disabled"}},
        ),
        (
            "https://dashscope.aliyuncs.com/compatible-mode/v1",
            "deepseek-v4-pro",
            {"enable_thinking": False},
        ),
        (
            "https://dashscope.aliyuncs.com/compatible-mode/v1",
            "qwen3.7-max-2026-05-20",
            {"enable_thinking": False},
        ),
        (
            "https://dashscope.aliyuncs.com/compatible-mode/v1",
            "qwen3.7-max-2026-05-17",
            None,
        ),
        ("https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen-unknown", None),
        (
            "https://fixture.maas.aliyuncs.com.invalid/compatible-mode/v1",
            "qwen3.8-flash",
            None,
        ),
    ],
)
async def test_chat_defaults_follow_destination_and_requested_model(
    service, url, model, expected
):
    service.provider = "openai"
    service.base_url = url
    await service.chat_complete(MESSAGES, model=model)
    assert primary(service).call_args.kwargs.get("extra_body") == expected


@pytest.mark.asyncio
async def test_explicit_options_override_defaults_without_changing_later_calls(service):
    service.base_url = "https://dashscope-intl.aliyuncs.com/compatible-mode/v1"
    service.model_name = "qwen3.8-flash"
    service.primary_extra_body = {"enable_thinking": True, "custom": "keep"}
    await service.create_primary_chat_completion(
        messages=MESSAGES, extra_body={"enable_thinking": False}
    )
    await service.chat_complete(MESSAGES)
    assert [call.kwargs["extra_body"] for call in primary(service).await_args_list] == [
        {"enable_thinking": False, "custom": "keep"},
        {"enable_thinking": True, "custom": "keep"},
    ]


@pytest.mark.asyncio
async def test_collocation_thinking_options_follow_the_serving_endpoint(service):
    service.provider = service.fallback_provider = "custom"
    service.model_name = service.fallback_model_name = "deepseek-v4.1-flash"
    service.fallback_base_url = "https://dashscope.aliyuncs.com/compatible-mode/v1"
    primary(service).side_effect = status_error(503)
    fallback(service).return_value = response("-")
    study = SentenceStudyService()
    study.llm = service

    assert await study.generate_collocations("A red book.") == []
    assert "extra_body" not in primary(service).call_args.kwargs
    assert fallback(service).call_args.kwargs["extra_body"] == {
        "enable_thinking": False
    }


@pytest.mark.asyncio
async def test_arbitrary_type_error_is_not_a_compatibility_retry(service):
    primary(service).side_effect = TypeError("receipt accounting failed")
    with pytest.raises(TypeError):
        await service.create_primary_chat_completion(
            messages=MESSAGES, response_format={"type": "json_object"}
        )
    assert primary(service).await_count == 1
    fallback(service).assert_not_awaited()


@pytest.mark.asyncio
async def test_refusal_is_not_retried_with_another_provider(service):
    refused = response("Cannot help")
    refused.choices[0].message.refusal = "Declined"
    primary(service).return_value = refused
    with pytest.raises(UnusableLLMResponse, match="refused"):
        await service.chat_complete(MESSAGES)
    fallback(service).assert_not_awaited()


@pytest.mark.asyncio
async def test_both_providers_fail_without_a_retry_loop(service):
    primary(service).side_effect = status_error(503)
    fallback(service).side_effect = status_error(503)
    with pytest.raises(APIStatusError):
        await service.chat_complete(MESSAGES)
    assert primary(service).await_count == fallback(service).await_count == 1


@pytest.mark.asyncio
async def test_invalid_json_is_validated_before_success_or_fallback(service):
    primary(service).return_value = response("not JSON")
    fallback(service).return_value = response('{"answer":"ok"}')
    assert (
        await service.create_primary_json_completion(messages=MESSAGES)
        == '{"answer":"ok"}'
    )
    assert fallback(service).call_args.kwargs["response_format"] == {
        "type": "json_object"
    }


@pytest.mark.asyncio
async def test_missing_named_tool_uses_the_same_contract_on_fallback(service):
    primary(service).return_value = response("a plain answer instead")
    fallback(service).return_value = response(
        None, tool_calls=[NS(function=NS(name="answer", arguments='{"ok":true}'))]
    )
    result = await service.create_primary_json_completion(
        messages=MESSAGES,
        json_tool={"name": "answer", "parameters": {"type": "object"}},
    )
    assert result == '{"ok":true}'
    assert (
        fallback(service).call_args.kwargs["tool_choice"]["function"]["name"]
        == "answer"
    )


@pytest.mark.asyncio
async def test_timeout_budget_allows_fallback_but_bounds_the_whole_call(service):
    async def stalled(**_kwargs):
        await asyncio.Event().wait()

    service.router.attempt_timeout = 0.01
    service.router.total_timeout = 0.04
    primary(service).side_effect = stalled
    assert await service.chat_complete(MESSAGES) == "alternate"
    fallback(service).side_effect = stalled
    with pytest.raises(TimeoutError):
        await asyncio.wait_for(service.chat_complete(MESSAGES), timeout=1)
    assert fallback(service).await_count == 2


def chunk(*, content=None, reasoning=None, tools=None, finish=None):
    return NS(
        choices=[
            NS(
                delta=NS(
                    content=content,
                    reasoning_content=reasoning,
                    tool_calls=tools,
                    function_call=None,
                    refusal=None,
                ),
                finish_reason=finish,
            )
        ]
    )


class Stream:
    def __init__(self, chunks=(), error=None):
        self.chunks, self.error = chunks, error
        self.closed = False

    async def __aiter__(self):
        for value in self.chunks:
            yield value
        if self.error:
            raise self.error

    async def close(self):
        self.closed = True


@pytest.mark.asyncio
async def test_stream_failure_before_output_switches_and_closes_old_stream(service):
    old = Stream([chunk()], TimeoutError())
    new = Stream([chunk(content="alternate"), chunk(finish="stop")])
    primary(service).return_value = old
    fallback(service).return_value = new
    stream = await service.create_primary_chat_completion(
        messages=MESSAGES, stream=True
    )
    received = [value async for value in stream]
    assert [
        value.choices[0].delta.content
        for value in received
        if value.choices[0].delta.content
    ] == ["alternate"]
    assert old.closed and new.closed
    assert fallback(service).await_count == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "first",
    [
        chunk(content="partial"),
        chunk(reasoning="thinking"),
        chunk(tools=[{"id": "call-1"}]),
    ],
)
async def test_stream_never_switches_after_any_semantic_output(service, first):
    old = Stream([first], TimeoutError())
    primary(service).return_value = old
    stream = await service.create_primary_chat_completion(
        messages=MESSAGES, stream=True
    )
    with pytest.raises(TimeoutError):
        _ = [value async for value in stream]
    assert old.closed
    fallback(service).assert_not_awaited()


@pytest.mark.asyncio
async def test_truncated_stream_is_not_a_successful_http_200(service):
    primary(service).return_value = Stream([chunk(content="partial")])
    stream = await service.create_primary_chat_completion(
        messages=MESSAGES, stream=True
    )
    with pytest.raises(UnusableLLMResponse, match="incomplete_stream"):
        _ = [value async for value in stream]
    fallback(service).assert_not_awaited()


@pytest.mark.asyncio
async def test_abandoned_stream_closes_even_if_iteration_was_never_started(service):
    old = Stream()
    primary(service).return_value = old
    stream = await service.create_primary_chat_completion(
        messages=MESSAGES, stream=True
    )
    stream.__aiter__()
    await stream.close()
    assert old.closed and stream.closed
    fallback(service).assert_not_awaited()


@pytest.mark.asyncio
async def test_circuit_skips_failed_primary_then_allows_only_one_recovery_trial(
    service,
):
    now = [100.0]
    service.router.clock = lambda: now[0]
    primary(service).side_effect = status_error(503)
    for _ in range(4):
        assert await service.chat_complete(MESSAGES) == "alternate"
    assert primary(service).await_count == 3
    now[0] += 31
    entered, release = asyncio.Event(), asyncio.Event()

    async def recovered(**_kwargs):
        entered.set()
        await release.wait()
        return response("recovered")

    primary(service).side_effect = recovered
    trial = asyncio.create_task(service.chat_complete(MESSAGES))
    await entered.wait()
    assert await service.chat_complete(MESSAGES) == "alternate"
    assert primary(service).await_count == 4
    release.set()
    assert await trial == "recovered"
    assert await service.chat_complete(MESSAGES) == "recovered"
