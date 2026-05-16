from __future__ import annotations

import uuid

import pytest

from app.api.routers.core import auth as auth_router

pytestmark = pytest.mark.integration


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
