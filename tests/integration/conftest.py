from __future__ import annotations

from collections.abc import AsyncGenerator

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.db import get_async_session_factory, get_db
from app.main import app


@pytest.fixture
async def db_only_client(
    db_session: AsyncSession,
) -> AsyncGenerator[AsyncClient, None]:
    """ASGI client that keeps real auth dependencies but uses the test DB."""

    # Request/service commits and rollbacks must not end the fixture's outer
    # transaction. Distinct sessions also match production phase ownership.
    session_factory = async_sessionmaker(
        bind=await db_session.connection(),
        expire_on_commit=False,
        autoflush=False,
        join_transaction_mode="create_savepoint",
    )

    async def override_get_db():
        async with session_factory() as request_session:
            yield request_session

    def override_session_factory():
        return session_factory

    previous_overrides = dict(app.dependency_overrides)
    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_async_session_factory] = override_session_factory

    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as ac:
            yield ac
    finally:
        app.dependency_overrides.clear()
        app.dependency_overrides.update(previous_overrides)
