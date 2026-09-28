# ruff: noqa: F811 -- shared parameterized SQL/publication fixture owners
"""Swallowed optional failures release traceback-held data before RAM reuse."""

from contextlib import AsyncExitStack
import gc
import weakref

import pytest

from app.models.orm import WordBookEntry
from app.services.content.core.reader_sql_snapshot import ReaderSqlRows
from app.services.content.reading import epub_wordbook_read as wordbooks
from app.services.content.reading import epub_collocation_read as collocations
from app.services.content.reading.epub_state_inputs import (
    prepare_epub_state_inputs,
    prepare_epub_sentence_window,
)
from app.services.learning.sentence_study_service import sentence_study_service
from tests.integration.test_content_publications import publications  # noqa: F401
from tests.integration.test_epub_collocation_read import cache_rows
from tests.integration.test_epub_prepared_read import prepared_book, assert_released  # noqa: F401
from tests.integration.test_epub_state_streaming import state_book  # noqa: F401
from tests.integration.test_epub_wordbook_read import wordbook  # noqa: F401
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401

pytestmark = pytest.mark.integration


class TrackedList(list):
    pass


def observe_snapshots(monkeypatch, reader):
    refs, charges = [], []
    original_read, original_decode = reader.read_reader_rows, ReaderSqlRows.decode

    async def read(*args, **kwargs):
        value = await original_read(*args, **kwargs)
        refs.append(weakref.ref(value))
        charges.append(kwargs["read_cache"].used_bytes)
        gc.collect()  # Clean baseline BEFORE failure, never at reservation reuse.
        return value

    def decode(self):
        result = original_decode(self)
        if self.json_columns:
            result = tuple(
                tuple(
                    TrackedList(value) if isinstance(value, list) else value
                    for value in row
                )
                for row in result
            )
            refs.extend(
                weakref.ref(value)
                for row in result
                for value in row
                if isinstance(value, TrackedList)
            )
        return result

    monkeypatch.setattr(reader, "read_reader_rows", read)
    monkeypatch.setattr(ReaderSqlRows, "decode", decode)
    return refs, charges


def assert_data_released(book, baseline, refs, charges):
    assert refs and charges
    assert book.files.read_cache.used_bytes == baseline
    # Account capacity is reusable NOW, without garbage collection or another
    # task/worker tick. Every failed-operation input must already be gone.
    assert all(reference() is None for reference in refs)
    with book.files.read_cache.reserve(charges[0] - baseline):
        assert all(reference() is None for reference in refs)


@pytest.mark.asyncio
@pytest.mark.parametrize("fault", ["workspace", "match"])
@pytest.mark.parametrize("automatic_gc", [False, True])
async def test_failed_wordbook_workers_do_not_retain_uncharged_candidates(
    wordbook, monkeypatch, fault, automatic_gc
):
    book = wordbook
    async with book.sessions() as db:
        db.add_all(
            WordBookEntry(book_id=book.wordbook_id, word="q" * 1024, sequence=99)
            for _ in range(48)
        )
        await db.commit()
    baseline = book.files.read_cache.used_bytes
    async with prepare_epub_state_inputs(book.files, book.read) as inputs:
        refs, charges = observe_snapshots(monkeypatch, wordbooks)
        if fault == "workspace":
            original = book.files.workspaces._create

            def fail(max_bytes):
                previous = book.budget.total_bytes
                book.budget.total_bytes = book.budget.used_bytes + max_bytes - 1
                try:
                    return original(max_bytes)
                finally:
                    book.budget.total_bytes = previous

            monkeypatch.setattr(book.files.workspaces, "_create", fail)
        else:
            original = wordbooks._match

            def fail(raw, scratch, maximum, candidates):
                # Raise from the actual SQLite index capacity owner, including
                # the real worker's arguments and exception traceback.
                return original(raw, scratch, 1, candidates)

            monkeypatch.setattr(wordbooks, "_match", fail)
        was_enabled = gc.isenabled()
        if not automatic_gc:
            gc.disable()
        try:
            async with AsyncExitStack() as owners:
                assert (
                    await wordbooks.optional_epub_wordbook_highlights(
                        book.files,
                        inputs,
                        book_code="stream-test",
                        user_id="alice",
                        session_factory=book.sessions,
                        owners=owners,
                    )
                    == []
                )
                assert_data_released(book, baseline, refs, charges)
        finally:
            if was_enabled:
                gc.enable()
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize("automatic_gc", [False, True])
async def test_failed_collocation_worker_releases_raw_and_decoded_cached_rows(
    state_book, monkeypatch, automatic_gc
):
    book = state_book
    baseline = book.files.read_cache.used_bytes
    async with prepare_epub_state_inputs(book.files, book.read) as inputs:
        async with prepare_epub_sentence_window(
            book.files,
            inputs,
            cache_key_for_chunks=sentence_study_service.get_collocation_cache_key_chunks,
        ) as prepared:
            key = prepared.window.sentences[0].cache_key
        await cache_rows(
            book.sessions,
            [
                (
                    key,
                    [
                        {
                            "text": "take care",
                            "start_word_idx": 0,
                            "end_word_idx": 1,
                            "reasoning": "synthetic" * 4096,
                        }
                    ],
                )
            ],
        )
        refs, charges = observe_snapshots(monkeypatch, collocations)
        original = collocations._normalize

        def fail(path, sentence, cached):
            path.unlink()  # Owned temporary test output; actual open now fails.
            return original(path, sentence, cached)

        monkeypatch.setattr(collocations, "_normalize", fail)
        was_enabled = gc.isenabled()
        if not automatic_gc:
            gc.disable()
        try:
            async with AsyncExitStack() as owners:
                payload = {"metadata": {}}
                await collocations.attach_epub_collocation_snapshot(
                    book.files,
                    inputs,
                    payload,
                    session_factory=book.sessions,
                    owners=owners,
                )
                assert "collocation_bootstrap" not in payload
                assert_data_released(book, baseline, refs, charges)
        finally:
            if was_enabled:
                gc.enable()
    assert_released(book)
