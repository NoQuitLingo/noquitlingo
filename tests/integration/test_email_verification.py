# ruff: noqa: F811 -- shared real SQL fixture
"""Authenticated code redemption on real SQLite and opt-in PostgreSQL."""

import asyncio
from datetime import timedelta
from types import SimpleNamespace

import httpx

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from pydantic import SecretStr
import pytest
import pytest_asyncio
import sqlalchemy as sa
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.routers.core.auth import router
from app.app_factory import register_exception_handlers
from app.config import settings
from app.core.db import Base, get_async_session_factory, get_db
from app.core.datetime_utils import utc_now
from app.db.email_verification_v1 import (
    downgrade_email_verification_v1,
    upgrade_email_verification_v1,
)
from app.db.pragmas import install_sqlite_pragmas
from app.models.auth.user_orm import User, AuthRetryLimit
from app.models.core.managed_storage_orm import ManagedObject
from app.services.core.auth import create_token_pair
from app.services.core.email_verification import EmailVerification, verification_error
from app.services.core.observability import ApplicationError
from app.services.core import operations_health, registration_challenge
from tests.helpers.library_runtime import library_database  # noqa: F401

pytestmark = [pytest.mark.integration, pytest.mark.asyncio(loop_scope="function")]


@pytest.fixture
def mail_config(monkeypatch):
    monkeypatch.setattr(settings, "AUTH_EMAIL_VERIFICATION_ENABLED", True)
    monkeypatch.setattr(settings, "RESEND_API_KEY", SecretStr("re_synthetic_test_key"))
    monkeypatch.setattr(
        settings, "AUTH_EMAIL_FROM", "NoQuitLingo <no-reply@auth.example.com>"
    )
    monkeypatch.setattr(settings, "SECRET_KEY", "synthetic-email-test-secret-32-bytes")


async def seed(engine):
    async with engine.begin() as conn:
        await conn.run_sync(
            Base.metadata.create_all,
            tables=[ManagedObject.__table__, User.__table__, AuthRetryLimit.__table__],
        )
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    async with sessions() as db:
        users = [
            User(email=f"verify-{i}@example.com", hashed_password="test-only")
            for i in (1, 2)
        ]
        db.add_all(users)
        await db.commit()
        tokens = [create_token_pair(user)["access_token"] for user in users]
    return sessions, tokens


@pytest_asyncio.fixture(loop_scope="function")
async def verification(library_database, mail_config, monkeypatch):
    engine, _ = library_database
    sessions, tokens = await seed(engine)
    codes = iter([123456, 654321, 456789, 987654, 234567, 765432] * 4)
    monkeypatch.setattr(
        "app.services.core.email_verification.secrets.randbelow", lambda _: next(codes)
    )
    sent = []
    now = [utc_now()]

    async def sender(email, code, nonce):
        sent.append((email, code, nonce))

    owner = EmailVerification(sessions, sender=sender, clock=lambda: now[0])
    app = FastAPI()
    app.add_middleware(operations_health.OperationsAuthMiddleware)
    register_exception_handlers(app)
    app.include_router(router)
    from app.api.security.auth_deps import (
        get_current_user_id,
        get_current_asset_principal,
    )
    from fastapi import Depends

    @app.get("/learning")
    async def learning(user_id: str = Depends(get_current_user_id)):
        return {"user_id": user_id}

    @app.get("/learning-asset")
    async def asset(principal=Depends(get_current_asset_principal)):
        return {"user_id": principal.user_id}

    async def request_db():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_db] = request_db
    app.dependency_overrides[get_async_session_factory] = lambda: sessions
    from app.api.routers.core.auth import _email_verification

    from app.api.routers.core.auth import _auth_retry

    app.dependency_overrides[_email_verification] = lambda: owner
    app.dependency_overrides[_auth_retry] = lambda: owner.retries
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        yield owner, sessions, client, tokens, sent, now


def auth(tokens, index=0):
    return {"Authorization": f"Bearer {tokens[index]}"}


async def test_operational_outcomes_include_initial_delivery_and_exclude_noops(
    verification, library_database, monkeypatch
):
    from app.db.operations_schema import upgrade_operations
    from app.models.core.operations_orm import OperationsBucket

    owner, sessions, client, tokens, sent, now = verification
    engine, _ = library_database
    async with engine.begin() as connection:
        await connection.run_sync(upgrade_operations)
    monkeypatch.setattr(
        settings, "DATABASE_URL", "postgresql+asyncpg://test-only.invalid/operations"
    )
    monkeypatch.setattr(settings, "OPERATIONS_READ_KEY", SecretStr("k" * 48))
    monkeypatch.setattr(settings, "OPERATIONS_EXPECTED_PRODUCERS", 1)
    monkeypatch.setattr(settings, "OPERATIONS_SYNTHETIC_USER_ID", 0)
    monkeypatch.setattr(settings, "NOQUITLINGO_LOCAL_DATABASE_PATH", "")
    monkeypatch.setattr(settings, "NOQUITLINGO_LOCAL_PROFILE_ID", "")
    monkeypatch.setattr(settings, "NOQUITLINGO_EMBEDDED_BACKEND", False)
    collector = operations_health.OperationsCounters(
        sessions, settings, clock=lambda: now[0].timestamp()
    )
    monkeypatch.setattr(operations_health, "_current", collector)
    await owner.send_initial(1, 0)
    invalid = await client.post(
        "/api/auth/email-verification/confirm",
        json={"code": "000000"},
        headers=auth(tokens),
    )
    assert invalid.status_code == 400
    assert invalid.json()["params"]["retry_after_seconds"] == 0
    for _ in range(2):
        assert (
            await client.post(
                "/api/auth/email-verification/confirm",
                json={"code": sent[0][1]},
                headers=auth(tokens),
            )
        ).status_code == 200
    assert (
        await client.post(
            "/api/auth/email-verification/send",
            headers=auth(tokens),
        )
    ).status_code == 200
    assert len(sent) == 1

    async def failed_provider(*_args):
        raise verification_error("unavailable", 503)

    owner.sender = failed_provider
    with pytest.raises(ApplicationError) as unavailable:
        await owner.send_initial(2, 0)
    assert unavailable.value.status_code == 503
    # A Siteverify outage keeps the anti-enumeration/backoff HTTP contract,
    # but is not an ordinary bad-token rejection in private service health.
    monkeypatch.setattr(settings, "AUTH_TURNSTILE_REQUIRED", True)
    monkeypatch.setattr(registration_challenge, "_configuration_ready", lambda: True)
    provider_status = [503]
    real_client = httpx.AsyncClient
    transport = httpx.MockTransport(
        lambda _request: httpx.Response(
            provider_status[0],
            json={"success": False, "error-codes": ["invalid-input-response"]},
        )
    )
    monkeypatch.setattr(
        registration_challenge,
        "httpx",
        SimpleNamespace(
            AsyncClient=lambda **kwargs: real_client(transport=transport, **kwargs),
            HTTPError=httpx.HTTPError,
        ),
    )
    for status in (503, 200):
        provider_status[0] = status
        now[0] += timedelta(seconds=61)
        response = await client.post(
            "/api/auth/email-verification/send",
            headers=auth(tokens, 1),
            json={"turnstile_token": "owned-test-proof"},
        )
        assert response.status_code == 429
        assert response.json()["error"] == "auth.security.retry"
        assert "infrastructure_failure" not in response.text
    async with sessions() as db:
        rows = (
            await db.execute(
                sa.select(
                    OperationsBucket.operation,
                    OperationsBucket.outcome,
                    sa.func.sum(OperationsBucket.count),
                ).group_by(OperationsBucket.operation, OperationsBucket.outcome)
            )
        ).all()
    assert sorted(rows) == [
        ("verification_confirm", "expected", 1),
        ("verification_confirm", "success", 1),
        ("verification_send", "expected", 1),
        ("verification_send", "success", 1),
        ("verification_send", "unexpected", 2),
    ]


async def test_authenticated_send_confirm_and_profile(verification):
    owner, sessions, client, tokens, sent, _ = verification
    assert (await client.post("/api/auth/email-verification/send")).status_code == 401
    status = await client.get(
        "/api/auth/email-verification/status", headers=auth(tokens)
    )
    assert status.json() == {
        "is_verified": False,
        "available": True,
        "retry_after_seconds": 0,
        "verification_retry_after_seconds": 0,
        "attempts_remaining": 0,
        "code_active": False,
        "turnstile_required": False,
        "turnstile_site_key": None,
        "challenge_page_url": None,
    }
    response = await client.post(
        "/api/auth/email-verification/send", headers=auth(tokens)
    )
    assert response.status_code == 200
    assert response.headers["cache-control"] == "private, no-store"
    assert response.json() == {
        "is_verified": False,
        "expires_in": 600,
        "retry_after_seconds": 60,
    }
    async with sessions() as db:
        user = await db.get(User, 1)
        assert not user.is_verified
        assert user.email_verification_digest != sent[0][1]
    confirmed = await client.post(
        "/api/auth/email-verification/confirm",
        json={"code": sent[0][1]},
        headers=auth(tokens),
    )
    assert confirmed.status_code == 200
    assert (await client.get("/api/auth/me", headers=auth(tokens))).json()[
        "is_verified"
    ] is True
    async with sessions() as db:
        user = await db.get(User, 1)
        assert user.email_verification_digest is user.email_verification_nonce is None
    # Accepted confirmation retries are harmless and cannot send another email.
    await owner.confirm(1, 0, sent[0][1])
    await owner.send(1, 0)
    assert len(sent) == 1


async def test_malformed_http_codes_persist_backoff_without_spending_guesses(
    verification,
):
    owner, _, client, tokens, sent, now = verification
    await owner.send(1, 0)
    for malformed, seconds in zip(("", "12345", "abcdef"), (0, 60, 60), strict=True):
        invalid = await client.post(
            "/api/auth/email-verification/confirm",
            json={"code": malformed},
            headers=auth(tokens),
        )
        assert invalid.status_code == 400
        assert invalid.headers["Retry-After"] == str(seconds)
        assert invalid.json()["params"]["attempts_remaining"] == 3
        assert invalid.json()["params"]["code_active"] is True
        status = (
            await client.get(
                "/api/auth/email-verification/status",
                headers=auth(tokens),
            )
        ).json()
        assert status["verification_retry_after_seconds"] == seconds
        assert status["attempts_remaining"] == 3
        if not seconds:
            continue
        assert (
            await client.post(
                "/api/auth/email-verification/confirm",
                json={"code": sent[0][1]},
                headers=auth(tokens),
            )
        ).status_code == 429
        now[0] += timedelta(seconds=seconds)
    await owner.confirm(1, 0, sent[0][1])


async def test_codes_are_bound_to_account_email_and_credential_generation(verification):
    owner, sessions, client, tokens, sent, _ = verification
    await owner.send(1, 0)
    await owner.send(2, 0)
    cross = await client.post(
        "/api/auth/email-verification/confirm",
        json={"code": sent[0][1], "user_id": 1},
        headers=auth(tokens, 1),
    )
    assert cross.status_code == 400
    async with sessions() as db:
        user = await db.get(User, 1)
        user.email = "changed@example.com"
        await db.commit()
    with pytest.raises(ApplicationError, match="invalid"):
        await owner.confirm(1, 0, sent[0][1])
    async with sessions() as db:
        user = await db.get(User, 2)
        user.token_version += 1
        await db.commit()
    with pytest.raises(ApplicationError) as revoked:
        await owner.confirm(2, 0, sent[1][1])
    assert revoked.value.status_code == 401
    with pytest.raises(ApplicationError):
        await owner.confirm(2, 1, sent[1][1])
    async with sessions() as db:
        assert not (await db.get(User, 1)).is_verified
        assert not (await db.get(User, 2)).is_verified


async def test_attempts_survive_restart_resend_replaces_and_expiry_is_enforced(
    verification,
):
    owner, sessions, _, _, sent, now = verification
    await owner.send(1, 0)
    original = sent[0][1]
    for index, seconds in enumerate((0, 60, 60)):
        with pytest.raises(ApplicationError) as failure:
            await owner.confirm(1, 0, "000000")
        assert failure.value.status_code == 400
        assert failure.value.headers["Retry-After"] == str(seconds)
        assert failure.value.safe_params["attempts_remaining"] == 2 - index
        if index < 2:
            now[0] += timedelta(seconds=seconds)
    restarted = EmailVerification(sessions, sender=owner.sender, clock=owner.clock)
    with pytest.raises(ApplicationError) as blocked:
        await restarted.confirm(1, 0, original)
    assert blocked.value.status_code == 429
    async with sessions() as db:
        assert (await db.get(User, 1)).email_verification_attempts == 3
    # A fresh code has new guesses, but cannot erase the account's retry wait.
    await restarted.send(1, 0)
    with pytest.raises(ApplicationError) as still_waiting:
        await restarted.confirm(1, 0, sent[-1][1])
    assert still_waiting.value.headers["Retry-After"] == "60"
    now[0] += timedelta(seconds=60)
    await restarted.confirm(1, 0, sent[-1][1])
    async with sessions() as db:
        assert (await db.get(User, 1)).is_verified


async def test_concurrent_sends_and_guesses_are_serialized(verification):
    owner, sessions, _, _, sent, _ = verification
    sends = await asyncio.gather(
        owner.send(1, 0), owner.send(1, 0), return_exceptions=True
    )
    assert len(sent) == 1
    assert (
        sum(
            isinstance(result, ApplicationError) and result.status_code == 429
            for result in sends
        )
        == 1
    )
    guesses = await asyncio.gather(
        *(owner.confirm(1, 0, "000000") for _ in range(7)), return_exceptions=True
    )
    assert sorted(result.status_code for result in guesses) == [400, 400] + [429] * 5
    async with sessions() as db:
        assert (await db.get(User, 1)).email_verification_attempts == 2
        assert (await db.get(User, 1)).email_verification_failures == 2
    with pytest.raises(ApplicationError):
        await owner.confirm(1, 0, sent[0][1])


async def test_durable_send_limits_include_failed_or_uncertain_deliveries(verification):
    owner, sessions, _, _, sent, now = verification

    async def uncertain(email, code, nonce):
        sent.append((email, code, nonce))
        raise verification_error("unavailable", 503)

    owner.sender = uncertain
    for seconds in (60, 120, 300, 300, 300, 300, 300, 300, 300, 300):
        with pytest.raises(ApplicationError) as failure:
            await owner.send(1, 0)
        assert failure.value.status_code == 503
        now[0] += timedelta(seconds=seconds)
    with pytest.raises(ApplicationError) as limited:
        await EmailVerification(sessions, sender=uncertain, clock=owner.clock).send(
            1, 0
        )
    assert limited.value.status_code == 429
    assert limited.value.headers["Retry-After"] == "1020"
    assert len(sent) == 10
    # A provider timeout need not mean nondelivery: its code remains redeemable.
    await owner.confirm(1, 0, sent[-1][1])


async def test_disabled_delivery_and_deleted_accounts_cannot_create_verification(
    verification, monkeypatch
):
    owner, sessions, client, tokens, sent, _ = verification
    monkeypatch.setattr(settings, "AUTH_EMAIL_VERIFICATION_ENABLED", False)
    assert (await owner.status(1, 0)).available is False
    assert (
        await client.post("/api/auth/email-verification/send", headers=auth(tokens))
    ).status_code == 503
    assert sent == []
    monkeypatch.setattr(settings, "AUTH_EMAIL_VERIFICATION_ENABLED", True)
    await owner.send(1, 0)
    async with sessions() as db:
        user = await db.get(User, 1)
        user.is_active = False
        user.deleted_at = utc_now()
        await db.commit()
    with pytest.raises(ApplicationError):
        await owner.confirm(1, 0, sent[0][1])
    async with sessions() as db:
        assert not (await db.get(User, 1)).is_verified


async def test_resend_wait_releases_the_only_connection(tmp_path, mail_config):
    url = f"sqlite+aiosqlite:///{tmp_path / 'one-slot.db'}"
    engine = create_async_engine(url, pool_size=1, max_overflow=0)
    install_sqlite_pragmas(engine, database_url=url)
    entered, release = asyncio.Event(), asyncio.Event()

    async def sender(*_):
        entered.set()
        await release.wait()

    task = None
    try:
        sessions, _ = await seed(engine)
        task = asyncio.create_task(
            EmailVerification(sessions, sender=sender).send(1, 0)
        )
        await asyncio.wait_for(entered.wait(), 3)
        assert engine.pool.checkedout() == 0
        async with asyncio.timeout(3):
            async with sessions() as db:
                assert (
                    await db.scalar(sa.select(User.is_verified).where(User.id == 1))
                    is False
                )
        release.set()
        await task
    finally:
        release.set()
        if task is not None:
            await asyncio.gather(task, return_exceptions=True)
        await engine.dispose()


async def test_additive_migration_preserves_verification_and_is_repeatable(
    library_database,
):
    engine, _ = library_database
    async with engine.begin() as conn:
        await conn.execute(
            sa.text(
                "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT, is_verified BOOLEAN NOT NULL)"
            )
        )
        await conn.execute(
            sa.text(
                "INSERT INTO users VALUES (1, 'unverified@example.com', FALSE), (2, 'verified@example.com', TRUE)"
            )
        )
        await conn.run_sync(upgrade_email_verification_v1)
        await conn.run_sync(upgrade_email_verification_v1)
        rows = (
            await conn.execute(
                sa.text(
                    "SELECT is_verified, email_verification_digest, email_verification_attempts, email_verification_send_count FROM users ORDER BY id"
                )
            )
        ).all()
        assert rows == [(False, None, 0, 0), (True, None, 0, 0)]
        await conn.run_sync(downgrade_email_verification_v1)
        assert (
            await conn.execute(sa.text("SELECT is_verified FROM users ORDER BY id"))
        ).scalars().all() == [False, True]
        await conn.run_sync(upgrade_email_verification_v1)


async def test_signup_sends_once_and_pending_sessions_cannot_learn(verification):
    _, sessions, client, _, sent, _ = verification
    created = await client.post(
        "/api/auth/register",
        json={
            "email": "new-learner@example.com",
            "password": "Password123",
            "terms_version": "1.0",
        },
    )
    assert created.status_code == 201
    assert created.json()["email_verification_required"] is True
    assert created.json()["is_verified"] is False
    assert len(sent) == 1
    login = await client.post(
        "/api/auth/login",
        json={
            "email": "new-learner@example.com",
            "password": "Password123",
        },
    )
    assert login.status_code == 200
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    for path in ("/learning", "/learning-asset"):
        blocked = await client.get(path, headers=headers)
        assert blocked.status_code == 403
        assert blocked.json()["error"] == "auth.email.verification.required"
    profile = await client.get("/api/auth/me", headers=headers)
    assert profile.status_code == 200
    offers = profile.json()["client_capabilities"]["features"]
    assert {name for name, offer in offers.items() if offer} <= {"feedback"}
    status = (
        await client.get("/api/auth/email-verification/status", headers=headers)
    ).json()
    assert status["code_active"] is True
    assert status["attempts_remaining"] == 3
    assert status["retry_after_seconds"] == 60
    assert (
        await client.post("/api/auth/email-verification/send", json={}, headers=headers)
    ).status_code == 429
    assert len(sent) == 1
    assert (
        await client.post(
            "/api/auth/email-verification/confirm",
            json={"code": sent[0][1]},
            headers=headers,
        )
    ).status_code == 200
    # The original token works; verification does not create a replacement account.
    assert (await client.get("/learning", headers=headers)).status_code == 200
    assert (await client.get("/learning-asset", headers=headers)).status_code == 200
    async with sessions() as db:
        assert await db.scalar(sa.select(sa.func.count()).select_from(User)) == 3


async def test_signup_uncertain_delivery_still_reports_created_account(verification):
    owner, _, client, _, sent, _ = verification

    async def uncertain(email, code, nonce):
        sent.append((email, code, nonce))
        raise verification_error("unavailable", 503)

    owner.sender = uncertain
    created = await client.post(
        "/api/auth/register",
        json={
            "email": "uncertain-learner@example.com",
            "password": "Password123",
            "terms_version": "1.0",
        },
    )
    assert created.status_code == 201
    assert len(sent) == 1
    user_id = created.json()["id"]
    assert (await owner.status(user_id, 0)).code_active
    await owner.confirm(user_id, 0, sent[0][1])


async def test_resends_need_fresh_security_proof_and_keep_failure_backoff(
    verification, monkeypatch
):
    owner, _, client, _, sent, now = verification
    from app.services.core import registration_challenge as challenge
    from fastapi import HTTPException

    seen = set()

    async def proof(token, _ip):
        if not token or token in seen:
            raise HTTPException(status_code=403)
        seen.add(token)

    monkeypatch.setattr(challenge, "verify_registration_challenge", proof)
    for key, value in {
        "AUTH_TURNSTILE_REQUIRED": True,
        "TURNSTILE_SITE_KEY": "0x4AAAAAunit",
        "TURNSTILE_SECRET_KEY": SecretStr("synthetic-secret"),
        "TURNSTILE_ALLOWED_HOSTNAMES": ["auth.example.com"],
        "AUTH_CHALLENGE_PAGE_URL": "https://auth.example.com/auth/bot-check",
    }.items():
        monkeypatch.setattr(settings, key, value)
    created = await client.post(
        "/api/auth/register",
        json={
            "email": "protected-learner@example.com",
            "password": "Password123",
            "terms_version": "1.0",
            "turnstile_token": "signup-proof",
        },
    )
    assert created.status_code == 201
    user_id = created.json()["id"]
    async with owner.sessions() as db:
        token = create_token_pair(await db.get(User, user_id))["access_token"]
    headers = {"Authorization": f"Bearer {token}"}
    now[0] += timedelta(seconds=60)
    for token, seconds in ((None, 60), ("signup-proof", 120)):
        blocked = await client.post(
            "/api/auth/email-verification/send",
            json={"turnstile_token": token},
            headers=headers,
        )
        assert blocked.status_code == 429
        assert blocked.headers["Retry-After"] == str(seconds)
        assert len(sent) == 1
        now[0] += timedelta(seconds=seconds)
    accepted = await client.post(
        "/api/auth/email-verification/send",
        json={"turnstile_token": "fresh-resend-proof"},
        headers=headers,
    )
    assert accepted.status_code == 200
    assert accepted.json()["retry_after_seconds"] == 120
    assert len(sent) == 2


async def test_ip_global_limits_do_not_shorten_wait_or_block_correct_codes(
    verification, monkeypatch
):
    owner, _, _, _, sent, now = verification
    monkeypatch.setattr(settings, "AUTH_EMAIL_IP_SENDS_PER_HOUR", 1)
    monkeypatch.setattr(settings, "AUTH_EMAIL_GLOBAL_SENDS_PER_HOUR", 2)
    await owner.send(1, 0, client_ip="198.51.100.1")
    with pytest.raises(ApplicationError) as ip_limited:
        await owner.send(2, 0, client_ip="198.51.100.1")
    assert ip_limited.value.headers["Retry-After"] == "3600"
    await owner.send(2, 0, client_ip="198.51.100.2")
    now[0] += timedelta(seconds=60)
    with pytest.raises(ApplicationError) as globally_limited:
        await owner.send(1, 0, client_ip="198.51.100.3")
    assert globally_limited.value.headers["Retry-After"] == "3540"
    assert (await owner.status(1, 0)).retry_after_seconds == 3540
    await owner.confirm(1, 0, sent[0][1])


async def test_expired_code_consumes_no_guess_but_counts_as_a_failure(verification):
    owner, sessions, _, _, sent, now = verification
    await owner.send(1, 0)
    now[0] += timedelta(minutes=10)
    for seconds in (0, 60):
        with pytest.raises(ApplicationError) as expired:
            await owner.confirm(1, 0, sent[0][1])
        assert expired.value.headers["Retry-After"] == str(seconds)
    async with sessions() as db:
        assert (await db.get(User, 1)).email_verification_attempts == 0


async def test_security_wait_survives_restart_and_repeated_reports_do_not_extend_it(
    verification, monkeypatch
):
    monkeypatch.setattr(settings, "AUTH_TURNSTILE_REQUIRED", True)
    owner, _, client, _, _, now = verification
    from app.services.core.auth_retry import AuthRetry

    for seconds in (60, 120, 300, 300):
        failure = await client.post(
            "/api/auth/security-retry", json={"reason": "widget_failure"}
        )
        assert failure.json()["retry_after_seconds"] == seconds
        repeated = await client.post(
            "/api/auth/security-retry", json={"reason": "widget_failure"}
        )
        assert repeated.json()["retry_after_seconds"] == seconds
        restarted = AuthRetry(owner.sessions, clock=owner.clock)
        assert await restarted.wait("security", "127.0.0.1") == seconds
        assert (await client.get("/api/auth/registration-status")).json()[
            "retry_after_seconds"
        ] == seconds
        now[0] += timedelta(seconds=seconds)


async def test_signup_retry_schema_preserves_accounts(library_database):
    from app.db.signup_verification_v2 import (
        upgrade_signup_verification_v2,
        downgrade_signup_verification_v2,
    )

    engine, _ = library_database
    async with engine.begin() as conn:
        await conn.execute(
            sa.text(
                "CREATE TABLE users (id INTEGER PRIMARY KEY, is_verified BOOLEAN NOT NULL)"
            )
        )
        await conn.execute(sa.text("INSERT INTO users VALUES (1, FALSE), (2, TRUE)"))
        await conn.run_sync(upgrade_signup_verification_v2)
        await conn.run_sync(upgrade_signup_verification_v2)
        rows = (
            await conn.execute(
                sa.text(
                    "SELECT is_verified, email_verification_failures, email_verification_send_attempts, email_verification_retry_at FROM users ORDER BY id"
                )
            )
        ).all()
        assert rows == [(False, 0, 0, None), (True, 0, 0, None)]
        await conn.run_sync(downgrade_signup_verification_v2)
        assert (
            await conn.execute(sa.text("SELECT is_verified FROM users ORDER BY id"))
        ).scalars().all() == [False, True]
