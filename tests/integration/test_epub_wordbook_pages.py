# ruff: noqa: F811 -- shared parameterized SQL/publication fixture owners
"""Paged wordbooks preserve live policy, all-or-nothing output and ownership."""

import asyncio
from dataclasses import replace
from collections import Counter
from contextlib import AsyncExitStack
import threading
import weakref

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import delete, insert, update

from app.models.orm import WordBookEntry, UserMasteredLexicalItem
from app.services.content.core.content_publications import withdraw_content_entry
from app.services.content.core.reader_sql_snapshot import ReaderSqlAdmissionError
from app.services.content.reading import epub_wordbook_read as reader
from app.services.content.reading import epub_wordbook_pages as pages
from app.services.content.reading import epub_core_response
from app.services.content.reading.epub_state_inputs import prepare_epub_state_inputs
from app.services.core.managed_storage import StorageError
from app.services.core.storage_read_cache import StorageReadCache
from tests.integration.test_content_publications import publications  # noqa: F401
from tests.integration.test_epub_prepared_read import prepared_book, assert_released  # noqa: F401
from tests.integration.test_epub_state_streaming import state_book  # noqa: F401
from tests.integration.test_epub_wordbook_read import wordbook  # noqa: F401
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def paged_wordbook(wordbook, monkeypatch):
    async def refused(*args, **kwargs):
        raise ReaderSqlAdmissionError("storage.busy", retryable=True)

    monkeypatch.setattr(reader, "read_reader_rows", refused)
    monkeypatch.setattr(pages, "_PAGE_ROWS", 2)
    await wordbook.files.read_cache.aclose()
    wordbook.files.read_cache = StorageReadCache(
        total_bytes=20 * 1024**2, retained_bytes=0
    )
    return wordbook


async def highlights(book, inputs, owners):
    return await reader.optional_epub_wordbook_highlights(
        book.files,
        inputs,
        book_code="stream-test",
        user_id="alice",
        session_factory=book.sessions,
        owners=owners,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("withdraw", [False, True])
async def test_paged_product_bundle_fetches_only_selected_members_and_rechecks_access(
    paged_wordbook, monkeypatch, withdraw
):
    book = paged_wordbook
    monkeypatch.setattr(epub_core_response, "_SMALL_PROJECTION_BYTES", 0)
    original_open = book.files.storage.open_read
    original_pages = reader.read_paged_wordbook_highlights
    opens = []

    def opened(*args, **kwargs):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        opens.append(True)
        return original_open(*args, **kwargs)

    async def after_pages(*args, **kwargs):
        result = await original_pages(*args, **kwargs)
        assert not list(book.files.workspaces.root.rglob("tokens*"))
        if withdraw:
            async with book.sessions() as db:
                await withdraw_content_entry(db, item_id=book.item_id, user_id="alice")
                await db.commit()
        return result

    monkeypatch.setattr(book.files.storage, "open_read", opened)
    monkeypatch.setattr(reader, "read_paged_wordbook_highlights", after_pages)
    app = product_app(None, book.files, book.sessions)
    query = {"source_id": book.source_ids[0], "book_code": "stream-test"}
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/api/content/bundle", params=query)
        assert response.status_code == (404 if withdraw else 200), response.text
        if not withdraw:
            assert Counter(response.json()["highlights"]) == Counter(
                [*book.words[1:], book.words[1]]
            )
            assert response.json()["study_highlights"]
            assert response.headers["cache-control"] == "private, no-store"
        else:
            assert "highlights" not in response.json()
        assert len(opens) == 3
        denied = await client.get(
            "/api/content/bundle", params=query, headers={"x-user": "bob"}
        )
        assert denied.status_code == 404
        assert len(opens) == 3
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
async def test_each_page_uses_live_policy_but_new_inserts_cannot_extend_enumeration(
    paged_wordbook, monkeypatch
):
    book = paged_wordbook
    run = book.files.work.run
    calls = []

    async def mutate_after_matching(operation, *args, **kwargs):
        result = await run(operation, *args, **kwargs)
        if operation is pages._match_page:
            calls.append(True)
            assert book.sessions.kw["bind"].pool.checkedout() == 0
            async with book.sessions() as db:
                # Every page inserts another match: an unbounded cursor could
                # chase these indefinitely or duplicate the initial inventory.
                await db.execute(
                    insert(WordBookEntry).values(
                        book_id=book.wordbook_id, word=book.words[1], sequence=1
                    )
                )
                if len(calls) == 1:
                    await db.execute(
                        update(WordBookEntry)
                        .where(
                            WordBookEntry.book_id == book.wordbook_id,
                            WordBookEntry.word == "absent",
                        )
                        .values(word=book.words[2])
                    )
                    await db.execute(
                        delete(WordBookEntry).where(
                            WordBookEntry.book_id == book.wordbook_id,
                            WordBookEntry.word == book.words[4],
                        )
                    )
                    db.add(
                        UserMasteredLexicalItem(
                            user_id="alice",
                            item_type="word",
                            canonical_text=book.words[3],
                        )
                    )
                await db.commit()
        return result

    monkeypatch.setattr(book.files.work, "run", mutate_after_matching)
    async with prepare_epub_state_inputs(book.files, book.read) as inputs:
        async with AsyncExitStack() as owners:
            result = await highlights(book, inputs, owners)
            assert Counter(result) == Counter(
                [book.words[1], book.words[1], book.words[2], book.words[2]]
            )
    assert 1 < len(calls) < 6
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["admission", "changed", "worker", "integrity"])
async def test_later_page_failure_never_publishes_earlier_partial_hits(
    paged_wordbook, monkeypatch, caplog, failure
):
    book = paged_wordbook
    original_rows, original_match = pages.read_reader_rows, pages._match_page
    calls, references = [], []

    async def failing_rows(*args, **kwargs):
        if calls and failure in {"admission", "changed"}:
            cls = ReaderSqlAdmissionError if failure == "admission" else StorageError
            raise cls("storage.busy", retryable=True)
        return await original_rows(*args, **kwargs)

    def failing_match(database, text, candidates):
        references.append(weakref.ref(candidates))
        if calls and failure in {"worker", "integrity"}:
            raise StorageError(
                "storage.integrity_failed"
                if failure == "integrity"
                else "storage.busy",
                retryable=failure == "worker",
            )
        calls.append(True)
        return original_match(database, text, candidates)

    monkeypatch.setattr(pages, "read_reader_rows", failing_rows)
    monkeypatch.setattr(pages, "_match_page", failing_match)
    async with prepare_epub_state_inputs(book.files, book.read) as inputs:
        async with AsyncExitStack() as owners:
            if failure == "integrity":
                with pytest.raises(StorageError, match="storage.integrity_failed"):
                    await highlights(book, inputs, owners)
            else:
                assert await highlights(book, inputs, owners) == []
                assert book.files.read_cache.used_bytes == 0
                assert all(reference() is None for reference in references)
    records = [record for record in caplog.records if record.name == reader.__name__]
    assert len(records) == (failure != "integrity")
    assert all(record.exc_info is None for record in records)
    assert calls == [True]
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("phase", ["measure", "write", "match"])
async def test_cancel_drains_token_work_before_releasing_page_or_workspace(
    paged_wordbook, monkeypatch, phase
):
    book = paged_wordbook
    started, release = threading.Event(), threading.Event()
    original_tokens, original_match = pages._token_operation, pages._match_page

    def pause():
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        started.set()
        assert release.wait(15)

    def token_operation(raw, scratch, maximum, operation, **kwargs):
        if (phase == "measure" and operation is pages.measure_wordbook_tokens) or (
            phase == "write" and operation is pages.write_wordbook_token_index
        ):
            pause()
        return original_tokens(raw, scratch, maximum, operation, **kwargs)

    def match_page(*args):
        if phase == "match":
            pause()
        return original_match(*args)

    monkeypatch.setattr(pages, "_token_operation", token_operation)
    monkeypatch.setattr(pages, "_match_page", match_page)

    async def consume():
        async with prepare_epub_state_inputs(book.files, book.read) as inputs:
            async with AsyncExitStack() as owners:
                await highlights(book, inputs, owners)
                pytest.fail("cancellation cannot publish partial highlights")

    task = asyncio.create_task(consume())
    try:
        assert await asyncio.to_thread(started.wait, 15)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert book.files.read_cache.used_bytes > 0
        assert book.budget.used_bytes > 0
    finally:
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
async def test_keyset_cursor_does_not_depend_on_guarded_sql_result_order(
    paged_wordbook, monkeypatch
):
    original = pages.read_reader_rows
    counts = []

    async def reversed_rows(*args, **kwargs):
        rows = await original(*args, **kwargs)
        counts.append(len(rows.rows))
        assert len(counts) < 12, "a page cannot repeat the previous cursor"
        return replace(rows, rows=tuple(reversed(rows.rows)))

    monkeypatch.setattr(pages, "read_reader_rows", reversed_rows)
    book = paged_wordbook
    async with prepare_epub_state_inputs(book.files, book.read) as inputs:
        async with AsyncExitStack() as owners:
            result = await highlights(book, inputs, owners)
            assert Counter(result) == Counter([*book.words[1:], book.words[1]])
    assert len(counts) > 2
    assert_released(book)


@pytest.mark.asyncio
async def test_changed_snapshot_never_switches_from_small_lane_to_paged_retry(
    wordbook, monkeypatch
):
    async def changed(*args, **kwargs):
        raise StorageError("storage.busy", retryable=True)

    async def forbidden(*args, **kwargs):
        pytest.fail("only a preflight RAM refusal permits changing the read plan")

    monkeypatch.setattr(reader, "read_reader_rows", changed)
    monkeypatch.setattr(reader, "read_paged_wordbook_highlights", forbidden)
    async with prepare_epub_state_inputs(wordbook.files, wordbook.read) as inputs:
        async with AsyncExitStack() as owners:
            assert await highlights(wordbook, inputs, owners) == []
    assert_released(wordbook)
