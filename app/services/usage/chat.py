"""Meter chat completions before callers discard usage or usage-only events."""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace
from fractions import Fraction

from app.services.core.ai_consent import has_bound_consent, require_live_consent
from app.services.usage.runtime import durable_cleanup, get_usage_runtime
from app.services.usage.service import usage_error

SUPPORTED_CONTRACTS = {
    "deepseek_chat_v1",
    "openai_chat_v1",
    "dashscope_chat_v1",
    "minimax_chat_v1",
}


def _mark_submitted(exc: BaseException, *, upstream_failure: bool) -> None:
    # Distinguish admission rejection from receipt/accounting failure after a
    # potentially paid submission. This private fact never enters API payloads.
    try:
        exc.llm_provider_submitted = True
        exc.llm_upstream_failure = upstream_failure
    except Exception:
        pass


def _value(obj, name, default=None):
    return (
        obj.get(name, default) if isinstance(obj, dict) else getattr(obj, name, default)
    )


def _integer(value):
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError("invalid provider usage")
    return value


def normalize_chat_usage(usage, profile):
    """Prompt includes cache; completion includes reasoning for these contracts."""
    if profile.usage_contract not in SUPPORTED_CONTRACTS:
        raise ValueError("unsupported usage contract")
    total_input = _integer(_value(usage, "prompt_tokens"))
    output = _integer(_value(usage, "completion_tokens"))
    details = _value(usage, "prompt_tokens_details")
    cached = _value(
        usage, "prompt_cache_hit_tokens", _value(details, "cached_tokens", 0)
    )
    cached = _integer(cached)
    miss = _value(usage, "prompt_cache_miss_tokens", total_input - cached)
    if _integer(miss) + cached != total_input:
        raise ValueError("overlapping provider usage")
    quantities = {
        "uncached_input_tokens": miss,
        "cached_input_tokens": cached,
        "output_tokens": output,
    }
    names = {m.name for m in profile.meters}
    if names != quantities.keys():
        raise ValueError("unsupported chat meters")
    return quantities


def chat_reservation_bound(profile, input_tokens, output_tokens):
    """Cover every cached/uncached split, including separate meter rounding."""
    inputs = ("uncached_input_tokens", "cached_input_tokens")
    meters = {meter.name: meter for meter in profile.meters}
    if profile.usage_contract not in SUPPORTED_CONTRACTS or meters.keys() != {
        *inputs,
        "output_tokens",
    }:
        raise usage_error("temporarily_unavailable", feature="text_ai")
    bound = dict.fromkeys(inputs, 0)
    bound["output_tokens"] = output_tokens
    if any(
        Fraction(meters[name].quantity_increment) > 1
        or Fraction(meters[name].minimum_quantity) > 1
        for name in inputs
    ):
        # A split can trigger two independent minima. Each side is bounded by
        # the full prompt even when neither all-hit nor all-miss is worst case.
        bound.update(dict.fromkeys(inputs, input_tokens))
    else:
        rates = {
            name: Fraction(meters[name].rate) / meters[name].per_units
            for name in inputs
        }
        bound[max(inputs, key=rates.get)] = input_tokens
    return bound


def chat_bound(messages, kwargs, profile, limits, *, workflow=None):
    if profile.usage_contract not in SUPPORTED_CONTRACTS:
        raise usage_error("temporarily_unavailable", feature="text_ai")
    if set(kwargs) - {
        "model",
        "max_tokens",
        "max_completion_tokens",
        "temperature",
        "stream",
        "response_format",
        "tools",
        "tool_choice",
        "extra_body",
        "stream_options",
    }:
        raise usage_error("temporarily_unavailable", feature="text_ai")
    if not isinstance(messages, list) or not messages:
        raise usage_error("temporarily_unavailable", feature="text_ai")
    # Text-only inventory. Multimodal payloads have different token liability.
    for message in messages:
        if not isinstance(message, dict) or not isinstance(
            message.get("content", ""), (str, type(None))
        ):
            raise usage_error("temporarily_unavailable", feature="text_ai")
    work = limits.workflows.get(workflow) if workflow else limits
    if work is None or not work.max_input_units or not work.max_output_units:
        raise usage_error("temporarily_unavailable", feature="text_ai")
    encoded = json.dumps(
        {"messages": messages, "tools": kwargs.get("tools")}, ensure_ascii=False
    ).encode()
    # For supported byte-fallback tokenizers, UTF-8 bytes plus a conservative
    # per-message template allowance bounds text tokenization before submission.
    input_tokens = len(encoded) + 128 * len(messages) + 128
    output_tokens = kwargs.get(
        "max_tokens", kwargs.get("max_completion_tokens", work.max_output_units)
    )
    if (
        isinstance(output_tokens, bool)
        or not isinstance(output_tokens, int)
        or not 0 < output_tokens <= work.max_output_units
        or input_tokens > work.max_input_units
    ):
        raise usage_error("temporarily_unavailable", feature="text_ai")
    kwargs.pop("max_completion_tokens", None)
    kwargs["max_tokens"] = output_tokens
    extra = kwargs.get("extra_body") or {}
    for name, value in extra.items():
        if (
            (name, value) == ("enable_thinking", False)
            or (name == "thinking" and value == {"type": "disabled"})
            or (name == "reasoning_split" and value is True)
        ):
            continue
        if str(value) not in profile.binding.allowed_options.get(name, ()):
            raise usage_error("temporarily_unavailable", feature="text_ai")
    if kwargs.get("stream"):
        kwargs["stream_options"] = {"include_usage": True}
    return chat_reservation_bound(profile, input_tokens, output_tokens)


async def create_metered_chat(
    client,
    *,
    provider,
    endpoint,
    messages,
    workflow=None,
    context=None,
    runtime=None,
    route: tuple[str, str] | None = None,
    **kwargs,
):
    runtime = runtime or get_usage_runtime()
    destination = (endpoint.rstrip("/"), kwargs.get("model"))

    def check_route():
        routes = runtime.service.configuration.policy.text_routes
        if routes is not None and (
            route is None
            or route[0] not in routes
            or destination[1] != route[1]
            or "model" in (kwargs.get("extra_body") or {})
        ):
            raise usage_error("temporarily_unavailable", feature="text_ai")

    async def recheck_consent():
        # This shared transport also serves workflows outside these two scopes.
        # Reviewed routes must bind their grant before calling it.
        if has_bound_consent():
            await require_live_consent(("phrase", "library"), destination=destination)

    if not runtime.hosted:
        await recheck_consent()
        return await client.chat.completions.create(messages=messages, **kwargs)
    from app.services.usage.workflow import current_workflow

    check_route()
    workflow = workflow or current_workflow.get()
    profile, limits = runtime.profile(
        "text_ai",
        provider=provider,
        endpoint=endpoint,
        protocol="chat_completions",
        model=kwargs.get("model"),
    )
    bound = chat_bound(messages, kwargs, profile, limits, workflow=workflow)
    context = context or await runtime.context("text_ai")
    attempt = await runtime.reserve(context, profile, bound)
    try:
        await recheck_consent()
        await runtime.service.start(attempt.id)
    except BaseException:
        await durable_cleanup(runtime.service.cancel_unsubmitted(attempt.id))
        raise
    try:
        await recheck_consent()
        check_route()
    except BaseException:
        # Metering admission can await the ledger after the first check. Nothing
        # was submitted on this path, so do not leave a possible provider charge.
        await durable_cleanup(
            runtime.service.settle(
                attempt.id, quantities=dict.fromkeys(bound, 0), evidence="estimated"
            )
        )
        raise
    response = None
    submitting = False
    try:
        # SDK retries are opaque provider submissions and must never occur here.
        actual_client = client.with_options(max_retries=0)
        submitting = True
        async with asyncio.timeout(65):
            response = await actual_client.chat.completions.create(
                messages=messages, **kwargs
            )
        submitting = False
        if kwargs.get("stream"):
            return MeteredChatStream(response, runtime, attempt, profile)
        model = _value(response, "model")
        usage = _value(response, "usage")
        if model not in profile.binding.returned_models or usage is None:
            raise ValueError("unverifiable provider receipt")
        quantities = normalize_chat_usage(usage, profile)
        await durable_cleanup(
            runtime.service.settle(
                attempt.id,
                quantities=quantities,
                provider_request_id=_value(response, "id"),
            )
        )
        return response
    except BaseException as exc:
        _mark_submitted(exc, upstream_failure=submitting)
        await durable_cleanup(
            runtime.service.uncertain(attempt.id, terminated=response is not None)
        )
        raise


class MeteredChatStream:
    def __init__(self, stream, runtime, attempt, profile):
        self.stream, self.runtime, self.attempt, self.profile = (
            stream,
            runtime,
            attempt,
            profile,
        )
        self.closed = False
        self.usage = None
        self.request_id = None

    async def __aiter__(self):
        complete = False
        receiving = True
        try:
            async with asyncio.timeout(65):
                async for chunk in self.stream:
                    if (
                        _value(chunk, "model")
                        not in self.profile.binding.returned_models
                    ):
                        raise ValueError("unexpected provider model")
                    self.request_id = _value(chunk, "id", self.request_id)
                    usage = _value(chunk, "usage")
                    if usage is not None:
                        observed = normalize_chat_usage(usage, self.profile)
                        if self.usage and any(
                            observed[k] < v for k, v in self.usage.items()
                        ):
                            raise ValueError("non-cumulative provider usage")
                        self.usage = observed
                    yield chunk  # Usage-only events are retained before wrappers skip them.
            receiving = False
            if self.usage is None:
                raise ValueError("provider stream omitted usage")
            await durable_cleanup(
                self.runtime.service.settle(
                    self.attempt.id,
                    quantities=self.usage,
                    provider_request_id=self.request_id,
                )
            )
            complete = True
        except BaseException as exc:
            _mark_submitted(exc, upstream_failure=receiving)
            raise
        finally:
            try:
                await self.stream.close()
            finally:
                if not complete:
                    await durable_cleanup(
                        self.runtime.service.uncertain(
                            self.attempt.id,
                            provider_request_id=self.request_id,
                            terminated=False,
                        )
                    )
                self.closed = True

    async def close(self):
        if not self.closed:
            try:
                await self.stream.close()
            finally:
                await durable_cleanup(
                    self.runtime.service.uncertain(self.attempt.id, terminated=False)
                )
                self.closed = True


class GuardedChatClient:
    """Expose only the metered API to callers of legacy public client accessors."""

    def __init__(
        self, raw, provider, endpoint, *, route: tuple[str, str] | None = None
    ):
        self.raw, self.provider, self.endpoint = raw, provider, endpoint
        self.route = route
        self.chat = SimpleNamespace(completions=self)

    async def create(self, *, messages, **kwargs):
        return await create_metered_chat(
            self.raw,
            provider=self.provider,
            endpoint=self.endpoint,
            route=self.route,
            messages=messages,
            **kwargs,
        )
