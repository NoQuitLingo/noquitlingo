# ruff: noqa: F811 -- shared real SQL fixture
"""Real persistence and HTTP contracts for extension code/PKCE and revocation."""

import asyncio
import base64
import hashlib
from datetime import timedelta
from urllib.parse import parse_qs, urlsplit

from fastapi import Depends, FastAPI
from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
import sqlalchemy as sa

from app.api.routers.core.auth import router as auth_router
from app.api.routers.core.extension_auth import router
from app.api.security.auth_deps import get_current_asset_principal, require_current_user
from app.app_factory import register_exception_handlers
from app.config import settings, Settings
from app.core.db import Base, get_async_session_factory, get_db
from app.core.datetime_utils import utc_now
from app.models.auth.extension_auth_orm import (
    ExtensionAuthorizationCode,
    ExtensionSession,
)
from app.models.auth.user_orm import AuthRetryLimit, User
from app.models.core.managed_storage_orm import ManagedObject
from app.services.core.auth import authenticate_token, create_token_pair
from tests.helpers.library_runtime import library_database  # noqa: F401

pytestmark = [pytest.mark.integration, pytest.mark.asyncio(loop_scope="function")]
CLIENT = "extension-test"
REDIRECT = "https://" + "a" * 32 + ".chromiumapp.org/oauth/callback"
VERIFIER = "a" * 43
CHALLENGE = (
    base64.urlsafe_b64encode(hashlib.sha256(VERIFIER.encode()).digest())
    .rstrip(b"=")
    .decode()
)
REQUEST = dict(
    client_id=CLIENT,
    redirect_uri=REDIRECT,
    response_type="code",
    code_challenge=CHALLENGE,
    code_challenge_method="S256",
    state="s" * 32,
)


@pytest_asyncio.fixture(loop_scope="function")
async def runtime(library_database, monkeypatch):
    engine, sessions = library_database
    monkeypatch.setattr(settings, "AUTH_EXTENSION_CLIENTS", {CLIENT: [REDIRECT]})
    monkeypatch.setattr(settings, "AUTH_EMAIL_VERIFICATION_ENABLED", True)
    async with engine.begin() as conn:
        await conn.run_sync(
            Base.metadata.create_all,
            tables=[
                ManagedObject.__table__,
                User.__table__,
                AuthRetryLimit.__table__,
                ExtensionAuthorizationCode.__table__,
                ExtensionSession.__table__,
            ],
        )
    async with sessions() as db:
        user = User(
            email="extension@example.com", hashed_password="test-only", is_verified=True
        )
        db.add(user)
        await db.commit()
        web = create_token_pair(user)
        uid = user.id
    app = FastAPI()
    from app.services.core.account_write_guard import AccountWriteContextMiddleware

    app.add_middleware(AccountWriteContextMiddleware)
    register_exception_handlers(app)
    app.include_router(auth_router)
    app.include_router(router)

    @app.get("/api/learning/highlight-state")
    async def learning(principal=Depends(require_current_user)):
        return {"user_id": principal.user_id}

    @app.get("/private-asset")
    async def asset(principal=Depends(get_current_asset_principal)):
        return {"user_id": principal.user_id}

    async def request_db():
        async with sessions() as db:
            yield db

    app.dependency_overrides[get_async_session_factory] = lambda: sessions
    app.dependency_overrides[get_db] = request_db
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="https://test"
    ) as client:
        yield client, sessions, web, uid


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


async def approve(client, web, **changes):
    response = await client.get(
        "/api/auth/extension/authorization-context", params={**REQUEST, **changes}
    )
    assert response.status_code == 200, response.text
    context = response.json()
    response = await client.post(
        "/api/auth/extension/authorize",
        json={"request_token": context["request_token"]},
        headers=bearer(web["access_token"]),
    )
    assert response.status_code == 200, response.text
    url = urlsplit(response.json()["redirect_url"])
    assert f"{url.scheme}://{url.netloc}{url.path}" == REDIRECT
    assert parse_qs(url.query)["state"] == [REQUEST["state"]]
    return parse_qs(url.query)["code"][0], context


async def exchange(client, code, **changes):
    return await client.post(
        "/api/auth/extension/token",
        data={
            "grant_type": "authorization_code",
            "client_id": CLIENT,
            "code": code,
            "redirect_uri": REDIRECT,
            "code_verifier": VERIFIER,
            **changes,
        },
    )


async def refresh(client, token):
    return await client.post(
        "/api/auth/extension/token",
        data={
            "grant_type": "refresh_token",
            "client_id": CLIENT,
            "refresh_token": token,
        },
    )


async def test_code_session_rotation_and_independent_logout(runtime):
    client, sessions, web, uid = runtime
    client.cookies.set("refresh_token", web["refresh_token"])
    code, context = await approve(client, web)
    assert "access_token" not in context and "refresh_token" not in context
    response = await exchange(client, code)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["pragma"] == "no-cache"
    assert "set-cookie" not in response.headers
    tokens = response.json()
    profile = await client.get("/api/auth/me", headers=bearer(tokens["access_token"]))
    assert profile.json()["id"] == uid
    assert "client_capabilities" not in profile.json()
    assert (
        await client.get(
            "/api/learning/highlight-state", headers=bearer(tokens["access_token"])
        )
    ).status_code == 200
    assert (
        await client.post(
            "/api/auth/refresh", json={"refresh_token": tokens["refresh_token"]}
        )
    ).status_code == 401
    # Extension access cannot become website/account-management authority.
    assert (
        await client.patch(
            "/api/auth/me",
            json={"username": "changed"},
            headers=bearer(tokens["access_token"]),
        )
    ).status_code == 403
    assert (
        await client.get("/private-asset", headers=bearer(tokens["access_token"]))
    ).status_code == 401
    assert (
        await authenticate_token(tokens["access_token"], session_factory=sessions)
        is None
    )
    assert (
        await client.post(
            "/api/auth/account-deletion",
            headers=bearer(tokens["access_token"]),
            json={
                "current_password": "password",
                "request_id": "2ae7d25b-830a-4d18-a247-e8528989488b",
            },
        )
    ).status_code == 401
    assert (
        await client.post(
            "/api/auth/account-deletion/status", headers=bearer(tokens["access_token"])
        )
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
    assert (
        await client.get("/api/auth/me", headers=bearer(tokens["access_token"]))
    ).status_code == 401
    assert (await refresh(client, replacement["refresh_token"])).json()[
        "error"
    ] == "invalid_grant"
    assert (
        await client.get("/api/auth/me", headers=bearer(web["access_token"]))
    ).status_code == 200
    assert client.cookies.get("refresh_token") == web["refresh_token"]


async def test_code_and_approval_are_single_use(runtime):
    client, _, web, _ = runtime
    code, context = await approve(client, web)
    repeated = await client.post(
        "/api/auth/extension/authorize",
        json={"request_token": context["request_token"]},
        headers=bearer(web["access_token"]),
    )
    assert repeated.status_code == 400
    responses = await asyncio.gather(exchange(client, code), exchange(client, code))
    assert sorted(response.status_code for response in responses) == [200, 400]


@pytest.mark.parametrize(
    "change",
    [
        {"code_verifier": "b" * 43},
        {"redirect_uri": REDIRECT + "/extra"},
        {"client_id": "different"},
        {"code_verifier": "short"},
    ],
)
async def test_exchange_checks_every_binding(runtime, change):
    client, _, web, _ = runtime
    code, _ = await approve(client, web)
    assert (await exchange(client, code, **change)).status_code == 400
    assert (await exchange(client, code)).status_code == 200


@pytest.mark.parametrize(
    "change",
    [
        {"redirect_uri": "https://evil.example/callback"},
        {"redirect_uri": REDIRECT + "?next=evil"},
        {"code_challenge_method": "plain"},
        {"state": ""},
        {"client_id": "unregistered"},
    ],
)
async def test_untrusted_requests_never_redirect(runtime, change):
    client, _, _, _ = runtime
    response = await client.get(
        "/api/auth/extension/authorization-context", params={**REQUEST, **change}
    )
    assert response.status_code in {400, 422}
    assert "location" not in response.headers


async def test_refresh_replay_revokes_family(runtime):
    client, _, web, _ = runtime
    code, _ = await approve(client, web)
    tokens = (await exchange(client, code)).json()
    responses = await asyncio.gather(
        refresh(client, tokens["refresh_token"]),
        refresh(client, tokens["refresh_token"]),
    )
    assert sorted(response.status_code for response in responses) == [200, 400]
    replacement = next(r.json() for r in responses if r.status_code == 200)
    assert (await refresh(client, replacement["refresh_token"])).status_code == 400
    assert (
        await client.get("/api/auth/me", headers=bearer(replacement["access_token"]))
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
async def test_account_changes_retire_pending_codes_and_sessions(runtime, changes):
    client, sessions, web, uid = runtime
    code, _ = await approve(client, web)
    tokens = (await exchange(client, code)).json()
    pending, _ = await approve(client, web)
    async with sessions() as db:
        await db.execute(
            sa.update(User)
            .where(User.id == uid)
            .values(**{k: utc_now() if v == "now" else v for k, v in changes.items()})
        )
        await db.commit()
    assert (await exchange(client, pending)).status_code == 400
    assert (await refresh(client, tokens["refresh_token"])).status_code == 400
    assert (
        await client.get(
            "/api/learning/highlight-state", headers=bearer(tokens["access_token"])
        )
    ).status_code in {401, 403}


async def test_expired_code_and_removed_client_fail_closed(runtime, monkeypatch):
    client, sessions, web, _ = runtime
    code, _ = await approve(client, web)
    async with sessions() as db:
        await db.execute(
            sa.update(ExtensionAuthorizationCode).values(
                expires_at=utc_now() - timedelta(seconds=1)
            )
        )
        await db.commit()
    assert (await exchange(client, code)).status_code == 400
    code, _ = await approve(client, web)
    tokens = (await exchange(client, code)).json()
    monkeypatch.setattr(settings, "AUTH_EXTENSION_CLIENTS", {})
    assert (
        await client.get("/api/auth/me", headers=bearer(tokens["access_token"]))
    ).status_code == 401
    assert (await refresh(client, tokens["refresh_token"])).status_code == 400


async def test_context_cannot_be_forged_or_approved_by_extension(runtime):
    client, _, web, _ = runtime
    code, context = await approve(client, web)
    tokens = (await exchange(client, code)).json()
    for headers, signed in [
        ({}, context["request_token"]),
        (bearer(web["access_token"]), "forged"),
        (bearer(tokens["access_token"]), context["request_token"]),
        (
            {**bearer(web["access_token"]), "Origin": "https://evil.example"},
            context["request_token"],
        ),
    ]:
        response = await client.post(
            "/api/auth/extension/authorize",
            json={"request_token": signed},
            headers=headers,
        )
        assert response.status_code in {400, 401, 403}
    assert parse_qs(urlsplit(context["cancel_url"]).query) == {
        "error": ["access_denied"],
        "state": [REQUEST["state"]],
    }


async def test_invalid_refresh_proof_cannot_revoke_a_session(runtime):
    client, _, web, _ = runtime
    code, _ = await approve(client, web)
    tokens = (await exchange(client, code)).json()
    prefix, signature = tokens["refresh_token"].rsplit(".", 1)
    forged = prefix + "." + ("a" if signature[0] != "a" else "b") + signature[1:]
    assert (await refresh(client, forged)).status_code == 400
    assert (await refresh(client, tokens["refresh_token"])).status_code == 200


async def test_anonymous_request_budget_has_a_retry_deadline(runtime):
    client, sessions, _, _ = runtime
    from app.services.core.auth_retry import AuthRetry

    async with sessions() as db:
        db.add(
            AuthRetryLimit(
                key=AuthRetry.key("extension", "127.0.0.1"),
                window_count=60,
                window_started_at=utc_now(),
                updated_at=utc_now(),
            )
        )
        await db.commit()
    response = await client.get(
        "/api/auth/extension/authorization-context", params=REQUEST
    )
    assert response.status_code == 429
    assert 1 <= int(response.headers["retry-after"]) <= 60
    assert "no-store" in response.headers["cache-control"]


async def test_extension_migration_is_additive_and_fences_deleted_accounts(
    library_database,
):
    from app.db.extension_auth_v1 import (
        upgrade_extension_auth_v1,
        downgrade_extension_auth_v1,
    )
    from sqlalchemy.exc import IntegrityError

    engine, _ = library_database
    async with engine.begin() as conn:
        await conn.execute(
            sa.text(
                "CREATE TABLE users (id INTEGER PRIMARY KEY, is_active BOOLEAN NOT NULL, deleted_at TIMESTAMP)"
            )
        )
        await conn.execute(sa.text("INSERT INTO users (id,is_active) VALUES (1,TRUE)"))
        await conn.run_sync(upgrade_extension_auth_v1)
        await conn.run_sync(upgrade_extension_auth_v1)
        await conn.execute(
            sa.text(
                "UPDATE users SET deleted_at=CURRENT_TIMESTAMP,is_active=FALSE WHERE id=1"
            )
        )
        assert await conn.scalar(sa.text("SELECT COUNT(*) FROM users")) == 1
        for table, values in [
            (
                ExtensionAuthorizationCode.__table__,
                dict(
                    digest="a" * 64,
                    request_id="b" * 32,
                    user_id=1,
                    token_version=0,
                    client_id=CLIENT,
                    redirect_uri=REDIRECT,
                    code_challenge=CHALLENGE,
                    expires_at=utc_now(),
                ),
            ),
            (
                ExtensionSession.__table__,
                dict(
                    id="a" * 32,
                    user_id=1,
                    token_version=0,
                    client_id=CLIENT,
                    redirect_uri=REDIRECT,
                    refresh_digest="b" * 64,
                    created_at=utc_now(),
                    expires_at=utc_now(),
                ),
            ),
        ]:
            with pytest.raises(IntegrityError):
                async with conn.begin_nested():
                    await conn.execute(table.insert().values(**values))
        await conn.run_sync(downgrade_extension_auth_v1)
        names = await conn.run_sync(lambda sync: sa.inspect(sync).get_table_names())
        assert "extension_sessions" not in names and "users" in names


async def test_registered_redirects_are_exact_and_not_wildcards():
    assert Settings.parse_extension_clients({CLIENT: [REDIRECT]}) == {
        CLIENT: [REDIRECT]
    }
    for url in [
        "https://*.chromiumapp.org/callback",
        REDIRECT + "?x=1",
        REDIRECT.replace("https:", "http:"),
        REDIRECT + "/../escape",
    ]:
        with pytest.raises(ValueError):
            Settings.parse_extension_clients({CLIENT: [url]})
