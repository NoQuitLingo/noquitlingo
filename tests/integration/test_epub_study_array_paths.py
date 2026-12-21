# ruff: noqa: F811 -- shared parameterized SQL/storage fixture owners
"""Whole logical-row seals, raw JSON semantics and cancellation ownership."""

import asyncio
from datetime import datetime, timezone
import gc
import threading
import weakref

from httpx import ASGITransport, AsyncClient
import pytest
from sqlalchemy import delete, update

from app.models.learning.lexical_mastery_orm import UserMasteredLexicalItem
from app.models.orm import SentenceLearningRecord
from app.services.content.core import content_bundle_overlay_service as overlays
from app.services.content.core.content_publications import withdraw_content_entry
from app.services.content.reading import epub_state_read
from app.services.content.reading import epub_study_array_pages as arrays
from app.services.content.reading import epub_study_pages as pages
from app.services.core.managed_storage import StorageError
from tests.helpers.content_publications import publications  # noqa: F401
from tests.integration.test_epub_prepared_read import prepared_book, assert_released  # noqa: F401
from tests.integration.test_epub_state_streaming import state_book  # noqa: F401
from tests.integration.test_epub_study_pages import (
    direct_state,
    force_paging,
    reset_cache,
)
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app

pytestmark = pytest.mark.integration
_STAMP = datetime(2099, 1, 1, tzinfo=timezone.utc)


def force_array_pages(monkeypatch):
    force_paging(monkeypatch)
    monkeypatch.setattr(pages, "_CLICK_ROW_BYTES", 1)
    monkeypatch.setattr(arrays, "_PAGE_ROWS", 2)


async def add_record(book, words, phrases):
    async with book.sessions() as db:
        record = SentenceLearningRecord(
            user_id="alice",
            source_type="epub",
            source_id="another-material",
            sentence_index=0,
            initial_response="clear",
            word_clicks=words,
            phrase_clicks=phrases,
            updated_at=_STAMP,
        )
        db.add(record)
        await db.commit()
        return record.id


@pytest.mark.asyncio
async def test_array_frames_preserve_nulls_non_strings_and_sql_json_escapes(
    state_book, monkeypatch
):
    book = state_book
    await add_record(
        book,
        [
            "ＷＯＲＤ",
            "word",
            "nul\0value",
            "astral🙂",
            None,
            {"ignored": [1]},
            False,
            ["ignored"],
            42,
        ],
        ["keep on", "\ufdfa" * 8 + "🙂", "\\u0061", 'quote"and\\slash'],
    )
    # The ORM permits JSON null, not SQL NULL: both columns are NOT NULL.
    await add_record(book, [], None)
    await add_record(book, None, [])
    async with book.sessions() as db:
        expected = await overlays.build_study_overlay_for_source(
            db, "alice", book.source_ids[0]
        )
    await reset_cache(book, size=64 * 1024**2)
    force_array_pages(monkeypatch)
    run, frames = book.files.work.run, []

    async def no_sql(function, *args, **kwargs):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        if function is arrays._append_array_page:
            frames.append(args[1].row_count)
        return await run(function, *args, **kwargs)

    monkeypatch.setattr(book.files.work, "run", no_sql)
    actual = await direct_state(book)
    assert actual["study_highlights"] == expected["study_highlights"]
    assert actual["unclear_sentences"] == expected["unclear_sentences"]
    assert frames and max(frames) <= 2 and len(frames) > 3
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize("paged", [False, True], ids=["whole-row", "array-pages"])
async def test_nul_candidates_preserve_highlights_and_exact_dialect_mastery(
    state_book, monkeypatch, paged
):
    book = state_book
    await add_record(book, ["nul\0value", "visible"], [])
    sqlite = book.sessions.kw["bind"].dialect.name == "sqlite"
    async with book.sessions() as db:
        if sqlite:
            db.add(
                UserMasteredLexicalItem(
                    user_id="alice", item_type="word", canonical_text="nul\0value"
                )
            )
            await db.commit()
        expected = await overlays.build_study_overlay_for_source(
            db, "alice", book.source_ids[0]
        )
    await reset_cache(book, size=64 * 1024**2)
    if paged:
        force_array_pages(monkeypatch)
    # The PostgreSQL NUL-only page must neither broaden to all mastered keys
    # nor stop traversal before the later valid candidate.
    monkeypatch.setattr(epub_state_read, "_MASTERY_KEYS_PER_QUERY", 1)
    statement = epub_state_read.mastered_lexical_keys_statement
    batches = []

    def bounded_statement(user_id, learning_language, *, keys):
        assert isinstance(keys, tuple) and len(keys) <= 1
        batches.append(len(keys))
        if not sqlite:
            assert all("\0" not in key[1] for key in keys)
        return statement(user_id, learning_language, keys=keys)

    monkeypatch.setattr(
        epub_state_read, "mastered_lexical_keys_statement", bounded_statement
    )
    actual = await direct_state(book)
    assert (0 in batches) is not sqlite
    assert actual["study_highlights"] == expected["study_highlights"]
    assert ("nul\0value" in actual["study_highlights"]) is not sqlite
    assert "known" not in actual["study_highlights"]
    assert "visible" in actual["study_highlights"]
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change",
    ["same-size", "aba", "delete", "ineligible", "grow", "swap-columns", "withdraw"],
)
async def test_array_capture_never_publishes_mixed_or_ineligible_row(
    state_book, monkeypatch, change
):
    book = state_book
    original_words = ["aaaa", "bbbb", "cccc", "dddd"]
    target = await add_record(book, original_words, ["step up"])
    await reset_cache(book, size=64 * 1024**2)
    force_array_pages(monkeypatch)
    run = book.files.work.run
    selected_capture, stage = None, 0

    async def mutate(function, *args, **kwargs):
        nonlocal selected_capture, stage
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        result = await run(function, *args, **kwargs)
        if function is not arrays._append_array_page:
            return result
        records, captured = args[1:]
        if stage == 0 and any(row[3] == '"aaaa"' for row in records.rows):
            selected_capture = captured
        else:
            if not (change == "aba" and stage == 1 and captured is selected_capture):
                return result
        async with book.sessions() as db:
            if change == "delete":
                await db.execute(
                    delete(SentenceLearningRecord).where(
                        SentenceLearningRecord.id == target
                    )
                )
            elif change == "withdraw":
                await withdraw_content_entry(
                    db, item_id=book.read.chapter.item_id, user_id="alice"
                )
            else:
                changes = {
                    "same-size": {"word_clicks": ["zzzz", "yyyy", "xxxx", "wwww"]},
                    "aba": {
                        "word_clicks": original_words
                        if stage
                        else ["zzzz", "yyyy", "xxxx", "wwww"]
                    },
                    "ineligible": {"user_id": "bob"},
                    "grow": {"word_clicks": ["x" * (arrays._VALUE_BYTES * 2)]},
                    "swap-columns": {
                        "word_clicks": ["step up"],
                        "phrase_clicks": original_words,
                    },
                }[change]
                await db.execute(
                    update(SentenceLearningRecord)
                    .where(SentenceLearningRecord.id == target)
                    .values(**changes, updated_at=_STAMP)
                )
            await db.commit()
        stage += 1
        return result

    monkeypatch.setattr(book.files.work, "run", mutate)
    async with AsyncClient(
        transport=ASGITransport(app=product_app(None, book.files, book.sessions)),
        base_url="http://test",
    ) as client:
        response = await client.get(
            "/api/content/reading/state", params={"source_id": book.source_ids[0]}
        )
    assert stage == (2 if change == "aba" else 1)
    assert response.status_code == (404 if change == "withdraw" else 503), response.text
    assert "study_highlights" not in response.json()
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
async def test_indivisible_giant_array_value_refuses_without_truncation(
    state_book, monkeypatch
):
    book = state_book
    await add_record(book, ["x" * (arrays._VALUE_BYTES + 1)], [])
    await reset_cache(book, size=64 * 1024**2)
    force_array_pages(monkeypatch)
    async with AsyncClient(
        transport=ASGITransport(app=product_app(None, book.files, book.sessions)),
        base_url="http://test",
    ) as client:
        response = await client.get(
            "/api/content/reading/state", params={"source_id": book.source_ids[0]}
        )
    assert response.status_code == 503 and "study_highlights" not in response.json()
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize("automatic_gc", [False, True])
async def test_canceled_array_worker_retires_payload_before_charge(
    state_book, monkeypatch, automatic_gc
):
    book = state_book
    await add_record(book, ["aaaa", "bbbb", "cccc", "dddd"], [])
    await reset_cache(book, size=64 * 1024**2)
    force_array_pages(monkeypatch)
    entered, release = threading.Event(), threading.Event()
    append, refs = arrays._append_array_page, []

    def blocked(source, records, captured):
        append(source, records, captured)
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        refs.append(weakref.ref(records))
        entered.set()
        assert release.wait(15)
        raise StorageError("storage.local_io_failed")

    monkeypatch.setattr(arrays, "_append_array_page", blocked)
    was_enabled = gc.isenabled()
    gc.collect()
    if not automatic_gc:
        gc.disable()
    task = asyncio.create_task(direct_state(book))
    try:
        assert await asyncio.to_thread(entered.wait, 15)
        charge = book.files.read_cache.used_bytes
        assert charge > 0 and book.budget.used_bytes > 0
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done() and book.files.read_cache.used_bytes == charge
        assert all(ref() is not None for ref in refs)
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert refs and all(ref() is None for ref in refs)
        assert book.files.read_cache.used_bytes == 0
    finally:
        release.set()
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        if was_enabled:
            gc.enable()
    assert_released(book)
