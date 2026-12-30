"""Bounded Chat Completions failover, including the lifetime of streamed output.

No user/request state lives on the shared router. Provider circuits are deliberately
process-local; one caller owns a half-open trial. SDK retries remain disabled and
all submissions still pass through each endpoint's hosted usage guard.
"""

from __future__ import annotations

import asyncio
from collections import Counter
from dataclasses import dataclass, field
import inspect
import logging
import time
from typing import Any, Awaitable, Callable

import httpx
from openai import APIConnectionError, APIStatusError, APITimeoutError

from app.services.core.observability import ApplicationError, log_event

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ChatEndpoint:
    role: str
    provider: str
    base_url: str = field(repr=False)
    model: str
    client: Any = field(repr=False)
    extra_body: dict = field(default_factory=dict, repr=False)


class UnusableLLMResponse(RuntimeError):
    def __init__(self, reason: str):
        self.reason = reason
        super().__init__(reason)


class LLMUnavailable(ApplicationError):
    def __init__(self):
        super().__init__(
            code="llm.unavailable",
            status_code=503,
            safe_message="AI generation is temporarily unavailable. Please try again.",
            retryable=True,
            expected=True,
        )


def _temporary_provider_failure(exc: BaseException) -> bool:
    # The outer attempt timeout also covers consent, admission and settlement.
    # Only a timeout interrupting provider I/O can authorize another paid call.
    timed_out = (
        isinstance(exc, TimeoutError)
        and isinstance(exc.__cause__, asyncio.CancelledError)
        and getattr(exc.__cause__, "llm_upstream_failure", False)
    )
    if not timed_out and not getattr(exc, "llm_upstream_failure", False):
        return False
    if isinstance(exc, APIStatusError):
        # A 429 may also signal exhausted billing quota. Require a positive
        # rate-limit signal rather than interpreting private error text.
        body = exc.body if isinstance(exc.body, dict) else {}
        error = body.get("error", body)
        labels = (
            (error.get("code"), error.get("type")) if isinstance(error, dict) else ()
        )
        if any(isinstance(label, str) and "quota" in label.lower() for label in labels):
            return False
        if exc.status_code == 429:
            return any(
                label
                in ("rate_limit_exceeded", "rate_limit_error", "too_many_requests")
                for label in labels
            )
        return exc.status_code in {500, 502, 503, 504}
    if isinstance(exc, APIConnectionError) and exc.__cause__ is not None:
        exc = exc.__cause__
    return isinstance(
        exc,
        (
            TimeoutError,
            APITimeoutError,
            APIConnectionError,
            httpx.TimeoutException,
            httpx.NetworkError,
            httpx.RemoteProtocolError,
        ),
    )


def failure_reason(exc: BaseException) -> str | None:
    """Explicit allowlist: local admission/cancellation must never cause retries."""
    if isinstance(exc, ApplicationError):
        return None
    if isinstance(exc, (TimeoutError, httpx.TimeoutException, APITimeoutError)):
        return "timeout"
    if isinstance(exc, (APIConnectionError, httpx.TransportError)):
        return "network"
    if isinstance(exc, APIStatusError):
        if exc.status_code == 429:
            return "rate_limit"
        if 500 <= exc.status_code <= 599:
            return "upstream_5xx"
    if isinstance(exc, UnusableLLMResponse) and exc.reason in {
        "empty_response",
        "invalid_json",
        "incomplete_stream",
        "missing_tool_call",
    }:
        return exc.reason
    return None


@dataclass
class Circuit:
    failures: int = 0
    open_until: float = 0
    trial: bool = False

    def admit(self, now: float) -> bool:
        if self.open_until:
            if now < self.open_until or self.trial:
                return False
            self.trial = True
        return True

    def success(self) -> bool:
        recovered = bool(self.open_until)
        self.failures = 0
        self.open_until = 0
        self.trial = False
        return recovered

    def failure(self, now: float) -> bool:
        self.failures += 1
        opened = self.trial or self.failures >= 3
        self.trial = False
        if opened:
            self.open_until = now + 30
        return opened

    def release(self) -> None:
        self.trial = False


def _value(value: Any, name: str, default=None):
    return (
        value.get(name, default)
        if isinstance(value, dict)
        else getattr(value, name, default)
    )


def _visible_delta(chunk: Any) -> bool:
    for choice in _value(chunk, "choices", []) or []:
        delta = _value(choice, "delta")
        if delta is None:
            continue
        if any(
            isinstance(_value(delta, name), str) and _value(delta, name)
            for name in ("content", "reasoning_content", "refusal")
        ):
            return True
        if _value(delta, "tool_calls") or _value(delta, "function_call"):
            return True
    return False


def validate_completion(response: Any) -> None:
    choices = _value(response, "choices", []) or []
    if not choices:
        raise UnusableLLMResponse("empty_response")
    choice = choices[0]
    message = _value(choice, "message")
    refusal = _value(message, "refusal")
    finish = _value(choice, "finish_reason")
    if (isinstance(refusal, str) and refusal) or finish == "content_filter":
        # Do not use another vendor to circumvent a safety decision.
        raise UnusableLLMResponse("refused")
    if isinstance(finish, str) and finish not in {
        "stop",
        "tool_calls",
        "function_call",
    }:
        raise UnusableLLMResponse("incomplete_response")
    content = _value(message, "content")
    if isinstance(content, str):
        content = content.strip()
    if not (content or _value(message, "tool_calls")):
        raise UnusableLLMResponse("empty_response")


class LLMRouter:
    def __init__(
        self, *, attempt_timeout: float, total_timeout: float, clock=time.monotonic
    ):
        self.attempt_timeout = attempt_timeout
        self.total_timeout = total_timeout
        self.clock = clock
        self.circuits: dict[str, Circuit] = {}

    async def complete(
        self,
        endpoints: list[ChatEndpoint],
        submit: Callable[[ChatEndpoint], Awaitable[Any]],
        *,
        stream: bool,
        validate: Callable[[Any], None] | None = None,
        empty_content_retries: int = 0,
        policy_routed: bool = False,
    ):
        call = _Call(self, endpoints, submit, empty_content_retries, policy_routed)
        try:
            while True:
                response = await call.open()
                if stream:
                    return RoutedChatStream(call, response)
                try:
                    validate_completion(response)
                    if validate is not None:
                        validate(response)
                except Exception as exc:
                    if await call.retry(exc):
                        continue
                    raise
                call.end_attempt("success")
                await call.finish("success")
                return response
        except BaseException as exc:
            await call.finish(call.error_outcome(exc))
            raise


class _Call:
    def __init__(self, router, endpoints, submit, empty_retries, policy_routed):
        self.router, self.endpoints, self.submit = router, endpoints, submit
        self.policy_routed = policy_routed
        self.index = 0
        self.started = router.clock()
        self.deadline = self.started + router.total_timeout
        self.attempt_deadline = self.deadline
        self.attempt_started = self.started
        self.active = False
        self.finished = False
        self.visible = False
        self.first_token_ms: int | None = None
        self.fallback_used = False
        self.empty_retries = max(0, int(empty_retries))
        self.counts: Counter[tuple[str, str]] = Counter()

    @property
    def endpoint(self):
        return self.endpoints[self.index]

    @property
    def circuit(self):
        return self.router.circuits.setdefault(self.endpoint.role, Circuit())

    def emit(self, event: str, *, warning=False, **fields):
        # A stable, content-free seam for a future event/outbox consumer. Logging
        # and telemetry failures must not alter generation or expose SDK bodies.
        try:
            log_event(
                logger,
                event,
                level=logging.WARNING if warning else logging.INFO,
                fields={
                    "endpoint": self.endpoint.role,
                    "provider": self.endpoint.provider,
                    **fields,
                },
            )
        except Exception:
            pass

    def activate_fallback(self, reason: str):
        self.index = 1
        self.fallback_used = True
        self.emit("llm.fallback.activated", warning=True, reason=reason)

    async def limited(self, work):
        remaining = min(self.deadline, self.attempt_deadline) - self.router.clock()
        if remaining <= 0:
            if inspect.iscoroutine(work):
                work.close()
            raise TimeoutError("LLM deadline exceeded")
        # Never keep a timeout context alive across an async-generator yield:
        # it could otherwise cancel unrelated consumer work between chunks.
        async with asyncio.timeout(remaining):
            return await work

    async def open(self):
        while True:
            if self.router.clock() >= self.deadline:
                raise TimeoutError("LLM deadline exceeded")
            if not self.circuit.admit(self.router.clock()):
                if self.index == 0 and len(self.endpoints) > 1:
                    self.activate_fallback("circuit_open")
                    continue
                raise LLMUnavailable()
            self.attempt_started = self.router.clock()
            self.attempt_deadline = self.attempt_started + self.router.attempt_timeout
            self.active = True
            try:
                return await self.limited(self.submit(self.endpoint))
            except BaseException as exc:
                if await self.retry(exc):
                    continue
                raise

    def end_attempt(self, outcome: str, reason: str | None = None):
        if not self.active:
            return
        self.active = False
        if outcome in {"success", "failure"}:
            self.counts[(f"llm_{self.endpoint.role}", outcome)] += 1
        if outcome == "success":
            if self.circuit.success():
                self.emit("llm.circuit.recovered")
        elif outcome == "failure" and reason is not None:
            if self.circuit.failure(self.router.clock()):
                self.emit("llm.circuit.opened", warning=True, cooldown_seconds=30)
        else:
            self.circuit.release()
        self.emit(
            "llm.attempt.finished",
            warning=outcome == "failure",
            outcome=outcome,
            reason=reason or outcome,
            duration_ms=max(
                0, round((self.router.clock() - self.attempt_started) * 1000)
            ),
        )

    async def retry(self, exc: BaseException) -> bool:
        reason = failure_reason(exc)
        if self.policy_routed and reason and not _temporary_provider_failure(exc):
            reason = None
        cancelled = isinstance(exc, (asyncio.CancelledError, GeneratorExit))
        outcome = (
            "cancelled"
            if cancelled
            else "blocked"
            if isinstance(exc, ApplicationError)
            and not getattr(exc, "llm_provider_submitted", False)
            else "failure"
        )
        self.end_attempt(outcome, reason)
        if (
            reason is None
            or self.visible
            or self.router.clock() >= self.deadline
            or self.index != 0
            or (self.policy_routed and len(self.endpoints) == 1)
        ):
            if (
                self.policy_routed
                and isinstance(exc, Exception)
                and not isinstance(exc, (ApplicationError, UnusableLLMResponse))
            ):
                # Provider errors can contain credentials, URLs and request bodies.
                raise LLMUnavailable() from None
            return False
        if len(self.endpoints) > 1:
            self.activate_fallback(reason)
            return True
        if reason == "empty_response" and self.empty_retries:
            self.empty_retries -= 1
            return True
        return False

    def error_outcome(self, exc: BaseException) -> str:
        if isinstance(exc, (asyncio.CancelledError, GeneratorExit)):
            return "cancelled"
        if (
            isinstance(exc, ApplicationError)
            and not isinstance(exc, LLMUnavailable)
            and not getattr(exc, "llm_provider_submitted", False)
            and not self.counts
        ):
            return "blocked"
        return "failure"

    async def finish(self, outcome: str):
        if self.finished:
            return
        self.finished = True
        if self.active:
            self.end_attempt("cancelled" if outcome == "cancelled" else "failure")
        duration_ms = max(0, round((self.router.clock() - self.started) * 1000))
        self.emit(
            "llm.request.finished",
            warning=outcome == "failure",
            outcome=outcome,
            fallback_used=self.fallback_used,
            duration_ms=duration_ms,
            first_token_ms=self.first_token_ms,
        )
        try:
            from app.services.core.operations_health import record_llm

            await record_llm(
                self.counts,
                outcome=outcome,
                fallback_used=self.fallback_used,
                duration_ms=duration_ms,
                first_token_ms=self.first_token_ms,
            )
        except Exception:
            # The collector owns bounded cleanup and explicit coverage gaps.
            # Optional instrumentation never turns success into failure.
            pass


class RoutedChatStream:
    def __init__(self, call: _Call, upstream):
        self.call = call
        self.upstream = upstream
        self.iterator = None
        self.upstream_iterator = None
        self.closed = False

    def __aiter__(self):
        if self.iterator is None:
            self.iterator = self._iterate()
        return self.iterator

    async def _close_upstream(self):
        stream, self.upstream = self.upstream, None
        iterator, self.upstream_iterator = self.upstream_iterator, None
        try:
            close_iterator = getattr(iterator, "aclose", None)
            if callable(close_iterator):
                await close_iterator()
        finally:
            close = getattr(stream, "close", None) or getattr(stream, "aclose", None)
            if callable(close):
                result = close()
                if inspect.isawaitable(result):
                    await result

    async def _iterate(self):
        outcome = "cancelled"
        try:
            while True:
                try:
                    iterator = self.upstream.__aiter__()
                    self.upstream_iterator = iterator
                    finish = None
                    refused = False
                    while True:
                        try:
                            chunk = await self.call.limited(anext(iterator))
                        except StopAsyncIteration:
                            break
                        if _visible_delta(chunk):
                            if not self.call.visible:
                                self.call.first_token_ms = max(
                                    0,
                                    round(
                                        (self.call.router.clock() - self.call.started)
                                        * 1000
                                    ),
                                )
                            self.call.visible = True
                        for choice in _value(chunk, "choices", []) or []:
                            refusal = _value(_value(choice, "delta"), "refusal")
                            refused = refused or (
                                isinstance(refusal, str) and bool(refusal)
                            )
                            value = _value(choice, "finish_reason")
                            if isinstance(value, str):
                                finish = value
                                if (
                                    value == "content_filter"
                                    and self.call.policy_routed
                                ):
                                    # A later disconnect must not bypass a safety decision.
                                    self.call.visible = refused = True
                        yield chunk
                    if refused or finish == "content_filter":
                        raise UnusableLLMResponse("refused")
                    if not self.call.visible:
                        raise UnusableLLMResponse("empty_response")
                    if finish not in {"stop", "tool_calls", "function_call"}:
                        raise UnusableLLMResponse("incomplete_stream")
                    await self._close_upstream()
                    self.call.end_attempt("success")
                    outcome = "success"
                    return
                except BaseException as exc:
                    # Close and settle the old stream before a second submission;
                    # unknown remote liability remains owned by its usage attempt.
                    await self._close_upstream()
                    if await self.call.retry(exc):
                        self.upstream = await self.call.open()
                        continue
                    raise
        except BaseException as exc:
            outcome = self.call.error_outcome(exc)
            raise
        finally:
            try:
                await self._close_upstream()
            finally:
                self.closed = True
                await self.call.finish(outcome)

    async def close(self):
        if self.closed:
            return
        try:
            if self.iterator is not None:
                await self.iterator.aclose()
        finally:
            try:
                # Closing a never-started async generator does not execute its
                # finally block, so this owner must also retire the raw stream.
                await self._close_upstream()
            finally:
                await self.call.finish("cancelled")
                self.closed = True

    aclose = close
