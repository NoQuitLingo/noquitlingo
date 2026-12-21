from contextlib import AsyncExitStack

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker

from app import app_factory
from app.config import settings
from app.core.db import get_async_session_factory, get_db

pytestmark = pytest.mark.integration


@pytest.fixture
async def native_app(monkeypatch, tmp_path, db_session):
    dist = tmp_path / "apps" / "web" / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "assets" / "example.js").write_text("// website-only", encoding="utf-8")
    (dist / "index.html").write_text("<html>Website fixture</html>", encoding="utf-8")
    monkeypatch.setattr(
        app_factory, "__file__", str(tmp_path / "app" / "app_factory.py")
    )
    monkeypatch.setattr(settings, "AUTH_SOCIAL_PUBLIC_ORIGIN", "https://web.test")
    monkeypatch.setattr(
        settings, "AUTH_SOCIAL_NATIVE_PUBLIC_ORIGIN", "https://native.test"
    )
    monkeypatch.setattr(settings, "ALLOW_REGISTRATION", True)
    monkeypatch.setattr(settings, "AUTH_TURNSTILE_REQUIRED", False)
    monkeypatch.setattr(settings, "AUTH_INVITE_SIGNUP_ENABLED", False)

    app = app_factory.create_app()
    sessions = async_sessionmaker(
        bind=await db_session.connection(),
        expire_on_commit=False,
        autoflush=False,
        join_transaction_mode="create_savepoint",
    )

    async def get_test_db():
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = get_test_db
    app.dependency_overrides[get_async_session_factory] = lambda: sessions
    return app


@pytest.mark.asyncio
async def test_native_authority_excludes_web_assets_and_does_not_trust_forwarded_host(
    native_app,
):
    async with AsyncExitStack() as scope:
        transport = ASGITransport(app=native_app)
        web = await scope.enter_async_context(
            AsyncClient(transport=transport, base_url="https://web.test")
        )
        native = await scope.enter_async_context(
            AsyncClient(transport=transport, base_url="https://native.test")
        )
        assert (
            "Website fixture"
            in (
                await web.get("/login", headers={"X-Forwarded-Host": "native.test"})
            ).text
        )
        assert (await web.get("/assets/example.js")).text == "// website-only"
        for path in (
            "/",
            "/login",
            "/mobile-pdf/item",
            "/docs",
            "/openapi.json",
            "/assets/example.js",
            "/api/auth/extension/authorize",
            "/api/unknown",
        ):
            response = await native.get(path, headers={"X-Forwarded-Host": "web.test"})
            assert response.status_code == 404, path
            assert response.headers["content-type"].startswith("application/json"), path
        spoofed = await native.get(
            "/", headers={"Host": "unknown.test", "X-Forwarded-Host": "native.test"}
        )
        assert spoofed.status_code == 421
        duplicate = await native.get(
            "/", headers=[("Host", "native.test"), ("Host", "web.test")]
        )
        assert duplicate.status_code == 421


@pytest.mark.asyncio
async def test_native_password_session_and_sync_need_only_native_api(
    native_app, monkeypatch
):
    creds = {"email": "native-user@example.com", "password": "native-test-1234"}
    async with AsyncClient(
        transport=ASGITransport(app=native_app), base_url="https://web.test"
    ) as web:
        assert (
            await web.post("/api/auth/register", json={**creds, "terms_version": "1.0"})
        ).status_code == 201
        assert (await web.post("/api/auth/login", json=creds)).status_code == 200

    async with AsyncClient(
        transport=ASGITransport(app=native_app), base_url="https://native.test"
    ) as native:
        login = await native.post("/api/auth/login", json=creds)
        assert login.status_code == 200
        refresh = await native.post(
            "/api/auth/refresh", json={"refresh_token": login.json()["refresh_token"]}
        )
        assert refresh.status_code == 200
        headers = {"Authorization": f"Bearer {refresh.json()['access_token']}"}
        profile = await native.get("/api/auth/me", headers=headers)
        assert profile.status_code == 200 and profile.json()["email"] == creds["email"]
        assert profile.headers["cache-control"] == "private, no-store"
        assert (
            await native.get("/api/content/notes/sync", headers=headers)
        ).status_code == 200
        assert (await native.post("/api/auth/logout")).status_code == 200
        assert (await native.post("/api/auth/refresh")).status_code == 401

        monkeypatch.setattr(settings, "ACCESS_TOKEN_EXPIRE_MINUTES", -1)
        expired = await native.post("/api/auth/login", json=creds)
        assert expired.status_code == 200
        rejected = await native.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {expired.json()['access_token']}"},
        )
        assert rejected.status_code == 401
