from typing import Optional

from fastapi import Depends

from app.api.security.auth_deps import (
    get_current_user as _get_current_user,
    get_current_user_id as _get_current_user_id,
    get_current_user_id_with_access_or_refresh as _get_current_user_id_with_access_or_refresh,
    get_optional_current_user_id as _get_optional_current_user_id,
    require_current_user as _require_current_user,
)
from app.models.orm import User


async def get_current_user(
    user: Optional[User] = Depends(_get_current_user),
) -> Optional[User]:
    return user


async def require_current_user(
    user: User = Depends(_require_current_user),
) -> User:
    return user


async def get_current_user_id(
    user_id: str = Depends(_get_current_user_id),
) -> str:
    return user_id


async def get_optional_current_user_id(
    user_id: Optional[str] = Depends(_get_optional_current_user_id),
) -> Optional[str]:
    return user_id


async def get_current_user_id_with_access_or_refresh(
    user_id: str = Depends(_get_current_user_id_with_access_or_refresh),
) -> str:
    return user_id
