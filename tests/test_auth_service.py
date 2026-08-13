from contextlib import asynccontextmanager
from datetime import datetime, timezone

import jwt
import pytest

from app.config import settings
from app.models.orm import User
from app.services.core.auth import (
    authenticate_user,
    create_token_pair,
    create_user,
    get_password_hash,
    get_user_by_email,
    migrate_default_user_data,
    verify_token,
)


def _session_factory(db_session):
    @asynccontextmanager
    async def context():
        yield db_session

    return context


@pytest.mark.asyncio
async def test_create_user_and_duplicate_email(db_session):
    user = await create_user(
        db_session,
        email="user@example.com",
        password="Secret123!",
        username="u1",
    )

    assert user.id is not None
    assert user.email == "user@example.com"
    assert user.hashed_password != "Secret123!"

    with pytest.raises(ValueError, match="Email already registered"):
        await create_user(db_session, email="user@example.com", password="another")


@pytest.mark.asyncio
async def test_authenticate_user_wrong_password_increments_failures(db_session):
    hashed = get_password_hash("RightPass1")
    user = User(
        email="auth@example.com", hashed_password=hashed, failed_login_attempts=0
    )
    db_session.add(user)
    await db_session.commit()

    result = await authenticate_user(
        _session_factory(db_session),
        "auth@example.com",
        "WrongPass",
    )
    assert result is None

    refreshed = await get_user_by_email(db_session, "auth@example.com")
    assert refreshed is not None
    assert refreshed.failed_login_attempts == 1


@pytest.mark.asyncio
async def test_authenticate_user_success_resets_failures_and_sets_login_time(
    db_session,
):
    hashed = get_password_hash("RightPass1")
    user = User(email="ok@example.com", hashed_password=hashed, failed_login_attempts=2)
    db_session.add(user)
    await db_session.commit()

    result = await authenticate_user(
        _session_factory(db_session),
        "ok@example.com",
        "RightPass1",
    )

    assert result is not None
    refreshed = await get_user_by_email(db_session, "ok@example.com")
    assert refreshed is not None
    assert refreshed.failed_login_attempts == 0
    assert refreshed.last_login_at is not None


def test_verify_token_rejects_non_numeric_sub():
    token = jwt.encode(
        {
            "sub": "not-an-int",
            "email": "x@example.com",
            "role": "user",
            "type": "access",
            "exp": datetime.now(timezone.utc).timestamp() + 300,
        },
        settings.SECRET_KEY,
        algorithm=settings.ALGORITHM,
    )

    assert verify_token(token, expected_type="access") is None


@pytest.mark.asyncio
async def test_migrate_default_user_data_no_rows_returns_zero(db_session):
    updated_tables = await migrate_default_user_data(db_session, new_user_id=123)
    assert updated_tables == 0


def test_create_token_pair_shape_and_expiry():
    user = User(id=42, email="pair@example.com", hashed_password="x", role="admin")

    payload = create_token_pair(user)

    assert payload["token_type"] == "bearer"
    assert isinstance(payload["access_token"], str)
    assert isinstance(payload["refresh_token"], str)
    assert payload["expires_in"] > 0
