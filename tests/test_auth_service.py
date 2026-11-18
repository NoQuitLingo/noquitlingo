from contextlib import asynccontextmanager
from datetime import datetime, timezone

import jwt
import pytest

from app.config import settings
from app.models.auth.auth_schemas import TokenData
from app.models.orm import User
from app.services.core.auth import (
    authenticate_user,
    authenticate_token,
    create_token_pair,
    create_user,
    get_active_user_for_token,
    get_password_hash,
    get_user_by_email,
    migrate_default_user_data,
    verify_token,
)


def _freeze_jwt_time(monkeypatch, now):
    class _FrozenDatetime(datetime):
        @classmethod
        def now(cls, tz=None):
            return now.astimezone(tz) if tz else now.replace(tzinfo=None)

    monkeypatch.setattr(jwt.api_jwt, "datetime", _FrozenDatetime)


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
async def test_stream_auth_requires_email_verification_when_enabled(
    db_session, monkeypatch
):
    user = await create_user(
        db_session, email="stream@example.com", password="Password123"
    )
    token = create_token_pair(user)["access_token"]
    monkeypatch.setattr(settings, "AUTH_EMAIL_VERIFICATION_ENABLED", True)
    assert (
        await authenticate_token(token, session_factory=_session_factory(db_session))
        is None
    )
    user.is_verified = True
    await db_session.commit()
    admitted = await authenticate_token(
        token, session_factory=_session_factory(db_session)
    )
    assert admitted is not None and admitted.is_verified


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
            "exp": int(datetime.now(timezone.utc).timestamp()) + 300,
        },
        settings.SECRET_KEY,
        algorithm=settings.ALGORITHM,
    )

    assert verify_token(token, expected_type="access") is None


@pytest.mark.parametrize("token_type", ["access", "refresh"])
@pytest.mark.parametrize("seconds_remaining", [1, 0, -1])
def test_verify_token_preserves_exact_signed_expiry_until_expired(
    monkeypatch, token_type, seconds_remaining
):
    now = datetime(2030, 1, 1, tzinfo=timezone.utc)
    _freeze_jwt_time(monkeypatch, now)
    expires_at = int(now.timestamp()) + seconds_remaining
    token = jwt.encode(
        {
            "sub": "42",
            "type": token_type,
            "token_version": 7,
            "exp": expires_at,
        },
        settings.SECRET_KEY,
        algorithm=settings.ALGORITHM,
    )

    token_data = verify_token(token, expected_type=token_type)

    if seconds_remaining <= 0:
        assert token_data is None
    else:
        assert token_data == TokenData(
            user_id=42,
            token_type=token_type,
            token_version=7,
            expires_at=expires_at,
        )
        assert type(token_data.expires_at) is int


@pytest.mark.parametrize("token_type", ["access", "refresh"])
def test_verify_token_keeps_absent_expiry_legacy_valid(token_type):
    token = jwt.encode(
        {"sub": "42", "type": token_type},
        settings.SECRET_KEY,
        algorithm=settings.ALGORITHM,
    )

    token_data = verify_token(token, expected_type=token_type)

    assert token_data == TokenData(user_id=42, token_type=token_type)
    assert token_data.token_version == 0
    assert token_data.expires_at is None


@pytest.mark.parametrize("token_type", ["access", "refresh"])
@pytest.mark.parametrize(
    "expires_at",
    [
        pytest.param(None, id="null"),
        pytest.param(True, id="true"),
        pytest.param(False, id="false"),
        pytest.param("4102444800", id="numeric-string"),
        pytest.param("invalid", id="invalid-string"),
        pytest.param(4102444800.0, id="integral-float"),
        pytest.param(4102444800.5, id="fractional-float"),
        pytest.param([], id="array"),
        pytest.param({}, id="object"),
        pytest.param(float("nan"), id="nan"),
        pytest.param(float("inf"), id="infinity"),
        pytest.param(float("-inf"), id="negative-infinity"),
    ],
)
def test_verify_token_rejects_malformed_supplied_expiry(
    monkeypatch, token_type, expires_at
):
    # Both boolean values are future-dated here, so expiry alone cannot reject them.
    _freeze_jwt_time(
        monkeypatch, datetime(1969, 12, 31, 23, 59, 59, tzinfo=timezone.utc)
    )
    token = jwt.encode(
        {"sub": "42", "type": token_type, "token_version": 7, "exp": expires_at},
        settings.SECRET_KEY,
        algorithm=settings.ALGORITHM,
    )

    assert verify_token(token, expected_type=token_type) is None


@pytest.mark.asyncio
async def test_get_active_user_for_token_rejects_revoked_version(db_session):
    user = User(
        email="versioned@example.com",
        hashed_password="x",
        token_version=2,
    )
    db_session.add(user)
    await db_session.commit()

    revoked = await get_active_user_for_token(
        db_session,
        TokenData(user_id=user.id, token_version=1),
    )
    current = await get_active_user_for_token(
        db_session,
        TokenData(user_id=user.id, token_version=2),
    )

    assert revoked is None
    assert current is not None
    assert current.id == user.id


@pytest.mark.asyncio
async def test_migrate_default_user_data_no_rows_returns_zero(db_session):
    updated_tables = await migrate_default_user_data(db_session, new_user_id=123)
    assert updated_tables == 0


def test_create_token_pair_shape_expiry_and_version():
    user = User(
        id=42,
        email="pair@example.com",
        hashed_password="x",
        role="admin",
        token_version=7,
    )

    payload = create_token_pair(user)

    assert payload["token_type"] == "bearer"
    assert isinstance(payload["access_token"], str)
    assert isinstance(payload["refresh_token"], str)
    assert payload["expires_in"] > 0
    access_token_data = verify_token(payload["access_token"])
    refresh_token_data = verify_token(payload["refresh_token"], expected_type="refresh")
    assert access_token_data is not None
    assert refresh_token_data is not None
    assert access_token_data.token_version == 7
    assert refresh_token_data.token_version == 7
    for token_type, token_data in (
        ("access", access_token_data),
        ("refresh", refresh_token_data),
    ):
        signed_payload = jwt.decode(
            payload[f"{token_type}_token"],
            settings.SECRET_KEY,
            algorithms=[settings.ALGORITHM],
        )
        assert token_data.expires_at == signed_payload["exp"]
        assert type(token_data.expires_at) is int
