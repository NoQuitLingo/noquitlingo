from typing import Optional, cast

from fastapi import Cookie, Depends, HTTPException, Query, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_db
from app.models.orm import User
from app.services.core.auth import get_user_by_id, verify_token

# OAuth2 scheme for token extraction from Authorization header
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/token", auto_error=False)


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
    user: User = Depends(require_current_user),
) -> str:
    """
    Get the current user's ID as a string.
    Requires authentication. Raises 401 if not logged in.
    """
    return str(user.id)


async def get_current_user_id_with_access_or_refresh(
    token: Optional[str] = Depends(oauth2_scheme),
    token_query: Optional[str] = Query(None, alias="token"),
    access_token_query: Optional[str] = Query(None, alias="access_token"),
    refresh_token_cookie: Optional[str] = Cookie(None, alias="refresh_token"),
    db: AsyncSession = Depends(get_db),
) -> str:
    """
    Resolve user id from access token header/query, or fallback to refresh-token cookie.

    This is intended for authenticated GET assets loaded via <img>, where
    Authorization headers are unavailable.
    """
    token_data = None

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
