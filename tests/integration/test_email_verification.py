# ruff: noqa: F811 -- shared real SQL fixture
"""Authenticated code redemption on real SQLite and opt-in PostgreSQL."""

import asyncio
from datetime import timedelta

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
from app.core.db import Base, get_async_session_factory
from app.core.datetime_utils import utc_now
from app.db.email_verification_v1 import (
    downgrade_email_verification_v1,
    upgrade_email_verification_v1,
)
from app.db.pragmas import install_sqlite_pragmas
from app.models.auth.user_orm import User
from app.models.core.managed_storage_orm import ManagedObject
from app.services.core.auth import create_token_pair
from app.services.core.email_verification import EmailVerification, verification_error
from app.services.core.observability import ApplicationError
from tests.helpers.library_runtime import library_database  # noqa: F401

pytestmark = [pytest.mark.integration, pytest.mark.asyncio(loop_scope="function")]


@pytest.fixture
def mail_config(monkeypatch):
    monkeypatch.setattr(settings, "AUTH_EMAIL_VERIFICATION_ENABLED", True)
    monkeypatch.setattr(settings, "RESEND_API_KEY", SecretStr("re_synthetic_test_key"))
    monkeypatch.setattr(
        settings, "AUTH_EMAIL_FROM", "LumoraLingo <no-reply@auth.example.com>"
    )
    monkeypatch.setattr(settings, "SECRET_KEY", "synthetic-email-test-secret-32-bytes")


async def seed(engine):
    async with engine.begin() as conn:
        await conn.run_sync(
            Base.metadata.create_all, tables=[ManagedObject.__table__, User.__table__]
        )
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    async with sessions() as db:
        users = [
            User(id=i, email=f"verify-{i}@example.com", hashed_password="test-only")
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
    register_exception_handlers(app)
    app.include_router(router)
    app.dependency_overrides[get_async_session_factory] = lambda: sessions
    from app.api.routers.core.auth import _email_verification

    app.dependency_overrides[_email_verification] = lambda: owner
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        yield owner, sessions, client, tokens, sent, now


def auth(tokens, index=0):
    return {"Authorization": f"Bearer {tokens[index]}"}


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
    for _ in range(5):
        with pytest.raises(ApplicationError):
            await owner.confirm(1, 0, "000000")
    restarted = EmailVerification(sessions, sender=owner.sender, clock=owner.clock)
    with pytest.raises(ApplicationError):
        await restarted.confirm(1, 0, original)
    now[0] += timedelta(seconds=60)
    await restarted.send(1, 0)
    with pytest.raises(ApplicationError):
        await restarted.confirm(1, 0, original)
    now[0] += timedelta(minutes=10)
    with pytest.raises(ApplicationError):
        await restarted.confirm(1, 0, sent[-1][1])
    async with sessions() as db:
        assert not (await db.get(User, 1)).is_verified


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
    assert all(isinstance(result, ApplicationError) for result in guesses)
    async with sessions() as db:
        assert (await db.get(User, 1)).email_verification_attempts == 5
    with pytest.raises(ApplicationError):
        await owner.confirm(1, 0, sent[0][1])


async def test_durable_send_limits_include_failed_or_uncertain_deliveries(verification):
    owner, sessions, _, _, sent, now = verification

    async def uncertain(email, code, nonce):
        sent.append((email, code, nonce))
        raise verification_error("unavailable", 503)

    owner.sender = uncertain
    for _ in range(10):
        with pytest.raises(ApplicationError) as failure:
            await owner.send(1, 0)
        assert failure.value.status_code == 503
        now[0] += timedelta(seconds=60)
    with pytest.raises(ApplicationError) as limited:
        await EmailVerification(sessions, sender=uncertain, clock=owner.clock).send(
            1, 0
        )
    assert limited.value.status_code == 429
    assert limited.value.headers["Retry-After"] == "3000"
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
