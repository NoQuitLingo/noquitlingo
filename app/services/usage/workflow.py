"""Conservatively fund a finite multi-call workflow before its first submission."""

from contextvars import ContextVar
from functools import wraps
from fractions import Fraction

from app.services.usage.runtime import (
    PreflightAttempt,
    current_scope,
    durable_cleanup,
    get_usage_runtime,
)
from app.services.usage.service import usage_error

current_workflow = ContextVar("usage_workflow", default=None)


def funded_workflow(name):
    def decorate(function):
        @wraps(function)
        async def run(*args, **kwargs):
            runtime = get_usage_runtime()
            if not runtime.hosted:
                return await function(*args, **kwargs)
            from app.services.core.llm import llm_service

            # Fund every configured routing lane before the first submission.
            # Reserves are deliberately conservative: an unavailable primary may
            # still be charged, so its hold cannot fund the alternate provider.
            profiles = []
            for endpoint in llm_service.routing_endpoints():
                profile, limits = runtime.profile(
                    "text_ai",
                    provider=endpoint.provider,
                    endpoint=endpoint.base_url,
                    protocol="chat_completions",
                    model=endpoint.model,
                )
                profiles.append(profile)
            work = limits.workflows.get(name)
            if (
                work is None
                or not limits.max_attempts_per_operation
                or work.max_attempts * len(profiles) > limits.max_attempts_per_operation
            ):
                raise usage_error("temporarily_unavailable", feature="text_ai")
            context = await runtime.context("text_ai")
            scope = current_scope.get()
            pool = []
            scope.preflight["text_ai"] = pool
            token = current_workflow.set(name)
            try:
                for lane, profile in enumerate(profiles):
                    rates = {
                        m.name: Fraction(m.rate) / m.per_units for m in profile.meters
                    }
                    meter = max(
                        ("uncached_input_tokens", "cached_input_tokens"), key=rates.get
                    )
                    bound = {
                        "uncached_input_tokens": 0,
                        "cached_input_tokens": 0,
                        "output_tokens": work.max_output_units,
                    }
                    bound[meter] = work.max_input_units
                    for index in range(work.max_attempts):
                        attempt = await runtime.service.reserve(
                            context.operation_id,
                            attempt_key=f"workflow:{name}:{lane}:{index}",
                            profile_id=profile.id,
                            quantities=bound,
                            defer_capacity=True,
                        )
                        pool.append(PreflightAttempt(profile.id, bound, attempt))
                return await function(*args, **kwargs)
            finally:
                for held in pool:
                    await durable_cleanup(
                        runtime.service.cancel_unsubmitted(held.attempt.id)
                    )
                scope.preflight.pop("text_ai", None)
                current_workflow.reset(token)

        return run

    return decorate
