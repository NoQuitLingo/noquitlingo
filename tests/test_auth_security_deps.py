import pytest
from fastapi import HTTPException

from app.api.security import auth_deps


@pytest.mark.asyncio
async def test_get_current_user_optional_paths(monkeypatch):
    user = type("User", (), {"id": "u1", "is_active": True})()

    async def fake_get_user_by_id(db, user_id):
        return user if user_id == "u1" else None

    monkeypatch.setattr(auth_deps, "get_user_by_id", fake_get_user_by_id)
    monkeypatch.setattr(
        auth_deps,
        "verify_token",
        lambda token, expected_type=None: type("TokenData", (), {"user_id": "u1"})(),
    )

    assert await auth_deps.get_current_user(token=None, db=object()) is None
    assert await auth_deps.get_current_user(token="ok", db=object()) is user


@pytest.mark.asyncio
async def test_get_current_user_invalid_or_inactive(monkeypatch):
    async def fake_get_user_by_id(db, user_id):
        return type("User", (), {"id": user_id, "is_active": False})()

    monkeypatch.setattr(auth_deps, "get_user_by_id", fake_get_user_by_id)
    monkeypatch.setattr(auth_deps, "verify_token", lambda *_args, **_kwargs: None)

    assert await auth_deps.get_current_user(token="bad", db=object()) is None

    monkeypatch.setattr(
        auth_deps,
        "verify_token",
        lambda *_args, **_kwargs: type("TokenData", (), {"user_id": "u2"})(),
    )
    assert await auth_deps.get_current_user(token="inactive", db=object()) is None


@pytest.mark.asyncio
async def test_require_current_user_and_get_current_user_id(monkeypatch):
    with pytest.raises(HTTPException) as exc:
        await auth_deps.require_current_user(user=None)
    assert exc.value.status_code == 401

    user = type("User", (), {"id": 123})()
    assert await auth_deps.require_current_user(user=user) is user
    assert await auth_deps.get_current_user_id(user=user) == "123"

    monkeypatch.setattr(auth_deps.settings, "DATABASE_URL", "sqlite+aiosqlite:///local.db")
    monkeypatch.setattr(auth_deps.settings, "LUMORALINGO_LOCAL_DATABASE_PATH", "local.db")
    monkeypatch.setattr(auth_deps.settings, "LUMORALINGO_LOCAL_PROFILE_ID", "local-profile-1")
    assert (
        await auth_deps.get_current_user_id(
            user=None, local_profile_id="local-profile-1"
        )
        == "local:local-profile-1"
    )
    assert (
        await auth_deps.get_optional_current_user_id(
            user=None, local_profile_id="local-profile-1"
        )
        == "local:local-profile-1"
    )


@pytest.mark.asyncio
async def test_local_profile_auth_requires_local_sqlite(monkeypatch):
    monkeypatch.setattr(
        auth_deps.settings,
        "DATABASE_URL",
        "postgresql+asyncpg://localhost/lumora",
    )
    monkeypatch.setattr(auth_deps.settings, "LUMORALINGO_LOCAL_DATABASE_PATH", "")

    with pytest.raises(HTTPException) as exc:
        await auth_deps.get_current_user_id(
            user=None, local_profile_id="local-profile-1"
        )

    assert exc.value.status_code == 401


@pytest.mark.asyncio
async def test_local_profile_auth_rejects_invalid_profile_id(monkeypatch):
    monkeypatch.setattr(auth_deps.settings, "DATABASE_URL", "sqlite+aiosqlite:///local.db")
    monkeypatch.setattr(auth_deps.settings, "LUMORALINGO_LOCAL_DATABASE_PATH", "local.db")
    monkeypatch.setattr(auth_deps.settings, "LUMORALINGO_LOCAL_PROFILE_ID", "local-profile-1")

    with pytest.raises(HTTPException) as exc:
        await auth_deps.get_current_user_id(
            user=None, local_profile_id="../profile"
        )

    assert exc.value.status_code == 401


@pytest.mark.asyncio
async def test_local_profile_auth_rejects_unbound_profile_id(monkeypatch):
    monkeypatch.setattr(auth_deps.settings, "DATABASE_URL", "sqlite+aiosqlite:///local.db")
    monkeypatch.setattr(auth_deps.settings, "LUMORALINGO_LOCAL_DATABASE_PATH", "local.db")
    monkeypatch.setattr(auth_deps.settings, "LUMORALINGO_LOCAL_PROFILE_ID", "local-profile-1")

    with pytest.raises(HTTPException) as exc:
        await auth_deps.get_current_user_id(
            user=None, local_profile_id="other-local-profile"
        )

    assert exc.value.status_code == 401


@pytest.mark.asyncio
async def test_asset_auth_accepts_local_profile_query_fallback(monkeypatch):
    monkeypatch.setattr(auth_deps.settings, "DATABASE_URL", "sqlite+aiosqlite:///local.db")
    monkeypatch.setattr(auth_deps.settings, "LUMORALINGO_LOCAL_DATABASE_PATH", "local.db")
    monkeypatch.setattr(auth_deps.settings, "LUMORALINGO_LOCAL_PROFILE_ID", "local-profile-1")

    assert (
        await auth_deps.get_current_user_id_with_access_or_refresh(
            local_profile_id_query="local-profile-1",
            db=object(),
        )
        == "local:local-profile-1"
    )
