import pytest
from unittest.mock import MagicMock, AsyncMock, patch
from app.services.core.llm import LLMService

# Since LLMService is a singleton instantiated at import time,
# we can test the class directly or patch the instance.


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
            api_key="mm-test", base_url="https://api.minimax.chat/v1", timeout=60.0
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
