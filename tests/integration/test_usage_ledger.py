"""Real SQL state/lock tests on portable SQLite and opt-in PostgreSQL."""

import asyncio
from datetime import timedelta
from uuid import uuid4

import pytest
import sqlalchemy as sa
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db.pragmas import install_sqlite_pragmas
from app.db.usage_v1 import upgrade_usage_v1
from app.models.auth.user_orm import AuthRetryLimit, User
from app.models.core.managed_storage_orm import ManagedObject
from app.models.usage.orm import (
    UsageAccount,
    UsageAdjustment,
    UsageAttempt,
    UsageBucket,
    UsageOperation,
    UsagePause,
    UsageSubject,
)
from app.services.core.observability import ApplicationError
from app.services.usage.service import UsageService, request_fingerprint
from tests.helpers.postgres import postgres_test_url
from tests.helpers.usage import TEST_NOW, usage_config

pytestmark = [pytest.mark.integration, pytest.mark.asyncio(loop_scope="session")]
BOUND = {"uncached_input_tokens": 1000, "cached_input_tokens": 0, "output_tokens": 500}
ACTUAL = {
    "uncached_input_tokens": 200,
    "cached_input_tokens": 800,
    "output_tokens": 300,
}


@pytest.fixture(params=["sqlite", pytest.param("postgres", marks=pytest.mark.postgres)])
async def ledger(request, tmp_path):
    schema = "usage_test_" + uuid4().hex
    admin = None
    if request.param == "postgres":
        url = make_url(postgres_test_url())
        assert url.get_backend_name() == "postgresql"
        assert url.host in {"127.0.0.1", "localhost", "::1"}
        assert "test" in url.database or "rehearsal" in url.database
        admin = create_async_engine(url)
        async with admin.begin() as connection:
            await connection.execute(sa.text(f'CREATE SCHEMA "{schema}"'))
        engine = create_async_engine(
            url,
            pool_size=4,
            max_overflow=0,
            connect_args={"server_settings": {"search_path": schema}},
        )
    else:
        url = f"sqlite+aiosqlite:///{(tmp_path / 'ledger.db').as_posix()}"
        engine = create_async_engine(url, pool_size=4, max_overflow=0)
        install_sqlite_pragmas(engine, database_url=url)
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    try:
        async with engine.begin() as connection:
            await connection.run_sync(ManagedObject.__table__.create)
            await connection.run_sync(User.__table__.create)
            await connection.run_sync(AuthRetryLimit.__table__.create)
            # Exercise the frozen migration schema using runtime ORM operations.
            await connection.run_sync(upgrade_usage_v1)
        async with sessions() as db:
            db.add_all(
                [
                    User(
                        id=i,
                        email=f"usage-{i}@example.invalid",
                        hashed_password="test-placeholder",
                        is_active=True,
                        is_verified=True,
                    )
                    for i in (1, 2)
                ]
            )
            await db.commit()
        service = UsageService(
            sessions,
            usage_config(),
            enabled_features=["text_ai"],
            paid_enabled=True,
            clock=lambda: TEST_NOW,
        )
        yield service, sessions, engine
    finally:
        await engine.dispose()
        if admin:
            async with admin.begin() as connection:
                await connection.execute(sa.text(f'DROP SCHEMA "{schema}" CASCADE'))
            await admin.dispose()


async def begin(service, key="one", owner="1", fingerprint="same"):
    return await service.begin(
        account_key=owner,
        feature="text_ai",
        idempotency_key=key,
        fingerprint=request_fingerprint("text_ai", fingerprint),
    )


async def reserve(service, operation, key="1"):
    return await service.reserve(
        operation.id, attempt_key=key, profile_id="test_text", quantities=BOUND
    )


async def test_combined_product_windows_report_monthly_reset(ledger):
    service, _sessions, _engine = ledger
    policy = service.configuration.policy
    limits = policy.features["text_ai"].model_copy(update={"daily": 1, "monthly": 1})
    service.configuration = type(service.configuration)(
        service.configuration.catalog,
        service.configuration.fx,
        policy.model_copy(update={"features": {"text_ai": limits}}),
        "both-product-windows",
    )
    operation = await begin(service)
    attempt = await reserve(service, operation)
    await service.start(attempt.id)
    await service.settle(attempt.id, quantities=ACTUAL)
    await service.finish(operation.id)
    with pytest.raises(ApplicationError) as rejected:
        await begin(service, "next-action")
    assert rejected.value.code == "usage.quota_exhausted"
    assert rejected.value.safe_params["reset_at"].startswith("2026-11-01T00:00:00")


async def test_money_reset_uses_all_windows_and_omits_unknown_recovery(ledger):
    service, _sessions, _engine = ledger
    service.configuration = usage_config(budget="1", user_budget="0.0009")
    first = await begin(service)
    attempt = await reserve(service, first)
    await service.start(attempt.id)
    second = await begin(service, "second-action")
    with pytest.raises(ApplicationError) as pending:
        await reserve(service, second)
    assert "reset_at" not in pending.value.safe_params
    await service.settle(attempt.id, quantities=ACTUAL)
    await service.finish(first.id)
    with pytest.raises(ApplicationError) as known:
        await reserve(service, second)
    assert known.value.safe_params["reset_at"].startswith("2026-11-01T00:00:00")
    # The same constraint at application scope cannot promise a user reset.
    service.configuration = usage_config(budget="0.0009", user_budget="1")
    with pytest.raises(ApplicationError) as global_limit:
        await reserve(service, second)
    assert "reset_at" not in global_limit.value.safe_params


async def test_concurrent_idempotency_claim_has_one_owner_and_conflicting_input_fails(
    ledger,
):
    service, sessions, _ = ledger
    results = await asyncio.gather(*(begin(service) for _ in range(5)))
    assert len({result.id for result in results}) == 1
    assert sum(result.created for result in results) == 1
    with pytest.raises(ApplicationError) as conflict:
        await begin(service, fingerprint="changed")
    assert conflict.value.code == "usage.operation_conflict"
    async with sessions() as db:
        assert (
            await db.scalar(sa.select(sa.func.count()).select_from(UsageOperation)) == 1
        )
        buckets = list(
            await db.scalars(
                sa.select(UsageBucket).where(UsageBucket.meter.like("text_ai:%"))
            )
        )
        assert sorted((bucket.used, bucket.reserved) for bucket in buckets) == [
            (0, 1),
            (0, 1),
            (1, 0),
        ]


async def test_two_accounts_compete_for_final_global_budget_and_release_exactly_once(
    ledger,
):
    service, sessions, engine = ledger
    operations = await asyncio.gather(
        begin(service, owner="1"), begin(service, owner="2")
    )
    outcomes = await asyncio.gather(
        *(reserve(service, operation) for operation in operations),
        return_exceptions=True,
    )
    admitted = [
        outcome for outcome in outcomes if not isinstance(outcome, BaseException)
    ]
    denied = [outcome for outcome in outcomes if isinstance(outcome, ApplicationError)]
    assert len(admitted) == len(denied) == 1
    attempt = admitted[0]
    assert attempt.reserved_micro_usd == 900
    await service.start(attempt.id)
    assert engine.pool.checkedout() == 0  # No SQL connection crosses provider I/O.
    costs = await asyncio.gather(
        *(service.settle(attempt.id, quantities=ACTUAL) for _ in range(3))
    )
    assert costs == [425, 425, 425]
    async with sessions() as db:
        money = list(
            await db.scalars(
                sa.select(UsageBucket).where(UsageBucket.meter.like("money:%"))
            )
        )
        assert len(money) == 4
        assert all((bucket.used, bucket.reserved) == (425, 0) for bucket in money)
        assert (
            await db.scalar(sa.select(sa.func.count()).select_from(UsageAttempt)) == 1
        )


async def test_same_account_competes_and_each_retry_needs_extra_money_not_an_action(
    ledger,
):
    service, sessions, _ = ledger
    operation = await begin(service)
    attempt = await reserve(service, operation)
    await service.start(attempt.id)
    await service.uncertain(attempt.id, terminated=True)
    with pytest.raises(ApplicationError):
        await reserve(service, operation, key="retry")
    await service.settle(attempt.id, quantities=ACTUAL)
    retry = await service.reserve(
        operation.id,
        attempt_key="retry",
        profile_id="test_text",
        quantities={
            "uncached_input_tokens": 1000,
            "cached_input_tokens": 0,
            "output_tokens": 100,
        },
    )
    await service.start(retry.id)
    await service.settle(
        retry.id,
        quantities={
            "uncached_input_tokens": 0,
            "cached_input_tokens": 0,
            "output_tokens": 0,
        },
    )
    await service.finish(operation.id)
    async with sessions() as db:
        action = await db.scalar(
            sa.select(UsageBucket).where(UsageBucket.meter == "text_ai:daily")
        )
        assert (action.used, action.reserved) == (1, 0)
        subjects = list(await db.scalars(sa.select(UsageSubject)))
        assert all(
            subject.active_operations == subject.active_attempts == 0
            for subject in subjects
        )


async def test_cancel_before_handoff_cannot_refund_another_submission(ledger):
    service, sessions, _ = ledger
    operation = await begin(service)
    first = await reserve(service, operation)
    await service.start(first.id)
    await service.settle(first.id, quantities=ACTUAL)
    retry = await service.reserve(
        operation.id,
        attempt_key="retry",
        profile_id="test_text",
        quantities={**BOUND, "output_tokens": 100},
    )
    await service.start(retry.id)
    await service.cancel_unsubmitted(retry.id, before_handoff=True)
    await service.finish(operation.id)
    async with sessions() as db:
        action = await db.scalar(
            sa.select(UsageBucket).where(UsageBucket.meter == "text_ai:daily")
        )
        assert (action.used, action.reserved) == (1, 0)


async def test_unknown_outcome_survives_restart_reset_and_account_mapping_erasure(
    ledger,
):
    service, sessions, _ = ledger
    operation = await begin(service)
    attempt = await reserve(service, operation)
    await service.start(attempt.id)
    assert await service.recover() == 0  # Another live worker is not a crash.
    restarted = UsageService(
        sessions,
        service.configuration,
        enabled_features=["text_ai"],
        paid_enabled=True,
        clock=lambda: TEST_NOW + timedelta(days=2),
    )
    assert await restarted.recover() == 1
    assert (await begin(restarted)).created is False
    async with sessions() as db:
        await db.execute(sa.delete(UsageAccount).where(UsageAccount.account_key == "1"))
        await db.commit()
    # Reconciliation retains all original windows and does not need a live account.
    assert await restarted.settle(attempt.id, quantities=ACTUAL) == 425
    await restarted.finish(operation.id)
    async with sessions() as db:
        money = list(
            await db.scalars(
                sa.select(UsageBucket).where(UsageBucket.meter.like("money:%"))
            )
        )
        assert all(bucket.period_start <= TEST_NOW for bucket in money)
        assert all((bucket.used, bucket.reserved) == (425, 0) for bucket in money)


async def test_queued_price_change_adjusts_before_submission_and_old_snapshot_stays(
    ledger,
):
    service, sessions, _ = ledger
    operation = await service.begin(
        account_key="1",
        feature="text_ai",
        idempotency_key="queued",
        fingerprint="safe-hash",
        queued=True,
    )
    attempt = await reserve(service, operation)
    changed = UsageService(
        sessions,
        usage_config(budget="0.01", rate="0.40", version="test-v2"),
        enabled_features=["text_ai"],
        paid_enabled=True,
        clock=lambda: TEST_NOW,
    )
    await changed.dispatch(operation.id)
    await changed.start(attempt.id)
    async with sessions() as db:
        row = await db.get(UsageAttempt, attempt.id)
        assert row.reserved_micro_usd == 1000
        assert row.price_snapshot["catalog_version"] == "test-v2"
    # Settlement by a process with another current catalog uses the stored snapshot.
    assert await service.settle(attempt.id, quantities=ACTUAL) == 445


async def test_cancel_before_submission_unverified_and_disabled_make_no_charge(
    ledger, monkeypatch
):
    service, sessions, _ = ledger
    operation = await begin(service)
    attempt = await reserve(service, operation)
    await service.cancel_unsubmitted(attempt.id)
    await service.finish(operation.id)
    async with sessions() as db:
        user = await db.get(User, 2)
        user.is_verified = False
        await db.commit()
    with pytest.raises(ApplicationError) as denied:
        await begin(service, owner="2")
    assert denied.value.status_code == 403

    # Exercise the actual verification seam, not an administrative verified flag.
    from pydantic import SecretStr
    from app.config import settings
    from app.services.core.email_verification import EmailVerification

    monkeypatch.setattr(settings, "AUTH_EMAIL_VERIFICATION_ENABLED", True)
    monkeypatch.setattr(settings, "AUTH_EMAIL_FROM", "no-reply@example.com")
    monkeypatch.setattr(settings, "RESEND_API_KEY", SecretStr("re_synthetic"))
    monkeypatch.setattr(settings, "SECRET_KEY", "synthetic-verification-secret")
    codes = []

    async def deliver(_email, code, _nonce):
        codes.append(code)

    verification = EmailVerification(sessions, sender=deliver)
    await verification.send(2, 0)
    await verification.confirm(2, 0, codes[0])
    admitted = await begin(service, owner="2", key="verified")
    await service.finish(admitted.id)
    service.enabled_features = frozenset()
    with pytest.raises(ApplicationError) as disabled:
        await begin(service, key="disabled")
    assert disabled.value.expected is True
    async with sessions() as db:
        assert all(
            bucket.used == bucket.reserved == 0
            for bucket in await db.scalars(
                sa.select(UsageBucket).where(UsageBucket.meter == "text_ai:daily")
            )
        )


async def test_cost_overrun_records_full_charge_and_pauses_profile(ledger):
    service, sessions, _ = ledger
    operation = await begin(service)
    attempt = await reserve(service, operation)
    await service.start(attempt.id)
    full = {
        "uncached_input_tokens": 1000,
        "cached_input_tokens": 0,
        "output_tokens": 2000,
    }
    assert await service.settle(attempt.id, quantities=full) == 2700
    async with sessions() as db:
        assert await db.get(UsagePause, "test_text") is not None
        row = await db.get(UsageAttempt, attempt.id)
        assert row.settled_micro_usd == 2700
    with pytest.raises(ApplicationError):
        await reserve(service, operation, key="blocked")


async def test_same_account_parallel_requests_share_user_money_across_clients(ledger):
    service, _, _ = ledger
    # 1,000 input + 500 output at the fixed rates cost 8 cents. Each client
    # fits the 10-cent balance alone, but both cannot hold it at once.
    service.configuration = usage_config(
        budget="1", user_budget="0.10", rate="79.40", estimated=True
    )
    operations = await asyncio.gather(
        begin(service, key="web"), begin(service, key="mobile")
    )
    with pytest.raises(ApplicationError):
        await service.reserve(
            operations[0].id,
            attempt_key="empty",
            profile_id="test_text",
            quantities=dict.fromkeys(BOUND, 0),
        )
    results = await asyncio.gather(
        *(reserve(service, op) for op in operations), return_exceptions=True
    )
    (attempt,) = [r for r in results if not isinstance(r, Exception)]
    (error,) = [r for r in results if isinstance(r, ApplicationError)]
    assert error.code == "usage.quota_exhausted"
    denied = operations[results.index(error)]
    assert attempt.reserved_micro_usd == 80_000
    await service.start(attempt.id)
    # The receipt costs 1.6 cents; the released balance now covers the other request.
    actual = {**BOUND, "uncached_input_tokens": 200, "output_tokens": 100}
    assert await service.settle(attempt.id, quantities=actual) == 16_000
    assert (await reserve(service, denied)).reserved_micro_usd == 80_000


async def test_cumulative_receipts_and_late_corrections_apply_only_delta(ledger):
    service, sessions, _ = ledger
    operation = await begin(service)
    attempt = await reserve(service, operation)
    await service.start(attempt.id)
    assert await service.settle(attempt.id, quantities=ACTUAL, final=False) == 425
    assert await service.settle(attempt.id, quantities=ACTUAL, final=False) == 425
    async with sessions() as db:
        money = list(
            await db.scalars(
                sa.select(UsageBucket).where(UsageBucket.meter.like("money:%"))
            )
        )
        assert all((b.used, b.reserved) == (425, 475) for b in money)
        assert (await db.get(UsageAttempt, attempt.id)).capacity_held
    await service.settle(attempt.id, quantities=ACTUAL)
    corrected = {**ACTUAL, "output_tokens": 400}
    assert (
        await service.settle(
            attempt.id,
            quantities=corrected,
            reconcile=True,
            receipt_key="invoice-test-1",
            evidence="invoice_adjusted",
        )
        == 545
    )
    assert (
        await service.settle(
            attempt.id,
            quantities=corrected,
            reconcile=True,
            receipt_key="invoice-test-1",
            evidence="invoice_adjusted",
        )
        == 545
    )
    with pytest.raises(ApplicationError):
        await service.settle(
            attempt.id,
            quantities=ACTUAL,
            reconcile=True,
            receipt_key="invoice-test-1",
            evidence="invoice_adjusted",
        )
    async with sessions() as db:
        money = list(
            await db.scalars(
                sa.select(UsageBucket).where(UsageBucket.meter.like("money:%"))
            )
        )
        assert all((b.used, b.reserved) == (545, 0) for b in money)
        assert (
            await db.scalar(sa.select(sa.func.count()).select_from(UsageAdjustment))
            == 1
        )
