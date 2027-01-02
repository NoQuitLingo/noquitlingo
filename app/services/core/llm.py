from __future__ import annotations

import json
import logging
import re
from typing import (
    TYPE_CHECKING,
    Optional,
    Dict,
    Any,
    List,
    AsyncGenerator,
    Literal,
    cast,
)
from urllib.parse import urlsplit

from openai import AsyncOpenAI, DefaultAsyncHttpxClient
from google import genai
from app.config import settings
from app.services.core.ai_consent import has_bound_consent
from app.services.core.llm_routing import ChatEndpoint, LLMRouter, UnusableLLMResponse

if TYPE_CHECKING:
    from app.services.assistant.configured import AssistantModels

logger = logging.getLogger(__name__)

_SENSITIVE_KEY_NAMES = {
    "apikey",
    "api_key",
    "authorization",
    "bearer",
    "cookie",
    "password",
    "secret",
    "token",
}


def _normalize_key(key: object) -> str:
    return re.sub(r"[^a-z0-9]+", "_", str(key).lower()).strip("_")


def _is_sensitive_key(key: object) -> bool:
    """Return whether a request-body key can carry a credential."""
    normalized = _normalize_key(key)
    if normalized in _SENSITIVE_KEY_NAMES:
        return True
    if normalized.endswith(("_api_key", "_apikey", "_password", "_secret")):
        return True
    if normalized.endswith("_token") or normalized.startswith("token_"):
        return True
    if normalized.endswith(("_authorization", "_cookie")):
        return True
    return False


def _redact_sensitive_data(data: Any) -> Any:
    """Return a recursively redacted copy without mutating the request."""
    if isinstance(data, dict):
        return {
            key: "[REDACTED]"
            if _is_sensitive_key(key)
            else _redact_sensitive_data(value)
            for key, value in data.items()
        }
    if isinstance(data, list):
        return [_redact_sensitive_data(item) for item in data]
    if isinstance(data, tuple):
        return tuple(_redact_sensitive_data(item) for item in data)
    return data


def _redact_message_contents(
    messages: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    redacted_messages: List[Dict[str, Any]] = []
    for message in messages:
        safe_message = _redact_sensitive_data(message)
        if isinstance(safe_message, dict) and "content" in safe_message:
            content = safe_message["content"]
            safe_message["content"] = f"[REDACTED:{len(str(content))} chars]"
        redacted_messages.append(safe_message)
    return redacted_messages


def _request_body_to_json_safe(request_body: Dict[str, Any]) -> str:
    return json.dumps(request_body, ensure_ascii=False, default=str)


class LLMService:
    def __init__(self):
        self.provider = settings.LLM_PRIMARY_PROVIDER
        self.api_key = settings.LLM_PRIMARY_API_KEY.get_secret_value()
        self.base_url = settings.LLM_PRIMARY_BASE_URL
        self.model_name = settings.LLM_PRIMARY_MODEL
        self.log_request_bodies = settings.LLM_REQUEST_BODY_LOGGING_ENABLED
        self.primary_extra_body = dict(settings.LLM_PRIMARY_EXTRA_BODY)
        self.fallback_provider = settings.LLM_FALLBACK_PROVIDER
        self.fallback_base_url = settings.LLM_FALLBACK_BASE_URL
        self.fallback_model_name = settings.LLM_FALLBACK_MODEL
        self.fallback_extra_body = dict(settings.LLM_FALLBACK_EXTRA_BODY)
        self.router = LLMRouter(
            attempt_timeout=settings.LLM_ATTEMPT_TIMEOUT_SECONDS,
            total_timeout=settings.LLM_TOTAL_TIMEOUT_SECONDS,
        )

        # Sync Client (Removed)
        self.sync_client = None

        # Async Client
        if self.api_key:
            self.async_client = AsyncOpenAI(
                api_key=self.api_key,
                base_url=self.base_url,
                timeout=settings.LLM_ATTEMPT_TIMEOUT_SECONDS,
                max_retries=0,
                # Do not redirect to a recipient the learner did not review.
                http_client=DefaultAsyncHttpxClient(follow_redirects=False),
            )
        else:
            self.async_client = None

        fallback_key = settings.LLM_FALLBACK_API_KEY.get_secret_value()
        self.fallback_client = (
            AsyncOpenAI(
                api_key=fallback_key,
                base_url=self.fallback_base_url,
                timeout=settings.LLM_ATTEMPT_TIMEOUT_SECONDS,
                max_retries=0,
                http_client=DefaultAsyncHttpxClient(follow_redirects=False),
            )
            if fallback_key
            else None
        )

        # Gemini Live is available on v1beta, not the SDK's default v1 endpoint.
        self.gemini_key = settings.GEMINI_API_KEY
        if self.gemini_key:
            self.voice_client = genai.Client(
                api_key=self.gemini_key, http_options={"api_version": "v1beta"}
            )
        else:
            self.voice_client = None

        # 3. Initialize Dashscope Client (Deep Thinking)
        self.dashscope_key = settings.DASHSCOPE_API_KEY
        self.dashscope_base = settings.DASHSCOPE_COMPATIBLE_BASE_URL
        self.dashscope_model = settings.DASHSCOPE_MODEL_NAME

        if self.dashscope_key:
            self.dashscope_client = AsyncOpenAI(
                api_key=self.dashscope_key,
                base_url=self.dashscope_base,
                timeout=60.0,  # Thinking models might take longer
                max_retries=0,
                http_client=DefaultAsyncHttpxClient(follow_redirects=False),
            )
        else:
            self.dashscope_client = None

        from app.services.usage.chat import GuardedChatClient

        if self.async_client is not None:
            self.async_client = GuardedChatClient(
                self.async_client,
                self.provider,
                self.base_url,
                route=("primary", self.model_name),
            )
        if self.fallback_client is not None:
            self.fallback_client = GuardedChatClient(
                self.fallback_client,
                self.fallback_provider,
                self.fallback_base_url,
                route=("fallback", self.fallback_model_name),
            )
        if self.dashscope_client is not None:
            self.dashscope_client = GuardedChatClient(
                self.dashscope_client, "dashscope", self.dashscope_base
            )

    def _log_request_body(
        self,
        method_name: str,
        messages: List[Dict[str, Any]],
        *,
        log_message_content: bool = True,
        **kwargs: Any,
    ) -> None:
        """Log a credential-safe copy of an outbound provider request."""
        if not self.log_request_bodies or has_bound_consent():
            return

        try:
            logged_messages = (
                messages if log_message_content else _redact_message_contents(messages)
            )
            request_body: Dict[str, Any] = {
                "messages": logged_messages,
                **kwargs,
            }
            if not log_message_content:
                request_body["message_content_redacted"] = True
            body_json = _request_body_to_json_safe(_redact_sensitive_data(request_body))
            logger.info(
                "llm_request_body method=%s body=%s",
                method_name,
                body_json,
            )
        except Exception as exc:
            # Diagnostics must never change provider behavior.
            logger.debug("Failed to log LLM request body: %s", exc)

    # --- Accessors ---

    def get_async_client(self) -> Optional[AsyncOpenAI]:
        return self.async_client

    def get_voice_client(self) -> Optional[genai.Client]:
        return self.voice_client

    async def open_assistant_socket(
        self,
        provider: Literal["gemini", "openai", "openai_live"],
        models: AssistantModels,
    ):
        """Use the selected voice protocol only, never the chat fallback chain."""
        from app.services.assistant.configured import configured_models
        from app.services.voice.realtime_caption.providers._connection import (
            FixedEndpointConnect,
        )

        if (
            configured_models().get(models.voice) != models
            or models.provider != provider
        ):
            raise ValueError("provider_unavailable")
        if provider == "gemini":
            if models.voice != "gemini-live-duplex-1":
                raise ValueError("provider_unavailable")
            endpoint = (
                "wss://generativelanguage.googleapis.com/v1beta/interactions/live"
            )
            headers = {"x-goog-api-key": settings.GEMINI_API_KEY.strip()}
        else:
            endpoint = {
                "openai": f"wss://api.openai.com/v1/realtime?model={models.voice}",
                "openai_live": "wss://api.openai.com/v1/live/sessions",
            }[provider]
            key = settings.OPENAI_API_KEY.get_secret_value().strip()
            headers = {"Authorization": f"Bearer {key}"}
        # websockets debug logs include handshake headers and complete media frames.
        return await FixedEndpointConnect(
            endpoint,
            additional_headers=headers,
            open_timeout=10,
            close_timeout=2,
            max_size=4 * 1024 * 1024,
            logger=logging.Logger("assistant.voice", level=logging.CRITICAL + 1),
        )

    def get_dashscope_client(self) -> Optional[AsyncOpenAI]:
        return self.dashscope_client

    def build_deepgram_think_config(
        self,
        *,
        llm_provider: str,
        system_prompt: str,
        temperature: float = 0.7,
    ) -> Dict[str, Any]:
        provider_name = (llm_provider or "").strip().lower()

        if provider_name == "default":
            return {
                "provider": {
                    "type": "open_ai",
                    "model": "gpt-4o-mini",
                    "temperature": temperature,
                },
                "prompt": system_prompt,
            }

        if provider_name == "dashscope":
            if not self.dashscope_key:
                raise RuntimeError("Dashscope API Key not configured")
            return {
                "provider": {
                    "type": "open_ai",
                    "model": self.dashscope_model or "qwen3-30b-a3b",
                    "temperature": temperature,
                },
                "endpoint": {
                    "url": f"{self.dashscope_base}/chat/completions",
                    "headers": {"authorization": f"Bearer {self.dashscope_key}"},
                },
                "prompt": system_prompt,
            }

        if not self.api_key:
            raise RuntimeError("Primary LLM API Key not configured")
        return {
            "provider": {
                "type": "open_ai",
                "model": self.model_name,
                "temperature": temperature,
            },
            "endpoint": {
                "url": f"{self.base_url}/chat/completions",
                "headers": {"authorization": f"Bearer {self.api_key}"},
            },
            "prompt": system_prompt,
        }

    async def create_dashscope_chat_completion(
        self,
        *,
        messages: List[Dict[str, str]],
        model: Optional[str] = None,
        max_tokens: Optional[int] = None,
        temperature: Optional[float] = None,
        stream: bool = False,
        extra_body: Optional[Dict[str, Any]] = None,
    ):
        if not self.dashscope_client:
            raise RuntimeError("Dashscope client is not configured (API key missing).")

        kwargs: Dict[str, Any] = {"model": model or self.dashscope_model}
        if max_tokens is not None:
            kwargs["max_tokens"] = max_tokens
        if temperature is not None:
            kwargs["temperature"] = temperature
        if stream:
            kwargs["stream"] = True

        merged_extra: Dict[str, Any] = {}
        if extra_body:
            merged_extra.update(extra_body)
        if merged_extra:
            kwargs["extra_body"] = merged_extra

        # Log request body before sending
        self._log_request_body("create_dashscope_chat_completion", messages, **kwargs)

        return await self.dashscope_client.chat.completions.create(
            messages=cast(Any, messages),
            **kwargs,
        )

    def routing_endpoints(
        self, *, routes: tuple[Literal["primary", "fallback"], ...] | None = None
    ) -> list[ChatEndpoint]:
        """Keep the configured order stable for consent; only execution and funding opt in."""
        endpoints = [
            ChatEndpoint(
                "primary",
                self.provider,
                self.base_url,
                self.model_name,
                self.async_client,
                self.primary_extra_body,
            )
        ]
        if self.fallback_client is not None:
            endpoints.append(
                ChatEndpoint(
                    "fallback",
                    self.fallback_provider,
                    self.fallback_base_url,
                    self.fallback_model_name,
                    self.fallback_client,
                    self.fallback_extra_body,
                )
            )
        if routes is None:
            return endpoints

        from app.services.usage.service import usage_error

        configured = {item.role: item for item in endpoints if item.client is not None}
        if not routes or any(role not in configured for role in routes):
            raise usage_error("temporarily_unavailable", feature="text_ai")
        selected = [configured[role] for role in routes]
        if len({(item.base_url.rstrip("/"), item.model) for item in selected}) != len(
            selected
        ):
            raise usage_error("temporarily_unavailable", feature="text_ai")
        return selected

    @staticmethod
    def _provider_extra_body(
        endpoint: ChatEndpoint, model: str, *, prefer_non_thinking: bool
    ) -> Dict[str, Any]:
        # Model Studio and native DeepSeek use different switches for the same
        # model family. Resolve this for the actual destination, including failover.
        if prefer_non_thinking and re.match(
            r"deepseek-v4(?:\.1)?-(?:flash|pro)(?:-|$)", model
        ):
            url = urlsplit(endpoint.base_url)
            host = url.hostname or ""
            if url.path.rstrip("/") == "/compatible-mode/v1" and (
                host.endswith(".maas.aliyuncs.com")
                or host
                in {
                    "dashscope.aliyuncs.com",
                    "dashscope-intl.aliyuncs.com",
                    "dashscope-us.aliyuncs.com",
                }
            ):
                return {"enable_thinking": False}
        if endpoint.provider == "minimax":
            return {"reasoning_split": True}
        if endpoint.provider == "deepseek" and model.startswith("deepseek-v4-"):
            return {"thinking": {"type": "disabled"}}
        return {}

    def _build_primary_completion_kwargs(
        self,
        *,
        model: Optional[str] = None,
        max_tokens: Optional[int] = None,
        temperature: Optional[float] = None,
        stream: bool = False,
        response_format: Optional[Dict[str, str]] = None,
        tools: Optional[List[Dict[str, Any]]] = None,
        tool_choice: Optional[Any] = None,
        extra_body: Optional[Dict[str, Any]] = None,
        prefer_non_thinking: bool = False,
        _endpoint: ChatEndpoint | None = None,
    ) -> Dict[str, Any]:
        endpoint = _endpoint or self.routing_endpoints()[0]
        resolved_model = model or endpoint.model
        kwargs: Dict[str, Any] = {"model": resolved_model}
        if max_tokens is not None:
            kwargs["max_tokens"] = max_tokens
        if temperature is not None:
            if endpoint.provider == "minimax" and temperature <= 0:
                temperature = 0.1
            kwargs["temperature"] = temperature
        if stream:
            kwargs["stream"] = True
        if response_format is not None:
            kwargs["response_format"] = response_format
        if tools is not None:
            kwargs["tools"] = tools
        if tool_choice is not None:
            kwargs["tool_choice"] = tool_choice

        merged_extra = self._provider_extra_body(
            endpoint, resolved_model.strip(), prefer_non_thinking=prefer_non_thinking
        )
        merged_extra.update(endpoint.extra_body)
        if extra_body:
            merged_extra.update(extra_body)
        if merged_extra:
            kwargs["extra_body"] = merged_extra

        return kwargs

    async def create_primary_chat_completion(
        self,
        *,
        messages: List[Dict[str, str]],
        model: Optional[str] = None,
        max_tokens: Optional[int] = None,
        temperature: Optional[float] = None,
        stream: bool = False,
        response_format: Optional[Dict[str, str]] = None,
        tools: Optional[List[Dict[str, Any]]] = None,
        tool_choice: Optional[Any] = None,
        extra_body: Optional[Dict[str, Any]] = None,
        prefer_non_thinking: bool = False,
        empty_content_retries: int = 0,
        log_message_content: bool = True,
        _response_validator=None,
    ):
        from app.services.usage.runtime import get_usage_runtime

        runtime = get_usage_runtime()
        routes = (
            runtime.service.configuration.policy.text_routes if runtime.hosted else None
        )
        endpoints = self.routing_endpoints(routes=routes)
        if not self.async_client:
            raise RuntimeError(
                "Primary LLM client is not configured (API key missing)."
            )

        async def submit(endpoint: ChatEndpoint):
            primary = endpoint.role == "primary"
            kwargs = self._build_primary_completion_kwargs(
                # A provider's model names/options are not portable to another URL.
                model=model if primary else endpoint.model,
                max_tokens=max_tokens,
                temperature=temperature,
                stream=stream,
                response_format=response_format,
                tools=tools,
                tool_choice=tool_choice,
                extra_body=extra_body if primary else None,
                prefer_non_thinking=prefer_non_thinking,
                _endpoint=endpoint,
            )
            if routes is not None:
                # No body diagnostics or compatibility re-submission on a policy lane.
                return await endpoint.client.chat.completions.create(
                    messages=cast(Any, messages), **kwargs
                )
            method = (
                "create_primary_chat_completion"
                if primary
                else "create_fallback_chat_completion"
            )
            self._log_request_body(
                method, messages, log_message_content=log_message_content, **kwargs
            )
            try:
                return await endpoint.client.chat.completions.create(
                    messages=cast(Any, messages), **kwargs
                )
            except TypeError as exc:
                # Retry only a Python argument-binding rejection, never an
                # arbitrary TypeError after submission/receipt accounting.
                unsupported_format = (
                    "unexpected keyword argument 'response_format'" in str(exc)
                    or 'unexpected keyword argument "response_format"' in str(exc)
                )
                if (
                    response_format is None
                    or not unsupported_format
                    or getattr(exc, "llm_provider_submitted", False)
                ):
                    raise
                kwargs.pop("response_format", None)
                self._log_request_body(
                    f"{method}_fallback",
                    messages,
                    log_message_content=log_message_content,
                    **kwargs,
                )
                return await endpoint.client.chat.completions.create(
                    messages=cast(Any, messages), **kwargs
                )

        return await self.router.complete(
            endpoints,
            submit,
            stream=stream,
            policy_routed=routes is not None,
            validate=_response_validator,
            empty_content_retries=empty_content_retries,
        )

    async def create_primary_json_completion(
        self,
        *,
        messages: List[Dict[str, str]],
        model: Optional[str] = None,
        max_tokens: Optional[int] = None,
        temperature: Optional[float] = None,
        extra_body: Optional[Dict[str, Any]] = None,
        json_tool: Optional[Dict[str, Any]] = None,
        empty_content_retries: int = 0,
        log_message_content: bool = True,
    ) -> str:
        if json_tool is not None:
            tool_name = str(json_tool.get("name") or "").strip()
            parameters = json_tool.get("parameters")
            if not tool_name or not isinstance(parameters, dict):
                raise ValueError("json_tool must include name and parameters")

            def validate_tool(response):
                calls = getattr(response.choices[0].message, "tool_calls", None) or []
                if not calls:
                    raise UnusableLLMResponse("missing_tool_call")
                returned_name = getattr(calls[0].function, "name", None)
                if isinstance(returned_name, str) and returned_name != tool_name:
                    raise UnusableLLMResponse("missing_tool_call")
                arguments = getattr(calls[0].function, "arguments", None)
                try:
                    json.loads(arguments)
                except (ValueError, TypeError):
                    raise UnusableLLMResponse("invalid_json") from None

            response = await self.create_primary_chat_completion(
                messages=messages,
                model=model,
                max_tokens=max_tokens,
                temperature=temperature,
                tools=[
                    {
                        "type": "function",
                        "function": {
                            "name": tool_name,
                            "description": json_tool.get("description") or tool_name,
                            "parameters": parameters,
                        },
                    }
                ],
                tool_choice={"type": "function", "function": {"name": tool_name}},
                extra_body=extra_body,
                empty_content_retries=empty_content_retries,
                log_message_content=log_message_content,
                _response_validator=validate_tool,
            )

            message = response.choices[0].message
            tool_calls = getattr(message, "tool_calls", None) or []
            if not tool_calls:
                raise RuntimeError("Primary LLM returned no tool call")

            arguments = getattr(tool_calls[0].function, "arguments", None)
            if not arguments:
                raise RuntimeError("Primary LLM returned empty tool arguments")
            return str(arguments).strip()

        def validate_json(response):
            try:
                json.loads(response.choices[0].message.content)
            except (ValueError, TypeError):
                raise UnusableLLMResponse("invalid_json") from None

        response = await self.create_primary_chat_completion(
            messages=messages,
            model=model,
            max_tokens=max_tokens,
            temperature=temperature,
            response_format={"type": "json_object"},
            extra_body=extra_body,
            empty_content_retries=empty_content_retries,
            log_message_content=log_message_content,
            _response_validator=validate_json,
        )
        return (response.choices[0].message.content or "").strip()

    # --- Methods ---

    async def chat_complete(
        self,
        messages: List[Dict[str, str]],
        temperature: float = 0.7,
        model: Optional[str] = None,
    ) -> str:
        """
        Wrapper for asynchronous chat completion.
        """
        response = await self.create_primary_chat_completion(
            messages=messages,
            model=model,
            temperature=temperature,
        )
        return (response.choices[0].message.content or "").strip()

    async def stream_chat_with_reasoning(
        self, messages: List[Dict[str, str]], model: Optional[str] = None
    ) -> AsyncGenerator[Dict[str, Any], None]:
        """
        Stream chat completion with Reasoning (Thinking) content.
        Yields: {"type": "reasoning" | "content", "content": "..."}
        """
        if not self.dashscope_client:
            raise RuntimeError("Dashscope client is not configured (API Key missing).")

        model = model or self.dashscope_model

        # Qwen-DeepThinking requires extra_body={"enable_thinking": True}
        request_kwargs = {
            "model": model,
            "extra_body": {"enable_thinking": False},
            "stream": True,
        }

        self._log_request_body("stream_chat_with_reasoning", messages, **request_kwargs)

        stream = await self.dashscope_client.chat.completions.create(
            messages=cast(Any, messages),
            **request_kwargs,
        )

        is_answering = False

        async for chunk in stream:
            if not chunk.choices:
                continue
            delta = chunk.choices[0].delta

            # Check for Reasoning Content
            if hasattr(delta, "reasoning_content") and delta.reasoning_content:
                yield {"type": "reasoning", "content": delta.reasoning_content}

            # Check for Regular Content
            if hasattr(delta, "content") and delta.content:
                if not is_answering:
                    # Optional: Explicitly signal transition if needed,
                    # but consumer usually infers by type change.
                    # We might yield a null reasoning chunk to close it?
                    # For now just yield content.
                    is_answering = True
                yield {"type": "content", "content": delta.content}

    async def polish_text(
        self, text: str, context: Optional[List[Dict[str, str]]] = None
    ) -> str:
        """
        Specific helper for polishing text (Grammar Coach).
        """
        system_prompt = "You are an expert English editor. Improve the following text for naturalness and clarity. Return ONLY the improved text."
        msgs = [{"role": "system", "content": system_prompt}]
        if context:
            msgs.extend(context)  # context is list of previous messages

        msgs.append({"role": "user", "content": text})

        return await self.chat_complete(msgs, temperature=0.3)


# Singleton Instance
llm_service = LLMService()
