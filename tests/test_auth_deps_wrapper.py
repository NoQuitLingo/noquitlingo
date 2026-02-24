import pytest

from app.api.deps import auth as auth_deps


@pytest.mark.asyncio
async def test_auth_wrapper_passthroughs():
    class DummyUser:
        id = "u1"

    user = DummyUser()
    assert await auth_deps.get_current_user(user=user) is user
    assert await auth_deps.require_current_user(user=user) is user
    assert await auth_deps.get_current_user_id(user_id="u1") == "u1"
