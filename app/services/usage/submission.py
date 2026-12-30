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
    voice=False,
    authorize=None,
):
    runtime = runtime or get_usage_runtime()
    if not runtime.hosted:
        if authorize is not None:
            await authorize()
        yield None
        return
    profile, _limits = runtime.profile(
        feature, provider=provider, endpoint=endpoint, protocol=protocol, model=model
    )
    service = runtime.service
    attempt = submission = None

    async def claim():
        nonlocal attempt
        owner = context or await runtime.context(feature, voice=voice)
        attempt = await runtime.reserve(
            owner, profile, quantities, product_units=product_units
        )

    async def start():
        nonlocal submission
        await service.start(attempt.id, timeout_seconds=timeout_seconds)
        submission = Submission(runtime, attempt)

    try:
        # Let each short SQL phase finish on cancellation so its committed hold
        # is known. Never shield consent checks or the provider call itself.
        await durable_cleanup(claim())
        if authorize is not None:
            await authorize()
        await durable_cleanup(start())
        if authorize is not None:
            # Starting the attempt awaited SQL. Recheck at handoff as well.
            await authorize()
        # The marker can move during the commit or final consent query.
        service.require_current_policy()
    except BaseException:
        if attempt is not None:
            # No adapter has received control, even if start already committed.
            await durable_cleanup(
                service.cancel_unsubmitted(
                    attempt.id, before_handoff=submission is not None
                )
            )
        raise
    try:
        yield submission
    finally:
        if not submission.settled:
            await durable_cleanup(service.uncertain(attempt.id, terminated=False))
