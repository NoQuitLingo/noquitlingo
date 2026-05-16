from __future__ import annotations

from collections.abc import AsyncGenerator

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_db
from app.main import app


@pytest.fixture
async def db_only_client(
    db_session: AsyncSession,
) -> AsyncGenerator[AsyncClient, None]:
    """ASGI client that keeps real auth dependencies but uses the test DB."""

    async def override_get_db():
        yield db_session

    previous_overrides = dict(app.dependency_overrides)
    app.dependency_overrides[get_db] = override_get_db

    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as ac:
            yield ac
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous_overrides)
