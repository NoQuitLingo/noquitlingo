import asyncio
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.routers.content_interfaces import reading
from app.api.security import auth_deps
from app.core.db import get_async_session_factory
from app.models.orm import User
from app.services.learning.reading_wordwise_service import ReadingWordWiseService

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
async def test_authenticated_hints_release_auth_connection_and_do_not_write_learning(
    monkeypatch, tmp_path
):
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{tmp_path / 'wordwise.db'}",
        pool_size=1,
        max_overflow=0,
        pool_timeout=0.25,
    )
    factory = async_sessionmaker(engine, expire_on_commit=False)
    async with engine.begin() as connection:
        # Deliberately no learning/cache tables: a hint cannot depend on, or
        # write to, vocabulary/review/progress persistence.
        await connection.run_sync(User.__table__.create)
    async with factory() as db:
        db.add(
            User(
                id=1,
                email="wordwise@test.com",
                hashed_password="unused",
                is_active=True,
            )
        )
        await db.commit()
    monkeypatch.setattr(
        auth_deps,
        "verify_token",
        lambda *_args, **_kwargs: SimpleNamespace(
            user_id=1, token_version=0, expires_at=None, session_id=None
        ),
    )
    entered, release = asyncio.Event(), asyncio.Event()

    async def generate(**_kwargs):
        entered.set()
        await release.wait()
        return '{"glosses":[{"id":"one","gloss":"easily broken"}]}'

    service = ReadingWordWiseService(
        llm=SimpleNamespace(
            provider="fake",
            base_url="test",
            model_name="test",
            create_primary_json_completion=generate,
        )
    )
    monkeypatch.setattr(reading, "reading_wordwise_service", service)
    app = FastAPI()
    app.include_router(reading.router)
    app.dependency_overrides[get_async_session_factory] = lambda: factory
    body = {
        "learning_language": "en",
        "items": [
            {"id": "one", "term": "fragile", "context": "The package is not fragile."}
        ],
    }
    request = None
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            anonymous = await client.post("/api/reading/wordwise", json=body)
            assert anonymous.status_code == 401
            headers = {"Authorization": "Bearer test-token"}
            invalid = await client.post(
                "/api/reading/wordwise",
                headers=headers,
                json={**body, "items": body["items"] * 9},
            )
            assert invalid.status_code == 422
            request = asyncio.create_task(
                client.post("/api/reading/wordwise", headers=headers, json=body)
            )
            await asyncio.wait_for(entered.wait(), 1)
            assert engine.pool.checkedout() == 0
            async with factory() as db:
                assert await asyncio.wait_for(db.scalar(select(User.id)), 0.5) == 1
            release.set()
            response = await asyncio.wait_for(request, 1)
            assert response.status_code == 200
            assert response.json()["items"] == [
                {"id": "one", "status": "ready", "gloss": "easily broken"}
            ]
            # A later read reuses the bounded cache and still has no DB writes.
            assert (
                await client.post("/api/reading/wordwise", headers=headers, json=body)
            ).json() == response.json()
    finally:
        release.set()
        if request and not request.done():
            request.cancel()
            await asyncio.gather(request, return_exceptions=True)
        await engine.dispose()
