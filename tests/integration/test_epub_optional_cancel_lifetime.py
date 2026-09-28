# ruff: noqa: F811 -- shared parameterized SQL/publication fixture owners
"""Drained worker failures inside cancellation cannot outlive optional RAM."""

import asyncio
from contextlib import AsyncExitStack
import gc
import threading

import pytest

from app.services.content.core.reader_sql_snapshot import ReaderSqlAdmissionError
from app.services.content.reading import epub_collocation_read as collocations
from app.services.content.reading import epub_collocation_spans as collocation_spans
from app.services.content.reading import epub_wordbook_read as wordbooks
from app.services.content.reading import epub_wordbook_pages as pages
from app.services.content.reading.epub_state_inputs import (
    prepare_epub_state_inputs,
    prepare_epub_sentence_window,
)
from app.services.core.managed_storage import StorageError
from app.services.core.storage_read_cache import StorageReadCache
from app.services.learning.sentence_study_service import sentence_study_service
from tests.integration.test_content_publications import publications  # noqa: F401
from tests.integration.test_epub_collocation_read import cache_rows
from tests.integration.test_epub_optional_failure_lifetime import (
    observe_snapshots,
    assert_data_released,
)
from tests.integration.test_epub_prepared_read import prepared_book, assert_released  # noqa: F401
from tests.integration.test_epub_state_streaming import state_book  # noqa: F401
from tests.integration.test_epub_wordbook_read import wordbook  # noqa: F401
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "kind", ["wordbook", "paged", "collocation", "collocation_spans"]
)
@pytest.mark.parametrize("automatic_gc", [False, True])
async def test_canceled_failed_worker_releases_payload_before_optional_ram_reuse(
    wordbook, monkeypatch, kind, automatic_gc
):
    book = wordbook
    # Failed foreground admission may evict idle shared entries. Measure only
    # request ownership, not whether incidental retained cache bytes survive.
    await book.files.read_cache.aclose()
    book.files.read_cache = StorageReadCache(retained_bytes=0)
    baseline = book.files.read_cache.used_bytes
    started, release = threading.Event(), threading.Event()
    async with prepare_epub_state_inputs(book.files, book.read) as inputs:
        if kind.startswith("collocation"):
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
            module, method = collocations, "_normalize"
        elif kind == "paged":

            async def refused(*args, **kwargs):
                raise ReaderSqlAdmissionError("storage.busy", retryable=True)

            monkeypatch.setattr(wordbooks, "read_reader_rows", refused)
            module, method = pages, "_match_page"
        else:
            module, method = wordbooks, "_match"
        refs, charges = observe_snapshots(monkeypatch, module)

        def failing_worker(*args, **kwargs):
            assert book.sessions.kw["bind"].pool.checkedout() == 0
            started.set()
            assert release.wait(15)
            # StorageWork must drain this failure but still propagate cancel.
            # Retained Future/exception frames include these exact arguments.
            raise StorageError("storage.busy", retryable=True)

        if kind == "collocation_spans":
            monkeypatch.setattr(collocations, "_working_bytes", lambda *args: 1 << 40)
            monkeypatch.setattr(collocation_spans, "_measure", failing_worker)
        else:
            monkeypatch.setattr(module, method, failing_worker)

        async def consume():
            async with AsyncExitStack() as owners:
                if kind.startswith("collocation"):
                    await collocations.attach_epub_collocation_snapshot(
                        book.files,
                        inputs,
                        {"metadata": {}},
                        session_factory=book.sessions,
                        owners=owners,
                    )
                else:
                    await wordbooks.optional_epub_wordbook_highlights(
                        book.files,
                        inputs,
                        book_code="stream-test",
                        user_id="alice",
                        session_factory=book.sessions,
                        owners=owners,
                    )
                pytest.fail("cancellation cannot become an empty optional success")

        was_enabled = gc.isenabled()
        if not automatic_gc:
            gc.disable()
        task = asyncio.create_task(consume())
        try:
            assert await asyncio.to_thread(started.wait, 15)
            task.cancel()
            await asyncio.sleep(0)
            task.cancel()
            await asyncio.sleep(0)
            assert not task.done()
            assert book.files.read_cache.used_bytes > baseline
            release.set()
            with pytest.raises(asyncio.CancelledError):
                await task
            assert_data_released(book, baseline, refs, charges)
        finally:
            release.set()
            if not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
            if was_enabled:
                gc.enable()
    assert_released(book)
