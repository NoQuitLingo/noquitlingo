import json
import logging
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.config import Settings
from app.services.core.llm import LLMService


@pytest.fixture(autouse=True)
def openai_client(monkeypatch):
    monkeypatch.setattr(
        "app.services.core.llm.settings",
        Settings(
            _env_file=None,
            LLM_PRIMARY_BASE_URL=" https://primary.invalid/v1/ ",
            LLM_PRIMARY_API_KEY=" test-key ",
            LLM_PRIMARY_MODEL=" deepseek-v4-pro ",
            LLM_PRIMARY_PROVIDER="deepseek",
            LLM_ATTEMPT_TIMEOUT_SECONDS=25,
            GEMINI_API_KEY="gemini-test",
            DASHSCOPE_API_KEY="",
        ),
    )
    with (
        patch("app.services.core.llm.AsyncOpenAI") as client,
        patch("app.services.core.llm.DefaultAsyncHttpxClient", SimpleNamespace),
        patch("app.services.core.llm.genai.Client"),
    ):
        yield client


@pytest.mark.asyncio
async def test_empty_configuration_disables_text_generation(monkeypatch, openai_client):
    monkeypatch.setattr("app.services.core.llm.settings", Settings(_env_file=None))
    service = LLMService()
    assert service.base_url == service.model_name == ""
    assert service.async_client is service.fallback_client is None
    assert service.voice_client is None
    openai_client.assert_not_called()
    with pytest.raises(RuntimeError, match="not configured"):
        await service.chat_complete(messages=[])


def test_llm_init_uses_configured_primary(openai_client):
    service = LLMService()
    assert service.async_client is not None
    assert service.fallback_client is None
    assert service.voice_client is not None
    assert service.provider == "deepseek"
    openai_client.assert_called_once()
    options = openai_client.call_args.kwargs
    assert options["api_key"] == "test-key"
    assert options["base_url"] == "https://primary.invalid/v1"
    assert options["timeout"] == 25
    assert options["max_retries"] == 0
    assert options["http_client"].follow_redirects is False
    think = service.build_deepgram_think_config(
        llm_provider="primary", system_prompt=""
    )
    assert think["provider"]["model"] == "deepseek-v4-pro"


@pytest.mark.asyncio
async def test_chat_complete_async_success():
    service = LLMService()
    # Mock async_client
    mock_client = AsyncMock()
    mock_completion = MagicMock()
    mock_completion.choices = [MagicMock(message=MagicMock(content="Async Hello"))]

    # Correctly mock the async call chain
    mock_client.chat.completions.create.return_value = mock_completion
    service.async_client = mock_client

    result = await service.chat_complete(messages=[{"role": "user", "content": "Hi"}])
    assert result == "Async Hello"
    mock_client.chat.completions.create.assert_called_once()


@pytest.mark.asyncio
async def test_polish_text():
    service = LLMService()
    # Mock chat_complete (internal method)
    with patch.object(service, "chat_complete", new_callable=AsyncMock) as mock_chat:
        mock_chat.return_value = "Polished text"

        result = await service.polish_text(
            "Bad grammar", context=[{"role": "user", "content": "ctx"}]
        )

        assert result == "Polished text"
        mock_chat.assert_called_once()
        args, kwargs = mock_chat.call_args
        messages = args[0]
        # Verify system prompt + context + user input
        assert len(messages) == 3
        assert messages[0]["role"] == "system"
        assert messages[1]["content"] == "ctx"
        assert messages[2]["content"] == "Bad grammar"


@pytest.mark.asyncio
async def test_create_primary_json_completion_uses_named_tool_call():
    service = LLMService()
    mock_client = AsyncMock()
    mock_tool_call = MagicMock()
    mock_tool_call.function.arguments = '{"answer":"ok"}'
    mock_completion = MagicMock()
    mock_completion.choices = [
        MagicMock(message=MagicMock(content=None, tool_calls=[mock_tool_call]))
    ]
    mock_client.chat.completions.create.return_value = mock_completion
    service.async_client = mock_client

    result = await service.create_primary_json_completion(
        messages=[{"role": "user", "content": "Return ok"}],
        json_tool={
            "name": "return_test_payload",
            "description": "Return a test payload.",
            "parameters": {
                "type": "object",
                "properties": {"answer": {"type": "string"}},
                "required": ["answer"],
                "additionalProperties": False,
            },
        },
        empty_content_retries=1,
    )

    assert result == '{"answer":"ok"}'
    mock_client.chat.completions.create.assert_called_once()
    _, kwargs = mock_client.chat.completions.create.call_args
    assert kwargs["model"] == "deepseek-v4-pro"
    assert kwargs["tools"][0]["function"]["name"] == "return_test_payload"
    assert kwargs["tool_choice"] == {
        "type": "function",
        "function": {"name": "return_test_payload"},
    }
    assert kwargs["extra_body"]["thinking"] == {"type": "disabled"}


# ===== LLM Request-Body Logging Tests =====


def test_redact_sensitive_keys_recursively():
    """Test recursive redaction of sensitive keys matching known patterns."""
    from app.services.core.llm import _redact_sensitive_data

    sensitive_input = {
        "messages": [{"role": "user", "content": "hello"}],
        "api_key": "sk-12345",
        "Authorization": "Bearer token123",
        "nested": {
            "token": "secret-token",
            "password": "mypass",
            "api-key": "another-key",
            "deeply": {
                "nested": {
                    "secret": "value",
                    "cookie": "session123",
                    "client_secret": "client-value",
                    "x-api-key": "header-key",
                    "auth_token": "auth-value",
                }
            },
        },
    }

    result = _redact_sensitive_data(sensitive_input)

    # Verify structure is preserved
    assert result["messages"] == sensitive_input["messages"]

    # Verify sensitive keys are redacted
    assert result["api_key"] == "[REDACTED]"
    assert result["Authorization"] == "[REDACTED]"
    assert result["nested"]["token"] == "[REDACTED]"
    assert result["nested"]["password"] == "[REDACTED]"
    assert result["nested"]["api-key"] == "[REDACTED]"
    nested = result["nested"]["deeply"]["nested"]
    assert nested["secret"] == "[REDACTED]"
    assert nested["cookie"] == "[REDACTED]"
    assert nested["client_secret"] == "[REDACTED]"
    assert nested["x-api-key"] == "[REDACTED]"
    assert nested["auth_token"] == "[REDACTED]"


def test_redact_sensitive_keys_does_not_mutate_original():
    """Test that redaction creates a deep copy and doesn't mutate original."""
    from app.services.core.llm import _redact_sensitive_data

    original = {
        "messages": [{"role": "user", "content": "hello"}],
        "api_key": "sk-12345",
        "nested": {"token": "secret"},
    }
    original_copy = json.loads(json.dumps(original))

    result = _redact_sensitive_data(original)

    # Original should be unchanged
    assert original == original_copy
    # Result should have redactions
    assert result["api_key"] == "[REDACTED]"
    assert original["api_key"] == "sk-12345"


def test_redact_sensitive_keys_with_none_and_special_types():
    """Test redaction handles None, lists, and non-dict types."""
    from app.services.core.llm import _redact_sensitive_data

    sensitive_input = {
        "messages": [{"role": "user", "content": "hello"}],
        "max_tokens": 1000,
        "temperature": 0.7,
        "none_value": None,
        "api_key": "secret",
        "list_of_dicts": [{"token": "secret1"}, {"token": "secret2"}],
    }

    result = _redact_sensitive_data(sensitive_input)

    assert result["max_tokens"] == 1000
    assert result["temperature"] == 0.7
    assert result["none_value"] is None
    assert result["api_key"] == "[REDACTED]"
    assert result["list_of_dicts"][0]["token"] == "[REDACTED]"
    assert result["list_of_dicts"][1]["token"] == "[REDACTED]"


@pytest.mark.asyncio
async def test_request_body_logging_enabled_by_default():
    """Test that request body logging is enabled by default."""
    with patch("app.services.core.llm.settings.LLM_REQUEST_BODY_LOGGING_ENABLED", True):
        service = LLMService()
        assert service.log_request_bodies is True


@pytest.mark.asyncio
async def test_request_body_logging_disabled_via_env():
    """Test that request body logging can be disabled via env var."""
    with patch(
        "app.services.core.llm.settings.LLM_REQUEST_BODY_LOGGING_ENABLED", False
    ):
        service = LLMService()
        assert service.log_request_bodies is False


@pytest.mark.asyncio
async def test_request_body_logged_on_primary_chat_completion(caplog):
    """Test that request body is logged for primary chat completion."""
    service = LLMService()
    service.log_request_bodies = True
    mock_client = AsyncMock()
    mock_completion = MagicMock()
    mock_completion.choices = [MagicMock(message=MagicMock(content="Response"))]
    mock_client.chat.completions.create.return_value = mock_completion
    service.async_client = mock_client

    messages = [{"role": "user", "content": "Hello"}]

    with caplog.at_level(logging.INFO):
        await service.create_primary_chat_completion(messages=messages)

    request_logs = [
        record.getMessage()
        for record in caplog.records
        if "llm_request_body" in record.getMessage()
    ]
    assert len(request_logs) == 1
    assert "create_primary_chat_completion" in request_logs[0]
    assert '"content": "Hello"' in request_logs[0]
    assert '"model":' in request_logs[0]


@pytest.mark.asyncio
async def test_request_body_logging_disabled_no_logs(caplog):
    """Test that no request body is logged when disabled."""
    service = LLMService()
    service.log_request_bodies = False
    mock_client = AsyncMock()
    mock_completion = MagicMock()
    mock_completion.choices = [MagicMock(message=MagicMock(content="Response"))]
    mock_client.chat.completions.create.return_value = mock_completion
    service.async_client = mock_client

    messages = [{"role": "user", "content": "Hello"}]

    with caplog.at_level(logging.INFO):
        await service.create_primary_chat_completion(messages=messages)

    # Should not log the actual request body
    request_body_logs = [
        record for record in caplog.records if "llm_request_body" in record.getMessage()
    ]
    assert len(request_body_logs) == 0


@pytest.mark.asyncio
async def test_request_body_logging_redacts_sensitive_data(caplog):
    """Test that logged request body has sensitive data redacted."""
    service = LLMService()
    service.log_request_bodies = True
    mock_client = AsyncMock()
    mock_completion = MagicMock()
    mock_completion.choices = [MagicMock(message=MagicMock(content="Response"))]
    mock_client.chat.completions.create.return_value = mock_completion
    service.async_client = mock_client

    messages = [{"role": "user", "content": "Hello"}]
    extra_body = {"api_key": "secret-key-123"}

    with caplog.at_level(logging.INFO):
        await service.create_primary_chat_completion(
            messages=messages, extra_body=extra_body
        )

    request_logs = [
        record.getMessage()
        for record in caplog.records
        if "llm_request_body" in record.getMessage()
    ]
    assert len(request_logs) == 1
    assert "secret-key-123" not in request_logs[0]
    assert '"api_key": "[REDACTED]"' in request_logs[0]


@pytest.mark.asyncio
async def test_request_body_logging_failure_does_not_break_request():
    """Test that logging failure doesn't break the actual request."""
    service = LLMService()
    service.log_request_bodies = True
    mock_client = AsyncMock()
    mock_completion = MagicMock()
    mock_completion.choices = [MagicMock(message=MagicMock(content="Response"))]
    mock_client.chat.completions.create.return_value = mock_completion
    service.async_client = mock_client

    messages = [{"role": "user", "content": "Hello"}]

    # Patch the logger to raise an exception
    with patch(
        "app.services.core.llm.logger.info",
        side_effect=Exception("Logging error"),
    ):
        # Request should still succeed
        result = await service.create_primary_chat_completion(messages=messages)
        assert result == mock_completion


@pytest.mark.asyncio
async def test_request_body_logged_on_dashscope_chat_completion(caplog):
    """Test that request body is logged for Dashscope chat completion."""
    service = LLMService()
    service.log_request_bodies = True
    service.dashscope_model = "qwen3-30b-a3b"
    mock_client = AsyncMock()
    mock_completion = MagicMock()
    mock_completion.choices = [MagicMock(message=MagicMock(content="Response"))]
    mock_client.chat.completions.create.return_value = mock_completion
    service.dashscope_client = mock_client

    messages = [{"role": "user", "content": "Hello"}]

    with caplog.at_level(logging.INFO):
        await service.create_dashscope_chat_completion(messages=messages, stream=False)

    assert any(
        "create_dashscope_chat_completion" in record.getMessage()
        for record in caplog.records
    )


@pytest.mark.asyncio
async def test_no_response_body_logging():
    """Test that response bodies are never logged."""
    service = LLMService()
    service.log_request_bodies = True
    mock_client = AsyncMock()
    mock_completion = MagicMock()
    mock_completion.choices = [
        MagicMock(
            message=MagicMock(content="Sensitive response content"),
            finish_reason="stop",
        )
    ]
    mock_client.chat.completions.create.return_value = mock_completion
    service.async_client = mock_client

    messages = [{"role": "user", "content": "Hello"}]

    with patch("app.services.core.llm.logger") as mock_logger:
        await service.create_primary_chat_completion(messages=messages)
        # Filter to response-related logs
        response_logs = [
            call for call in mock_logger.method_calls if "response" in str(call).lower()
        ]
        # Should not have response body logs
        assert len(response_logs) == 0


@pytest.mark.asyncio
async def test_request_body_json_safe_with_ensure_ascii_false():
    """Test that request body logging handles non-ASCII characters safely."""
    from app.services.core.llm import _request_body_to_json_safe

    request_body = {
        "messages": [{"role": "user", "content": "Hello 你好 مرحبا"}],
        "model": "test-model",
        "temperature": 0.7,
    }

    result = _request_body_to_json_safe(request_body)
    # Should be valid JSON
    parsed = json.loads(result)
    assert parsed["messages"][0]["content"] == "Hello 你好 مرحبا"
    # Should not have escaped unicode (ensure_ascii=False)
    assert "你好" in result or "\\u" not in result


@pytest.mark.asyncio
async def test_request_body_json_safe_handles_non_serializable():
    """Test that request body logging handles non-JSON-serializable objects."""
    from app.services.core.llm import _request_body_to_json_safe

    class CustomObject:
        def __str__(self):
            return "custom_object"

    request_body = {
        "messages": [{"role": "user", "content": "Hello"}],
        "model": "test-model",
        "custom": CustomObject(),
    }

    result = _request_body_to_json_safe(request_body)
    # Should not raise, should use default=str fallback
    parsed = json.loads(result)
    assert "custom_object" in result
    assert "custom" in parsed


def test_request_body_logging_can_redact_sensitive_message_content(caplog):
    service = LLMService()
    service.log_request_bodies = True
    raw_question = "SECRET_CONTEXTUAL_QUESTION"

    with caplog.at_level(logging.INFO):
        service._log_request_body(
            "contextual_lookup",
            [{"role": "user", "content": raw_question}],
            log_message_content=False,
            model="test-model",
        )

    logged = "\n".join(record.getMessage() for record in caplog.records)
    assert raw_question not in logged
    assert '"content": "[REDACTED:26 chars]"' in logged
    assert '"message_content_redacted": true' in logged


@pytest.mark.asyncio
async def test_primary_fallback_logs_each_actual_request(caplog):
    service = LLMService()
    service.log_request_bodies = True
    mock_client = AsyncMock()
    response = MagicMock()
    response.choices = [MagicMock(message=MagicMock(content="ok"))]
    mock_client.chat.completions.create.side_effect = [
        TypeError("got an unexpected keyword argument 'response_format'"),
        response,
    ]
    service.async_client = mock_client

    with caplog.at_level(logging.INFO):
        await service.create_primary_chat_completion(
            messages=[{"role": "user", "content": "Return JSON"}],
            response_format={"type": "json_object"},
        )

    request_logs = [
        record.getMessage()
        for record in caplog.records
        if "llm_request_body" in record.getMessage()
    ]
    assert len(request_logs) == 2
    assert "create_primary_chat_completion_fallback" in request_logs[1]
    assert "response_format" in request_logs[0]
    assert "response_format" not in request_logs[1]
    assert mock_client.chat.completions.create.await_count == 2


@pytest.mark.asyncio
async def test_reasoning_stream_logs_outbound_request(caplog):
    service = LLMService()
    service.log_request_bodies = True

    async def stream_chunks():
        yield MagicMock(
            choices=[MagicMock(delta=MagicMock(content="ok", reasoning_content=None))]
        )

    mock_client = AsyncMock()
    mock_client.chat.completions.create.return_value = stream_chunks()
    service.dashscope_client = mock_client

    with caplog.at_level(logging.INFO):
        chunks = [
            chunk
            async for chunk in service.stream_chat_with_reasoning(
                [{"role": "user", "content": "Hello"}], model="qwen-test"
            )
        ]

    assert chunks == [{"type": "content", "content": "ok"}]
    logged = "\n".join(record.getMessage() for record in caplog.records)
    assert "stream_chat_with_reasoning" in logged
    assert '"stream": true' in logged
