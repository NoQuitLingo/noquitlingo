from dataclasses import FrozenInstanceError, asdict
from datetime import datetime, timezone
from types import SimpleNamespace

import jwt
import pytest
from fastapi import HTTPException

from app.api.security import auth_deps
from app.models.auth.auth_schemas import TokenData


class _Session:
    def __init__(self, row):
        self.row = row

    async def connection(self):
        return object()

    async def execute(self, _statement):
        row = self.row

        class _Result:
            def one_or_none(self):
                return row

        return _Result()

    async def scalar(self, _statement):
        return self.row


class _SessionContext:
    def __init__(self, row):
        self.session = _Session(row)
        self.closed = False

    async def __aenter__(self):
        return self.session

    async def __aexit__(self, exc_type, exc, tb):
        self.closed = True
        return None


def _session_factory(row):
    return lambda: _SessionContext(row)


@pytest.mark.asyncio
async def test_get_current_user_optional_paths(monkeypatch):
    monkeypatch.setattr(
        auth_deps,
        "verify_token",
        lambda token, expected_type=None: TokenData(user_id=1),
    )

    assert (
        await auth_deps.get_current_user(
            token=None,
            session_factory=_session_factory(None),
        )
        is None
    )
    principal = await auth_deps.get_current_user(
        token="ok",
        session_factory=_session_factory(
            type("Row", (), {"id": 1, "is_active": True, "token_version": 0})()
        ),
    )
    assert principal == auth_deps.AuthenticatedPrincipal(user_id=1)


@pytest.mark.asyncio
async def test_get_current_user_invalid_or_inactive(monkeypatch):
    monkeypatch.setattr(auth_deps, "verify_token", lambda *_args, **_kwargs: None)

    assert (
        await auth_deps.get_current_user(
            token="bad",
            session_factory=_session_factory(None),
        )
        is None
    )

    monkeypatch.setattr(
        auth_deps,
        "verify_token",
        lambda *_args, **_kwargs: TokenData(user_id=2),
    )
    assert (
        await auth_deps.get_current_user(
            token="inactive",
            session_factory=_session_factory(
                type("Row", (), {"id": 2, "is_active": False, "token_version": 0})()
            ),
        )
        is None
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("token_version", [0, 7])
@pytest.mark.parametrize("has_expiry", [True, False], ids=["expiring", "legacy"])
async def test_get_current_user_projects_detached_verified_identity(
    token_version, has_expiry
):
    expires_at = int(datetime.now(timezone.utc).timestamp()) + 300
    payload = {"sub": "42", "type": "access", "token_version": token_version}
    if has_expiry:
        payload["exp"] = expires_at
    token = jwt.encode(
        payload, auth_deps.settings.SECRET_KEY, algorithm=auth_deps.settings.ALGORITHM
    )
    row = SimpleNamespace(id=42, is_active=True, token_version=token_version)
    context = _SessionContext(row)

    principal = await auth_deps.get_current_user(
        token=token, session_factory=lambda: context
    )

    assert context.closed
    assert isinstance(principal, auth_deps.AuthenticatedPrincipal)
    row.id = 99
    row.is_active = False
    row.token_version += 1
    assert asdict(principal) == {
        "user_id": 42,
        "token_version": token_version,
        "token_expires_at": expires_at if has_expiry else None,
    }
    for field in ("user_id", "token_version", "token_expires_at"):
        with pytest.raises(FrozenInstanceError):
            setattr(principal, field, 999)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("token_version", "row"),
    [
        pytest.param(
            7,
            SimpleNamespace(id=42, is_active=True, token_version=8),
            id="stale-epoch",
        ),
        pytest.param(
            0,
            SimpleNamespace(id=42, is_active=True, token_version=7),
            id="revoked-legacy-epoch",
        ),
        pytest.param(
            7,
            SimpleNamespace(id=42, is_active=False, token_version=7),
            id="inactive",
        ),
        pytest.param(7, None, id="missing-user"),
    ],
)
async def test_get_current_user_denies_revoked_or_inactive_identity(token_version, row):
    token = jwt.encode(
        {
            "sub": "42",
            "type": "access",
            "token_version": token_version,
            "exp": int(datetime.now(timezone.utc).timestamp()) + 300,
        },
        auth_deps.settings.SECRET_KEY,
        algorithm=auth_deps.settings.ALGORITHM,
    )
    context = _SessionContext(row)

    assert (
        await auth_deps.get_current_user(token=token, session_factory=lambda: context)
        is None
    )
    assert context.closed


@pytest.mark.asyncio
async def test_require_current_user_and_get_current_user_id(monkeypatch):
    with pytest.raises(HTTPException) as exc:
        await auth_deps.require_current_user(principal=None)
    assert exc.value.status_code == 401

    principal = auth_deps.AuthenticatedPrincipal(user_id=123)
    assert await auth_deps.require_current_user(principal=principal) is principal
    assert await auth_deps.get_current_user_id(principal=principal) == "123"

    monkeypatch.setattr(
        auth_deps.settings, "DATABASE_URL", "sqlite+aiosqlite:///local.db"
    )
    monkeypatch.setattr(
        auth_deps.settings, "LUMORALINGO_LOCAL_DATABASE_PATH", "local.db"
    )
    monkeypatch.setattr(
        auth_deps.settings, "LUMORALINGO_LOCAL_PROFILE_ID", "local-profile-1"
    )
    assert (
        await auth_deps.get_current_user_id(
            principal=None, local_profile_id="local-profile-1"
        )
        == "local:local-profile-1"
    )
    assert (
        await auth_deps.get_optional_current_user_id(
            principal=None, local_profile_id="local-profile-1"
        )
        == "local:local-profile-1"
    )


@pytest.mark.asyncio
async def test_current_user_access_recognizes_admin_local_and_normal_users():
    local = await auth_deps.get_current_user_access(
        user_id="local:profile-1",
        session_factory=_session_factory(None),
    )
    admin = await auth_deps.get_current_user_access(
        user_id="7",
        session_factory=_session_factory("admin"),
    )
    normal = await auth_deps.get_current_user_access(
        user_id="8",
        session_factory=_session_factory("user"),
    )
    synthetic = await auth_deps.get_current_user_access(
        user_id="fixture-user",
        session_factory=_session_factory("admin"),
    )

    assert local == auth_deps.UserAccessContext(
        user_id="local:profile-1", is_admin_or_local=True
    )
    assert admin.is_admin_or_local is True
    assert normal.is_admin_or_local is False
    assert synthetic.is_admin_or_local is False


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
            principal=None, local_profile_id="local-profile-1"
        )

    assert exc.value.status_code == 401


@pytest.mark.asyncio
async def test_local_profile_auth_rejects_invalid_profile_id(monkeypatch):
    monkeypatch.setattr(
        auth_deps.settings, "DATABASE_URL", "sqlite+aiosqlite:///local.db"
    )
    monkeypatch.setattr(
        auth_deps.settings, "LUMORALINGO_LOCAL_DATABASE_PATH", "local.db"
    )
    monkeypatch.setattr(
        auth_deps.settings, "LUMORALINGO_LOCAL_PROFILE_ID", "local-profile-1"
    )

    with pytest.raises(HTTPException) as exc:
        await auth_deps.get_current_user_id(
            principal=None, local_profile_id="../profile"
        )

    assert exc.value.status_code == 401


@pytest.mark.asyncio
async def test_local_profile_auth_rejects_unbound_profile_id(monkeypatch):
    monkeypatch.setattr(
        auth_deps.settings, "DATABASE_URL", "sqlite+aiosqlite:///local.db"
    )
    monkeypatch.setattr(
        auth_deps.settings, "LUMORALINGO_LOCAL_DATABASE_PATH", "local.db"
    )
    monkeypatch.setattr(
        auth_deps.settings, "LUMORALINGO_LOCAL_PROFILE_ID", "local-profile-1"
    )

    with pytest.raises(HTTPException) as exc:
        await auth_deps.get_current_user_id(
            principal=None, local_profile_id="other-local-profile"
        )

    assert exc.value.status_code == 401


@pytest.mark.asyncio
async def test_asset_auth_accepts_local_profile_query_fallback(monkeypatch):
    monkeypatch.setattr(
        auth_deps.settings, "DATABASE_URL", "sqlite+aiosqlite:///local.db"
    )
    monkeypatch.setattr(
        auth_deps.settings, "LUMORALINGO_LOCAL_DATABASE_PATH", "local.db"
    )
    monkeypatch.setattr(
        auth_deps.settings, "LUMORALINGO_LOCAL_PROFILE_ID", "local-profile-1"
    )

    assert (
        await auth_deps.get_current_user_id_with_access_or_refresh(
            local_profile_id_query="local-profile-1",
        )
        == "local:local-profile-1"
    )


@pytest.mark.asyncio
async def test_asset_auth_uses_short_session_for_cloud_user(monkeypatch):
    monkeypatch.setattr(
        auth_deps,
        "verify_token",
        lambda *_args, **_kwargs: type(
            "TokenData", (), {"user_id": 7, "token_version": 3}
        )(),
    )

    user_id = await auth_deps.get_current_user_id_with_access_or_refresh(
        token="access-token",
        session_factory=_session_factory(
            type("Row", (), {"id": 7, "is_active": True, "token_version": 3})()
        ),
    )

    assert user_id == "7"
