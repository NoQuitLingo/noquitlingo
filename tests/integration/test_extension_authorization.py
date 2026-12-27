# ruff: noqa: F811 -- shared real SQL fixture
"""Mobile-approved extension sessions through FastAPI and real persistence."""

import asyncio
from datetime import timedelta

from fastapi import Depends, FastAPI
from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
import sqlalchemy as sa

from app.api.routers.core.auth import router as auth_router
from app.api.routers.core.extension_auth import router
from app.api.security.auth_deps import get_current_asset_principal, require_current_user
from app.app_factory import register_exception_handlers
from app.config import settings
from app.core.db import Base, get_async_session_factory, get_db
from app.core.datetime_utils import utc_now
from app.core.native_api import NativeApiMiddleware
from app.db.extension_auth_v1 import upgrade_extension_auth_v1
from app.models.auth.extension_auth_orm import ExtensionPairingRequest, ExtensionSession
from app.models.auth.user_orm import AuthRetryLimit, User
from app.models.core.managed_storage_orm import ManagedObject
from app.services.core.account_write_guard import AccountWriteContextMiddleware
from app.services.core.auth import authenticate_token, create_token_pair
from tests.helpers.extension_pairing import (
    CLIENT,
    DEVICES,
    EXTENSION_ID,
    PAIRING,
    approve_pairing,
    begin_pairing,
    claim_pairing,
)
from tests.helpers.library_runtime import library_database  # noqa: F401

pytestmark = [pytest.mark.integration, pytest.mark.asyncio(loop_scope="function")]


def bearer(tokens):
    return {"Authorization": f"Bearer {tokens['access_token']}"}


@pytest_asyncio.fixture(loop_scope="function")
async def runtime(library_database, monkeypatch):
    engine, sessions = library_database
    monkeypatch.setattr(
        settings, "AUTH_EXTENSION_PAIRING_CLIENTS", {CLIENT: [EXTENSION_ID]}
    )
    monkeypatch.setattr(settings, "AUTH_EMAIL_VERIFICATION_ENABLED", True)
    async with engine.begin() as conn:
        await conn.run_sync(
            Base.metadata.create_all,
            tables=[ManagedObject.__table__, User.__table__, AuthRetryLimit.__table__],
        )
        await conn.run_sync(upgrade_extension_auth_v1)
    async with sessions() as db:
        user, other = [
            User(
                email=f"{name}@example.com", hashed_password="fixture", is_verified=True
            )
            for name in ("extension", "other")
        ]
        db.add_all([user, other])
        await db.commit()
        mobile = create_token_pair(user)
        other_mobile = create_token_pair(other)
    app = FastAPI()
    app.add_middleware(AccountWriteContextMiddleware)
    app.add_middleware(NativeApiMiddleware, native_origin="https://native.test")
    register_exception_handlers(app)
    app.include_router(auth_router)
    app.include_router(router)

    @app.get("/api/learning/highlight-state")
    async def learning(principal=Depends(require_current_user)):
        return {"user_id": principal.user_id}

    @app.get("/api/private-asset")
    async def asset(principal=Depends(get_current_asset_principal)):
        return {"user_id": principal.user_id}

    async def request_db():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_async_session_factory] = lambda: sessions
    app.dependency_overrides[get_db] = request_db
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="https://native.test"
    ) as client:
        yield client, sessions, mobile, other_mobile, user.id


async def refresh(client, token):
    return await client.post(
        "/api/auth/extension/token",
        data={
            "grant_type": "refresh_token",
            "client_id": CLIENT,
            "refresh_token": token,
        },
    )


async def connect(client, mobile):
    secret, _ = await approve_pairing(client, bearer(mobile))
    response = await claim_pairing(client, secret)
    assert response.status_code == 200
    return response.json()


async def test_pairing_session_rotation_and_independent_logout(runtime):
    client, sessions, mobile, _, uid = runtime
    client.cookies.set("refresh_token", mobile["refresh_token"])
    secret, proof = await begin_pairing(client, bearer(mobile))
    assert (await claim_pairing(client, secret)).json() == {"status": "pending"}
    assert (await client.post(f"{PAIRING}/approve", json=proof)).status_code == 401
    approval = await client.post(
        f"{PAIRING}/approve", json=proof, headers=bearer(mobile)
    )
    assert approval.status_code == 204
    preview = await claim_pairing(client, secret, confirm=False)
    assert preview.json() == {"status": "approved", "email": "extension@example.com"}
    assert (await client.get(DEVICES, headers=bearer(mobile))).json() == []
    response = await claim_pairing(client, secret)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "private, no-store"
    assert response.headers["pragma"] == "no-cache"
    assert "set-cookie" not in response.headers
    tokens = response.json()
    headers = bearer(tokens)
    profile = await client.get("/api/auth/me", headers=headers)
    assert profile.json()["id"] == uid
    assert "client_capabilities" not in profile.json()
    assert (
        await client.get("/api/learning/highlight-state", headers=headers)
    ).status_code == 200
    assert (
        await client.post(
            "/api/auth/refresh", json={"refresh_token": tokens["refresh_token"]}
        )
    ).status_code == 401
    # A paired session cannot become account-management or general asset authority.
    assert (await client.get(DEVICES, headers=headers)).status_code == 403
    assert (
        await client.patch(
            "/api/auth/me", json={"username": "changed"}, headers=headers
        )
    ).status_code == 403
    assert (await client.get("/api/private-asset", headers=headers)).status_code == 401
    assert (
        await authenticate_token(tokens["access_token"], session_factory=sessions)
        is None
    )
    assert (
        await client.post(
            "/api/auth/account-deletion",
            headers=headers,
            json={
                "current_password": "password",
                "request_id": "2ae7d25b-830a-4d18-a247-e8528989488b",
            },
        )
    ).status_code == 401
    assert (
        await client.post("/api/auth/account-deletion/status", headers=headers)
    ).status_code == 401
    rotated = await refresh(client, tokens["refresh_token"])
    assert rotated.status_code == 200 and "set-cookie" not in rotated.headers
    replacement = rotated.json()
    assert replacement["refresh_token"] != tokens["refresh_token"]
    revoke = await client.post(
        "/api/auth/extension/revoke",
        data={"client_id": CLIENT, "token": replacement["refresh_token"]},
    )
    assert revoke.status_code == 204 and "set-cookie" not in revoke.headers
    assert (await client.get("/api/auth/me", headers=headers)).status_code == 401
    assert (await refresh(client, replacement["refresh_token"])).json()[
        "error"
    ] == "invalid_grant"
    assert (await client.get("/api/auth/me", headers=bearer(mobile))).status_code == 200
    assert client.cookies.get("refresh_token") == mobile["refresh_token"]


async def test_consent_claim_and_device_management_are_isolated(runtime):
    client, _, mobile, other, _ = runtime
    secret, proof = await begin_pairing(client, bearer(mobile))
    for invalid in (bearer(other), bearer(await connect(client, other))):
        result = await client.post(f"{PAIRING}/approve", json=proof, headers=invalid)
        assert result.status_code in {400, 403}
    result = await client.post(f"{PAIRING}/approve", json=proof, headers=bearer(mobile))
    assert result.status_code == 204
    repeated = await client.post(
        f"{PAIRING}/reject", json=proof, headers=bearer(mobile)
    )
    assert repeated.status_code == 400
    assert (await claim_pairing(client, proof["approval_token"])).status_code == 400
    responses = await asyncio.gather(
        claim_pairing(client, secret), claim_pairing(client, secret)
    )
    assert sorted(response.status_code for response in responses) == [200, 400]
    tokens = next(r.json() for r in responses if r.status_code == 200)
    (device,) = (await client.get(DEVICES, headers=bearer(mobile))).json()
    assert set(device) == {"id", "client_id", "created_at", "expires_at"}
    path = f"{DEVICES}/{device['id']}"
    await client.delete(path, headers=bearer(other))
    assert (await client.get("/api/auth/me", headers=bearer(tokens))).status_code == 200
    assert (await client.delete(path, headers=bearer(mobile))).status_code == 204
    assert (await client.get(DEVICES, headers=bearer(mobile))).json() == []
    assert (await client.get("/api/auth/me", headers=bearer(tokens))).status_code == 401
    assert (await refresh(client, tokens["refresh_token"])).status_code == 400


async def test_rejected_or_unregistered_pairing(runtime):
    client, _, mobile, _, _ = runtime
    for extension_id, origin in [
        ("b" * 32, None),
        (EXTENSION_ID, "https://other.test"),
    ]:
        response = await client.post(
            f"{PAIRING}/start",
            json={"client_id": CLIENT, "extension_id": extension_id},
            headers={"Origin": origin} if origin else {},
        )
        assert response.status_code in {400, 403}
    secret, proof = await begin_pairing(client, bearer(mobile))
    rejected = await client.post(
        f"{PAIRING}/reject", json=proof, headers=bearer(mobile)
    )
    assert rejected.status_code == 204
    assert (await claim_pairing(client, secret)).json() == {"error": "access_denied"}


async def test_refresh_replay_revokes_family(runtime):
    client, _, mobile, _, _ = runtime
    tokens = await connect(client, mobile)
    responses = await asyncio.gather(
        refresh(client, tokens["refresh_token"]),
        refresh(client, tokens["refresh_token"]),
    )
    assert sorted(response.status_code for response in responses) == [200, 400]
    replacement = next(r.json() for r in responses if r.status_code == 200)
    assert (await refresh(client, replacement["refresh_token"])).status_code == 400
    assert (
        await client.get("/api/auth/me", headers=bearer(replacement))
    ).status_code == 401


@pytest.mark.parametrize(
    "changes",
    [
        {"is_verified": False},
        {"is_active": False},
        {"token_version": 1},
        {"deleted_at": "now", "is_active": False},
    ],
)
async def test_account_changes_retire_pending_grants_and_sessions(runtime, changes):
    client, sessions, mobile, _, uid = runtime
    tokens = await connect(client, mobile)
    pending, _ = await approve_pairing(client, bearer(mobile))
    async with sessions() as db:
        await db.execute(
            sa.update(User)
            .where(User.id == uid)
            .values(**{k: utc_now() if v == "now" else v for k, v in changes.items()})
        )
        await db.commit()
    assert (await claim_pairing(client, pending)).status_code == 400
    assert (await refresh(client, tokens["refresh_token"])).status_code == 400
    assert (
        await client.get("/api/learning/highlight-state", headers=bearer(tokens))
    ).status_code in {401, 403}


async def test_expired_grant_and_removed_client_fail_closed(runtime, monkeypatch):
    client, sessions, mobile, _, _ = runtime
    secret, _ = await approve_pairing(client, bearer(mobile))
    async with sessions() as db:
        await db.execute(
            sa.update(ExtensionPairingRequest).values(
                expires_at=utc_now() - timedelta(seconds=1)
            )
        )
        await db.commit()
    assert (await claim_pairing(client, secret)).status_code == 400
    tokens = await connect(client, mobile)
    monkeypatch.setattr(settings, "AUTH_EXTENSION_PAIRING_CLIENTS", {})
    assert (await client.get("/api/auth/me", headers=bearer(tokens))).status_code == 401
    assert (await refresh(client, tokens["refresh_token"])).status_code == 400


async def test_invalid_refresh_proof_cannot_revoke_a_session(runtime):
    client, _, mobile, _, _ = runtime
    tokens = await connect(client, mobile)
    prefix, signature = tokens["refresh_token"].rsplit(".", 1)
    forged = prefix + "." + ("a" if signature[0] != "a" else "b") + signature[1:]
    assert (await refresh(client, forged)).status_code == 400
    assert (await refresh(client, tokens["refresh_token"])).status_code == 200


async def test_anonymous_request_budget_has_a_retry_deadline(runtime):
    client, sessions, *_ = runtime
    from app.services.core.auth_retry import AuthRetry

    async with sessions() as db:
        db.add(
            AuthRetryLimit(
                key=AuthRetry.key("extension.pairing.start", "127.0.0.1"),
                window_count=12,
                window_started_at=utc_now(),
                updated_at=utc_now(),
            )
        )
        await db.commit()
    response = await client.post(
        f"{PAIRING}/start", json={"client_id": CLIENT, "extension_id": EXTENSION_ID}
    )
    assert response.status_code == 429
    assert 1 <= int(response.headers["retry-after"]) <= 60
    assert "no-store" in response.headers["cache-control"]


async def test_extension_schema_fences_deleted_accounts(runtime):
    _, sessions, _, _, uid = runtime
    async with sessions() as db:
        await db.execute(
            sa.update(User)
            .where(User.id == uid)
            .values(deleted_at=utc_now(), is_active=False)
        )
        await db.commit()
        owner = dict(
            user_id=uid,
            token_version=0,
            client_id=CLIENT,
            extension_id=EXTENSION_ID,
            expires_at=utc_now(),
        )
        for row in (
            ExtensionPairingRequest(
                secret_digest="a" * 64, code_digest="b" * 64, **owner
            ),
            ExtensionSession(
                id="a" * 32, refresh_digest="b" * 64, created_at=utc_now(), **owner
            ),
        ):
            with pytest.raises(sa.exc.IntegrityError):
                async with db.begin_nested():
                    db.add(row)
                    await db.flush()
