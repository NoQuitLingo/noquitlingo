"""Endpoint-local options for OpenAI-compatible Chat Completions."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any
from urllib.parse import SplitResult, urlsplit

if TYPE_CHECKING:
    from app.services.core.llm_routing import ChatEndpoint


_DASHSCOPE_HOSTS = {
    "dashscope.aliyuncs.com",
    "dashscope-intl.aliyuncs.com",
    "dashscope-us.aliyuncs.com",
}
_COMPATIBLE_PATH = "/compatible-mode/v1"

# Match documented hybrid models, not a Qwen prefix: even snapshots of the
# same model can be thinking-only. https://help.aliyun.com/zh/model-studio/deep-thinking
_MODEL_STUDIO_HYBRIDS = {
    "deepseek-v4-flash",
    "deepseek-v4-flash-0731",
    "deepseek-v4-pro",
    "deepseek-v4-pro-0813",
    "deepseek-v4.1-flash",
    "deepseek-v4.1-flash-1017",
    "deepseek-v4.1-flash-1214",
    "qwen-plus",
    "qwen-plus-latest",
    "qwen-flash",
    "qwen3.5-plus",
    "qwen3.5-plus-2026-02-15",
    "qwen3.5-flash",
    "qwen3.5-flash-2026-02-23",
    "qwen3.5-397b-a17b",
    "qwen3.5-122b-a10b",
    "qwen3.5-35b-a3b",
    "qwen3.5-27b",
    "qwen3.6-plus",
    "qwen3.6-plus-2026-04-02",
    "qwen3.6-flash",
    "qwen3.6-flash-2026-04-16",
    "qwen3.6-35b-a3b",
    "qwen3.6-27b",
    "qwen3.7-max",
    "qwen3.7-max-2026-05-20",
    "qwen3.7-max-2026-06-08",
    "qwen3.7-plus",
    "qwen3.7-plus-2026-05-26",
    "qwen3.7-flash",
    "qwen3.7-flash-2026-07-15",
    "qwen3.8-max",
    "qwen3.8-max-0902",
    "qwen3.8-flash",
    "qwen3.8-omni-flash",
    "qwen3.8-27b",
    "qwen4-max",
    "qwen4-35b-a3b",
}


def is_model_studio_destination(url: SplitResult) -> bool:
    """Recognize the provider independently of model and operator-defined IDs."""
    host = url.hostname or ""
    return host in _DASHSCOPE_HOSTS or (
        host.endswith(".maas.aliyuncs.com") and url.path.rstrip("/") == _COMPATIBLE_PATH
    )


def _default_body(endpoint: ChatEndpoint, model: str) -> dict[str, Any]:
    url = urlsplit(endpoint.base_url)
    if is_model_studio_destination(url):
        if url.path.rstrip("/") == _COMPATIBLE_PATH and model in _MODEL_STUDIO_HYBRIDS:
            return {"enable_thinking": False}
        return {}
    if endpoint.provider == "minimax":
        return {"reasoning_split": True}
    if (endpoint.provider == "deepseek" or url.hostname == "api.deepseek.com") and (
        model.startswith("deepseek-v4-") or model == "deepseek-flash"
    ):
        return {"thinking": {"type": "disabled"}}
    return {}


def chat_provider_options(
    endpoint: ChatEndpoint,
    *,
    model: str | None,
    temperature: float | None,
    extra_body: dict[str, Any] | None,
) -> dict[str, Any]:
    """Resolve after routing. A caller's model and extensions belong to primary only."""
    primary = endpoint.role == "primary"
    selected_model = model if primary and model else endpoint.model
    options: dict[str, Any] = {"model": selected_model}
    if temperature is not None:
        if endpoint.provider == "minimax" and temperature <= 0:
            temperature = 0.1
        options["temperature"] = temperature

    body = _default_body(endpoint, selected_model.strip())
    body.update(endpoint.extra_body)
    if primary and extra_body:
        body.update(extra_body)
    if body:
        options["extra_body"] = body
    return options
