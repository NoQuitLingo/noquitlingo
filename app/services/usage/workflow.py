"""Conservatively fund a finite multi-call workflow before its first submission."""

from contextlib import asynccontextmanager
from contextvars import ContextVar

from app.services.usage.chat import chat_reservation_bound
from app.services.usage.runtime import (
    PreflightAttempt,
    current_scope,
    durable_cleanup,
    get_usage_runtime,
)
from app.services.usage.service import usage_error

current_workflow = ContextVar("usage_workflow", default=None)


class TextWorkflow:
    """Check access before loading inputs; fund the bounded plan once their size is known."""

    def __init__(self, name: str):
        self.name = name
        self.runtime = get_usage_runtime()
        if not self.runtime.hosted:
            return
        from app.services.core.llm import llm_service

        policy = self.runtime.service.configuration.policy
        limits = policy.features.get("text_ai")
        if not limits or not limits.max_attempts_per_operation:
            raise usage_error("temporarily_unavailable", feature="text_ai")
        work = limits.workflows.get(name)
        endpoints = llm_service.routing_endpoints(routes=policy.text_routes)
        if (
            work is None
            or not endpoints
            or work.max_attempts * len(endpoints) > limits.max_attempts_per_operation
        ):
            raise usage_error("temporarily_unavailable", feature="text_ai")
        self.work = work
        self.profiles = []
        for endpoint in endpoints:
            profile, _ = self.runtime.profile(
                "text_ai",
                provider=endpoint.provider,
                endpoint=endpoint.base_url,
                protocol="chat_completions",
                model=endpoint.model,
            )
            self.profiles.append(profile)
        # Only the legacy single-endpoint router retries empty responses in place.
        self.retries_in_place = policy.text_routes is None and len(endpoints) == 1

    @asynccontextmanager
    async def fund(
        self,
        output_limits: tuple[int, ...] | None = None,
        *,
        empty_content_retries: int = 0,
    ):
        runtime = self.runtime
        if not runtime.hosted:
            yield
            return
        work = self.work
        if output_limits is None:
            output_limits = (work.max_output_units,) * work.max_attempts
        elif self.retries_in_place:
            output_limits *= 1 + empty_content_retries
        if (
            not output_limits
            or len(output_limits) > work.max_attempts
            or any(not 0 < units <= work.max_output_units for units in output_limits)
        ):
            raise usage_error("temporarily_unavailable", feature="text_ai")

        context = await runtime.context("text_ai")
        scope = current_scope.get()
        if scope is None or "text_ai" in scope.preflight:
            raise usage_error("operation_conflict", feature="text_ai")
        pool: list[PreflightAttempt] = []
        scope.preflight["text_ai"] = pool
        token = current_workflow.set(self.name)
        try:
            # Each route must be fully funded, even if the first route may be billed.
            # The runtime consumes the first fitting hold, so keep smaller ones first.
            outputs = sorted(output_limits)
            for lane, profile in enumerate(self.profiles):
                for index, output in enumerate(outputs):
                    bound = chat_reservation_bound(
                        profile, work.max_input_units, output
                    )
                    attempt = await runtime.service.reserve(
                        context.operation_id,
                        attempt_key=f"workflow:{self.name}:{lane}:{index}",
                        profile_id=profile.id,
                        quantities=bound,
                        defer_capacity=True,
                    )
                    pool.append(PreflightAttempt(profile.id, bound, attempt))
            yield
        finally:
            scope.preflight.pop("text_ai", None)
            current_workflow.reset(token)
            for held in pool:
                await durable_cleanup(
                    runtime.service.cancel_unsubmitted(held.attempt.id)
                )


@asynccontextmanager
async def funded_workflow(name: str):
    """Decorator for workflows that need the entire configured allowance."""
    async with TextWorkflow(name).fund():
        yield
