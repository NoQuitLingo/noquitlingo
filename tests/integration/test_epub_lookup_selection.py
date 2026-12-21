# ruff: noqa: F811 -- shared real SQLite/PostgreSQL fixture
"""Large exact lookup membership stays one admitted bind, not an IN parameter list."""

import asyncio
from collections import Counter
from contextlib import AsyncExitStack
from datetime import datetime, timedelta, timezone
import json
import threading
import tracemalloc
from types import SimpleNamespace

import pytest
import pytest_asyncio
from sqlalchemy import insert, select

from app.models.learning.learning_orm import VocabLearningLog
from app.services.content.core.content_bundle_overlay_service import (
    study_overlay_statements,
)
from app.services.content.reading import epub_lookup_selection as selection
from app.services.core.managed_storage import StorageError
from app.services.core.storage_read_cache import StorageReadCache
from app.services.core.storage_work import StorageWork
from tests.helpers.library_runtime import library_database  # noqa: F401

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def lookup_database(library_database):
    engine, sessions = library_database
    async with engine.begin() as conn:
        await conn.run_sync(VocabLearningLog.__table__.create)
    cache = StorageReadCache(total_bytes=64 * 1024**2, retained_bytes=0)
    work = StorageWork(workers=1, queued=2)
    files = SimpleNamespace(read_cache=cache, work=work)
    try:
        yield engine, sessions, files
    finally:
        await work.aclose()
        assert cache.used_bytes == 0
        await cache.aclose()


def source(index):
    return f"historical-{index}-{'a' * 56}"


def history(source_id, index, *, user_id="alice", word=None):
    return {
        "user_id": user_id,
        "source_type": "epub",
        "source_id": source_id,
        "lookup_key": f"lookup-{index}",
        "word": word or f"word-{index}",
        "last_looked_up_at": datetime(2040, 1, 1, tzinfo=timezone.utc)
        + timedelta(seconds=index),
    }


@pytest.mark.asyncio
async def test_large_membership_keeps_global_row_window_with_one_bounded_bind(
    lookup_database,
):
    engine, sessions, files = lookup_database
    count = 50_000
    special = "quoted ' \" backslash\\ CJK中 astral🙂 newline\n"
    async with sessions() as db:
        for start in range(0, count, 128):
            await db.execute(
                insert(VocabLearningLog),
                [
                    history(source(index), index)
                    for index in range(start, min(start + 128, count))
                ],
            )
        # Membership, account and language must all filter before the global
        # latest-3000 window. A duplicate membership is not a join.
        await db.execute(
            insert(VocabLearningLog),
            [
                history("not-selected", count + 10, word="unrelated"),
                history(source(count - 1), count + 11, user_id="bob", word="private"),
                {
                    # Seed an existing identity without enabling French processors.
                    **history(source(count - 1), count + 12, word="bonjour"),
                    "learning_language": "fr",
                    "item_type": "word",
                    "canonical_text": "bonjour",
                },
                history(special, count, word="unicode exact"),
            ],
        )
        await db.commit()
    assert (
        64 * 1024 + sum(1024 + len(source(i)) * 8 for i in range(count)) > 64 * 1024**2
    )
    packed = builder = rows = None
    try:
        async with AsyncExitStack() as owners:
            tracemalloc.start()
            before, _ = tracemalloc.get_traced_memory()
            try:
                builder = selection.LookupSourceSelectionBuilder(files, owners)
                for start in range(0, count, 128):
                    assert engine.pool.checkedout() == 0
                    await builder.append(
                        tuple(source(i) for i in range(start, min(start + 128, count)))
                    )
                await builder.append((special, source(count - 1)))
                packed = await builder.finish()
                statement = study_overlay_statements("alice", "target", packed)[1]
                compiled = statement.compile(
                    dialect=engine.dialect, compile_kwargs={"render_postcompile": True}
                )
                # SQLite renders LIMIT with OFFSET 0. Only one bind carries IDs.
                offset = [0] if engine.dialect.name == "sqlite" else []
                assert Counter(compiled.params.values()) == Counter(
                    ["alice", "en", packed.payload, 3000, *offset]
                )
                assert not compiled.post_compile_params
                async with sessions() as db:
                    rows = (await db.execute(statement)).all()
                _, peak = tracemalloc.get_traced_memory()
                assert peak - before <= files.read_cache.used_bytes
            finally:
                tracemalloc.stop()
            assert files.read_cache.used_bytes < 40 * 1024**2
            assert len(rows) == 3000
            assert tuple(rows[0]) == ("unicode exact", special)
            assert tuple(rows[-1]) == (f"word-{count - 2999}", source(count - 2999))
            assert all(
                row.word not in {"unrelated", "private", "bonjour"} for row in rows
            )
            assert engine.pool.checkedout() == 0
            packed = rows = statement = compiled = None
            builder.discard()
    finally:
        if builder is not None:
            builder.discard()


@pytest.mark.asyncio
async def test_empty_exact_unicode_escaped_and_nul_membership(lookup_database):
    engine, sessions, files = lookup_database
    values = ("", "prefix", "prefix suffix", "🙂", "中", "a'\"\\\n")
    if engine.dialect.name == "sqlite":
        values += ("nul\0suffix",)
    async with sessions() as db:
        await db.execute(
            insert(VocabLearningLog),
            [history(value, index) for index, value in enumerate((*values, "absent"))],
        )
        await db.commit()
    async with AsyncExitStack() as owners:
        builder = selection.LookupSourceSelectionBuilder(files, owners)
        empty = await builder.finish()
        async with sessions() as db:
            assert (
                await db.execute(
                    select(VocabLearningLog.id).where(
                        empty.contains(VocabLearningLog.source_id)
                    )
                )
            ).all() == []
        builder = selection.LookupSourceSelectionBuilder(files, owners)
        for value in values:
            await builder.append((value, value))
        packed = await builder.finish()
        assert set(json.loads(packed.payload)) == set(values)
        async with sessions() as db:
            actual = (
                await db.scalars(
                    select(VocabLearningLog.source_id).where(
                        packed.contains(VocabLearningLog.source_id)
                    )
                )
            ).all()
        assert sorted(actual) == sorted(values)
        empty = packed = None


@pytest.mark.asyncio
async def test_append_cancellation_drains_before_loan_release(
    lookup_database, monkeypatch
):
    engine, _, files = lookup_database
    entered, release = threading.Event(), threading.Event()
    original = selection.LookupSourceSelectionBuilder._append
    observed = []

    def blocked(self, encoded):
        assert engine.pool.checkedout() == 0
        entered.set()
        assert release.wait(15)
        original(self, encoded)
        observed.append(self)

    monkeypatch.setattr(selection.LookupSourceSelectionBuilder, "_append", blocked)

    async def build():
        async with AsyncExitStack() as owners:
            builder = selection.LookupSourceSelectionBuilder(files, owners)
            try:
                await builder.append(("owned-source",))
                return await builder.finish()
            finally:
                builder.discard()

    task = asyncio.create_task(build())
    try:
        assert await asyncio.to_thread(entered.wait, 15)
        assert files.read_cache.used_bytes > 128 * 1024
        for _ in range(2):
            task.cancel()
            await asyncio.sleep(0)
            assert not task.done() and files.read_cache.used_bytes > 128 * 1024
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert observed and observed[0]._buffer is None
        assert files.read_cache.used_bytes == 0
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)


@pytest.mark.asyncio
async def test_admission_failure_does_not_publish_partial_membership(lookup_database):
    _, _, files = lookup_database
    await files.read_cache.aclose()
    files.read_cache = StorageReadCache(total_bytes=128 * 1024, retained_bytes=0)
    try:
        async with AsyncExitStack() as owners:
            builder = selection.LookupSourceSelectionBuilder(files, owners)
            try:
                with pytest.raises(StorageError) as error:
                    await builder.append(("not-admitted",))
                assert error.value.code == "storage.busy" and error.value.retryable
                assert builder._buffer == b"["
            finally:
                builder.discard()
        assert files.read_cache.used_bytes == 0
    finally:
        await files.read_cache.aclose()
