# ruff: noqa: F811 -- shared parameterized SQL fixture
"""Duplicate-index removal retains the unique identities on both SQL dialects."""

import pytest
from sqlalchemy import inspect, select
from sqlalchemy.exc import IntegrityError

from app.core.db import Base
from app.db.redundant_indexes_v1 import (
    downgrade_redundant_indexes_v1,
    upgrade_redundant_indexes_v1,
)
from app.models.ai_tools.cache_orm import (
    ContextExplanationCache,
    SentenceCollocationCache,
)
from app.models.auth.user_orm import User
from tests.helpers.library_runtime import library_database  # noqa: F401

pytestmark = pytest.mark.integration

# Independent expected schema contract; these explicit indexes remain authoritative.
_INDEXES = {
    "aui_inputs": ("ix_aui_inputs_session_id", "idx_aui_input_session", False),
    "context_explanation_cache": (
        "ix_context_explanation_cache_cache_key",
        "idx_context_explain_hash",
        True,
    ),
    "context_resources": ("ix_context_resources_word", "idx_context_word", False),
    "podcast_episodes": ("ix_podcast_episodes_guid", "idx_podcast_episode_guid", False),
    "sentence_collocation_cache": (
        "ix_sentence_collocation_cache_sentence_hash",
        "idx_collocation_hash",
        True,
    ),
    "users": ("ix_users_email", "idx_users_email", True),
}


def schema(connection):
    inspector = inspect(connection)
    return {
        table: {
            index["name"]: bool(index["unique"])
            for index in inspector.get_indexes(table)
        }
        for table in _INDEXES
    }


@pytest.mark.asyncio
async def test_fresh_schema_and_index_roundtrip_keep_unique_identities(
    library_database,
):
    engine, sessions = library_database
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
        fresh = await connection.run_sync(schema)
        for table, (removed, retained, unique) in _INDEXES.items():
            assert removed not in fresh[table]
            assert fresh[table][retained] == unique
        await connection.run_sync(downgrade_redundant_indexes_v1)
        await connection.run_sync(downgrade_redundant_indexes_v1)
        before = await connection.run_sync(schema)
        for table, (removed, retained, unique) in _INDEXES.items():
            assert before[table][removed] == before[table][retained] == unique

    def user():
        return User(email="retained@example.test", hashed_password="test-only-hash")

    def collocation():
        return SentenceCollocationCache(sentence_hash="a" * 32, sentence_preview="test")

    def explanation():
        return ContextExplanationCache(
            cache_key="b" * 32,
            text="test",
            sentence_preview="test",
            style="simple",
            model_signature="test",
            prompt_version=1,
            explanation="test",
        )

    factories = (user, collocation, explanation)
    async with sessions() as db:
        for factory in factories:
            db.add(factory())
        await db.commit()
    async with engine.begin() as connection:
        await connection.run_sync(upgrade_redundant_indexes_v1)
        await connection.run_sync(upgrade_redundant_indexes_v1)
        after = await connection.run_sync(schema)
        assert after == fresh
    async with sessions() as db:
        for factory in factories:
            row = factory()
            assert len((await db.scalars(select(type(row)))).all()) == 1
            with pytest.raises(IntegrityError):
                async with db.begin_nested():
                    db.add(row)
                    await db.flush()
    async with engine.begin() as connection:
        await connection.run_sync(downgrade_redundant_indexes_v1)
        assert await connection.run_sync(schema) == before
        await connection.run_sync(upgrade_redundant_indexes_v1)
        assert await connection.run_sync(schema) == fresh
