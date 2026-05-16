from __future__ import annotations

import uuid

import pytest

from app.api.routers.core import auth as auth_router

pytestmark = pytest.mark.integration


async def _register_and_login(db_only_client, email: str, password: str, username: str):
    register_response = await db_only_client.post(
        "/api/auth/register",
        json={"email": email, "password": password, "username": username},
    )
    assert register_response.status_code == 201

    login_response = await db_only_client.post(
        "/api/auth/login",
        json={"email": email, "password": password},
    )
    assert login_response.status_code == 200
    return login_response.json()


@pytest.mark.asyncio
async def test_register_login_and_me_flow(db_only_client, monkeypatch):
    monkeypatch.setattr(auth_router.settings, "ALLOW_REGISTRATION", True)
    email = f"integration-{uuid.uuid4().hex}@example.com"
    password = "abc12345"

    status_response = await db_only_client.get("/api/auth/registration-status")
    assert status_response.status_code == 200
    assert status_response.json()["registration_allowed"] is True

    register_response = await db_only_client.post(
        "/api/auth/register",
        json={"email": email, "password": password, "username": "itest_user"},
    )
    assert register_response.status_code in {200, 201}
    assert register_response.json()["email"] == email

    login_response = await db_only_client.post(
        "/api/auth/login",
        json={"email": email, "password": password},
    )
    assert login_response.status_code == 200
    token = login_response.json()["access_token"]
    assert token

    me_response = await db_only_client.get(
        "/api/auth/me", headers={"Authorization": f"Bearer {token}"}
    )
    assert me_response.status_code == 200
    assert me_response.json()["email"] == email


@pytest.mark.asyncio
async def test_registration_closed_blocks_new_users(db_only_client, monkeypatch):
    monkeypatch.setattr(auth_router.settings, "ALLOW_REGISTRATION", False)
    email = f"integration-{uuid.uuid4().hex}@example.com"

    status_response = await db_only_client.get("/api/auth/registration-status")
    assert status_response.status_code == 200
    assert status_response.json()["registration_allowed"] is False

    register_response = await db_only_client.post(
        "/api/auth/register",
        json={"email": email, "password": "abc12345", "username": "closed_user"},
    )

    assert register_response.status_code == 403
    assert "Registration is currently closed" in register_response.json()["detail"]


@pytest.mark.asyncio
async def test_duplicate_registration_and_bad_login_fail(db_only_client, monkeypatch):
    monkeypatch.setattr(auth_router.settings, "ALLOW_REGISTRATION", True)
    email = f"integration-{uuid.uuid4().hex}@example.com"
    password = "abc12345"

    register_response = await db_only_client.post(
        "/api/auth/register",
        json={"email": email, "password": password, "username": "dupe_user"},
    )
    assert register_response.status_code == 201

    duplicate_response = await db_only_client.post(
        "/api/auth/register",
        json={"email": email, "password": password, "username": "dupe_user_2"},
    )
    assert duplicate_response.status_code == 400
    assert duplicate_response.json()["detail"] == "Email already registered"

    bad_login_response = await db_only_client.post(
        "/api/auth/login",
        json={"email": email, "password": "wrong12345"},
    )
    assert bad_login_response.status_code == 401
    assert bad_login_response.json()["detail"] == "Invalid email or password"

    unauthenticated_me_response = await db_only_client.get("/api/auth/me")
    assert unauthenticated_me_response.status_code == 401
    assert unauthenticated_me_response.json()["detail"] == "Not authenticated"


@pytest.mark.asyncio
async def test_refresh_and_logout_flow(db_only_client, monkeypatch):
    monkeypatch.setattr(auth_router.settings, "ALLOW_REGISTRATION", True)
    email = f"integration-{uuid.uuid4().hex}@example.com"
    token_payload = await _register_and_login(
        db_only_client, email, "abc12345", "refresh_user"
    )

    refresh_response = await db_only_client.post(
        "/api/auth/refresh",
        json={"refresh_token": token_payload["refresh_token"]},
    )
    assert refresh_response.status_code == 200
    assert refresh_response.json()["access_token"]
    assert refresh_response.json()["refresh_token"]

    logout_response = await db_only_client.post("/api/auth/logout")
    assert logout_response.status_code == 200
    assert logout_response.json()["message"] == "Logged out successfully"
    assert "refresh_token" in logout_response.headers["set-cookie"]


@pytest.mark.asyncio
async def test_update_profile_and_change_password_flow(db_only_client, monkeypatch):
    monkeypatch.setattr(auth_router.settings, "ALLOW_REGISTRATION", True)
    email = f"integration-{uuid.uuid4().hex}@example.com"
    old_password = "abc12345"
    new_password = "newpass123"
    token_payload = await _register_and_login(
        db_only_client, email, old_password, "profile_user"
    )
    headers = {"Authorization": f"Bearer {token_payload['access_token']}"}

    profile_response = await db_only_client.patch(
        "/api/auth/me", json={"username": "updated_user"}, headers=headers
    )
    assert profile_response.status_code == 200
    assert profile_response.json()["username"] == "updated_user"

    bad_change_response = await db_only_client.post(
        "/api/auth/change-password",
        json={"current_password": "wrong12345", "new_password": new_password},
        headers=headers,
    )
    assert bad_change_response.status_code == 400
    assert bad_change_response.json()["detail"] == "Current password is incorrect"

    change_response = await db_only_client.post(
        "/api/auth/change-password",
        json={"current_password": old_password, "new_password": new_password},
        headers=headers,
    )
    assert change_response.status_code == 200
    assert change_response.json()["message"] == "Password changed successfully"

    old_login_response = await db_only_client.post(
        "/api/auth/login", json={"email": email, "password": old_password}
    )
    assert old_login_response.status_code == 401

    new_login_response = await db_only_client.post(
        "/api/auth/login", json={"email": email, "password": new_password}
    )
    assert new_login_response.status_code == 200
    assert new_login_response.json()["access_token"]
