# ruff: noqa: F811 -- shared parameterized SQL/storage fixture owners
"""Frozen membership, live guarded values and drained private history replay."""

import asyncio
from contextlib import AsyncExitStack
from datetime import datetime, timezone
import gc
import threading
import weakref

from httpx import ASGITransport, AsyncClient
import pytest
from sqlalchemy import delete, update

from app.models.orm import SentenceLearningRecord
from app.services.content.core import content_bundle_overlay_service as overlays
from app.services.content.core.content_publications import withdraw_content_entry
from app.services.content.core.reader_sql_snapshot import (
    ReaderSqlAdmissionError,
    read_reader_transport_rows,
)
from app.services.content.reading import epub_state_read, epub_study_pages as pages
from app.services.content.reading.epub_prepared_read import prepare_epub_facts
from app.services.core.managed_storage import StorageError
from app.services.core.storage_read_cache import StorageReadCache
from tests.helpers.content_publications import publications  # noqa: F401
from tests.integration.test_epub_prepared_read import prepared_book, assert_released  # noqa: F401
from tests.integration.test_epub_state_streaming import state_book  # noqa: F401
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app
from tests.helpers.epub_study import decode_study

pytestmark = pytest.mark.integration


async def reset_cache(book, *, size=16 * 1024**2):
    await book.files.read_cache.aclose()
    book.files.read_cache = StorageReadCache(total_bytes=size, retained_bytes=0)


def force_paging(monkeypatch):
    async def refused(*args, **kwargs):
        raise ReaderSqlAdmissionError("storage.busy", retryable=True)

    monkeypatch.setattr(epub_state_read, "_read_complete_study", refused)


async def direct_state(book):
    facts = await prepare_epub_facts(book.files, book.read)
    async with AsyncExitStack() as owners:
        state = await epub_state_read.read_epub_state_data(
            book.files,
            book.read,
            facts,
            user_id="alice",
            session_factory=book.sessions,
            owners=owners,
        )
        return {**state.payload, **await book.files.work.run(decode_study, state.study)}


@pytest.mark.asyncio
@pytest.mark.parametrize("route", ["reading/state", "bundle"])
async def test_one_large_click_array_uses_bounded_normalization_batches(
    state_book, monkeypatch, route
):
    book = state_book
    words = [f"largehistorytoken{index:05}" for index in range(8000)]
    words += ["\ufdfa" * 256 + "🙂", "ＷＯＲＤ", "word", "", None]
    phrases = ["GO ON", "go on", "  go\u00a0on  "] * 100
    async with book.sessions() as db:
        record = SentenceLearningRecord(
            user_id="alice",
            source_type="epub",
            source_id="another-material",
            sentence_index=0,
            initial_response="clear",
            word_clicks=words,
            phrase_clicks=phrases,
        )
        db.add(record)
        await db.commit()
        identity = record.id
        expected = await overlays.build_study_overlay_for_source(
            db, "alice", book.source_ids[0]
        )
    await reset_cache(book, size=32 * 1024**2)
    statement = overlays.study_overlay_statements(
        "alice", book.source_ids[0], {book.source_ids[0]}
    )[0].where(SentenceLearningRecord.id == identity)
    # Even a single-row page refused under whole-row normalization admission.
    async with AsyncExitStack() as owners, book.sessions() as db:
        with pytest.raises(ReaderSqlAdmissionError):
            await read_reader_transport_rows(
                db,
                statement,
                read_cache=book.files.read_cache,
                owners=owners,
                json_columns=(0, 1),
            )
    batches = []
    original = overlays.study_click_lexical_items

    def observed(values, other, learning_language):
        batches.append(
            (len(values), sum(len(v.encode()) for v in values if isinstance(v, str)))
        )
        assert not other
        return original(values, other, learning_language)

    monkeypatch.setattr(overlays, "study_click_lexical_items", observed)
    run = book.files.work.run

    async def no_sql(*args, **kwargs):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        return await run(*args, **kwargs)

    monkeypatch.setattr(book.files.work, "run", no_sql)
    async with AsyncClient(
        transport=ASGITransport(app=product_app(None, book.files, book.sessions)),
        base_url="http://test",
    ) as client:
        response = await client.get(
            "/api/content/" + route, params={"source_id": book.source_ids[0]}
        )
    assert response.status_code == 200, response.text
    actual = response.json()
    assert actual["study_highlights"] == expected["study_highlights"]
    assert actual["unclear_sentences"] == expected["unclear_sentences"]
    assert actual["reader_bootstrap"]["lookup"]["count"] == expected["lookup_count"]
    assert batches and all(
        count <= 128 and (size <= 16 * 1024 or count == 1) for count, size in batches
    )
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize("route", ["reading/state", "bundle"])
async def test_real_routes_page_repetitive_history_after_complete_transport_refuses(
    state_book, monkeypatch, route
):
    book = state_book
    async with book.sessions() as db:
        db.add_all(
            SentenceLearningRecord(
                user_id="alice",
                source_type="epub",
                source_id="another-material",
                sentence_index=index,
                initial_response="clear",
                word_clicks=["ALPHA"] * 1000,
                phrase_clicks=[],
            )
            for index in range(500)
        )
        await db.commit()
        expected = await overlays.build_study_overlay_for_source(
            db, "alice", book.source_ids[0]
        )
    # Bundle inspection owns its existing 16 MiB working reservation alongside
    # final-send buffers. Admit that unrelated owner, not the full history.
    await reset_cache(book, size=32 * 1024**2)
    monkeypatch.setattr(pages, "_PAGE_ROWS", 512)
    statement = overlays.study_overlay_statements(
        "alice", book.source_ids[0], {book.source_ids[0]}
    )[0]
    async with AsyncExitStack() as owners, book.sessions() as db:
        with pytest.raises(ReaderSqlAdmissionError):
            await read_reader_transport_rows(
                db,
                statement,
                json_columns=(0, 1),
                read_cache=book.files.read_cache,
                owners=owners,
            )
    actual_pages, refused_pages = [], []
    original = pages.read_reader_transport_rows

    async def observe_page(*args, **kwargs):
        try:
            result = await original(*args, **kwargs)
        except ReaderSqlAdmissionError:
            refused_pages.append(True)
            raise
        actual_pages.append(result.row_count)
        return result

    monkeypatch.setattr(pages, "read_reader_transport_rows", observe_page)
    work = book.files.work.run

    async def no_sql_during_work(*args, **kwargs):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        return await work(*args, **kwargs)

    monkeypatch.setattr(book.files.work, "run", no_sql_during_work)
    async with AsyncClient(
        transport=ASGITransport(app=product_app(None, book.files, book.sessions)),
        base_url="http://test",
    ) as client:
        response = await client.get(
            "/api/content/" + route, params={"source_id": book.source_ids[0]}
        )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["study_highlights"] == expected["study_highlights"]
    assert payload["unclear_sentences"] == expected["unclear_sentences"]
    assert payload["reader_bootstrap"]["lookup"]["count"] == expected["lookup_count"]
    if route == "reading/state":
        assert payload["lookup_highlight_indices"] == [0]
    else:
        assert "lookup_highlight_indices" not in payload
    assert actual_pages and max(actual_pages) < pages._PAGE_ROWS
    assert refused_pages  # Actual page preflight adapts, not a lowered content limit.
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize("automatic_gc", [False, True])
async def test_partial_fast_snapshot_is_dropped_before_fallback_admission(
    state_book, monkeypatch, automatic_gc
):
    book = state_book
    await reset_cache(book)
    original = epub_state_read.read_reader_transport_rows
    refs = []

    async def partly_admitted(*args, **kwargs):
        if refs:
            raise ReaderSqlAdmissionError("storage.busy", retryable=True)
        result = await original(*args, **kwargs)
        refs.append(weakref.ref(result))
        return result

    inventory = pages.read_reader_row_inventory

    async def after_retirement(*args, **kwargs):
        assert refs and all(ref() is None for ref in refs)
        return await inventory(*args, **kwargs)

    monkeypatch.setattr(epub_state_read, "read_reader_transport_rows", partly_admitted)
    monkeypatch.setattr(pages, "read_reader_row_inventory", after_retirement)
    was_enabled = gc.isenabled()
    if not automatic_gc:
        gc.disable()
    try:
        payload = await direct_state(book)
        assert payload["study_highlights"]
        assert refs and all(ref() is None for ref in refs)
    finally:
        if was_enabled:
            gc.enable()
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


async def add_ordered_rows(book):
    async with book.sessions() as db:
        older = SentenceLearningRecord(
            user_id="alice",
            source_type="epub",
            source_id=book.source_ids[0],
            sentence_index=40,
            initial_response="clear",
            word_clicks=["Later"],
            updated_at=datetime(2099, 1, 1, tzinfo=timezone.utc),
        )
        newer = SentenceLearningRecord(
            user_id="alice",
            source_type="epub",
            source_id=book.source_ids[0],
            sentence_index=41,
            initial_response="clear",
            word_clicks=["First"],
            updated_at=datetime(2099, 1, 2, tzinfo=timezone.utc),
        )
        db.add_all([older, newer])
        await db.commit()
        return older.id


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change", ["insert", "live-update", "delete", "ineligible", "grow", "withdraw"]
)
async def test_frozen_membership_live_pages_and_all_or_nothing_fences(
    state_book, monkeypatch, change
):
    book = state_book
    await reset_cache(book)
    target = await add_ordered_rows(book)
    force_paging(monkeypatch)
    monkeypatch.setattr(pages, "_PAGE_ROWS", 1)
    run = book.files.work.run
    mutated = False

    async def mutate_after_first_page(function, *args, **kwargs):
        nonlocal mutated
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        result = await run(function, *args, **kwargs)
        if function is pages._append_page and not mutated:
            mutated = True
            async with book.sessions() as db:
                if change == "insert":
                    db.add(
                        SentenceLearningRecord(
                            user_id="alice",
                            source_type="epub",
                            source_id=book.source_ids[0],
                            sentence_index=42,
                            initial_response="clear",
                            word_clicks=["arrived-after-capture"],
                        )
                    )
                elif change == "delete":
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
                        "live-update": {"word_clicks": ["Newer"]},
                        "ineligible": {"user_id": "bob"},
                        "grow": {"word_clicks": ["grown" * 10000]},
                    }
                    await db.execute(
                        update(SentenceLearningRecord)
                        .where(SentenceLearningRecord.id == target)
                        .values(**changes[change])
                    )
                await db.commit()
        return result

    monkeypatch.setattr(book.files.work, "run", mutate_after_first_page)
    async with AsyncClient(
        transport=ASGITransport(app=product_app(None, book.files, book.sessions)),
        base_url="http://test",
    ) as client:
        response = await client.get(
            "/api/content/reading/state", params={"source_id": book.source_ids[0]}
        )
    assert mutated
    if change in ("insert", "live-update"):
        assert response.status_code == 200, response.text
        values = response.json()["study_highlights"]
        assert "first" in values and "arrived-after-capture" not in values
        assert ("newer" in values) is (change == "live-update")
        assert ("later" in values) is (change == "insert")
    else:
        assert response.status_code == (404 if change == "withdraw" else 503), (
            response.text
        )
        assert "study_highlights" not in response.json()
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize("automatic_gc", [False, True])
async def test_canceled_failed_spool_worker_drains_before_releasing_page_charge(
    state_book, monkeypatch, automatic_gc
):
    book = state_book
    await reset_cache(book)
    force_paging(monkeypatch)
    entered, release = threading.Event(), threading.Event()
    append = pages._append_page
    refs, inventories = [], []
    inventory = pages.read_reader_row_inventory

    async def observe_inventory(*args, **kwargs):
        result = await inventory(*args, **kwargs)
        inventories.append(weakref.ref(result))
        return result

    def blocked(source, records, selected):
        append(source, records, selected)
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        refs.append(weakref.ref(records))
        entered.set()
        assert release.wait(15)
        raise StorageError("storage.local_io_failed")

    monkeypatch.setattr(pages, "read_reader_row_inventory", observe_inventory)
    monkeypatch.setattr(pages, "_append_page", blocked)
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
        assert all(ref() is None for ref in (*refs, *inventories))
        assert book.files.read_cache.used_bytes == 0
    finally:
        release.set()
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        if was_enabled:
            gc.enable()
    assert_released(book)
