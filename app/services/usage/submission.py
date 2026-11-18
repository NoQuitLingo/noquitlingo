"""Shared lifecycle for finite provider submissions; adapters own measurement."""

from contextlib import asynccontextmanager
from dataclasses import dataclass

from app.services.usage.runtime import durable_cleanup, get_usage_runtime


@dataclass
class Submission:
    runtime: object
    attempt: object
    settled: bool = False

    async def provider_reference(self, reference):
        await durable_cleanup(
            self.runtime.service.record_provider_reference(self.attempt.id, reference)
        )

    async def settle(
        self,
        quantities,
        *,
        product_units=None,
        evidence="provider_reported",
        provider_request_id=None,
        final=True,
    ):
        amount = await durable_cleanup(
            self.runtime.service.settle(
                self.attempt.id,
                quantities=quantities,
                product_units=product_units,
                evidence=evidence,
                provider_request_id=provider_request_id,
                final=final,
            )
        )
        self.settled = final
        return amount


@asynccontextmanager
async def admitted_attempt(
    feature,
    *,
    provider,
    endpoint,
    protocol,
    model,
    quantities,
    product_units=0,
    context=None,
    runtime=None,
    timeout_seconds=None,
):
    runtime = runtime or get_usage_runtime()
    if not runtime.hosted:
        yield None
        return
    profile, _limits = runtime.profile(
        feature, provider=provider, endpoint=endpoint, protocol=protocol, model=model
    )
    context = context or await runtime.context(feature)
    attempt = await runtime.reserve(
        context, profile, quantities, product_units=product_units
    )
    try:
        await runtime.service.start(attempt.id, timeout_seconds=timeout_seconds)
    except BaseException:
        await durable_cleanup(runtime.service.cancel_unsubmitted(attempt.id))
        raise
    submission = Submission(runtime, attempt)
    try:
        yield submission
    finally:
        if not submission.settled:
            await durable_cleanup(
                runtime.service.uncertain(attempt.id, terminated=False)
            )
