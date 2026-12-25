import asyncio
from dataclasses import FrozenInstanceError, asdict
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import Mock, call

import jwt
import pytest
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.security import auth_deps
from app.db.pragmas import install_sqlite_pragmas
from app.models.auth.auth_schemas import TokenData
from app.models.auth.user_orm import User
from app.models.core.managed_storage_orm import ManagedObject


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
        "is_verified": False,
        "is_extension": False,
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
        auth_deps.settings, "NOQUITLINGO_LOCAL_DATABASE_PATH", "local.db"
    )
    monkeypatch.setattr(
        auth_deps.settings, "NOQUITLINGO_LOCAL_PROFILE_ID", "local-profile-1"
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
        "postgresql+asyncpg://localhost/noquitlingo",
    )
    monkeypatch.setattr(auth_deps.settings, "NOQUITLINGO_LOCAL_DATABASE_PATH", "")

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
        auth_deps.settings, "NOQUITLINGO_LOCAL_DATABASE_PATH", "local.db"
    )
    monkeypatch.setattr(
        auth_deps.settings, "NOQUITLINGO_LOCAL_PROFILE_ID", "local-profile-1"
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
        auth_deps.settings, "NOQUITLINGO_LOCAL_DATABASE_PATH", "local.db"
    )
    monkeypatch.setattr(
        auth_deps.settings, "NOQUITLINGO_LOCAL_PROFILE_ID", "local-profile-1"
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
        auth_deps.settings, "NOQUITLINGO_LOCAL_DATABASE_PATH", "local.db"
    )
    monkeypatch.setattr(
        auth_deps.settings, "NOQUITLINGO_LOCAL_PROFILE_ID", "local-profile-1"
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
            "TokenData", (), {"user_id": 7, "token_version": 3, "session_id": None}
        )(),
    )

    user_id = await auth_deps.get_current_user_id_with_access_or_refresh(
        token="access-token",
        session_factory=_session_factory(
            type("Row", (), {"id": 7, "is_active": True, "token_version": 3})()
        ),
    )

    assert user_id == "7"


@pytest.fixture(
    params=[
        "get_current_asset_principal",
        "get_current_user_id_with_access_or_refresh",
    ],
    ids=["principal", "legacy-id"],
)
def asset_dependency(request):
    return getattr(auth_deps, request.param)


@pytest.fixture
def asset_credentials():
    return {
        "token": None,
        "token_query": None,
        "access_token_query": None,
        "refresh_token_cookie": None,
        "local_profile_id": None,
        "local_profile_id_query": None,
    }


def _asset_token(*, user_id=42, token_version=7, expires_at=None, token_type="access"):
    payload = {"sub": str(user_id), "type": token_type}
    if token_version is not None:
        payload["token_version"] = token_version
    if expires_at is not None:
        payload["exp"] = expires_at
    return jwt.encode(
        payload, auth_deps.settings.SECRET_KEY, algorithm=auth_deps.settings.ALGORITHM
    )


def _expected_asset_result(dependency, **metadata):
    principal = auth_deps.AuthenticatedAssetPrincipal(**metadata)
    if dependency is auth_deps.get_current_asset_principal:
        return principal
    return principal.user_id


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "selected_index", range(4), ids=["header", "token", "access-token", "cookie"]
)
@pytest.mark.parametrize("has_expiry", [True, False], ids=["expiring", "legacy"])
async def test_asset_auth_preserves_selected_token_metadata(
    monkeypatch, asset_dependency, asset_credentials, selected_index, has_expiry
):
    sources = ["token", "token_query", "access_token_query", "refresh_token_cookie"]
    expires_at = int(datetime.now(timezone.utc).timestamp()) + 300
    for index, source in enumerate(sources):
        asset_credentials[source] = (
            "invalid-token"
            if index < selected_index
            else _asset_token(
                user_id=40 + index,
                token_version=3 + index,
                expires_at=None
                if index == selected_index and not has_expiry
                else expires_at + index,
                token_type="refresh" if index == 3 else "access",
            )
        )
    verify = Mock(wraps=auth_deps.verify_token)
    monkeypatch.setattr(auth_deps, "verify_token", verify)
    row = SimpleNamespace(
        id=40 + selected_index, is_active=True, token_version=3 + selected_index
    )
    context = _SessionContext(row)
    factory = Mock(return_value=context)

    result = await asset_dependency(**asset_credentials, session_factory=factory)

    factory.assert_called_once_with()
    assert context.closed
    assert verify.call_args_list == [
        call(
            asset_credentials[source],
            expected_type="refresh" if index == 3 else "access",
        )
        for index, source in enumerate(sources[: selected_index + 1])
    ]
    row.id = 99
    row.is_active = False
    row.token_version = 99
    assert result == _expected_asset_result(
        asset_dependency,
        user_id=str(40 + selected_index),
        token_version=3 + selected_index,
        token_expires_at=expires_at + selected_index
        if has_expiry and selected_index < 3
        else None,
    )


def test_asset_principal_is_frozen_and_defaults_to_server_only():
    principal = auth_deps.AuthenticatedAssetPrincipal(user_id="local:profile")
    assert asdict(principal) == {
        "user_id": "local:profile",
        "token_version": None,
        "token_expires_at": None,
    }
    for field in ("user_id", "token_version", "token_expires_at"):
        with pytest.raises(FrozenInstanceError):
            setattr(principal, field, 999)


@pytest.mark.asyncio
async def test_asset_auth_preserves_legacy_zero_epoch(
    asset_dependency, asset_credentials
):
    asset_credentials["token"] = _asset_token(token_version=None)
    context = _SessionContext(
        SimpleNamespace(id=42, is_active=True, token_version=None)
    )

    result = await asset_dependency(
        **asset_credentials, session_factory=lambda: context
    )

    assert context.closed
    assert result == _expected_asset_result(
        asset_dependency, user_id="42", token_version=0, token_expires_at=None
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "source", ["token", "refresh_token_cookie"], ids=["access", "refresh"]
)
@pytest.mark.parametrize(
    ("token_version", "row"),
    [
        pytest.param(
            7, SimpleNamespace(id=42, is_active=True, token_version=8), id="stale-epoch"
        ),
        pytest.param(
            None,
            SimpleNamespace(id=42, is_active=True, token_version=7),
            id="revoked-legacy-epoch",
        ),
        pytest.param(
            7, SimpleNamespace(id=42, is_active=False, token_version=7), id="inactive"
        ),
        pytest.param(7, None, id="missing-user"),
    ],
)
async def test_asset_auth_rejects_selected_account_without_falling_back(
    monkeypatch, asset_dependency, asset_credentials, source, token_version, row
):
    token_type = "refresh" if source == "refresh_token_cookie" else "access"
    asset_credentials[source] = _asset_token(
        token_version=token_version,
        token_type=token_type,
        expires_at=int(datetime.now(timezone.utc).timestamp()) + 300,
    )
    if source == "token":
        asset_credentials["token_query"] = _asset_token(user_id=99)
        asset_credentials["access_token_query"] = _asset_token(user_id=99)
        asset_credentials["refresh_token_cookie"] = _asset_token(
            user_id=99, token_type="refresh"
        )
    verify = Mock(wraps=auth_deps.verify_token)
    monkeypatch.setattr(auth_deps, "verify_token", verify)
    context = _SessionContext(row)

    with pytest.raises(HTTPException) as exc:
        await asset_dependency(**asset_credentials, session_factory=lambda: context)

    assert exc.value.status_code == 401
    assert exc.value.detail == "Not authenticated"
    assert exc.value.headers == {"WWW-Authenticate": "Bearer"}
    assert context.closed
    verify.assert_called_once_with(asset_credentials[source], expected_type=token_type)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("source", "token_type", "expires_at"),
    [
        pytest.param(None, None, None, id="no-credentials"),
        pytest.param("token", None, None, id="malformed"),
        pytest.param("token", "access", 1, id="expired-access"),
        pytest.param("refresh_token_cookie", "refresh", 1, id="expired-refresh"),
        pytest.param("token", "refresh", None, id="refresh-in-header"),
        pytest.param("token_query", "refresh", None, id="refresh-in-token-query"),
        pytest.param(
            "access_token_query", "refresh", None, id="refresh-in-access-token-query"
        ),
        pytest.param("refresh_token_cookie", "access", None, id="access-in-cookie"),
    ],
)
async def test_asset_auth_rejects_unusable_credentials_without_sql(
    asset_dependency, asset_credentials, source, token_type, expires_at
):
    if source:
        asset_credentials[source] = (
            _asset_token(token_type=token_type, expires_at=expires_at)
            if token_type
            else "invalid-token"
        )
    factory = Mock(side_effect=AssertionError("Unexpected database access"))

    with pytest.raises(HTTPException) as exc:
        await asset_dependency(**asset_credentials, session_factory=factory)

    assert exc.value.status_code == 401
    assert exc.value.detail == "Not authenticated"
    assert exc.value.headers == {"WWW-Authenticate": "Bearer"}
    factory.assert_not_called()


@pytest.mark.asyncio
async def test_asset_auth_rejects_verified_metadata_without_user_id(
    monkeypatch, asset_dependency, asset_credentials
):
    monkeypatch.setattr(
        auth_deps, "verify_token", lambda *_args, **_kwargs: TokenData()
    )
    asset_credentials["token"] = "access-token"
    factory = Mock(side_effect=AssertionError("Unexpected database access"))

    with pytest.raises(HTTPException) as exc:
        await asset_dependency(**asset_credentials, session_factory=factory)

    assert exc.value.status_code == 401
    assert exc.value.detail == "Not authenticated"
    assert exc.value.headers == {"WWW-Authenticate": "Bearer"}
    factory.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("header", "query", "lookups"),
    [
        pytest.param("profile-1", "ignored", ["profile-1"], id="header-first"),
        pytest.param(None, "profile-1", [None, "profile-1"], id="query"),
        pytest.param(
            "untrusted", "profile-1", ["untrusted", "profile-1"], id="query-fallback"
        ),
    ],
)
async def test_asset_auth_local_profile_precedes_tokens_without_metadata_or_sql(
    monkeypatch, asset_dependency, asset_credentials, header, query, lookups
):
    monkeypatch.setattr(
        auth_deps.settings, "DATABASE_URL", "sqlite+aiosqlite:///local.db"
    )
    monkeypatch.setattr(
        auth_deps.settings, "NOQUITLINGO_LOCAL_DATABASE_PATH", "local.db"
    )
    monkeypatch.setattr(auth_deps.settings, "NOQUITLINGO_LOCAL_PROFILE_ID", "profile-1")
    resolve = Mock(wraps=auth_deps.resolve_local_profile_user_id)
    monkeypatch.setattr(auth_deps, "resolve_local_profile_user_id", resolve)
    verify = Mock(side_effect=AssertionError("Unexpected token verification"))
    monkeypatch.setattr(auth_deps, "verify_token", verify)
    factory = Mock(side_effect=AssertionError("Unexpected database access"))
    asset_credentials.update(
        token="unused-access-token",
        token_query="unused-query-token",
        access_token_query="unused-access-query-token",
        refresh_token_cookie="unused-refresh-token",
        local_profile_id=header,
        local_profile_id_query=query,
    )

    result = await asset_dependency(**asset_credentials, session_factory=factory)

    assert result == _expected_asset_result(asset_dependency, user_id="local:profile-1")
    assert resolve.call_args_list == [call(value) for value in lookups]
    verify.assert_not_called()
    factory.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "source", ["token", "refresh_token_cookie"], ids=["access", "refresh"]
)
async def test_asset_auth_releases_real_pool_connection(
    tmp_path, asset_dependency, asset_credentials, source
):
    url = f"sqlite+aiosqlite:///{(tmp_path / 'asset-auth.db').as_posix()}"
    engine = create_async_engine(url, pool_size=1, max_overflow=0, pool_timeout=0.25)
    install_sqlite_pragmas(engine, database_url=url)
    factory = async_sessionmaker(engine, expire_on_commit=False)
    expires_at = int(datetime.now(timezone.utc).timestamp()) + 300
    asset_credentials[source] = _asset_token(
        expires_at=expires_at,
        token_type="refresh" if source == "refresh_token_cookie" else "access",
    )
    try:
        async with engine.begin() as connection:
            await connection.run_sync(ManagedObject.__table__.create)
            await connection.run_sync(User.__table__.create)
        async with factory() as db:
            db.add(
                User(
                    id=42,
                    email="asset@example.com",
                    hashed_password="unused",
                    is_active=True,
                    token_version=7,
                )
            )
            await db.commit()

        result = await asset_dependency(**asset_credentials, session_factory=factory)

        assert engine.pool.checkedout() == 0
        assert result == _expected_asset_result(
            asset_dependency,
            user_id="42",
            token_version=7,
            token_expires_at=expires_at if source == "token" else None,
        )

        async def second_query():
            async with factory() as db:
                return await db.scalar(select(User.id).where(User.id == 42))

        assert await asyncio.wait_for(second_query(), timeout=1) == 42
        assert engine.pool.checkedout() == 0
    finally:
        await engine.dispose()
