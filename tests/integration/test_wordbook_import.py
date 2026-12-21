"""Exercise policy allowances through the real Wordbook command transaction."""

import asyncio

import pytest
import pytest_asyncio
from sqlalchemy import func, select

from app.core.db import get_db
from app.main import app
from app.models.orm import UserWordbook, UserWordbookEntry
from app.services.policy.contract import Policies, WordbookLimits
from tests.helpers.library_runtime import library_database  # noqa: F401

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def books(client, library_database, monkeypatch):  # noqa: F811
    engine, sessions = library_database
    async with engine.begin() as conn:
        for table in (UserWordbook.__table__, UserWordbookEntry.__table__):
            await conn.run_sync(table.create)

    async def request_session():
        async with sessions() as db:
            yield db

    monkeypatch.setitem(app.dependency_overrides, get_db, request_session)

    async def upload(name, content):
        return await client.post(
            "/api/settings/wordbooks/import",
            data={"learning_language": "en"},
            files={"file": (f"{name}.txt", content, "text/plain")},
        )

    return upload, sessions


async def test_import_enforces_actor_allowance_and_rolls_back_new_book(
    books, monkeypatch
):
    upload, sessions = books

    class Books:
        def limits(self, *, context, defaults):
            assert (context.actor_id, context.learning_language) == (
                "default_user",
                "en",
            )
            return WordbookLimits(2, 5, 1)

    monkeypatch.setattr(
        app.state, "policies", Policies(wordbook=Books()), raising=False
    )
    rejected = await upload("Core", b"winter\nsummer")
    assert rejected.status_code == 422
    async with sessions() as db:
        assert await db.scalar(select(UserWordbook.id)) is None

    results = await asyncio.gather(
        upload("Core", b"winter\nwinter"), upload("Extra", b"summer")
    )
    assert sorted(response.status_code for response in results) == [200, 422]
    async with sessions() as db:
        assert await db.scalar(select(func.count(UserWordbook.id))) == 1
        assert await db.scalar(select(func.count(UserWordbookEntry.id))) == 1


async def test_large_import_counts_entries_across_statements(books):
    upload, _ = books
    # 9,000 entries exceed asyncpg's 32,767 bind limit for a single INSERT.
    entries = [f"harbor {i}" for i in range(9000)]
    response = await upload("Large", "\n".join([*entries, entries[0]]).encode())
    assert response.status_code == 200
    result = response.json()
    assert result["imported_count"] == result["total_count"] == 9000
    assert result["duplicate_count"] == 1
