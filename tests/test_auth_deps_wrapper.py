import pytest

from app.api.security.auth_deps import AuthenticatedPrincipal, UserAccessContext
from app.api.deps import auth as auth_deps


@pytest.mark.asyncio
async def test_auth_wrapper_passthroughs():
    principal = AuthenticatedPrincipal(user_id=1)
    assert await auth_deps.get_current_user(principal=principal) is principal
    assert await auth_deps.require_current_user(principal=principal) is principal
    assert await auth_deps.get_current_user_id(user_id="u1") == "u1"
    access = UserAccessContext(user_id="u1", is_admin_or_local=False)
    assert await auth_deps.get_current_user_access(access=access) is access
