import re
from typing import Optional, cast

from fastapi import Cookie, Depends, Header, HTTPException, Query, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.db import get_db
from app.db.local_schema import is_desktop_local_sqlite_database
from app.models.orm import User
from app.services.core.auth import get_user_by_id, verify_token

# OAuth2 scheme for token extraction from Authorization header
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/token", auto_error=False)
LOCAL_PROFILE_ID_HEADER = "X-Lumora-Local-Profile-Id"
_LOCAL_PROFILE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")


def _is_local_profile_auth_enabled() -> bool:
    return is_desktop_local_sqlite_database(
        database_url=settings.DATABASE_URL,
        local_database_path=settings.LUMORALINGO_LOCAL_DATABASE_PATH,
    )


def _local_profile_user_id(local_profile_id: str | None) -> str | None:
    if not isinstance(local_profile_id, str):
        return None
    raw = (local_profile_id or "").strip()
    if not raw or not _is_local_profile_auth_enabled():
        return None
    if not _LOCAL_PROFILE_ID_RE.fullmatch(raw):
        return None
    allowed_profile_id = (settings.LUMORALINGO_LOCAL_PROFILE_ID or "").strip()
    if not allowed_profile_id or raw != allowed_profile_id:
        return None
    return f"local:{raw}"


async def get_current_user(
    token: Optional[str] = Depends(oauth2_scheme),
    db: AsyncSession = Depends(get_db),
) -> Optional[User]:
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

    user = await get_user_by_id(db, cast(int, token_user_id))
    if not user or not user.is_active:
        return None

    return user


async def require_current_user(
    user: Optional[User] = Depends(get_current_user),
) -> User:
    """
    Require authentication. Raises 401 if not logged in.
    """
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not authenticated",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return user


async def get_current_user_id(
    user: Optional[User] = Depends(get_current_user),
    local_profile_id: Optional[str] = Header(None, alias=LOCAL_PROFILE_ID_HEADER),
) -> str:
    """
    Get the current user's ID as a string.
    Requires JWT authentication, or a Desktop Local-Only profile header when
    the sidecar is running against the local SQLite database.
    """
    if user:
        return str(user.id)

    local_user_id = _local_profile_user_id(local_profile_id)
    if local_user_id:
        return local_user_id

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Not authenticated",
        headers={"WWW-Authenticate": "Bearer"},
    )


async def get_optional_current_user_id(
    user: Optional[User] = Depends(get_current_user),
    local_profile_id: Optional[str] = Header(None, alias=LOCAL_PROFILE_ID_HEADER),
) -> str | None:
    if user:
        return str(user.id)
    return _local_profile_user_id(local_profile_id)


async def get_current_user_id_with_access_or_refresh(
    token: Optional[str] = Depends(oauth2_scheme),
    token_query: Optional[str] = Query(None, alias="token"),
    access_token_query: Optional[str] = Query(None, alias="access_token"),
    local_profile_id_query: Optional[str] = Query(None, alias="local_profile_id"),
    refresh_token_cookie: Optional[str] = Cookie(None, alias="refresh_token"),
    local_profile_id: Optional[str] = Header(None, alias=LOCAL_PROFILE_ID_HEADER),
    db: AsyncSession = Depends(get_db),
) -> str:
    """
    Resolve user id from access token header/query, or fallback to refresh-token cookie.

    This is intended for authenticated GET assets loaded via <img>, where
    Authorization headers are unavailable.
    """
    token_data = None

    local_user_id = _local_profile_user_id(local_profile_id)
    if not local_user_id:
        local_user_id = _local_profile_user_id(local_profile_id_query)
    if local_user_id:
        return local_user_id

    access_candidates = [token, token_query, access_token_query]
    for candidate in access_candidates:
        if not candidate:
            continue
        token_data = verify_token(candidate, expected_type="access")
        if token_data:
            break

    if not token_data and refresh_token_cookie:
        token_data = verify_token(refresh_token_cookie, expected_type="refresh")

    if not token_data:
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

    user = await get_user_by_id(db, cast(int, token_user_id))
    if not user or not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Not authenticated",
            headers={"WWW-Authenticate": "Bearer"},
        )

    return str(user.id)
