from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest
from fastapi import HTTPException, Response

from app.api.routers.core import auth as router


class _FakeDB:
    def __init__(self):
        self.commits = 0
        self.refreshes = 0

    async def commit(self):
        self.commits += 1

    async def refresh(self, _obj):
        self.refreshes += 1


@pytest.mark.asyncio
async def test_registration_status_and_register_paths(monkeypatch):
    monkeypatch.setattr(router.settings, "ALLOW_REGISTRATION", True)
    status_open = await router.get_registration_status()
    assert status_open["registration_allowed"] is True

    monkeypatch.setattr(router.settings, "ALLOW_REGISTRATION", False)
    status_closed = await router.get_registration_status()
    assert status_closed["registration_allowed"] is False

    with pytest.raises(HTTPException) as exc:
        await router.register(
            router.UserRegister(
                email="u@test.com", password="abc12345", username="user1"
            ),
            db=object(),
        )
    assert exc.value.status_code == 403

    monkeypatch.setattr(router.settings, "ALLOW_REGISTRATION", True)

    async def fake_create_user(**kwargs):
        return SimpleNamespace(
            id="1", email=kwargs["email"], username=kwargs["username"]
        )

    monkeypatch.setattr(router, "create_user", fake_create_user)
    created = await router.register(
        router.UserRegister(email="u@test.com", password="abc12345", username="user1"),
        db=object(),
    )
    assert created.email == "u@test.com"

    async def boom_create_user(**kwargs):
        raise ValueError("email exists")

    monkeypatch.setattr(router, "create_user", boom_create_user)
    with pytest.raises(HTTPException) as exc2:
        await router.register(
            router.UserRegister(
                email="dup@test.com", password="abc12345", username="user2"
            ),
            db=object(),
        )
    assert exc2.value.status_code == 400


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
            db=object(),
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
            db=object(),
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
            db=object(),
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
        db=object(),
    )
    assert tokens["access_token"] == "acc"
    assert "refresh_token=" in login_resp.headers.get("set-cookie", "")

    monkeypatch.setattr(router, "authenticate_user", no_user)
    with pytest.raises(HTTPException):
        await router.login_for_access_token(
            response=Response(),
            form_data=SimpleNamespace(username="a@test.com", password="bad"),
            db=object(),
        )

    monkeypatch.setattr(router, "authenticate_user", active_user)
    token_resp = await router.login_for_access_token(
        response=Response(),
        form_data=SimpleNamespace(username="a@test.com", password="ok"),
        db=object(),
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

    monkeypatch.setattr(router, "get_user_by_id", no_user)
    with pytest.raises(HTTPException):
        await router.refresh_token(
            response=Response(),
            refresh_request=router.RefreshTokenRequest(refresh_token="x"),
            refresh_token_cookie=None,
            db=object(),
        )

    async def active_user(*_args, **_kwargs):
        return SimpleNamespace(id="u1", is_active=True)

    monkeypatch.setattr(router, "get_user_by_id", active_user)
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
        db=object(),
    )
    assert refreshed["access_token"] == "new-a"

    logout_response = Response()
    logged_out = await router.logout(logout_response)
    assert logged_out["message"] == "Logged out successfully"
    assert "refresh_token=" in logout_response.headers.get("set-cookie", "")

    user = SimpleNamespace(id="u9", username="old", hashed_password="h")
    db = _FakeDB()
    updated = await router.update_profile(
        router.UserProfileUpdate(username="new"),
        current_user=user,
        db=db,
    )
    assert updated.username == "new"
    assert db.commits == 1 and db.refreshes == 1

    monkeypatch.setattr(router, "verify_password", lambda *_args, **_kwargs: False)
    with pytest.raises(HTTPException) as exc2:
        await router.change_password(
            router.PasswordChange(current_password="bad", new_password="newpass1"),
            current_user=user,
            db=db,
        )
    assert exc2.value.status_code == 400

    monkeypatch.setattr(router, "verify_password", lambda *_args, **_kwargs: True)
    monkeypatch.setattr(router, "get_password_hash", lambda pwd: f"hashed:{pwd}")
    changed = await router.change_password(
        router.PasswordChange(current_password="ok", new_password="newpass1"),
        current_user=user,
        db=db,
    )
    assert changed["message"] == "Password changed successfully"
    assert user.hashed_password == "hashed:newpass1"
