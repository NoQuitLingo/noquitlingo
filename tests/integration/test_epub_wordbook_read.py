# ruff: noqa: F811 -- shared parameterized SQL/publication fixture owners
"""Wordbook selection remains SQL-owned; only full-text matching moves to spans."""

import asyncio
from collections import Counter
from contextlib import AsyncExitStack, asynccontextmanager
import re
import threading

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import event

from app.models.orm import WordBook, WordBookEntry, UserMasteredLexicalItem
from app.services.content.core.reader_sql_snapshot import ReaderSqlAdmissionError
from app.services.content.reading import epub_wordbook_read as reader
from app.services.content.reading import epub_wordbook_pages as pages
from app.services.content.reading import (
    epub_bundle_response,
    epub_core_response,
    managed_epub_read,
)
from app.services.content.reading.epub_state_inputs import prepare_epub_state_inputs
from app.services.content.reading.managed_epub_read import epub_bundle
from app.services.core.managed_storage import StorageError
from app.services.core.storage_read_cache import StorageReadCache
from app.services.learning.word_list_service import word_list_service
from tests.integration.test_content_publications import publications  # noqa: F401
from tests.integration.test_epub_prepared_read import prepared_book, assert_released  # noqa: F401
from tests.integration.test_epub_state_streaming import state_book  # noqa: F401
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app
from tests.test_managed_byte_response import run_response

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def wordbook(state_book):
    book = state_book
    async with AsyncExitStack() as owners:
        bundle = await epub_bundle(book.files, book.read, owners)
        book.text = bundle.full_text
    book.words = sorted(set(re.findall(r"\b[a-zA-Z]+\b", book.text.lower())))[:5]
    assert len(book.words) == 5
    async with book.sessions.kw["bind"].begin() as connection:
        for model in (WordBook, WordBookEntry):
            await connection.run_sync(model.__table__.create, checkfirst=True)
    async with book.sessions() as db:
        vocabulary = WordBook(
            code="stream-test", name="unused" * 100000, description="unused" * 100000
        )
        db.add(vocabulary)
        await db.flush()
        book.wordbook_id = vocabulary.id
        db.add_all(
            [
                *(
                    WordBookEntry(book_id=vocabulary.id, word=word, sequence=index)
                    for index, word in enumerate(book.words)
                ),
                WordBookEntry(book_id=vocabulary.id, word=book.words[1], sequence=1),
                WordBookEntry(
                    book_id=vocabulary.id, word=book.words[1].upper(), sequence=1
                ),
                WordBookEntry(book_id=vocabulary.id, word="absent", sequence=2),
                WordBookEntry(book_id=vocabulary.id, word="two words", sequence=3),
                UserMasteredLexicalItem(
                    user_id="alice", item_type="word", canonical_text=book.words[0]
                ),
                UserMasteredLexicalItem(
                    user_id="alice", item_type="phrase", canonical_text=book.words[1]
                ),
            ]
        )
        await db.commit()
    return book


@pytest.mark.asyncio
@pytest.mark.parametrize("lane", ["snapshot", "paged"])
@pytest.mark.parametrize("limits", [(None, None), (1, 3), (2, 2), (4, 2)])
async def test_selected_words_match_existing_mastery_duplicates_and_sequence_policy(
    wordbook, monkeypatch, limits, lane
):
    book = wordbook
    minimum, maximum = limits
    async with book.sessions() as db:
        expected = await word_list_service.identify_words_in_text(
            book.text,
            "stream-test",
            "alice",
            db_session=db,
            min_sequence=minimum,
            max_sequence=maximum,
        )
    target, method = (
        (reader, "_match") if lane == "snapshot" else (pages, "_match_page")
    )
    original = getattr(target, method)
    calls = []
    if lane == "paged":

        async def refused(*args, **kwargs):
            raise ReaderSqlAdmissionError("storage.busy", retryable=True)

        monkeypatch.setattr(reader, "read_reader_rows", refused)
        monkeypatch.setattr(pages, "_PAGE_ROWS", 2)

    def checked(*args):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        calls.append(True)
        return original(*args)

    def narrow(_conn, _cursor, statement, _parameters, _context, _many):
        assert "word_books.name" not in statement
        assert "word_books.description" not in statement

    monkeypatch.setattr(target, method, checked)
    engine = book.sessions.kw["bind"].sync_engine
    baseline = book.files.read_cache.used_bytes
    event.listen(engine, "before_cursor_execute", narrow)
    try:
        async with prepare_epub_state_inputs(book.files, book.read) as inputs:
            async with AsyncExitStack() as owners:
                actual = await reader.read_epub_wordbook_highlights(
                    book.files,
                    inputs,
                    book_code="stream-test",
                    user_id="alice",
                    session_factory=book.sessions,
                    owners=owners,
                    min_sequence=minimum,
                    max_sequence=maximum,
                )
                # Neither SQL policy promises row ordering; values and duplicate
                # multiplicity must agree across dialects/query plans.
                assert Counter(actual) == Counter(expected)
                assert book.files.read_cache.used_bytes > baseline
                if minimum is None:
                    assert book.words[0] not in actual
                    assert actual.count(book.words[1]) == 2
    finally:
        event.remove(engine, "before_cursor_execute", narrow)
    assert bool(calls) == (minimum != 4)
    assert_released(book)
    assert book.files.read_cache.used_bytes == baseline


@pytest.mark.asyncio
async def test_missing_book_does_not_index_or_hydrate_unused_wordbook_text(
    wordbook, monkeypatch
):
    book = wordbook

    def forbidden(*args, **kwargs):
        raise AssertionError("missing book has no candidate text to match")

    monkeypatch.setattr(reader, "_match", forbidden)
    async with prepare_epub_state_inputs(book.files, book.read) as inputs:
        async with AsyncExitStack() as owners:
            actual = await reader.read_epub_wordbook_highlights(
                book.files,
                inputs,
                book_code="missing",
                user_id="alice",
                session_factory=book.sessions,
                owners=owners,
            )
            assert actual == []
    assert_released(book)


@pytest.mark.asyncio
async def test_large_wordbook_uses_byte_admitted_pages_instead_of_omitting_highlights(
    wordbook, monkeypatch, caplog
):
    book = wordbook
    async with book.sessions() as db:
        # Each indexed value remains valid on PostgreSQL; pressure comes from
        # the byte total, not a database-specific oversized btree entry.
        db.add_all(
            WordBookEntry(book_id=book.wordbook_id, word="q" * 1024, sequence=99)
            for _ in range(500)
        )
        await db.commit()
    await book.files.read_cache.aclose()
    book.files.read_cache = StorageReadCache(total_bytes=20 * 1024**2, retained_bytes=0)

    def forbidden(*args, **kwargs):
        raise AssertionError("unadmitted whole wordbook cannot enter the small matcher")

    original_match = pages._match_page
    original_rows = pages.read_reader_rows
    counts, refusals = [], []

    def checked_match(database, text, candidates):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        counts.append(len(candidates.rows))
        assert 0 < len(candidates.rows) <= 64
        return original_match(database, text, candidates)

    async def checked_rows(*args, **kwargs):
        try:
            return await original_rows(*args, **kwargs)
        except ReaderSqlAdmissionError:
            refusals.append(True)
            raise

    monkeypatch.setattr(pages, "_match_page", checked_match)
    monkeypatch.setattr(pages, "read_reader_rows", checked_rows)
    monkeypatch.setattr(reader, "_match", forbidden)
    baseline = book.files.read_cache.used_bytes
    async with prepare_epub_state_inputs(book.files, book.read) as inputs:
        async with AsyncExitStack() as owners:
            value = await reader.optional_epub_wordbook_highlights(
                book.files,
                inputs,
                book_code="stream-test",
                user_id="alice",
                session_factory=book.sessions,
                owners=owners,
            )
            assert Counter(value) == Counter([*book.words[1:], book.words[1]])
            # Only selected matches, not cumulative page reservations, survive.
            assert baseline < book.files.read_cache.used_bytes < 256 * 1024
    assert len(counts) >= 8 and refusals
    records = [record for record in caplog.records if record.name == reader.__name__]
    assert records == []
    assert_released(book)
    assert book.files.read_cache.used_bytes == baseline


@pytest.mark.asyncio
async def test_private_text_integrity_cannot_become_empty_optional_highlights(
    wordbook, monkeypatch
):
    book = wordbook

    def corrupt(*args, **kwargs):
        raise StorageError("storage.integrity_failed")

    monkeypatch.setattr(reader, "_match", corrupt)
    async with prepare_epub_state_inputs(book.files, book.read) as inputs:
        async with AsyncExitStack() as owners:
            with pytest.raises(StorageError) as caught:
                await reader.optional_epub_wordbook_highlights(
                    book.files,
                    inputs,
                    book_code="stream-test",
                    user_id="alice",
                    session_factory=book.sessions,
                    owners=owners,
                )
            assert caught.value.code == "storage.integrity_failed"
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize("limits", [(None, None), (1, 3)])
async def test_product_wordbook_bundle_uses_full_text_spans_and_exact_three_reads(
    wordbook, monkeypatch, limits
):
    book = wordbook
    minimum, maximum = limits
    async with book.sessions() as db:
        expected = await word_list_service.identify_words_in_text(
            book.text,
            "stream-test",
            "alice",
            db_session=db,
            min_sequence=minimum,
            max_sequence=maximum,
        )
    assert expected
    await book.files.read_cache.aclose()
    book.files.read_cache = StorageReadCache(total_bytes=20 * 1024**2, retained_bytes=0)
    assert not epub_core_response.needs_prepared_core(book.read)

    def forbidden(*args, **kwargs):
        raise AssertionError(
            "wordbook highlighting must not select the old chapter model"
        )

    monkeypatch.setattr(managed_epub_read, "epub_bundle", forbidden)
    original_open = book.files.storage.open_read
    opens = []

    def opened(*args, **kwargs):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        opens.append(True)
        return original_open(*args, **kwargs)

    monkeypatch.setattr(book.files.storage, "open_read", opened)
    app = product_app(None, book.files, book.sessions)
    query = {
        "source_id": book.source_ids[0],
        "book_code": "stream-test",
        "include_collocation_bootstrap": "true",
    }
    if minimum is not None:
        query.update(min_sequence=minimum, max_sequence=maximum)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        actual = await client.get("/api/content/bundle", params=query)
        assert actual.status_code == 200, actual.text
        assert Counter(actual.json()["highlights"]) == Counter(expected)
        assert actual.json()["study_highlights"]
        assert actual.json()["unclear_sentences"]
        assert "collocation_bootstrap" in actual.json()
        assert actual.headers["content-encoding"] == "identity"
        assert actual.headers["cache-control"] == "private, no-store"
        assert len(opens) == 3
        denied = await client.get(
            "/api/content/bundle", params=query, headers={"x-user": "bob"}
        )
        assert denied.status_code == 404
        assert len(opens) == 3
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
async def test_wordbook_highlights_retire_only_after_later_output_admission_failure(
    wordbook, monkeypatch
):
    book = wordbook
    monkeypatch.setattr(epub_core_response, "_SMALL_PROJECTION_BYTES", 0)
    original = epub_bundle_response.prepare_epub_bundle_from_inputs
    original_create = book.files.workspaces._create
    attempts, creates = [], []

    @asynccontextmanager
    async def prepare(*args, **kwargs):
        attempts.append(kwargs["decorations"].has_highlights)
        async with original(*args, **kwargs) as value:
            yield value

    def create(max_bytes):
        if attempts:
            creates.append(max_bytes)
            if len(creates) == 2:
                book.budget.total_bytes = book.budget.used_bytes + max_bytes - 1
        return original_create(max_bytes)

    monkeypatch.setattr(
        epub_bundle_response, "prepare_epub_bundle_from_inputs", prepare
    )
    monkeypatch.setattr(book.files.workspaces, "_create", create)
    app = product_app(None, book.files, book.sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        actual = await client.get(
            "/api/content/bundle",
            params={"source_id": book.source_ids[0], "book_code": "stream-test"},
        )
    assert actual.status_code == 200, actual.text
    assert actual.json()["highlights"] == []
    assert actual.json()["study_highlights"]
    assert actual.json()["reader_bootstrap"]
    assert attempts == [True, False]
    assert_released(book)


@pytest.mark.asyncio
async def test_wordbook_encoded_output_survives_final_send_until_cancel(wordbook):
    book = wordbook
    baseline = book.files.read_cache.used_bytes
    response = epub_bundle_response.epub_bundle_response(
        book.files,
        book.read,
        include_sentences=True,
        session_factory=book.sessions,
        user_id="alice",
        book_code="stream-test",
        include_collocation_bootstrap=True,
    )
    final, release = asyncio.Event(), asyncio.Event()

    async def send(message):
        if message["type"] == "http.response.body" and not message.get(
            "more_body", False
        ):
            final.set()
            await release.wait()

    task = asyncio.create_task(run_response(response, send=send))
    try:
        await asyncio.wait_for(final.wait(), 15)
        assert book.files.read_cache.used_bytes > baseline
        assert book.budget.used_bytes > 0
        retained = [
            path for path in book.files.workspaces.root.rglob("*") if path.is_file()
        ]
        body = [path for path in retained if path.name == "body"]
        assert len(body) == 1
        guards = [path for path in retained if path != body[0]]
        assert len(guards) == 1
        assert re.fullmatch(r"\.exposed-[0-9a-f]{32}", guards[0].name)
        assert guards[0].parent == book.files.workspaces.root
        assert not guards[0].is_symlink()
        assert guards[0].read_bytes() == b"native-lifetime-unknown-v1\n"
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    finally:
        release.set()
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
    assert_released(book)
    assert book.files.read_cache.used_bytes == baseline


@pytest.mark.asyncio
async def test_canceled_matching_drains_before_private_files_and_candidates_release(
    wordbook, monkeypatch
):
    book = wordbook
    started, release = threading.Event(), threading.Event()
    original = reader._match
    baseline = book.files.read_cache.used_bytes

    def blocked(*args):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        started.set()
        assert release.wait(15)
        return original(*args)

    monkeypatch.setattr(reader, "_match", blocked)

    async def consume():
        async with prepare_epub_state_inputs(book.files, book.read) as inputs:
            async with AsyncExitStack() as owners:
                await reader.read_epub_wordbook_highlights(
                    book.files,
                    inputs,
                    book_code="stream-test",
                    user_id="alice",
                    session_factory=book.sessions,
                    owners=owners,
                )
                pytest.fail("canceled matching cannot publish highlights")

    task = asyncio.create_task(consume())
    try:
        assert await asyncio.to_thread(started.wait, 15)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert book.budget.used_bytes > 0
        assert book.files.read_cache.used_bytes > baseline
    finally:
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert_released(book)
    assert book.files.read_cache.used_bytes == baseline
