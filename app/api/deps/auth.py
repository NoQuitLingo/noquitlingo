from typing import Optional

from fastapi import Depends

from app.api.security.auth_deps import (
    AuthenticatedAssetPrincipal,
    AuthenticatedPrincipal,
    UserAccessContext,
    get_current_asset_principal as _get_current_asset_principal,
    get_current_user as _get_current_user,
    get_current_user_access as _get_current_user_access,
    get_current_user_id as _get_current_user_id,
    get_current_user_id_with_access_or_refresh as _get_current_user_id_with_access_or_refresh,
    get_optional_current_user_id as _get_optional_current_user_id,
    require_current_user as _require_current_user,
)


async def get_current_user(
    principal: Optional[AuthenticatedPrincipal] = Depends(_get_current_user),
) -> Optional[AuthenticatedPrincipal]:
    return principal


async def require_current_user(
    principal: AuthenticatedPrincipal = Depends(_require_current_user),
) -> AuthenticatedPrincipal:
    return principal


async def get_current_user_id(
    user_id: str = Depends(_get_current_user_id),
) -> str:
    return user_id


async def get_optional_current_user_id(
    user_id: Optional[str] = Depends(_get_optional_current_user_id),
) -> Optional[str]:
    return user_id


async def get_current_user_access(
    access: UserAccessContext = Depends(_get_current_user_access),
) -> UserAccessContext:
    return access


async def get_current_user_id_with_access_or_refresh(
    user_id: str = Depends(_get_current_user_id_with_access_or_refresh),
) -> str:
    return user_id


async def get_current_asset_principal(
    principal: AuthenticatedAssetPrincipal = Depends(_get_current_asset_principal),
) -> AuthenticatedAssetPrincipal:
    return principal
