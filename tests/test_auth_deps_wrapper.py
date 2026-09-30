from dataclasses import asdict

import pytest
from fastapi import Depends, FastAPI
from httpx import ASGITransport, AsyncClient

from app.api.security import auth_deps as security_deps
from app.api.security.auth_deps import (
    AuthenticatedAssetPrincipal,
    AuthenticatedPrincipal,
    UserAccessContext,
)
from app.api.deps import auth as auth_deps


@pytest.mark.asyncio
async def test_auth_wrapper_passthroughs():
    principal = AuthenticatedPrincipal(user_id=1)
    assert await auth_deps.get_current_user(principal=principal) is principal
    assert await auth_deps.require_current_user(principal=principal) is principal
    assert await auth_deps.get_current_user_id(user_id="u1") == "u1"
    access = UserAccessContext(user_id="u1", is_admin_or_local=False)
    assert await auth_deps.get_current_user_access(access=access) is access
    assert (
        await auth_deps.get_current_user_id_with_access_or_refresh(user_id="u1") == "u1"
    )
    asset_principal = AuthenticatedAssetPrincipal(
        user_id="1", token_version=7, token_expires_at=123
    )
    assert auth_deps.AuthenticatedAssetPrincipal is AuthenticatedAssetPrincipal
    assert (
        await auth_deps.get_current_asset_principal(principal=asset_principal)
        is asset_principal
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "dependency_name",
    ["get_current_asset_principal", "get_current_user_id_with_access_or_refresh"],
    ids=["principal", "legacy-id"],
)
@pytest.mark.parametrize(
    "override_module", [auth_deps, security_deps], ids=["wrapper", "security"]
)
async def test_asset_auth_wrapper_preserves_dependency_overrides(
    dependency_name, override_module
):
    app = FastAPI()
    dependency = getattr(auth_deps, dependency_name)
    principal = AuthenticatedAssetPrincipal(
        user_id="42", token_version=7, token_expires_at=123
    )
    result = (
        principal
        if dependency_name == "get_current_asset_principal"
        else principal.user_id
    )
    app.dependency_overrides[getattr(override_module, dependency_name)] = lambda: result

    @app.get("/asset")
    async def asset(identity=Depends(dependency)):
        return identity

    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/asset")

    assert response.status_code == 200
    assert response.json() == (
        asdict(principal) if result is principal else principal.user_id
    )
