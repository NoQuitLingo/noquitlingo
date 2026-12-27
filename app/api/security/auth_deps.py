import re
from dataclasses import dataclass
from typing import Optional, cast

from fastapi import Cookie, Depends, Header, HTTPException, Query, Request, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy import select

from app.config import settings
from app.core.db import (
    AsyncSessionFactory,
    get_async_session_factory,
    open_async_session,
)
from app.db.local_schema import is_desktop_local_sqlite_database
from app.models.orm import User
from app.services.core.auth import verify_token
from app.services.core.operations_health import bind_verified_identity

# OAuth2 scheme for token extraction from Authorization header
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/token", auto_error=False)
LOCAL_PROFILE_ID_HEADER = "X-NoQuitLingo-Local-Profile-Id"
_LOCAL_PROFILE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")


@dataclass(frozen=True, slots=True)
class AuthenticatedPrincipal:
    user_id: int
    token_version: int = 0
    token_expires_at: int | None = None
    is_verified: bool = False
    is_extension: bool = False


@dataclass(frozen=True, slots=True)
class AuthenticatedAssetPrincipal:
    """Detached asset identity; only access tokens can supply a capability expiry."""

    user_id: str
    token_version: int | None = None
    token_expires_at: int | None = None


@dataclass(frozen=True, slots=True)
class UserAccessContext:
    user_id: str
    is_admin_or_local: bool


def _is_local_profile_auth_enabled() -> bool:
    return is_desktop_local_sqlite_database(
        database_url=settings.DATABASE_URL,
        local_database_path=settings.NOQUITLINGO_LOCAL_DATABASE_PATH,
    )


def resolve_local_profile_user_id(local_profile_id: str | None) -> str | None:
    if not isinstance(local_profile_id, str):
        return None
    raw = (local_profile_id or "").strip()
    if not raw or not _is_local_profile_auth_enabled():
        return None
    if not _LOCAL_PROFILE_ID_RE.fullmatch(raw):
        return None
    allowed_profile_id = (settings.NOQUITLINGO_LOCAL_PROFILE_ID or "").strip()
    if not allowed_profile_id or raw != allowed_profile_id:
        return None
    return f"local:{raw}"


async def get_current_user(
    token: Optional[str] = Depends(oauth2_scheme),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
    request: Request = None,
) -> Optional[AuthenticatedPrincipal]:
    """
    Get the current authenticated user from JWT token.
    Returns None if not authenticated (for optional auth).
    """
    if not token:
        return None

    token_data = verify_token(token, expected_type="access")
    if not token_data:
        return None

    if token_data.user_id is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not authenticated",
            headers={"WWW-Authenticate": "Bearer"},
        )

    token_user_id = token_data.user_id
    if token_user_id is None:
        return None

    bind_verified_identity(cast(int, token_user_id))
    async with open_async_session(session_factory) as db:
        if token_data.session_id:
            from app.services.core.extension_auth import (
                extension_request_allowed,
                extension_session_is_active,
            )

            if not await extension_session_is_active(db, token_data):
                return None
            if request is None or not extension_request_allowed(
                request.method, request.url.path
            ):
                raise HTTPException(
                    status_code=403, detail="Extension permission required"
                )
        result = await db.execute(
            select(
                User.id,
                User.is_active,
                User.token_version,
                User.deleted_at,
                User.is_verified,
            ).where(User.id == cast(int, token_user_id))
        )
        row = result.one_or_none()

    if row is not None and getattr(row, "deleted_at", None) is not None:
        from app.services.core.account_write_guard import account_deleted_error

        raise account_deleted_error()
    if (
        row is None
        or not row.is_active
        or int(row.token_version or 0) != token_data.token_version
    ):
        return None

    from app.services.core.account_write_guard import account_write_subject

    account_write_subject.set(row.id)
    from app.services.usage.runtime import bind_authenticated_account

    bind_authenticated_account(str(row.id))
    return AuthenticatedPrincipal(
        user_id=row.id,
        token_version=token_data.token_version,
        token_expires_at=token_data.expires_at,
        is_verified=bool(getattr(row, "is_verified", False)),
        is_extension=bool(token_data.session_id),
    )


def require_learning_access(principal) -> None:
    if settings.AUTH_EMAIL_VERIFICATION_ENABLED and not principal.is_verified:
        from app.services.core.email_verification import verification_error

        raise verification_error("required", 403)


async def require_account(
    principal: Optional[AuthenticatedPrincipal] = Depends(get_current_user),
) -> AuthenticatedPrincipal:
    """
    Require authentication. Raises 401 if not logged in.
    """
    if not principal:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not authenticated",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return principal


async def require_current_user(
    principal: AuthenticatedPrincipal = Depends(require_account),
) -> AuthenticatedPrincipal:
    """Business access requires email proof when this deployment enables it."""
    principal = await require_account(principal)
    require_learning_access(principal)
    return principal


async def get_current_user_id(
    principal: Optional[AuthenticatedPrincipal] = Depends(get_current_user),
    local_profile_id: Optional[str] = Header(None, alias=LOCAL_PROFILE_ID_HEADER),
) -> str:
    """
    Get the current user's ID as a string.
    Requires JWT authentication, or a Desktop Local-Only profile header when
    the sidecar is running against the local SQLite database.
    """
    if principal:
        require_learning_access(principal)
        return str(principal.user_id)

    local_user_id = resolve_local_profile_user_id(local_profile_id)
    if local_user_id:
        from app.services.usage.runtime import bind_authenticated_account

        bind_authenticated_account(local_user_id)
        return local_user_id

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Not authenticated",
        headers={"WWW-Authenticate": "Bearer"},
    )


async def get_optional_current_user_id(
    principal: Optional[AuthenticatedPrincipal] = Depends(get_current_user),
    local_profile_id: Optional[str] = Header(None, alias=LOCAL_PROFILE_ID_HEADER),
) -> str | None:
    if principal:
        require_learning_access(principal)
        return str(principal.user_id)
    return resolve_local_profile_user_id(local_profile_id)


async def get_current_user_access(
    user_id: str = Depends(get_current_user_id),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> UserAccessContext:
    """Return the authenticated ID plus the reusable admin/local capability."""

    normalized_user_id = str(user_id)
    if normalized_user_id.startswith("local:"):
        return UserAccessContext(
            user_id=normalized_user_id,
            is_admin_or_local=True,
        )

    try:
        account_id = int(normalized_user_id)
    except ValueError:
        return UserAccessContext(
            user_id=normalized_user_id,
            is_admin_or_local=False,
        )

    async with open_async_session(session_factory) as db:
        role = await db.scalar(select(User.role).where(User.id == account_id))
    return UserAccessContext(
        user_id=normalized_user_id,
        is_admin_or_local=role == "admin",
    )


async def get_current_user_id_with_access_or_refresh(
    token: Optional[str] = Depends(oauth2_scheme),
    token_query: Optional[str] = Query(None, alias="token"),
    access_token_query: Optional[str] = Query(None, alias="access_token"),
    local_profile_id_query: Optional[str] = Query(None, alias="local_profile_id"),
    refresh_token_cookie: Optional[str] = Cookie(None, alias="refresh_token"),
    local_profile_id: Optional[str] = Header(None, alias=LOCAL_PROFILE_ID_HEADER),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> str:
    """
    Resolve user id from access token header/query, or fallback to refresh-token cookie.

    This is intended for authenticated GET assets loaded via <img>, where
    Authorization headers are unavailable.
    """
    principal = await get_current_asset_principal(
        token=token,
        token_query=token_query,
        access_token_query=access_token_query,
        local_profile_id_query=local_profile_id_query,
        refresh_token_cookie=refresh_token_cookie,
        local_profile_id=local_profile_id,
        session_factory=session_factory,
    )
    return principal.user_id


async def get_current_asset_principal(
    token: Optional[str] = Depends(oauth2_scheme),
    token_query: Optional[str] = Query(None, alias="token"),
    access_token_query: Optional[str] = Query(None, alias="access_token"),
    local_profile_id_query: Optional[str] = Query(None, alias="local_profile_id"),
    refresh_token_cookie: Optional[str] = Cookie(None, alias="refresh_token"),
    local_profile_id: Optional[str] = Header(None, alias=LOCAL_PROFILE_ID_HEADER),
    session_factory: AsyncSessionFactory = Depends(get_async_session_factory),
) -> AuthenticatedAssetPrincipal:
    """Resolve asset auth, retaining only the selected token's verified metadata.

    Local profiles take precedence over access header/query tokens, then the
    refresh cookie. Refresh and legacy access without expiry stay server-only.
    The account validation session is closed before returning the principal.
    """
    token_data = None
    token_expires_at = None

    local_user_id = resolve_local_profile_user_id(local_profile_id)
    if not local_user_id:
        local_user_id = resolve_local_profile_user_id(local_profile_id_query)
    if local_user_id:
        return AuthenticatedAssetPrincipal(user_id=local_user_id)

    access_candidates = [token, token_query, access_token_query]
    for candidate in access_candidates:
        if not candidate:
            continue
        token_data = verify_token(candidate, expected_type="access")
        if token_data:
            token_expires_at = getattr(token_data, "expires_at", None)
            break

    if not token_data and refresh_token_cookie:
        token_data = verify_token(refresh_token_cookie, expected_type="refresh")

    if not token_data or token_data.session_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not authenticated",
            headers={"WWW-Authenticate": "Bearer"},
        )

    token_user_id = token_data.user_id
    if token_user_id is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not authenticated",
            headers={"WWW-Authenticate": "Bearer"},
        )

    async with open_async_session(session_factory) as db:
        result = await db.execute(
            select(
                User.id,
                User.is_active,
                User.token_version,
                User.deleted_at,
                User.is_verified,
            ).where(User.id == cast(int, token_user_id))
        )
        row = result.one_or_none()

    if row is not None and getattr(row, "deleted_at", None) is not None:
        from app.services.core.account_write_guard import account_deleted_error

        raise account_deleted_error()
    if (
        row is None
        or not row.is_active
        or int(row.token_version or 0) != token_data.token_version
    ):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not authenticated",
            headers={"WWW-Authenticate": "Bearer"},
        )

    from app.services.core.account_write_guard import account_write_subject

    account_write_subject.set(row.id)
    from app.services.usage.runtime import bind_authenticated_account

    require_learning_access(row)
    bind_authenticated_account(str(row.id))
    return AuthenticatedAssetPrincipal(
        user_id=str(row.id),
        token_version=token_data.token_version,
        token_expires_at=token_expires_at,
    )


get_optional_authenticated_principal = get_current_user
require_authenticated_principal = require_current_user
