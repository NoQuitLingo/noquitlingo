"""Real PostgreSQL concurrency contract for audiobook Study Basket merge."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import os
from uuid import uuid4

import pytest
from sqlalchemy import select, text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.routers.learning import study_basket as router
from app.models.learning.study_basket_schemas import StudyBasketPayload
from app.models.orm import StudyBasketState

pytestmark = [pytest.mark.integration, pytest.mark.external]


@asynccontextmanager
async def postgres_basket_rehearsal():
    raw = os.environ.get("LUMORA_TEST_POSTGRES_URL", "").strip()
    if not raw:
        pytest.skip("LUMORA_TEST_POSTGRES_URL is not configured")
    url = make_url(raw)
    assert url.get_backend_name() == "postgresql"
    assert url.host in {"127.0.0.1", "localhost", "::1"}
    assert any(part in (url.database or "").lower() for part in ("test", "rehearsal"))
    url = url.set(drivername="postgresql+asyncpg")
    schema = "lumora_audiobook_basket_" + uuid4().hex
    admin = create_async_engine(url)
    async with admin.begin() as connection:
        await connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_async_engine(
        url,
        pool_size=4,
        max_overflow=0,
        connect_args={"server_settings": {"search_path": schema}},
    )
    try:
        async with engine.begin() as connection:
            await connection.run_sync(StudyBasketState.__table__.create)
        yield async_sessionmaker(engine, expire_on_commit=False)
    finally:
        await engine.dispose()
        async with admin.begin() as connection:
            await connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        await admin.dispose()


def _scope() -> str:
    book_id = "postgres-book"
    track_id = "atrk_postgres"
    return (
        f"audiobook-chapter-v1|remote|{len(book_id)}:{book_id}|"
        f"{len(track_id)}:{track_id}"
    )


def _payload(key: str, mutation_id: str) -> StudyBasketPayload:
    return StudyBasketPayload.model_validate(
        {
            "base_version": 0,
            "mutation_id": mutation_id,
            "bookmarked_sentences": [
                {
                    "key": key,
                    "sentence": f"Sentence {key}",
                    "sentence_index": 1,
                    "source_id": f"stable:{key}",
                    "chapter_id": "atrk_postgres",
                    "media_revision": "media-v1",
                    "transcript_revision": "transcript-v1",
                    "start_time": 1,
                    "end_time": 2,
                }
            ],
        }
    )


async def _save(sessions, key: str, mutation_id: str):
    async with sessions() as db:
        return await router.save_study_basket(
            "audiobook",
            _scope(),
            _payload(key, mutation_id),
            db=db,
            user_id="postgres-user",
        )


@pytest.mark.asyncio
async def test_parallel_stale_additions_merge_and_replay_is_idempotent():
    async with postgres_basket_rehearsal() as sessions:
        first, second = await asyncio.gather(
            _save(sessions, "bookmark:a", "device-a"),
            _save(sessions, "bookmark:b", "device-b"),
        )
        assert {first.version, second.version} == {1, 2}

        async with sessions() as db:
            state = await db.scalar(select(StudyBasketState))
            assert state is not None
            assert {item["key"] for item in state.bookmarked_sentences} == {
                "bookmark:a",
                "bookmark:b",
            }
            assert state.version == 2

        replay = await _save(sessions, "bookmark:a", "device-a")
        assert replay.version == 2
        assert {item.key for item in replay.bookmarked_sentences} == {
            "bookmark:a",
            "bookmark:b",
        }
