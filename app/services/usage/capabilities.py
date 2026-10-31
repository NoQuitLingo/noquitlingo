"""Account-only, credential-free capability and allowance projections."""

from __future__ import annotations

from datetime import datetime, timezone

import sqlalchemy as sa
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.auth.user_orm import User
from app.models.usage.orm import (
    UsageAccount,
    UsageAttempt,
    UsageBucket,
    UsageOperation,
    UsagePause,
    UsageSubject,
)
from app.models.usage.schemas import (
    UsageAllowanceSchema,
    UsageConcurrencySchema,
    UsageFeatureSchema,
    UsageOperationAttemptSchema,
    UsageOperationSchema,
    UsageSharedBudgetSchema,
    UsageSnapshotSchema,
    UsageWindowSchema,
)
from app.services.core.observability import ApplicationError
from app.services.usage.configuration import ConfigurationError
from app.services.usage.pricing import budget_micro_usd, content_hash
from app.services.usage.runtime import FEATURE_SETTINGS, UsageRuntime, get_usage_runtime
from app.services.usage.service import window


def _window_schema(limit: int, bucket, reset_at: datetime) -> UsageWindowSchema:
    used = int(bucket.used) if bucket is not None else 0
    reserved = int(bucket.reserved) if bucket is not None else 0
    return UsageWindowSchema(
        limit=limit,
        used=used,
        reserved=reserved,
        remaining=max(0, limit - used - reserved),
        reset_at=bucket.period_end if bucket is not None else reset_at,
    )


async def build_usage_snapshot(
    db: AsyncSession,
    account_key: str,
    *,
    runtime: UsageRuntime | None = None,
    now: datetime | None = None,
) -> UsageSnapshotSchema:
    now = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    runtime = runtime or get_usage_runtime()
    runtime_settings = runtime.settings
    verified = False
    if str(account_key).isdecimal():
        user = await db.get(User, int(account_key))
        verified = bool(
            user is not None
            and user.is_verified
            and user.is_active
            and user.deleted_at is None
        )
    base = dict(
        enforcement="hosted" if runtime.hosted else "self_hosted",
        policy_id=getattr(runtime_settings, "USAGE_POLICY", "free_v1"),
        policy_version="unavailable",
        configuration_version="unavailable",
        server_time=now,
        email_verified=verified,
        company_funded_ai_available=False,
        monetization_enabled=False,
        available_actions=["wait"],
        shared_budget=UsageSharedBudgetSchema(state="not_applicable"),
        concurrency=UsageConcurrencySchema(
            active_operations=0,
            max_active_operations=0,
            active_attempts=0,
            max_active_attempts=0,
            active_voice_sessions=0,
            max_active_voice_sessions=0,
            queued_jobs=0,
            max_queued_jobs=0,
        ),
    )
    if not runtime.hosted:
        # Local-Only startup must not depend on hosted ledger tables/configuration.
        return UsageSnapshotSchema(
            **base,
            features=[
                UsageFeatureSchema(
                    id=feature, enabled=False, available=False, reason="self_hosted"
                )
                for feature in FEATURE_SETTINGS
            ],
        )
    try:
        service = runtime.service
        configuration = service.configuration
    except (ApplicationError, ConfigurationError, ValueError):
        return UsageSnapshotSchema(
            **{**base, "shared_budget": UsageSharedBudgetSchema(state="unavailable")},
            limiting_reason="configuration_unavailable",
            features=[
                UsageFeatureSchema(
                    id=feature,
                    enabled=False,
                    available=False,
                    reason="configuration_unavailable",
                )
                for feature in FEATURE_SETTINGS
            ],
        )

    mapping = (
        await db.get(UsageAccount, str(int(account_key)))
        if str(account_key).isdecimal()
        else None
    )
    subject_id = mapping.subject_id if mapping else None
    subjects = ["global"] + ([subject_id] if subject_id else [])
    buckets = {
        (row.subject_id, row.meter): row
        for row in await db.scalars(
            sa.select(UsageBucket).where(
                UsageBucket.subject_id.in_(subjects),
                UsageBucket.period_start <= now,
                UsageBucket.period_end > now,
            )
        )
    }
    paused = set(await db.scalars(sa.select(UsagePause.profile_id)))
    pending = False
    subject = await db.get(UsageSubject, subject_id) if subject_id else None
    if subject_id:
        pending = bool(
            await db.scalar(
                sa.select(
                    sa.exists().where(
                        UsageAttempt.operation_id == UsageOperation.id,
                        UsageOperation.subject_id == subject_id,
                        UsageAttempt.state.in_(["submission_started", "uncertain"]),
                    )
                )
            )
        )
    capacity = service.capacity
    concurrency = UsageConcurrencySchema(
        active_operations=subject.active_operations if subject else 0,
        max_active_operations=capacity.user_operations,
        active_attempts=subject.active_attempts if subject else 0,
        max_active_attempts=capacity.user_attempts,
        active_voice_sessions=subject.active_voice if subject else 0,
        max_active_voice_sessions=capacity.user_voice,
        queued_jobs=subject.queued_jobs if subject else 0,
        max_queued_jobs=capacity.user_queued,
    )
    _, daily_end = window(now, "daily")
    _, monthly_end = window(now, "monthly")
    ceilings = {
        name: budget_micro_usd(value)
        for name, value in configuration.policy.budgets.model_dump().items()
    }
    budget_state = (
        "available" if all(value > 0 for value in ceilings.values()) else "unavailable"
    )
    blocked_user_resets = []
    global_blocked = False
    if budget_state == "available":
        for scope, sid in (("user", subject_id), ("global", "global")):
            for period in ("daily", "monthly"):
                bucket = buckets.get((sid, f"money:{period}"))
                if (
                    bucket
                    and bucket.used + bucket.reserved
                    >= ceilings[f"{scope}_{period}_usd"]
                ):
                    budget_state = "exhausted"
                    if scope == "global":
                        global_blocked = True
                    else:
                        blocked_user_resets.append(bucket.period_end)
    budget_reset = (
        max(blocked_user_resets)
        if blocked_user_resets and not global_blocked and not pending
        else None
    )

    features = []
    available_paid = False
    configured_paid = False
    account_ref = getattr(runtime_settings, "USAGE_PROVIDER_ACCOUNT_REF", "")
    for feature, switch in FEATURE_SETTINGS.items():
        offered = tuple(
            profile
            for profile in service.offered_profiles(feature)
            if profile.binding.account_ref == account_ref
        )
        usable = tuple(profile for profile in offered if profile.id not in paused)
        local = any(profile.status == "local_zero" for profile in usable)
        paid = any(profile.status == "approved" for profile in offered)
        configured_paid |= paid
        enabled = bool(offered)
        available = enabled and verified and bool(usable)
        reason = None
        allowance = None
        limits = configuration.policy.features.get(feature)
        if not enabled:
            reason = (
                "disabled_by_server"
                if not getattr(runtime_settings, switch, False)
                or not service.paid_enabled
                else "configuration_unavailable"
            )
        elif not verified:
            reason = "email_verification_required"
        elif not usable:
            reason = "temporarily_unavailable"
        elif not local and budget_state != "available":
            available = False
            reason = (
                "quota_exhausted"
                if budget_state == "exhausted"
                else "budget_unavailable"
            )
        if enabled and verified and limits is not None:
            allowance = UsageAllowanceSchema(
                unit=limits.unit,
                daily=_window_schema(
                    limits.daily,
                    buckets.get((subject_id, f"{feature}:daily")),
                    daily_end,
                ),
                monthly=_window_schema(
                    limits.monthly,
                    buckets.get((subject_id, f"{feature}:monthly")),
                    monthly_end,
                ),
            )
            if not allowance.daily.remaining or not allowance.monthly.remaining:
                available = False
                reason = "quota_exhausted"
        available_paid |= available and any(
            profile.status == "approved" for profile in usable
        )
        features.append(
            UsageFeatureSchema(
                id=feature,
                enabled=enabled,
                available=available,
                reason=reason,
                allowance=allowance,
            )
        )
    if not configured_paid:
        budget_state = "not_applicable"
        budget_reset = None
    limiting_reason = None
    if not verified:
        limiting_reason = "email_verification_required"
    elif configured_paid and budget_state != "available":
        limiting_reason = (
            "quota_exhausted" if budget_state == "exhausted" else "budget_unavailable"
        )
    elif concurrency.active_operations >= capacity.user_operations:
        limiting_reason = "concurrency_limited"
    elif not any(feature.available for feature in features):
        limiting_reason = "temporarily_unavailable"

    # Content and effective switches/bindings all invalidate client metadata.
    # Only the digest crosses the API; no credential or tariff is projected.
    version = content_hash(
        {
            "bundle": configuration.content_hash,
            "account_ref": account_ref,
            "paid_enabled": service.paid_enabled,
            "features": sorted(service.enabled_features),
            "paused": sorted(paused),
            "offers": {feature.id: feature.enabled for feature in features},
            "capacity": vars(capacity),
        }
    )
    return UsageSnapshotSchema(
        **{
            **base,
            "policy_id": configuration.policy.id,
            "policy_version": configuration.policy.version,
            "configuration_version": version,
            "company_funded_ai_available": bool(verified and available_paid),
            "shared_budget": UsageSharedBudgetSchema(
                state=budget_state,
                next_reset_at=budget_reset,
                pending_remote_work=pending,
            ),
            "concurrency": concurrency,
        },
        features=features,
        limiting_reason=limiting_reason,
    )


async def operation_for_account(
    db: AsyncSession, account_key: str, operation_id: str
) -> UsageOperationSchema | None:
    if not str(account_key).isdecimal():
        return None
    mapping = await db.get(UsageAccount, str(int(account_key)))
    if mapping is None:
        return None
    operation = await db.scalar(
        sa.select(UsageOperation).where(
            UsageOperation.id == operation_id,
            UsageOperation.subject_id == mapping.subject_id,
        )
    )
    if operation is None:
        return None
    attempts = list(
        await db.scalars(
            sa.select(UsageAttempt)
            .where(
                UsageAttempt.operation_id == operation.id,
            )
            .order_by(UsageAttempt.created_at.asc())
        )
    )
    return UsageOperationSchema(
        id=operation.id,
        feature=operation.feature,
        state=operation.state,
        capacity_state=operation.capacity_state,
        cancelable=operation.capacity_state != "released"
        and all(
            attempt.state in {"reserved", "settled", "cancelled"}
            for attempt in attempts
        ),
        attempts=[
            UsageOperationAttemptSchema(
                id=attempt.id,
                state=attempt.state,
                provider_outcome=(
                    "not_submitted"
                    if attempt.state in {"reserved", "cancelled"}
                    else "unknown"
                    if attempt.state in {"submission_started", "uncertain"}
                    else "complete"
                ),
                cancelable=attempt.state == "reserved",
            )
            for attempt in attempts
        ],
    )
