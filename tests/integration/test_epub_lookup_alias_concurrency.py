# ruff: noqa: F811 -- shared real SQLite/PostgreSQL fixture
"""Mutable timestamps/deletions must not invalidate alias-source selection."""

from contextlib import AsyncExitStack
from datetime import datetime, timedelta, timezone
import json

import pytest
from sqlalchemy import delete, update

from app.models.learning.learning_orm import VocabLearningLog
from app.services.content.core.content_bundle_overlay_service import (
    study_overlay_statements,
)
from app.services.content.reading import epub_lookup_aliases
from tests.integration.test_content_publications import publications  # noqa: F401
from tests.integration.test_epub_alias_projection import segment
from tests.integration.test_epub_lookup_alias_paths import replace_aliases
from tests.integration.test_epub_prepared_read import prepared_book, assert_released  # noqa: F401
from tests.integration.test_epub_state_streaming import state_book  # noqa: F401
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401

pytestmark = pytest.mark.integration


async def seed_histories(book, count):
    sources = tuple(f"historical-{index:05}" for index in range(count))
    await replace_aliases(
        book,
        {
            "schema_version": 1,
            "unmapped_source_ids": [],
            "aliases": {
                source: {"segments": [segment(book.source_ids[0])]}
                for source in sources
            },
        },
    )
    moment = datetime(2040, 1, 1, tzinfo=timezone.utc)
    async with book.sessions() as db:
        db.add_all(
            VocabLearningLog(
                user_id="alice",
                source_type="epub",
                source_id=source,
                lookup_key=f"history-{index}",
                word="last history phrase"
                if index == count - 1
                else "ordinary history phrase",
                last_looked_up_at=moment + timedelta(seconds=count - index),
            )
            for index, source in enumerate(sources)
        )
        await db.commit()
    return sources


@pytest.mark.asyncio
async def test_repeat_lookup_cannot_move_unread_source_behind_cursor(
    state_book, monkeypatch
):
    book = state_book
    sources = await seed_histories(book, 129)
    original = epub_lookup_aliases._matching_page
    changed = False

    async def update_unread_source(*args, **kwargs):
        nonlocal changed
        matched = await original(*args, **kwargs)
        if not changed:
            assert sources[-1] not in matched
            async with book.sessions() as db:
                await db.execute(
                    update(VocabLearningLog)
                    .where(
                        VocabLearningLog.user_id == "alice",
                        VocabLearningLog.source_id == sources[-1],
                    )
                    .values(last_looked_up_at=datetime(2041, 1, 1, tzinfo=timezone.utc))
                )
                await db.commit()
            changed = True
        return matched

    monkeypatch.setattr(epub_lookup_aliases, "_matching_page", update_unread_source)
    async with AsyncExitStack() as owners:
        selected = await epub_lookup_aliases.read_history_lookup_ids(
            book.files,
            book.read,
            user_id="alice",
            session_factory=book.sessions,
            owners=owners,
        )
        assert changed and set(sources) <= set(json.loads(selected.payload))
        async with book.sessions() as db:
            rows = (
                await db.execute(
                    study_overlay_statements("alice", book.source_ids[0], selected)[1]
                )
            ).all()
        assert "last history phrase" in {row[0] for row in rows}
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
async def test_deletion_keeps_global_row_window_not_a_pruned_source_window(state_book):
    book = state_book
    sources = await seed_histories(book, 3001)
    async with book.sessions() as db:
        db.add(
            VocabLearningLog(
                user_id="alice",
                source_type="epub",
                source_id=sources[0],
                lookup_key="older-extra-row",
                word="much older phrase",
                last_looked_up_at=datetime(2000, 1, 1, tzinfo=timezone.utc),
            )
        )
        await db.commit()
    async with AsyncExitStack() as owners:
        selected = await epub_lookup_aliases.read_history_lookup_ids(
            book.files,
            book.read,
            user_id="alice",
            session_factory=book.sessions,
            owners=owners,
        )
        assert set(sources) <= set(json.loads(selected.payload))
        async with book.sessions() as db:
            await db.execute(
                delete(VocabLearningLog).where(
                    VocabLearningLog.user_id == "alice",
                    VocabLearningLog.lookup_key == "history-0",
                )
            )
            await db.commit()
        async with book.sessions() as db:
            rows = (
                await db.execute(
                    study_overlay_statements("alice", book.source_ids[0], selected)[1]
                )
            ).all()
        assert len(rows) == 3000
        words = {row[0] for row in rows}
        assert "last history phrase" in words
        assert "much older phrase" not in words
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)
