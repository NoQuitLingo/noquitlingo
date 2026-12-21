from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException, Response

from app.api.routers.core import auth as router
from app.models.orm import User


class _ExecResult:
    def __init__(
        self,
        *,
        scalar_one_or_none=None,
        one_or_none=None,
        rowcount=None,
    ):
        self._scalar_one_or_none = scalar_one_or_none
        self._one_or_none = one_or_none
        self.rowcount = rowcount

    def scalar_one_or_none(self):
        return self._scalar_one_or_none

    def one_or_none(self):
        return self._one_or_none


class _FakeDB:
    def __init__(self, results=None):
        self.commits = 0
        self.refreshes = 0
        self.rollbacks = 0
        self._results = list(results or [])

    async def execute(self, _statement):
        return self._results.pop(0)

    async def commit(self):
        self.commits += 1

    async def refresh(self, _obj):
        self.refreshes += 1

    async def rollback(self):
        self.rollbacks += 1


@pytest.mark.asyncio
async def test_registration_status_and_register_paths(monkeypatch):
    monkeypatch.setattr(router.settings, "ALLOW_REGISTRATION", True)
    request = SimpleNamespace(client=None, app=SimpleNamespace(state=SimpleNamespace()))
    retries = SimpleNamespace(
        check=AsyncMock(),
        wait=AsyncMock(return_value=0),
        fail=AsyncMock(return_value=60),
    )
    status_open = await router.get_registration_status(request, Response(), retries)
    assert status_open.registration_allowed is True

    monkeypatch.setattr(router.settings, "ALLOW_REGISTRATION", False)
    status_closed = await router.get_registration_status(request, Response(), retries)
    assert status_closed.registration_allowed is False

    with pytest.raises(HTTPException) as exc:
        await router.register(
            router.UserRegister(
                email="u@test.com",
                password="abc12345",
                username="user1",
                terms_version="1.0",
            ),
            request=request,
            db=_FakeDB(),
            retries=retries,
        )
    assert exc.value.status_code == 403

    monkeypatch.setattr(router.settings, "ALLOW_REGISTRATION", True)

    async def fake_create_user(**kwargs):
        return SimpleNamespace(
            id="1", email=kwargs["email"], username=kwargs["username"]
        )

    monkeypatch.setattr(router, "create_user", fake_create_user)
    created = await router.register(
        router.UserRegister(
            email="u@test.com",
            password="abc12345",
            username="user1",
            terms_version="1.0",
        ),
        request=request,
        db=_FakeDB(),
        retries=retries,
    )
    assert created.email == "u@test.com"

    async def boom_create_user(**kwargs):
        raise ValueError("email exists")

    monkeypatch.setattr(router, "create_user", boom_create_user)
    with pytest.raises(HTTPException) as exc2:
        await router.register(
            router.UserRegister(
                email="dup@test.com",
                password="abc12345",
                username="user2",
                terms_version="1.0",
            ),
            request=request,
            db=_FakeDB(),
            retries=retries,
        )
    assert exc2.value.status_code == 429


@pytest.mark.asyncio
async def test_login_and_token_endpoints(monkeypatch):
    response = Response()

    async def no_user(*_args, **_kwargs):
        return None

    monkeypatch.setattr(router, "authenticate_user", no_user)
    with pytest.raises(HTTPException) as exc:
        await router.login(
            router.UserLogin(email="a@test.com", password="x"),
            response=response,
            session_factory=object(),
        )
    assert exc.value.status_code == 401

    inactive = SimpleNamespace(is_active=False, locked_until=None)

    async def inactive_user(*_args, **_kwargs):
        return inactive

    monkeypatch.setattr(router, "authenticate_user", inactive_user)
    with pytest.raises(HTTPException) as exc2:
        await router.login(
            router.UserLogin(email="a@test.com", password="x"),
            response=Response(),
            session_factory=object(),
        )
    assert exc2.value.status_code == 403

    locked = SimpleNamespace(
        is_active=True,
        locked_until=datetime.now(UTC) + timedelta(minutes=5),
    )

    async def locked_user(*_args, **_kwargs):
        return locked

    monkeypatch.setattr(router, "authenticate_user", locked_user)
    with pytest.raises(HTTPException) as exc3:
        await router.login(
            router.UserLogin(email="a@test.com", password="x"),
            response=Response(),
            session_factory=object(),
        )
    assert exc3.value.status_code == 403

    active = SimpleNamespace(is_active=True, locked_until=None, id="9")

    async def active_user(*_args, **_kwargs):
        return active

    monkeypatch.setattr(router, "authenticate_user", active_user)
    monkeypatch.setattr(
        router,
        "create_token_pair",
        lambda user: {
            "access_token": "acc",
            "refresh_token": "ref",
            "token_type": "bearer",
        },
    )

    login_resp = Response()
    tokens = await router.login(
        router.UserLogin(email="a@test.com", password="x"),
        response=login_resp,
        session_factory=object(),
    )
    assert tokens["access_token"] == "acc"
    assert "refresh_token=" in login_resp.headers.get("set-cookie", "")

    monkeypatch.setattr(router, "authenticate_user", no_user)
    with pytest.raises(HTTPException):
        await router.login_for_access_token(
            response=Response(),
            form_data=SimpleNamespace(username="a@test.com", password="bad"),
            session_factory=object(),
        )

    monkeypatch.setattr(router, "authenticate_user", active_user)
    token_resp = await router.login_for_access_token(
        response=Response(),
        form_data=SimpleNamespace(username="a@test.com", password="ok"),
        session_factory=object(),
    )
    assert token_resp["refresh_token"] == "ref"


@pytest.mark.asyncio
async def test_refresh_logout_profile_and_password(monkeypatch):
    with pytest.raises(HTTPException) as exc:
        await router.refresh_token(
            response=Response(),
            refresh_request=None,
            refresh_token_cookie=None,
            db=object(),
        )
    assert exc.value.status_code == 401

    monkeypatch.setattr(router, "verify_token", lambda *_args, **_kwargs: None)
    with pytest.raises(HTTPException):
        await router.refresh_token(
            response=Response(),
            refresh_request=router.RefreshTokenRequest(refresh_token="bad"),
            refresh_token_cookie=None,
            db=object(),
        )

    monkeypatch.setattr(
        router,
        "verify_token",
        lambda *_args, **_kwargs: SimpleNamespace(user_id="u1"),
    )

    async def no_user(*_args, **_kwargs):
        return None

    async def no_deletion(_statement):
        return None

    monkeypatch.setattr(router, "get_active_user_for_token", no_user)
    with pytest.raises(HTTPException):
        await router.refresh_token(
            response=Response(),
            refresh_request=router.RefreshTokenRequest(refresh_token="x"),
            refresh_token_cookie=None,
            db=SimpleNamespace(scalar=no_deletion),
        )

    async def active_user(*_args, **_kwargs):
        return SimpleNamespace(id="u1", is_active=True)

    monkeypatch.setattr(router, "get_active_user_for_token", active_user)
    monkeypatch.setattr(
        router,
        "create_token_pair",
        lambda user: {
            "access_token": "new-a",
            "refresh_token": "new-r",
            "token_type": "bearer",
        },
    )
    refreshed = await router.refresh_token(
        response=Response(),
        refresh_request=router.RefreshTokenRequest(refresh_token="ok"),
        refresh_token_cookie=None,
        db=SimpleNamespace(scalar=no_deletion),
    )
    assert refreshed["access_token"] == "new-a"

    logout_response = Response()
    logged_out = await router.logout(logout_response)
    assert logged_out["message"] == "Logged out successfully"
    assert "refresh_token=" in logout_response.headers.get("set-cookie", "")

    user = User(
        id=9,
        email="profile@example.com",
        hashed_password="h",
        username="old",
        role="user",
        is_active=True,
        is_verified=False,
        created_at=datetime.now(UTC),
    )
    active_db = _FakeDB()

    @asynccontextmanager
    async def fake_open_session(_session_factory):
        yield active_db

    async def fake_load_active_user(_db, user_id):
        assert user_id == 9
        return user

    monkeypatch.setattr(router, "open_async_session", fake_open_session)
    monkeypatch.setattr(router, "_load_active_user", fake_load_active_user)
    principal = router.AuthenticatedPrincipal(user_id=9)
    updated = await router.update_profile(
        router.UserProfileUpdate(username="new"),
        principal=principal,
        session_factory=object(),
    )
    assert updated.username == "new"
    assert active_db.commits == 1 and active_db.refreshes == 1

    monkeypatch.setattr(router, "verify_password", lambda *_args, **_kwargs: False)
    active_db = _FakeDB([_ExecResult(scalar_one_or_none="h")])
    with pytest.raises(HTTPException) as exc2:
        await router.change_password(
            router.PasswordChange(current_password="bad", new_password="newpass1"),
            response=Response(),
            principal=principal,
            session_factory=object(),
        )
    assert exc2.value.status_code == 400

    monkeypatch.setattr(router, "verify_password", lambda *_args, **_kwargs: True)
    monkeypatch.setattr(router, "get_password_hash", lambda pwd: f"hashed:{pwd}")
    active_db = _FakeDB(
        [
            _ExecResult(scalar_one_or_none="h"),
            _ExecResult(
                one_or_none=SimpleNamespace(
                    id=9,
                    email="profile@example.com",
                    role="user",
                    is_active=True,
                    locked_until=None,
                    token_version=1,
                )
            ),
        ]
    )
    password_response = Response()
    changed = await router.change_password(
        router.PasswordChange(current_password="ok", new_password="newpass1"),
        response=password_response,
        principal=principal,
        session_factory=object(),
    )
    assert changed["message"] == "Password changed successfully"
    assert changed["access_token"] == "new-a"
    assert "refresh_token=new-r" in password_response.headers.get("set-cookie", "")
    assert active_db.commits == 1
