# ruff: noqa: F811 -- real storage/SQL avatar fixture
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from io import BytesIO
from unittest.mock import AsyncMock
import uuid

from click.testing import CliRunner
import pytest
from PIL import Image

from app.api.routers.core import auth as auth_router
from app.main import app
from app.models.auth.user_orm import AuthRetryLimit, User
from app.services.core import client_capabilities
from app.services.core.signup_invites import issue_signup_invite, revoke_signup_invite
from app.services.policy.contract import Decision, Policies
from scripts import user_admin
from sqlalchemy import select
from httpx import ASGITransport, AsyncClient
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_user_avatars import avatar_runtime  # noqa: F401
from tests.integration.test_managed_avatar_routes import avatar_app

pytestmark = pytest.mark.integration


async def _register_and_login(db_only_client, email: str, password: str, username: str):
    register_response = await db_only_client.post(
        "/api/auth/register",
        json={
            "email": email,
            "password": password,
            "username": username,
            "terms_version": "1.0",
        },
    )
    assert register_response.status_code == 201

    login_response = await db_only_client.post(
        "/api/auth/login",
        json={"email": email, "password": password},
    )
    assert login_response.status_code == 200
    return login_response.json()


@pytest.mark.asyncio
async def test_register_login_and_me_flow(db_only_client, db_session, monkeypatch):
    monkeypatch.setattr(auth_router.settings, "ALLOW_REGISTRATION", True)
    email = f"integration-{uuid.uuid4().hex}@example.com"
    password = "abc12345"

    status_response = await db_only_client.get("/api/auth/registration-status")
    assert status_response.status_code == 200
    assert status_response.json()["registration_allowed"] is True

    body = {"email": email, "password": password, "username": "itest_user"}
    assert (
        await db_only_client.post("/api/auth/register", json=body)
    ).status_code == 422
    rejected = await db_only_client.post(
        "/api/auth/register", json={**body, "terms_version": "0.9"}
    )
    assert rejected.status_code == 409
    assert rejected.json()["error"] == "auth.terms.version.required"
    assert await db_session.scalar(select(User.id).where(User.email == email)) is None

    before = datetime.now(UTC)
    register_response = await db_only_client.post(
        "/api/auth/register",
        json={**body, "terms_version": "1.0"},
    )
    after = datetime.now(UTC)
    assert register_response.status_code == 201
    assert register_response.json()["email"] == email
    acceptance = select(User.terms_version, User.terms_accepted_at).where(
        User.email == email
    )
    version, accepted = (await db_session.execute(acceptance)).one()
    assert version == "1.0"
    assert accepted.tzinfo == UTC and before <= accepted <= after

    login_response = await db_only_client.post(
        "/api/auth/login",
        json={"email": email, "password": password},
    )
    assert login_response.status_code == 200
    token = login_response.json()["access_token"]
    assert token

    # Avoid a host-specific PATH search in this comparison of the two transports.
    monkeypatch.setattr(
        client_capabilities.podcast_alignment_service, "tempo_tool", lambda: None
    )
    headers = {"Authorization": f"Bearer {token}"}
    me_response = await db_only_client.get("/api/auth/me", headers=headers)
    assert me_response.status_code == 200
    assert me_response.json()["email"] == email
    assert me_response.headers["cache-control"] == "private, no-store"
    discovery = await db_only_client.get("/api/client-capabilities", headers=headers)
    assert discovery.status_code == 200
    assert me_response.json()["client_capabilities"] == discovery.json()

    def fail_discovery(*args, **kwargs):
        raise RuntimeError("optional discovery is unavailable")

    monkeypatch.setattr(client_capabilities, "client_capabilities", fail_discovery)
    plain = await db_only_client.get("/api/auth/me", headers=headers)
    assert plain.status_code == 200
    assert plain.json()["email"] == email
    assert "client_capabilities" not in plain.json()
    assert (await db_session.execute(acceptance)).one() == (version, accepted)
    permissions = await db_only_client.get(
        "/api/settings/ai-consent", headers={"Authorization": f"Bearer {token}"}
    )
    assert permissions.status_code == 200
    assert all(not choice["enabled"] for choice in permissions.json()["choices"])


@pytest.mark.asyncio
async def test_first_admin_can_sign_in_with_signup_closed_and_no_mail(
    db_only_client, db_session, monkeypatch
):
    monkeypatch.setattr(auth_router.settings, "ALLOW_REGISTRATION", False)
    monkeypatch.setattr(
        user_admin, "get_db_session", AsyncMock(return_value=db_session)
    )
    password = "Only-in-terminal$42"
    answers = (
        "not-an-email\nowner@EXAMPLE.COM\nshort1\nNoDigitsHere\n"
        f"{password}\nMismatch1\n{password}\n{password}\n"
    )
    with CliRunner().isolation(answers) as (_, _, output):
        await user_admin._setup_admin()
    transcript = output.getvalue().decode()
    assert "Admin account created" in transcript
    for hidden in (password, "short1", "NoDigitsHere", "Mismatch1"):
        assert hidden not in transcript

    with CliRunner().isolation("") as (_, _, output):
        await user_admin._setup_admin()
    assert "already exists" in output.getvalue().decode()

    login = await db_only_client.post(
        "/api/auth/login", json={"email": "owner@example.com", "password": password}
    )
    assert login.status_code == 200
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    profile = (await db_only_client.get("/api/auth/me", headers=headers)).json()
    assert profile["role"] == "admin"
    assert profile["email_verification_required"] is False
    assert profile["is_verified"] is False
    assert (
        await db_only_client.get("/api/settings/ai-consent", headers=headers)
    ).status_code == 200

    monkeypatch.setattr(auth_router.settings, "AUTH_EMAIL_VERIFICATION_ENABLED", True)
    assert (
        await db_only_client.get("/api/settings/ai-consent", headers=headers)
    ).status_code == 403


@pytest.mark.asyncio
async def test_admin_setup_rejects_an_existing_email_and_allows_skipping(
    db_session, monkeypatch
):
    db_session.add(User(email="taken@example.com", hashed_password="unchanged"))
    await db_session.commit()
    monkeypatch.setattr(
        user_admin, "get_db_session", AsyncMock(return_value=db_session)
    )
    with CliRunner().isolation("taken@example.com\n\n") as (_, _, output):
        await user_admin._setup_admin()
    assert b"already in use" in output.getvalue()
    user = (await db_session.scalars(select(User))).one()
    assert (user.role, user.hashed_password) == ("user", "unchanged")


@pytest.mark.asyncio
async def test_registration_closed_blocks_new_users(db_only_client, monkeypatch):
    monkeypatch.setattr(auth_router.settings, "ALLOW_REGISTRATION", False)
    email = f"integration-{uuid.uuid4().hex}@example.com"

    status_response = await db_only_client.get("/api/auth/registration-status")
    assert status_response.status_code == 200
    assert status_response.json()["registration_allowed"] is False

    register_response = await db_only_client.post(
        "/api/auth/register",
        json={
            "email": email,
            "password": "abc12345",
            "username": "closed_user",
            "terms_version": "1.0",
        },
    )

    assert register_response.status_code == 403
    error = register_response.json()
    assert error["error"] == "auth.forbidden"
    assert error["message"] == "This action is not allowed."
    assert error["request_id"]
    assert "Registration is currently closed" not in register_response.text


@pytest.mark.asyncio
async def test_email_signup_redeems_one_live_invite(
    db_only_client, db_session, monkeypatch
):
    monkeypatch.setattr(auth_router.settings, "ALLOW_REGISTRATION", False)
    monkeypatch.setattr(auth_router.settings, "AUTH_INVITE_SIGNUP_ENABLED", True)
    register = "/api/auth/register"
    email = "invited@example.com"
    body = {"email": email, "password": "abc12345", "terms_version": "1.0"}

    status = (await db_only_client.get("/api/auth/registration-status")).json()
    assert status["registration_allowed"] is False
    assert status["invite_signup_available"] is True
    expired = await issue_signup_invite(db_session, valid_for=timedelta(hours=-1))
    rejected = await db_only_client.post(
        register, json={**body, "invitation_code": expired}
    )
    assert (
        rejected.status_code == 403
        and rejected.json()["error"] == "auth.invite.invalid"
    )

    code = await issue_signup_invite(db_session, valid_for=timedelta(hours=1))
    revoked = await issue_signup_invite(db_session, valid_for=timedelta(hours=1))
    assert await revoke_signup_invite(db_session, revoked)
    for data, error in (
        (body, "auth.invite.required"),
        ({**body, "invitation_code": revoked}, "auth.invite.invalid"),
    ):
        rejected = await db_only_client.post(register, json=data)
        assert rejected.status_code == 403 and rejected.json()["error"] == error
    assert await db_session.scalar(select(User.id)) is None

    check = "/api/auth/invitations/check"
    invitation = {"invitation_code": code}
    available = await db_only_client.post(check, json=invitation)
    assert available.status_code == 204 and not available.content
    assert "no-store" in available.headers["cache-control"]

    accepted = await db_only_client.post(register, json={**body, **invitation})
    assert accepted.status_code == 201
    spent = await db_only_client.post(check, json=invitation)
    assert spent.status_code == 403 and spent.json()["error"] == "auth.invite.invalid"
    replay = await db_only_client.post(
        register, json={**body, "email": "other@example.com", "invitation_code": code}
    )
    assert replay.status_code == 403 and replay.json()["error"] == "auth.invite.invalid"
    user = await db_session.get(User, accepted.json()["id"])
    assert user.terms_version == "1.0" and user.terms_accepted_at is not None
    login = await db_only_client.post(
        "/api/auth/login", json={"email": email, "password": body["password"]}
    )
    assert login.status_code == 200


@pytest.mark.asyncio
async def test_registration_policy_rejection_preserves_invite_without_signup_backoff(
    db_only_client, db_session, monkeypatch
):
    monkeypatch.setattr(auth_router.settings, "AUTH_INVITE_SIGNUP_ENABLED", True)
    staged = []

    class Policy:
        decision = Decision(retry_after_seconds=17)

        async def admit(self, *, event, context, db):
            staged.append(
                (
                    event,
                    await db.scalar(select(User.email)),
                    context.signup_method,
                    context.email_domain,
                    context.provider,
                    context.invitation_applied,
                )
            )
            return self.decision

    policy = Policy()
    monkeypatch.setattr(
        app.state, "policies", Policies(registration=policy), raising=False
    )
    code = await issue_signup_invite(db_session, valid_for=timedelta(hours=1))
    body = {
        "email": "signup@example.com",
        "password": "abc12345",
        "terms_version": "1.0",
        "invitation_code": code,
    }
    rejected = await db_only_client.post("/api/auth/register", json=body)
    assert rejected.status_code == 429
    assert rejected.json()["error"] == "auth.signup.retry"
    assert rejected.json()["params"]["retry_after_seconds"] == 17
    assert rejected.headers["Retry-After"] == "17"
    assert await db_session.scalar(select(User.id)) is None

    policy.decision = Decision()
    accepted = await db_only_client.post("/api/auth/register", json=body)
    assert accepted.status_code == 201, accepted.text
    assert await db_session.scalar(select(User.id)) == accepted.json()["id"]
    assert (
        staged
        == [("registration", body["email"], "email", "example.com", None, True)] * 2
    )


@pytest.mark.asyncio
async def test_duplicate_registration_and_bad_login_fail(db_only_client, monkeypatch):
    monkeypatch.setattr(auth_router.settings, "ALLOW_REGISTRATION", True)
    email = f"integration-{uuid.uuid4().hex}@example.com"
    password = "abc12345"

    register_response = await db_only_client.post(
        "/api/auth/register",
        json={
            "email": email,
            "password": password,
            "username": "dupe_user",
            "terms_version": "1.0",
        },
    )
    assert register_response.status_code == 201

    duplicate_response = await db_only_client.post(
        "/api/auth/register",
        json={
            "email": email,
            "password": password,
            "username": "dupe_user_2",
            "terms_version": "1.0",
        },
    )
    assert duplicate_response.status_code == 429
    duplicate_error = duplicate_response.json()
    assert duplicate_error["error"] == "auth.signup.retry"
    assert duplicate_error["params"]["retry_after_seconds"] == 60
    assert duplicate_response.headers["Retry-After"] == "60"
    assert "Email already registered" not in duplicate_response.text

    bad_login_response = await db_only_client.post(
        "/api/auth/login",
        json={"email": email, "password": "wrong12345"},
    )
    assert bad_login_response.status_code == 401
    login_error = bad_login_response.json()
    assert login_error["error"] == "auth.authentication_required"
    assert login_error["message"] == "Sign-in is required."
    assert "Invalid email or password" not in bad_login_response.text

    unauthenticated_me_response = await db_only_client.get("/api/auth/me")
    assert unauthenticated_me_response.status_code == 401
    authentication_error = unauthenticated_me_response.json()
    assert authentication_error["error"] == "auth.authentication_required"
    assert authentication_error["message"] == "Sign-in is required."
    assert "Not authenticated" not in unauthenticated_me_response.text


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
async def test_password_change_revokes_other_sessions_and_rotates_current_session(
    db_only_client,
    monkeypatch,
):
    monkeypatch.setattr(auth_router.settings, "ALLOW_REGISTRATION", True)
    email = f"integration-{uuid.uuid4().hex}@example.com"
    old_password = "abc12345"
    new_password = "newpass123"
    first_session = await _register_and_login(
        db_only_client, email, old_password, "session_user"
    )
    second_login_response = await db_only_client.post(
        "/api/auth/login",
        json={"email": email, "password": old_password},
    )
    assert second_login_response.status_code == 200
    second_session = second_login_response.json()

    change_response = await db_only_client.post(
        "/api/auth/change-password",
        json={"current_password": old_password, "new_password": new_password},
        headers={"Authorization": f"Bearer {first_session['access_token']}"},
    )
    assert change_response.status_code == 200
    rotated_session = change_response.json()
    assert rotated_session["message"] == "Password changed successfully"
    assert rotated_session["access_token"] not in {
        first_session["access_token"],
        second_session["access_token"],
    }
    assert rotated_session["refresh_token"] not in {
        first_session["refresh_token"],
        second_session["refresh_token"],
    }

    for revoked_access_token in (
        first_session["access_token"],
        second_session["access_token"],
    ):
        revoked_response = await db_only_client.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {revoked_access_token}"},
        )
        assert revoked_response.status_code == 401

    for revoked_refresh_token in (
        first_session["refresh_token"],
        second_session["refresh_token"],
    ):
        revoked_response = await db_only_client.post(
            "/api/auth/refresh",
            json={"refresh_token": revoked_refresh_token},
        )
        assert revoked_response.status_code == 401

    current_session_response = await db_only_client.get(
        "/api/auth/me",
        headers={"Authorization": f"Bearer {rotated_session['access_token']}"},
    )
    assert current_session_response.status_code == 200
    current_refresh_response = await db_only_client.post(
        "/api/auth/refresh",
        json={"refresh_token": rotated_session["refresh_token"]},
    )
    assert current_refresh_response.status_code == 200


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
    change_error = bad_change_response.json()
    assert change_error["error"] == "request.invalid"
    assert change_error["message"] == "The request could not be completed."
    assert "Current password is incorrect" not in bad_change_response.text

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


@pytest.mark.asyncio
async def test_avatar_upload_and_replacement_flow(avatar_runtime, monkeypatch):
    owner, _, sessions, engine, _ = avatar_runtime
    async with engine.begin() as conn:
        await conn.run_sync(AuthRetryLimit.__table__.create, checkfirst=True)
    monkeypatch.setattr(auth_router.settings, "ALLOW_REGISTRATION", True)
    async with AsyncClient(
        transport=ASGITransport(app=avatar_app(owner, sessions)), base_url="http://test"
    ) as client:
        token_payload = await _register_and_login(
            client,
            f"integration-{uuid.uuid4().hex}@example.com",
            "abc12345",
            "avatar_user",
        )
        headers = {"Authorization": f"Bearer {token_payload['access_token']}"}
        first_image = BytesIO()
        Image.new("RGB", (800, 600), "#336699").save(first_image, format="PNG")
        first_response = await client.post(
            "/api/auth/me/avatar",
            files={"file": ("avatar.png", first_image.getvalue(), "image/png")},
            headers=headers,
        )
        assert first_response.status_code == 200, first_response.text
        first_url = first_response.json()["avatar_url"]
        assert first_url.startswith("/api/auth/avatars/")
        assert (await client.get(first_url)).status_code == 401
        stored_response = await client.get(first_url, headers=headers)
        assert stored_response.status_code == 200
        assert stored_response.headers["content-type"] == "image/webp"
        assert stored_response.headers["cache-control"] == "private, no-store"
        with Image.open(BytesIO(stored_response.content)) as stored_image:
            assert stored_image.size == (512, 512)
        replacement = BytesIO()
        Image.new("RGB", (400, 900), "#993366").save(replacement, format="JPEG")
        replacement_response = await client.post(
            "/api/auth/me/avatar",
            files={"file": ("replacement.jpg", replacement.getvalue(), "image/jpeg")},
            headers=headers,
        )
        assert replacement_response.status_code == 200, replacement_response.text
        replacement_url = replacement_response.json()["avatar_url"]
        assert replacement_url != first_url
        assert (await client.get(replacement_url, headers=headers)).status_code == 200
        assert (await client.get(first_url, headers=headers)).status_code == 404
