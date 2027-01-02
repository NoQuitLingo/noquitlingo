"""Short, serialized ledger transactions; provider work always happens outside.

The global synchronization row deliberately serializes small admission/settlement
transactions. This is sufficient for the bounded hosted workload and avoids a
second counter service. No transaction retry ever repeats provider submission.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import logging
from uuid import uuid4

import sqlalchemy as sa
from sqlalchemy.exc import SQLAlchemyError

from app.db.upsert import insert_for_session, with_for_update_if_supported
from app.models.auth.user_orm import User
from app.models.usage.orm import (
    UsageAccount,
    UsageAdjustment,
    UsageAttempt,
    UsageBucket,
    UsageOperation,
    UsagePause,
    UsageReservation,
    UsageSubject,
)
from app.models.usage.pricing import FUN_ASR_PUBLISHER_USAGE_CONTRACT, MAX_I64
from app.services.core.observability import ApplicationError
from app.services.usage.configuration import UsageConfiguration
from app.services.usage.pricing import (
    PriceSnapshot,
    PricingError,
    budget_micro_usd,
    calculate_cost,
    content_hash,
    exact,
    snapshot_price,
)

logger = logging.getLogger(__name__)


def public_feature(feature: str) -> str:
    # Separate counters do not change the public transcription feature.
    if feature in {"publisher_transcription", "podcast_clip"}:
        return "audio_transcription"
    return feature


def usage_error(
    code: str, *, feature: str | None = None, reset_at=None, expected: bool = False
) -> ApplicationError:
    status = {
        "email_verification_required": 403,
        "operation_conflict": 409,
        "rate_limited": 429,
        "concurrency_limited": 429,
        "quota_exhausted": 429,
    }.get(code, 503)
    messages = {
        "email_verification_required": "Verify your email to use this feature.",
        "operation_conflict": "This operation already exists or its input changed.",
        "rate_limited": "Too many AI operations. Try again shortly.",
        "concurrency_limited": "Finish an active AI operation before starting another.",
        "quota_exhausted": "There is not enough allowance for this action.",
        "temporarily_unavailable": "This AI capability is temporarily unavailable.",
    }
    params = {}
    if feature:
        params["feature"] = public_feature(feature)
    if reset_at is not None:
        params["reset_at"] = reset_at.isoformat()
    retryable = code in {"rate_limited", "concurrency_limited"}
    error = ApplicationError(
        code=f"usage.{code}",
        status_code=status,
        safe_message=messages[code],
        safe_params=params,
        retryable=retryable,
        expected=expected,
        headers={"Retry-After": "60"} if code == "rate_limited" else None,
    )
    # This new public contract keeps underscore names. The legacy constructor's
    # normalization remains unchanged for existing application error families.
    error.code = f"usage.{code}"
    return error


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def window(now: datetime, period: str):
    now = now.astimezone(timezone.utc)
    if period == "minute":
        start = now.replace(second=0, microsecond=0)
        return start, start + timedelta(minutes=1)
    start = now.replace(hour=0, minute=0, second=0, microsecond=0)
    if period == "daily":
        return start, start + timedelta(days=1)
    if period == "weekly":
        start -= timedelta(days=start.weekday())
        return start, start + timedelta(weeks=1)
    start = start.replace(day=1)
    end = (start.replace(day=28) + timedelta(days=4)).replace(day=1)
    return start, end


def pcm16_reservation_bounds(meters: Iterable[str], seconds: int) -> dict[str, int]:
    return {
        name: seconds + (15 if name == "connection_seconds" else 0) for name in meters
    }


@dataclass(frozen=True)
class Operation:
    id: str
    feature: str
    state: str
    created: bool
    result_ref: str | None = None


@dataclass(frozen=True)
class Attempt:
    id: str
    state: str
    created: bool
    price: PriceSnapshot
    reserved_micro_usd: int
    product_units: int
    # Admission-time ceiling, not a claim on the unreserved balance.
    caption_available_seconds: int | None = None


@dataclass(frozen=True)
class CapacityLimits:
    user_operations: int = 2
    global_operations: int = 8
    user_attempts: int = 2
    global_attempts: int = 8
    user_voice: int = 1
    user_queued: int = 1
    user_collocation_waiting_sentences: int | None = None
    user_collocation_prefetch_batches: int | None = None


@dataclass(frozen=True)
class _Hold:
    subject_id: str
    meter: str
    unit: str
    period: str
    limit: int | None
    amount: int
    kind: str
    grace: int = 0


class UsageService:
    def __init__(
        self,
        sessions,
        configuration: UsageConfiguration,
        *,
        enabled_features=(),
        paid_enabled=False,
        capacity=CapacityLimits(),
        clock=now_utc,
        submission_timeout_seconds=300,
        admission_guard: Callable[[], None] | None = None,
    ):
        self.sessions = sessions
        self.configuration = configuration
        self.enabled_features = frozenset(enabled_features)
        self.paid_enabled = paid_enabled
        self.capacity = capacity
        self.clock = clock
        self.submission_timeout_seconds = submission_timeout_seconds
        self.admission_guard = admission_guard

    def require_current_policy(self) -> None:
        """Fence new submissions without blocking cleanup or historical receipts."""
        if self.admission_guard is not None:
            self.admission_guard()

    @asynccontextmanager
    async def _transaction(self, *, admission=False):
        try:
            async with self.sessions() as db:
                async with db.begin():
                    if db.get_bind().dialect.name == "postgresql":
                        await db.execute(sa.text("SET LOCAL lock_timeout = '3s'"))
                    await db.execute(
                        insert_for_session(db, UsageSubject)
                        .values(
                            id="global",
                            active_operations=0,
                            active_attempts=0,
                            active_voice=0,
                            queued_jobs=0,
                        )
                        .on_conflict_do_nothing(index_elements=["id"])
                    )
                    global_subject = await db.scalar(
                        with_for_update_if_supported(
                            sa.select(UsageSubject).where(UsageSubject.id == "global"),
                            db,
                        )
                    )
                    # Recheck only after waiting for the ledger lock. Old snapshots
                    # must remain usable for receipts, recovery and release.
                    if admission:
                        self.require_current_policy()
                    yield db, global_subject
        except SQLAlchemyError:
            raise usage_error("temporarily_unavailable") from None

    async def _account(self, db, account_key: str):
        # Lock registered authority in this short phase, never across provider I/O.
        if not account_key.isdecimal():
            raise usage_error("temporarily_unavailable")
        user = await db.scalar(
            with_for_update_if_supported(
                sa.select(User).where(User.id == int(account_key)),
                db,
            )
        )
        if user is None or not user.is_active or user.deleted_at is not None:
            raise usage_error("temporarily_unavailable")
        mapping = await db.get(UsageAccount, account_key)
        if mapping is None:
            subject = UsageSubject(
                id=uuid4().hex,
                active_operations=0,
                active_attempts=0,
                active_voice=0,
                queued_jobs=0,
            )
            db.add(subject)
            await db.flush()
            mapping = UsageAccount(account_key=account_key, subject_id=subject.id)
            db.add(mapping)
        else:
            subject = await db.get(UsageSubject, mapping.subject_id)
        return user, subject

    @property
    def publisher_feature(self) -> str:
        # An explicitly disabled publisher allowance must not fall back to uploads.
        if "publisher_transcription" in self.configuration.policy.features:
            return "publisher_transcription"
        return "audio_transcription"

    def _feature(self, feature):
        limits = self.configuration.policy.features.get(feature)
        local_speech = (
            feature == "paid_speech"
            and limits is not None
            and any(
                self.configuration.profile(pid).status == "local_zero"
                for pid in limits.profile_ids
            )
        )
        if (
            (feature not in self.enabled_features and not local_speech)
            or limits is None
            or not limits.profile_ids
        ):
            raise usage_error("temporarily_unavailable", feature=feature, expected=True)
        return limits

    async def _eligible(self, db, subject_id: str):
        mapping = await db.scalar(
            sa.select(UsageAccount).where(UsageAccount.subject_id == subject_id)
        )
        if mapping is None:
            raise usage_error("temporarily_unavailable")
        user, _ = await self._account(db, mapping.account_key)
        if not user.is_verified:
            raise usage_error("email_verification_required")

    async def _bucket(self, db, subject_id, meter, unit, period, now):
        start, end = window(now, period)
        bucket = await db.scalar(
            sa.select(UsageBucket).where(
                UsageBucket.subject_id == subject_id,
                UsageBucket.meter == meter,
                UsageBucket.period_start == start,
            )
        )
        if bucket is None:
            bucket = UsageBucket(
                id=uuid4().hex,
                subject_id=subject_id,
                meter=meter,
                unit=unit,
                period_start=start,
                period_end=end,
                used=0,
                reserved=0,
            )
            db.add(bucket)
            await db.flush()
        return bucket

    async def _reject_limits(self, db, operation, blocked, now):
        # Include every already exhausted allowance, even when admission fails in
        # an earlier phase. A daily reset must never promise to fix a monthly cap.
        limits = self.configuration.policy.features[operation.feature]
        known = list(blocked)
        for bucket in await db.scalars(
            sa.select(UsageBucket).where(
                UsageBucket.subject_id.in_(["global", operation.subject_id]),
                UsageBucket.period_start <= now,
                UsageBucket.period_end > now,
            )
        ):
            period = bucket.meter.rsplit(":", 1)[-1]
            if period in {"daily", "monthly"} and bucket.meter == f"money:{period}":
                scope = "global" if bucket.subject_id == "global" else "user"
                limit = budget_micro_usd(
                    getattr(self.configuration.policy.budgets, f"{scope}_{period}_usd")
                )
            elif (
                period in {"daily", "weekly", "monthly"}
                and bucket.subject_id == operation.subject_id
                and bucket.meter == f"{operation.feature}:{period}"
            ):
                limit = getattr(limits, period)
            else:
                continue
            if limit is not None and bucket.used + bucket.reserved >= limit:
                known.append(bucket)
        pending = await db.scalar(
            sa.select(
                sa.exists().where(
                    UsageAttempt.operation_id == UsageOperation.id,
                    UsageOperation.subject_id == operation.subject_id,
                    UsageAttempt.state.in_(["submission_started", "uncertain"]),
                )
            )
        )
        reset = None
        if not pending and all(bucket.subject_id != "global" for bucket in known):
            reset = max(bucket.period_end for bucket in known)
        raise usage_error(
            "rate_limited"
            if all(bucket.meter.endswith(":starts") for bucket in known)
            else "quota_exhausted",
            feature=operation.feature,
            reset_at=reset,
        )

    async def _hold_all(self, db, operation, attempt, holds, now):
        prepared = []
        blocked = []
        for hold in holds:
            if hold.limit is None or hold.amount < 0:
                raise usage_error("temporarily_unavailable", feature=operation.feature)
            bucket = await self._bucket(
                db, hold.subject_id, hold.meter, hold.unit, hold.period, now
            )
            prepared.append((hold, bucket))
            allocated = bucket.used + bucket.reserved
            # Grace can finish one episode, never fund a start beyond the base.
            if allocated + hold.amount > hold.limit + hold.grace or (
                hold.grace and allocated >= hold.limit
            ):
                blocked.append(bucket)
        if blocked:
            await self._reject_limits(db, operation, blocked, now)
        for hold, bucket in prepared:
            bucket.reserved += hold.amount
            db.add(
                UsageReservation(
                    id=uuid4().hex,
                    operation_id=operation.id,
                    attempt_id=attempt.id if attempt else None,
                    bucket_id=bucket.id,
                    kind=hold.kind,
                    reserved=hold.amount,
                    settled=0,
                )
            )

    async def _remaining_caption_seconds(self, db, operation, limits, now):
        # Read both counters under the same ledger lock that will write the hold.
        available = []
        blocked = []
        for period in ("daily", "monthly"):
            limit = getattr(limits, period)
            if limit is None:
                raise usage_error("temporarily_unavailable", feature=operation.feature)
            bucket = await self._bucket(
                db,
                operation.subject_id,
                f"{operation.feature}:{period}",
                limits.unit,
                period,
                now,
            )
            remaining = (limit - bucket.used - bucket.reserved) // 1000
            if remaining <= 0:
                blocked.append(bucket)
            available.append(remaining)
        if blocked:
            await self._reject_limits(db, operation, blocked, now)
        return min(available)

    async def begin(
        self,
        *,
        account_key: str,
        feature: str,
        idempotency_key: str,
        fingerprint: str,
        voice=False,
        queued=False,
    ) -> Operation:
        if not isinstance(idempotency_key, str) or not 1 <= len(idempotency_key) <= 200:
            raise usage_error("operation_conflict")
        account_key = str(account_key)
        if not account_key.isdecimal():
            raise usage_error("temporarily_unavailable")
        account_key = str(int(account_key))
        key_hash = sha256(idempotency_key.encode()).hexdigest()
        async with self._transaction(admission=True) as (db, global_subject):
            now = self.clock()
            user, subject = await self._account(db, str(account_key))
            operation_feature = UsageOperation.feature == feature
            if feature in {"audio_transcription", "publisher_transcription"}:
                # A policy switch may move the same job to or from the dedicated
                # publisher counter. Its persisted key still owns the submission.
                operation_feature = sa.or_(
                    operation_feature,
                    sa.and_(
                        UsageOperation.feature.in_(
                            ("audio_transcription", "publisher_transcription")
                        ),
                        UsageOperation.fingerprint == fingerprint,
                    ),
                )
            existing = await db.scalar(
                sa.select(UsageOperation).where(
                    UsageOperation.subject_id == subject.id,
                    operation_feature,
                    UsageOperation.idempotency_hash == key_hash,
                )
            )
            if existing is not None:
                if existing.fingerprint != fingerprint:
                    raise usage_error("operation_conflict", feature=feature)
                return Operation(
                    existing.id, feature, existing.state, False, existing.result_ref
                )
            limits = self._feature(feature)
            if not user.is_verified:
                raise usage_error("email_verification_required", feature=feature)
            if queued:
                if subject.queued_jobs >= self.capacity.user_queued:
                    raise usage_error("concurrency_limited", feature=feature)
                subject.queued_jobs += 1
            else:
                await self._claim_operation(
                    db, subject, global_subject, feature, limits, voice
                )
            operation = UsageOperation(
                id=uuid4().hex,
                subject_id=subject.id,
                feature=feature,
                idempotency_hash=key_hash,
                fingerprint=fingerprint,
                policy_version=self.configuration.policy.version,
                state="queued" if queued else "active",
                capacity_state="queued" if queued else "active",
                voice=voice,
                action_consumed=False,
                created_at=now,
                updated_at=now,
            )
            db.add(operation)
            await db.flush()
            # Starting traffic is consumed once even if pre-submission validation later fails.
            holds = [
                _Hold(
                    subject.id,
                    f"{feature}:starts",
                    "actions",
                    "minute",
                    limits.starts_per_minute,
                    1,
                    "starts",
                )
            ]
            if limits.unit == "actions":
                holds.extend(
                    _Hold(
                        subject.id,
                        f"{feature}:{period}",
                        limits.unit,
                        period,
                        getattr(limits, period),
                        1,
                        "action",
                    )
                    for period in ("daily", "monthly")
                )
            await self._hold_all(db, operation, None, holds, now)
            await self._settle_allocations(db, operation.id, None, "starts", 1)
            return Operation(operation.id, feature, operation.state, True)

    async def _claim_operation(
        self, db, subject, global_subject, feature, limits, voice
    ):
        if (
            subject.active_operations >= self.capacity.user_operations
            or global_subject.active_operations >= self.capacity.global_operations
            or (voice and subject.active_voice >= self.capacity.user_voice)
        ):
            raise usage_error("concurrency_limited")
        per_user = limits.max_active_per_user
        overall = limits.max_active_global
        if per_user is not None or overall is not None:
            # Capacity, not local task status, survives an unknown remote outcome.
            user_count, total = (
                await db.execute(
                    sa.select(
                        sa.func.count().filter(UsageOperation.subject_id == subject.id),
                        sa.func.count(),
                    ).where(
                        # Use the existing state index to exclude completed history
                        # from every capacity check, including short speech waits.
                        UsageOperation.state.in_(("active", "uncertain")),
                        UsageOperation.feature == feature,
                        UsageOperation.capacity_state == "active",
                    )
                )
            ).one()
            if (per_user is not None and user_count >= per_user) or (
                overall is not None and total >= overall
            ):
                raise usage_error("concurrency_limited", feature=feature)
        subject.active_operations += 1
        global_subject.active_operations += 1
        if voice:
            subject.active_voice += 1
            global_subject.active_voice += 1

    async def dispatch(self, operation_id: str):
        async with self._transaction(admission=True) as (db, global_subject):
            operation = await db.get(UsageOperation, operation_id)
            if operation is None or operation.capacity_state != "queued":
                raise usage_error("operation_conflict")
            limits = self._feature(operation.feature)
            await self._eligible(db, operation.subject_id)
            subject = await db.get(UsageSubject, operation.subject_id)
            try:
                await self._claim_operation(
                    db,
                    subject,
                    global_subject,
                    operation.feature,
                    limits,
                    operation.voice,
                )
            except ApplicationError as exc:
                # A queued workflow can pre-fund attempts. Keep its queue position,
                # but require fresh holds if the owner retries a denied dispatch.
                for attempt in await db.scalars(
                    sa.select(UsageAttempt).where(
                        UsageAttempt.operation_id == operation.id,
                        UsageAttempt.state == "reserved",
                    )
                ):
                    await self._cancel_reserved(db, attempt, operation, global_subject)
                denial = exc
            else:
                subject.queued_jobs -= 1
                operation.capacity_state = "active"
                operation.state = "active"
                return
        raise denial

    def _reservation_price(
        self, feature, profile, limits, quantities, product_units, now
    ):
        # Recheck the product/receipt binding at both reserve and start, including
        # a queued legacy attempt dispatched after the counters were separated.
        if profile.usage_contract == FUN_ASR_PUBLISHER_USAGE_CONTRACT:
            if feature != self.publisher_feature:
                raise usage_error("temporarily_unavailable", feature=feature)
            if (
                limits.max_input_units is not None
                and product_units > limits.max_input_units
            ) or (
                limits.max_duration_seconds is not None
                and product_units > limits.max_duration_seconds * 1000
            ):
                raise usage_error("quota_exhausted", feature=feature)
        elif feature == "publisher_transcription" or limits.reserve_user_estimate:
            raise usage_error("temporarily_unavailable", feature=feature)
        try:
            snapshot = snapshot_price(
                profile,
                self.configuration.fx,
                now=now,
                catalog_version=self.configuration.catalog.version,
                bundle_hash=self.configuration.content_hash,
            )
            bound = calculate_cost(snapshot, quantities, reservation=True).micro_usd
            if profile.status == "fixed_estimate" and not bound:
                raise PricingError("a fixed estimate requires a positive reservation")
            user = bound
            if limits.reserve_user_estimate:
                seconds = (product_units + 999) // 1000
                if (
                    feature != "publisher_transcription"
                    or limits.unit != "milliseconds"
                    or not profile.is_publisher_tariff
                    or profile.status not in {"approved", "fixed_estimate"}
                    or set(quantities) != {"audio_seconds"}
                    or not 0 < seconds <= exact(quantities["audio_seconds"])
                ):
                    raise PricingError("invalid publisher estimate")
                user = calculate_cost(
                    snapshot, {"audio_seconds": seconds}, reservation=True
                ).micro_usd
            return snapshot, {"global": bound, "user": user}
        except PricingError:
            raise usage_error("temporarily_unavailable", feature=feature) from None

    async def reserve(
        self,
        operation_id: str,
        *,
        attempt_key: str,
        profile_id: str,
        quantities: dict,
        product_units: int = 0,
        defer_capacity: bool = False,
    ) -> Attempt:
        if (
            not attempt_key
            or len(attempt_key) > 128
            or isinstance(product_units, bool)
            or not isinstance(product_units, int)
            or not 0 <= product_units <= MAX_I64
        ):
            raise usage_error("operation_conflict")
        async with self._transaction(admission=True) as (db, global_subject):
            now = self.clock()
            operation = await db.get(UsageOperation, operation_id)
            if operation is None or operation.capacity_state not in {
                "active",
                "queued",
            }:
                raise usage_error("operation_conflict")
            existing = await db.scalar(
                sa.select(UsageAttempt).where(
                    UsageAttempt.operation_id == operation.id,
                    UsageAttempt.attempt_key == attempt_key,
                )
            )
            if existing:
                if (
                    existing.profile_id != profile_id
                    or existing.bounded_quantities != quantities
                    or existing.product_units != product_units
                ):
                    raise usage_error("operation_conflict")
                return Attempt(
                    existing.id,
                    existing.state,
                    False,
                    PriceSnapshot.from_dict(existing.price_snapshot),
                    existing.reserved_micro_usd,
                    existing.product_units,
                )
            limits = self._feature(operation.feature)
            await self._eligible(db, operation.subject_id)
            if profile_id not in limits.profile_ids or await db.get(
                UsagePause, profile_id
            ):
                raise usage_error("temporarily_unavailable", feature=operation.feature)
            profile = self.configuration.profile(profile_id)
            if profile.status != "local_zero" and (
                not self.paid_enabled or operation.feature not in self.enabled_features
            ):
                raise usage_error("temporarily_unavailable", feature=operation.feature)
            if profile.usage_contract == FUN_ASR_PUBLISHER_USAGE_CONTRACT:
                # Publisher episode fingerprints are stable across user and job IDs.
                # Do not submit a replacement while the prior task might still run.
                pending = await db.scalar(
                    sa.select(
                        sa.exists().where(
                            UsageAttempt.operation_id == UsageOperation.id,
                            UsageOperation.feature.in_(
                                ("audio_transcription", "publisher_transcription")
                            ),
                            UsageOperation.fingerprint == operation.fingerprint,
                            sa.or_(
                                UsageAttempt.state == "reserved",
                                sa.and_(
                                    UsageAttempt.state.in_(
                                        ("submission_started", "uncertain")
                                    ),
                                    UsageAttempt.capacity_held.is_(True),
                                ),
                            ),
                        )
                    )
                )
                if pending:
                    raise usage_error("operation_conflict", feature=operation.feature)
            caption_available = None
            if operation.feature == "realtime_captions":
                seconds, remainder = divmod(product_units, 1000)
                if (
                    limits.unit != "milliseconds"
                    or profile.usage_contract != "pcm16_duration_v1"
                    or not seconds
                    or remainder
                    or quantities != pcm16_reservation_bounds(quantities, seconds)
                ):
                    raise usage_error(
                        "temporarily_unavailable", feature=operation.feature
                    )
                caption_available = await self._remaining_caption_seconds(
                    db, operation, limits, now
                )
                seconds = min(seconds, caption_available)
                quantities = pcm16_reservation_bounds(quantities, seconds)
                product_units = seconds * 1000
            snapshot, amounts = self._reservation_price(
                operation.feature, profile, limits, quantities, product_units, now
            )
            subject = await db.get(UsageSubject, operation.subject_id)
            hold_capacity = operation.capacity_state == "active" and not defer_capacity
            if hold_capacity:
                if (
                    subject.active_attempts >= self.capacity.user_attempts
                    or global_subject.active_attempts >= self.capacity.global_attempts
                ):
                    raise usage_error("concurrency_limited", feature=operation.feature)
                subject.active_attempts += 1
                global_subject.active_attempts += 1
            attempt = UsageAttempt(
                id=uuid4().hex,
                operation_id=operation.id,
                attempt_key=attempt_key,
                profile_id=profile_id,
                state="reserved",
                capacity_held=hold_capacity,
                price_snapshot=snapshot.to_dict(),
                bounded_quantities=quantities,
                reserved_micro_usd=amounts["global"],
                settled_micro_usd=0,
                product_units=product_units,
                created_at=now,
                updated_at=now,
            )
            db.add(attempt)
            await db.flush()
            holds = []
            if profile.status != "local_zero":
                budgets = self.configuration.policy.budgets
                for scope, sid in (("global", "global"), ("user", subject.id)):
                    for period in ("daily", "monthly"):
                        ceiling = budget_micro_usd(
                            getattr(budgets, f"{scope}_{period}_usd")
                        )
                        if ceiling <= 0:
                            raise usage_error(
                                "temporarily_unavailable", feature=operation.feature
                            )
                        holds.append(
                            _Hold(
                                sid,
                                f"money:{period}",
                                "micro_usd",
                                period,
                                ceiling,
                                amounts[scope],
                                "money",
                            )
                        )
            if limits.unit != "actions":
                if product_units <= 0:
                    raise usage_error(
                        "temporarily_unavailable", feature=operation.feature
                    )
                periods = (
                    ("weekly",) if limits.weekly is not None else ("daily", "monthly")
                )
                for period in periods:
                    holds.append(
                        _Hold(
                            subject.id,
                            f"{operation.feature}:{period}",
                            limits.unit,
                            period,
                            getattr(limits, period),
                            product_units,
                            "product",
                            grace=limits.weekly_grace,
                        )
                    )
            await self._hold_all(db, operation, attempt, holds, now)
            return Attempt(
                attempt.id,
                attempt.state,
                True,
                snapshot,
                amounts["global"],
                product_units,
                caption_available,
            )

    def offered_profiles(self, feature):
        """Pure configuration eligibility for safe discovery; no provider probe."""
        from app.services.usage.pricing import snapshot_price, PricingError

        try:
            limits = self._feature(feature)
        except ApplicationError:
            return ()
        offered = []
        for pid in limits.profile_ids:
            profile = self.configuration.profile(pid)
            if profile.status != "local_zero" and (
                feature not in self.enabled_features or not self.paid_enabled
            ):
                continue
            try:
                snapshot_price(
                    profile,
                    self.configuration.fx,
                    now=self.clock(),
                    catalog_version=self.configuration.catalog.version,
                    bundle_hash=self.configuration.content_hash,
                )
            except PricingError:
                continue
            offered.append(profile)
        return tuple(offered)

    async def record_provider_reference(self, attempt_id: str, reference: str):
        if not isinstance(reference, str) or not reference or len(reference) > 255:
            raise usage_error("operation_conflict")
        async with self._transaction() as (db, _global_subject):
            attempt = await db.get(UsageAttempt, attempt_id)
            if attempt is None or attempt.state not in {
                "submission_started",
                "uncertain",
            }:
                raise usage_error("operation_conflict")
            if attempt.provider_request_id not in {None, reference}:
                raise usage_error("operation_conflict")
            attempt.provider_request_id = reference
            attempt.updated_at = self.clock()

    async def start(self, attempt_id: str, *, timeout_seconds=None):
        """Persist possible submission BEFORE I/O. Only one owner may submit."""
        if timeout_seconds is not None and (
            type(timeout_seconds) is not int or not 1 <= timeout_seconds <= 86400
        ):
            raise usage_error("operation_conflict")
        async with self._transaction(admission=True) as (db, global_subject):
            attempt = await db.get(UsageAttempt, attempt_id)
            if attempt is None or attempt.state != "reserved":
                raise usage_error("operation_conflict")
            operation = await db.get(UsageOperation, attempt.operation_id)
            if operation.capacity_state != "active":
                raise usage_error("operation_conflict")
            limits = self._feature(operation.feature)
            await self._eligible(db, operation.subject_id)
            if attempt.profile_id not in limits.profile_ids or await db.get(
                UsagePause, attempt.profile_id
            ):
                raise usage_error("temporarily_unavailable")
            profile = self.configuration.profile(attempt.profile_id)
            if profile.status != "local_zero" and (
                not self.paid_enabled or operation.feature not in self.enabled_features
            ):
                raise usage_error("temporarily_unavailable")
            # A freshly activated worker must not adopt an old revision's product
            # holds or transport binding. Static configurations retain repricing.
            try:
                if (
                    self.admission_guard is not None
                    and attempt.price_snapshot["bundle_hash"]
                    != self.configuration.content_hash
                ):
                    raise usage_error(
                        "temporarily_unavailable", feature=operation.feature
                    )
                snapshot, amounts = self._reservation_price(
                    operation.feature,
                    profile,
                    limits,
                    attempt.bounded_quantities,
                    attempt.product_units,
                    self.clock(),
                )
                await self._resize_money_holds(db, attempt, operation, amounts)
                attempt.price_snapshot = snapshot.to_dict()
            except ApplicationError as exc:
                await self._cancel_reserved(db, attempt, operation, global_subject)
                denial = exc
            else:
                if not attempt.capacity_held:
                    subject = await db.get(UsageSubject, operation.subject_id)
                    if (
                        subject.active_attempts >= self.capacity.user_attempts
                        or global_subject.active_attempts
                        >= self.capacity.global_attempts
                    ):
                        raise usage_error("concurrency_limited")
                    subject.active_attempts += 1
                    global_subject.active_attempts += 1
                    attempt.capacity_held = True
                attempt.state = "submission_started"
                attempt.updated_at = self.clock()
                attempt.submission_deadline = self.clock() + timedelta(
                    seconds=timeout_seconds or self.submission_timeout_seconds
                )
                if not operation.action_consumed:
                    await self._settle_allocations(db, operation.id, None, "action", 1)
                    operation.action_consumed = True
                # The marker may have moved while eligibility and funding awaited
                # SQL. Roll back the entire start before handing off to the adapter.
                self.require_current_policy()
                return
        # Commit cancellation before surfacing a failed reprice to the owner.
        raise denial

    async def extend_caption(self, attempt_id: str, target_seconds: int) -> int:
        """Fund a cumulative PCM target on the original task, never a new submission."""
        async with self._transaction(admission=True) as (db, _):
            now = self.clock()
            attempt = await db.get(UsageAttempt, attempt_id)
            if (
                attempt is None
                or attempt.state != "submission_started"
                or not attempt.capacity_held
                or attempt.observed_quantities is not None
                or attempt.submission_deadline is None
                or attempt.submission_deadline <= now
                or type(target_seconds) is not int
                or target_seconds <= 0
            ):
                raise usage_error("operation_conflict")
            operation = await db.get(UsageOperation, attempt.operation_id)
            feature = operation.feature
            if feature != "realtime_captions" or operation.capacity_state != "active":
                raise usage_error("operation_conflict")
            limits = self._feature(feature)
            await self._eligible(db, operation.subject_id)
            if (
                not self.paid_enabled
                or attempt.profile_id not in limits.profile_ids
                or await db.get(UsagePause, attempt.profile_id)
            ):
                raise usage_error("temporarily_unavailable", feature=feature)
            profile = self.configuration.profile(attempt.profile_id)
            if (
                profile.binding.provider != "fun_asr"
                or profile.usage_contract != "pcm16_duration_v1"
                or set(attempt.bounded_quantities) != {"audio_seconds"}
                or target_seconds
                > min(
                    limits.max_duration_seconds or 0,
                    (limits.max_input_units or 0) // 1000,
                )
            ):
                raise usage_error("operation_conflict")
            # The existing allocations belong to the original UTC windows. Never
            # fund more work from yesterday's buckets or split a task across days.
            if attempt.created_at.date() != now.date():
                raise usage_error("quota_exhausted", feature=feature)
            funded = attempt.product_units // 1000
            if target_seconds <= funded:
                return funded
            available = await self._remaining_caption_seconds(
                db, operation, limits, now
            )
            seconds = min(target_seconds, funded + available)
            quantities = {"audio_seconds": seconds}
            # Apply minima, FX and rounding once to the entire task, then change
            # only the delta in the four money buckets and two product buckets.
            snapshot, amounts = self._reservation_price(
                feature, profile, limits, quantities, seconds * 1000, now
            )
            if snapshot.to_dict() != attempt.price_snapshot:
                raise usage_error("temporarily_unavailable", feature=feature)
            await self._resize_money_holds(db, attempt, operation, amounts)
            for reservation in await db.scalars(
                sa.select(UsageReservation).where(
                    UsageReservation.attempt_id == attempt.id,
                    UsageReservation.kind == "product",
                )
            ):
                bucket = await db.get(UsageBucket, reservation.bucket_id)
                bucket.reserved += (seconds - funded) * 1000
                reservation.reserved = seconds * 1000
            attempt.product_units = seconds * 1000
            attempt.bounded_quantities = quantities
            attempt.updated_at = now
            self.require_current_policy()
            return seconds

    async def _resize_money_holds(self, db, attempt, operation, amounts):
        reservations = list(
            await db.scalars(
                sa.select(UsageReservation).where(
                    UsageReservation.attempt_id == attempt.id,
                    UsageReservation.kind == "money",
                )
            )
        )
        prepared, blocked = [], []
        for reservation in reservations:
            bucket = await db.get(UsageBucket, reservation.bucket_id)
            scope = "global" if bucket.subject_id == "global" else "user"
            amount = amounts[scope]
            prepared.append((reservation, bucket, amount))
            period = bucket.meter.split(":")[1]
            ceiling = budget_micro_usd(
                getattr(self.configuration.policy.budgets, f"{scope}_{period}_usd")
            )
            if (
                ceiling <= 0
                or bucket.used + bucket.reserved - reservation.reserved + amount
                > ceiling
            ):
                blocked.append(bucket)
        if blocked:
            await self._reject_limits(db, operation, blocked, self.clock())
        for reservation, bucket, amount in prepared:
            bucket.reserved += amount - reservation.reserved
            reservation.reserved = amount
        attempt.reserved_micro_usd = amounts["global"]

    async def _settle_allocations(
        self, db, operation_id, attempt_id, kind, target, *, final=True
    ):
        await db.flush()
        query = sa.select(UsageReservation).where(
            UsageReservation.operation_id == operation_id, UsageReservation.kind == kind
        )
        query = query.where(UsageReservation.attempt_id == attempt_id)
        for reservation in list(await db.scalars(query)):
            bucket = await db.get(UsageBucket, reservation.bucket_id)
            # Each scope can have its own original hold; a partial receipt must
            # never expand an estimated user hold to the global provider bound.
            delta = target - reservation.settled
            remaining = 0 if final else max(0, reservation.reserved - delta)
            if not 0 <= bucket.used + delta <= MAX_I64:
                raise usage_error("operation_conflict")
            bucket.reserved += remaining - reservation.reserved
            bucket.used += delta
            reservation.reserved = remaining
            reservation.settled = target

    async def settle(
        self,
        attempt_id: str,
        *,
        quantities: dict,
        evidence="provider_reported",
        provider_request_id: str | None = None,
        product_units: int | None = None,
        final: bool = True,
        receipt_key: str | None = None,
        reconcile: bool = False,
    ):
        if product_units is not None and (
            type(product_units) is not int or not 0 <= product_units <= MAX_I64
        ):
            raise usage_error("operation_conflict")
        if evidence not in {
            "provider_reported",
            "estimated",
            "invoice_adjusted",
            "provider_confirmed_zero",
            "authoritative_duration",
        } or (reconcile and (not final or not receipt_key)):
            raise usage_error("operation_conflict")
        async with self._transaction() as (db, global_subject):
            attempt = await db.get(UsageAttempt, attempt_id)
            if attempt is None or attempt.state not in {
                "submission_started",
                "uncertain",
                "settled",
            }:
                raise usage_error("operation_conflict")
            publisher_receipt = (
                attempt.price_snapshot["profile"].get("usage_contract")
                == FUN_ASR_PUBLISHER_USAGE_CONTRACT
            )
            # RSS is an admission estimate, never the quota side of a receipt.
            # A verified invoice may exceed it without exceeding the money hold.
            if publisher_receipt and (
                product_units is None or not final or evidence == "estimated"
            ):
                raise usage_error("operation_conflict")
            if reconcile:
                payload = {
                    "quantities": quantities,
                    "product_units": product_units,
                    "evidence": evidence,
                }
                payload_hash = content_hash(payload)
                receipt_hash = content_hash(receipt_key)
                existing = await db.scalar(
                    sa.select(UsageAdjustment).where(
                        UsageAdjustment.attempt_id == attempt.id,
                        UsageAdjustment.receipt_hash == receipt_hash,
                    )
                )
                if existing:
                    if existing.payload_hash != payload_hash:
                        raise usage_error("operation_conflict")
                    return existing.corrected_cost["micro_usd"]
                # A verified final receipt may also resolve a lost response.
                # Never let an estimate or a still-running submission release it.
                if attempt.state != "settled" and (
                    attempt.state != "uncertain" or evidence == "estimated"
                ):
                    raise usage_error("operation_conflict")
            elif attempt.state == "settled":
                if attempt.observed_quantities != quantities:
                    raise usage_error("operation_conflict")
                if publisher_receipt:
                    settled_units = await db.scalar(
                        sa.select(UsageReservation.settled)
                        .where(
                            UsageReservation.attempt_id == attempt.id,
                            UsageReservation.kind == "product",
                        )
                        .limit(1)
                    )
                    if settled_units != product_units:
                        raise usage_error("operation_conflict")
                return attempt.settled_micro_usd
            elif attempt.observed_quantities and any(
                quantities.get(k, 0) < v for k, v in attempt.observed_quantities.items()
            ):
                raise usage_error("operation_conflict")
            cost = calculate_cost(
                PriceSnapshot.from_dict(attempt.price_snapshot), quantities
            )
            operation = await db.get(UsageOperation, attempt.operation_id)
            await self._settle_allocations(
                db,
                operation.id,
                attempt.id,
                "money",
                cost.micro_usd,
                final=final,
            )
            units = attempt.product_units if product_units is None else product_units
            await self._settle_allocations(
                db,
                operation.id,
                attempt.id,
                "product",
                units,
                final=final,
            )
            if reconcile:
                db.add(
                    UsageAdjustment(
                        id=uuid4().hex,
                        attempt_id=attempt.id,
                        receipt_hash=receipt_hash,
                        payload_hash=payload_hash,
                        # No prior receipt is different from a zero-cost receipt.
                        previous_cost=attempt.observed_cost or {},
                        corrected_cost=cost.to_dict(),
                        evidence=evidence,
                        created_at=self.clock(),
                    )
                )
            if final:
                attempt.state = "settled"
            attempt.observed_quantities = quantities
            attempt.observed_cost = cost.to_dict()
            attempt.settled_micro_usd = cost.micro_usd
            attempt.evidence = evidence
            attempt.provider_request_id = (
                provider_request_id or attempt.provider_request_id
            )
            attempt.updated_at = self.clock()
            if final:
                await self._release_attempt(db, attempt, operation, global_subject)
            if publisher_receipt and units > attempt.product_units:
                logger.info(
                    "usage.publisher_duration_estimate_exceeded attempt_id=%s",
                    attempt.id,
                )
            if cost.micro_usd > attempt.reserved_micro_usd or (
                units > attempt.product_units and not publisher_receipt
            ):
                await db.execute(
                    insert_for_session(db, UsagePause)
                    .values(
                        profile_id=attempt.profile_id,
                        reason="reservation_exceeded",
                        created_at=self.clock(),
                    )
                    .on_conflict_do_nothing(index_elements=["profile_id"])
                )
            return cost.micro_usd

    async def uncertain(
        self, attempt_id: str, *, provider_request_id=None, terminated=False
    ):
        async with self._transaction() as (db, global_subject):
            attempt = await db.get(UsageAttempt, attempt_id)
            if attempt is None or attempt.state not in {
                "submission_started",
                "uncertain",
            }:
                return
            attempt.state = "uncertain"
            attempt.provider_request_id = (
                provider_request_id or attempt.provider_request_id
            )
            attempt.updated_at = self.clock()
            operation = await db.get(UsageOperation, attempt.operation_id)
            operation.state = "uncertain"
            if terminated:
                await self._release_attempt(db, attempt, operation, global_subject)

    async def cancel_unsubmitted(self, attempt_id: str, *, before_handoff=False):
        """Only the dispatch owner can prove no potentially billable handoff occurred."""
        async with self._transaction() as (db, global_subject):
            attempt = await db.get(UsageAttempt, attempt_id)
            if attempt is None or attempt.state == "cancelled":
                return
            operation = await db.get(UsageOperation, attempt.operation_id)
            if before_handoff and attempt.state == "submission_started":
                if (
                    attempt.provider_request_id
                    or attempt.observed_quantities is not None
                ):
                    raise usage_error("operation_conflict")
                # Actions are per operation. A fallback may never refund another
                # attempt's submission, even when its result is still unknown.
                sibling = await db.scalar(
                    sa.select(UsageAttempt.id)
                    .where(
                        UsageAttempt.operation_id == operation.id,
                        UsageAttempt.id != attempt.id,
                        UsageAttempt.state.not_in(("reserved", "cancelled")),
                    )
                    .limit(1)
                )
                if not sibling and operation.action_consumed:
                    await self._settle_allocations(db, operation.id, None, "action", 0)
                    operation.action_consumed = False
            elif attempt.state != "reserved":
                raise usage_error("operation_conflict")
            await self._cancel_reserved(db, attempt, operation, global_subject)

    async def _cancel_reserved(self, db, attempt, operation, global_subject):
        for kind in ("money", "product"):
            await self._settle_allocations(db, operation.id, attempt.id, kind, 0)
        attempt.state = "cancelled"
        await self._release_attempt(db, attempt, operation, global_subject)

    async def _release_attempt(self, db, attempt, operation, global_subject):
        if attempt.capacity_held:
            subject = await db.get(UsageSubject, operation.subject_id)
            subject.active_attempts -= 1
            global_subject.active_attempts -= 1
            attempt.capacity_held = False

    async def cancel_unsubmitted_operation(
        self, account_key: str, operation_id: str
    ) -> bool:
        """Cancel remaining unsubmitted work; never release unknown remote work."""
        if not str(account_key).isdecimal():
            raise usage_error("operation_conflict")
        async with self._transaction() as (db, global_subject):
            _user, subject = await self._account(db, str(int(account_key)))
            operation = await db.get(UsageOperation, operation_id)
            if operation is None or operation.subject_id != subject.id:
                raise usage_error("operation_conflict")
            if operation.capacity_state == "released":
                return operation.state == "cancelled"
            attempts = list(
                await db.scalars(
                    sa.select(UsageAttempt).where(
                        UsageAttempt.operation_id == operation.id
                    )
                )
            )
            if any(
                attempt.state in {"submission_started", "uncertain"}
                for attempt in attempts
            ):
                raise usage_error("operation_conflict", feature=operation.feature)
            if any(
                attempt.state not in {"reserved", "cancelled", "settled"}
                for attempt in attempts
            ):
                raise usage_error("operation_conflict", feature=operation.feature)
            for attempt in attempts:
                if attempt.state == "reserved":
                    await self._cancel_reserved(db, attempt, operation, global_subject)
            if operation.capacity_state == "active":
                subject.active_operations -= 1
                global_subject.active_operations -= 1
                if operation.voice:
                    subject.active_voice -= 1
                    global_subject.active_voice -= 1
            else:
                subject.queued_jobs -= 1
            operation.capacity_state = "released"
            operation.state = "cancelled"
            operation.updated_at = self.clock()
            if not operation.action_consumed:
                await self._settle_allocations(db, operation.id, None, "action", 0)
            return True

    async def finish(
        self,
        operation_id: str,
        *,
        result_ref: str | None = None,
        only_if_idle: bool = False,
    ):
        async with self._transaction() as (db, global_subject):
            operation = await db.get(UsageOperation, operation_id)
            if operation is None or (
                operation.capacity_state == "released"
                and operation.state != "uncertain"
            ):
                return
            attempts = list(
                await db.scalars(
                    sa.select(UsageAttempt).where(
                        UsageAttempt.operation_id == operation.id
                    )
                )
            )
            if any(
                a.state in {"reserved", "submission_started"} or a.capacity_held
                for a in attempts
            ):
                if only_if_idle:
                    return
                raise usage_error("operation_conflict")
            unresolved = any(a.state == "uncertain" for a in attempts)
            if operation.capacity_state == "released":
                # Termination can be known before the final charge arrives.
                if not unresolved:
                    operation.state = "complete"
                    operation.updated_at = self.clock()
                return
            subject = await db.get(UsageSubject, operation.subject_id)
            if operation.capacity_state == "active":
                subject.active_operations -= 1
                global_subject.active_operations -= 1
                if operation.voice:
                    subject.active_voice -= 1
                    global_subject.active_voice -= 1
            else:
                subject.queued_jobs -= 1
            operation.capacity_state = "released"
            operation.state = "uncertain" if unresolved else "complete"
            operation.result_ref = result_ref
            operation.updated_at = self.clock()
            if not operation.action_consumed:
                await self._settle_allocations(db, operation.id, None, "action", 0)

    async def recover(self):
        """Persist crash uncertainty, preserving money and unknown live capacity."""
        async with self._transaction() as (db, global_subject):
            cutoff = self.clock() - timedelta(days=1)
            stale = list(
                await db.scalars(
                    sa.select(UsageAttempt).where(
                        UsageAttempt.state == "reserved",
                        UsageAttempt.updated_at <= cutoff,
                    )
                )
            )
            for attempt in stale:
                operation = await db.get(UsageOperation, attempt.operation_id)
                await self._cancel_reserved(db, attempt, operation, global_subject)
            # A stale parent with no submitted work can be retired atomically.
            # Any old live caller now fails the state check before a provider start.
            orphaned = list(
                await db.scalars(
                    sa.select(UsageOperation).where(
                        UsageOperation.capacity_state != "released",
                        UsageOperation.updated_at <= cutoff,
                    )
                )
            )
            for operation in orphaned:
                unfinished = await db.scalar(
                    sa.select(sa.func.count())
                    .select_from(UsageAttempt)
                    .where(
                        UsageAttempt.operation_id == operation.id,
                        sa.or_(
                            UsageAttempt.state.in_(["reserved", "submission_started"]),
                            UsageAttempt.capacity_held.is_(True),
                        ),
                    )
                )
                if unfinished:
                    continue
                subject = await db.get(UsageSubject, operation.subject_id)
                if operation.capacity_state == "active":
                    subject.active_operations -= 1
                    global_subject.active_operations -= 1
                    if operation.voice:
                        subject.active_voice -= 1
                        global_subject.active_voice -= 1
                else:
                    subject.queued_jobs -= 1
                operation.capacity_state = "released"
                uncertain_count = await db.scalar(
                    sa.select(sa.func.count())
                    .select_from(UsageAttempt)
                    .where(
                        UsageAttempt.operation_id == operation.id,
                        UsageAttempt.state == "uncertain",
                    )
                )
                operation.state = "uncertain" if uncertain_count else "complete"
                if not operation.action_consumed:
                    await self._settle_allocations(db, operation.id, None, "action", 0)
            attempts = list(
                await db.scalars(
                    sa.select(UsageAttempt).where(
                        UsageAttempt.state == "submission_started",
                        UsageAttempt.submission_deadline <= self.clock(),
                    )
                )
            )
            for attempt in attempts:
                attempt.state = "uncertain"
                operation = await db.get(UsageOperation, attempt.operation_id)
                operation.state = "uncertain"
            return len(attempts)

    async def pending(self):
        async with self.sessions() as db:
            rows = await db.scalars(
                sa.select(UsageAttempt).where(UsageAttempt.state == "uncertain")
            )
            return [
                {
                    "attempt_id": a.id,
                    "profile_id": a.profile_id,
                    "provider_request_id": a.provider_request_id,
                    "reserved_micro_usd": a.reserved_micro_usd,
                }
                for a in rows
            ]


def request_fingerprint(feature: str, value: object) -> str:
    return content_hash({"feature": feature, "input": value})
