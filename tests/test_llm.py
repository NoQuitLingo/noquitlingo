import json
import logging

import pytest
from pydantic import SecretStr
from unittest.mock import MagicMock, AsyncMock, patch
from app.services.core.llm import LLMService, settings

# Since LLMService is a singleton instantiated at import time,
# we can test the class directly or patch the instance.


@pytest.fixture(autouse=True)
def _stub_provider_client_constructors(monkeypatch):
    """Keep legacy-provider cases independent from explicit local endpoints."""
    for role in ("PRIMARY", "FALLBACK"):
        monkeypatch.setattr(settings, f"LLM_{role}_BASE_URL", "")
        monkeypatch.setattr(settings, f"LLM_{role}_API_KEY", SecretStr(""))
        monkeypatch.setattr(settings, f"LLM_{role}_MODEL", "")
        monkeypatch.setattr(settings, f"LLM_{role}_PROVIDER", "openai")
        monkeypatch.setattr(settings, f"LLM_{role}_EXTRA_BODY", {})
    monkeypatch.setattr(settings, "LLM_ATTEMPT_TIMEOUT_SECONDS", 60.0)
    monkeypatch.setattr(settings, "LLM_TOTAL_TIMEOUT_SECONDS", 120.0)
    with (
        patch("app.services.core.llm.AsyncOpenAI"),
        patch("app.services.core.llm.genai.Client"),
    ):
        yield


def test_llm_init_no_keys():
    # Patch the settings object in app.services.core.llm
    with (
        patch("app.services.core.llm.settings.LLM_PROVIDER", "deepseek"),
        patch("app.services.core.llm.settings.DEEPSEEK_API_KEY", ""),
        patch("app.services.core.llm.settings.GEMINI_API_KEY", ""),
    ):
        service = LLMService()
        assert service.sync_client is None
        assert service.async_client is None
        assert service.voice_client is None


def test_llm_init_with_keys():
    with (
        patch("app.services.core.llm.settings.LLM_PROVIDER", "deepseek"),
        patch("app.services.core.llm.settings.DEEPSEEK_API_KEY", "sk-test"),
        patch("app.services.core.llm.settings.GEMINI_API_KEY", "gemini-test"),
    ):
        service = LLMService()
        assert service.sync_client is None  # Sync client is removed
        assert service.async_client is not None
        assert service.voice_client is not None


def test_llm_init_uses_longer_deepseek_timeout():
    with (
        patch("app.services.core.llm.settings.LLM_PROVIDER", "deepseek"),
        patch("app.services.core.llm.settings.DEEPSEEK_API_KEY", "sk-test"),
        patch("app.services.core.llm.settings.GEMINI_API_KEY", ""),
        patch("app.services.core.llm.settings.DASHSCOPE_API_KEY", ""),
        patch("app.services.core.llm.AsyncOpenAI") as mock_async_openai,
    ):
        LLMService()
        deepseek_calls = [
            kwargs
            for _, kwargs in mock_async_openai.call_args_list
            if kwargs.get("api_key") == "sk-test"
        ]
        assert deepseek_calls
        assert deepseek_calls[0]["timeout"] == 60.0


def test_llm_init_with_minimax_provider():
    with (
        patch("app.services.core.llm.settings.LLM_PROVIDER", "minimax"),
        patch("app.services.core.llm.settings.MINIMAX_API_KEY", "mm-test"),
        patch(
            "app.services.core.llm.settings.MINIMAX_BASE_URL",
            "https://api.minimax.chat/v1",
        ),
        patch("app.services.core.llm.settings.MINIMAX_MODEL_NAME", "MiniMax-M2.7"),
        patch("app.services.core.llm.settings.GEMINI_API_KEY", ""),
        patch("app.services.core.llm.settings.DASHSCOPE_API_KEY", ""),
        patch("app.services.core.llm.AsyncOpenAI") as mock_async_openai,
    ):
        service = LLMService()
        assert service.provider == "minimax"
        assert service.api_key == "mm-test"
        assert service.base_url == "https://api.minimax.chat/v1"
        assert service.model_name == "MiniMax-M2.7"
        mock_async_openai.assert_any_call(
            api_key="mm-test",
            base_url="https://api.minimax.chat/v1",
            timeout=60.0,
            max_retries=0,
        )


def test_primary_kwargs_disable_deepseek_v4_thinking_by_default():
    service = LLMService()
    service.provider = "deepseek"
    service.model_name = "deepseek-v4-flash"

    kwargs = service._build_primary_completion_kwargs()

    assert kwargs["extra_body"]["thinking"] == {"type": "disabled"}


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
async def test_chat_complete_async_no_client():
    service = LLMService()
    service.async_client = None
    with pytest.raises(RuntimeError):
        await service.chat_complete(messages=[])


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
    service.provider = "deepseek"
    service.model_name = "deepseek-v4-flash"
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
    assert kwargs["model"] == "deepseek-v4-flash"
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
