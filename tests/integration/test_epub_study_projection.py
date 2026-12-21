# ruff: noqa: F811 -- shared parameterized SQL/storage fixture owners
"""Detached history reduction preserves state and retires input before RAM reuse."""

import asyncio
from contextlib import AsyncExitStack
import gc
import threading
import weakref

from httpx import ASGITransport, AsyncClient
import pytest

from app.models.orm import SentenceLearningRecord, VocabLearningLog
from app.services.content.core import content_bundle_overlay_service as overlays
from app.services.content.core.reader_sql_snapshot import (
    ReaderSqlAdmissionError,
    ReaderSqlTransportRows,
    read_reader_rows,
)
from app.services.content.reading import epub_core_response, epub_state_read
from app.services.content.reading import epub_state_response as state_response
from app.services.content.reading import epub_study_projection as projection
from app.services.content.reading.epub_prepared_read import prepare_epub_facts
from app.services.core.managed_storage import StorageError
from app.services.core.observability import ApplicationError
from app.services.core.storage_read_cache import StorageReadCache
from tests.helpers.content_publications import publications  # noqa: F401
from tests.integration.test_epub_prepared_read import prepared_book, assert_released  # noqa: F401
from tests.integration.test_epub_state_streaming import state_book  # noqa: F401
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app

pytestmark = pytest.mark.integration


class TrackedList(list):
    pass


def observe_transport(monkeypatch):
    raw_refs, decoded_refs, charges = [], [], []
    original = epub_state_read.read_reader_transport_rows
    decode = ReaderSqlTransportRows.iter_decoded

    async def observed(*args, **kwargs):
        before = kwargs["read_cache"].used_bytes
        rows = await original(*args, **kwargs)
        raw_refs.append(weakref.ref(rows))
        charges.append(kwargs["read_cache"].used_bytes - before)
        return rows

    def observed_decode(self):
        for row in decode(self):
            values = tuple(
                TrackedList(value) if isinstance(value, list) else value
                for value in row
            )
            decoded_refs.extend(
                weakref.ref(value) for value in values if isinstance(value, TrackedList)
            )
            yield values

    monkeypatch.setattr(epub_state_read, "read_reader_transport_rows", observed)
    monkeypatch.setattr(ReaderSqlTransportRows, "iter_decoded", observed_decode)
    return raw_refs, decoded_refs, charges


async def reset_cache(book, *, size=32 * 1024**2):
    await book.files.read_cache.aclose()
    book.files.read_cache = StorageReadCache(total_bytes=size, retained_bytes=0)


@pytest.mark.asyncio
@pytest.mark.parametrize("route", ["reading/state", "bundle"])
async def test_repetitive_history_succeeds_when_aggregate_projection_cannot_fit(
    state_book, monkeypatch, route
):
    book = state_book
    values = [f"Term{index}" for index in range(30)]
    async with book.sessions() as db:
        db.add_all(
            SentenceLearningRecord(
                user_id="alice",
                source_type="epub",
                source_id=book.source_ids[0],
                sentence_index=index,
                initial_response="clear",
                word_clicks=values,
                phrase_clicks=["Cool phrase"],
            )
            for index in range(1500)
        )
        db.add_all(
            VocabLearningLog(
                user_id="alice",
                source_type="epub",
                source_id=book.source_ids[0],
                lookup_key=f"repeat-{index}",
                word="ＴＥＲＭ0",
            )
            for index in range(3000)
        )
        await db.commit()
        expected = await overlays.build_study_overlay_for_source(
            db, "alice", book.source_ids[0]
        )
    await reset_cache(book)
    # Prove the old aggregate bound cannot hydrate even the global-click result.
    statement = overlays.study_overlay_statements(
        "alice", book.source_ids[0], {book.source_ids[0]}
    )[0]
    async with AsyncExitStack() as owners, book.sessions() as db:
        with pytest.raises(ReaderSqlAdmissionError):
            await read_reader_rows(
                db,
                statement,
                json_columns=(0, 1),
                read_cache=book.files.read_cache,
                owners=owners,
            )
    assert book.files.read_cache.used_bytes == 0
    raw, decoded, charges = observe_transport(monkeypatch)
    filtering = epub_state_read._filter_study_mastery
    loaded = []

    async def checked_filter(files, read, prepared, **kwargs):
        assert len(raw) == 3 and decoded
        assert all(ref() is None for ref in (*raw, *decoded))
        # No collection or scheduling is necessary before transport RAM reuse.
        with files.read_cache.reserve(sum(charges)):
            assert all(ref() is None for ref in raw)
        loaded.append(prepared.sizing)
        return await filtering(files, read, prepared, **kwargs)

    monkeypatch.setattr(epub_state_read, "_filter_study_mastery", checked_filter)
    run = book.files.work.run

    async def checked_work(*args, **kwargs):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        return await run(*args, **kwargs)

    monkeypatch.setattr(book.files.work, "run", checked_work)
    monkeypatch.setattr(epub_core_response, "_SMALL_PROJECTION_BYTES", 0)
    app = product_app(None, book.files, book.sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        result = await client.get(
            "/api/content/" + route, params={"source_id": book.source_ids[0]}
        )
    assert result.status_code == 200, result.text
    payload = result.json()
    assert set(payload["study_highlights"]) == set(expected["study_highlights"])
    assert payload["unclear_sentences"] == expected["unclear_sentences"]
    assert payload["reader_bootstrap"]["lookup"]["count"] == expected["lookup_count"]
    assert (
        payload["reader_bootstrap"]["lookup"]["capped"]
        == expected["lookup_count_capped"]
    )
    assert expected["lookup_count_capped"]
    assert len(loaded) == 1 and loaded[0].highlight_count < 40
    assert loaded[0].working_bytes < 3 * 1024**2
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize("route", ["reading/state", "bundle"])
@pytest.mark.parametrize("paged", [False, True])
async def test_unused_interaction_payloads_do_not_block_complete_study_response(
    state_book, monkeypatch, route, paged
):
    book = state_book
    events = [
        {"action": "read", "payload": "unused🙂" * 100000},
        {"action": "simplify_stage", "stage": 3, "unused": "x" * 1000000},
        {"action": "simplify_stage", "stage": 1},
    ]
    async with book.sessions() as db:
        db.add_all(
            [
                SentenceLearningRecord(
                    user_id="alice",
                    source_type="epub",
                    source_id=source,
                    sentence_index=4,
                    initial_response="unclear",
                    unclear_choice="meaning",
                    interaction_log=value,
                )
                for source, value in (
                    (book.source_ids[0], events),
                    ("another-material", [{"action": "simplify_stage", "stage": 99}]),
                )
            ]
        )
        await db.commit()
    await reset_cache(book)
    if paged:

        async def refuse(*args, **kwargs):
            raise ReaderSqlAdmissionError("storage.busy", retryable=True)

        monkeypatch.setattr(epub_state_read, "_read_complete_study", refuse)
    app = product_app(None, book.files, book.sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get(
            "/api/content/" + route, params={"source_id": book.source_ids[0]}
        )
    assert response.status_code == 200, response.text
    assert response.json()["unclear_sentences"] == [
        {"sentence_index": 1, "unclear_choice": "grammar", "max_simplify_stage": 2},
        overlays.project_unclear_record((4, "unclear", "meaning", events)),
    ]
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize("route", ["reading/state", "bundle"])
@pytest.mark.parametrize("paged", [False, True])
async def test_distinct_mandatory_output_streams_when_old_aggregate_charge_cannot_fit(
    state_book, monkeypatch, route, paged
):
    book = state_book
    words = [f"distinctterm{index:05}" for index in range(8000)]
    async with book.sessions() as db:
        db.add_all(
            SentenceLearningRecord(
                user_id="alice",
                source_type="epub",
                source_id="another-material",
                sentence_index=index,
                initial_response="clear",
                word_clicks=words[index * 20 : (index + 1) * 20],
            )
            for index in range(400)
        )
        await db.commit()
        expected = await overlays.build_study_overlay_for_source(
            db, "alice", book.source_ids[0]
        )
    await reset_cache(book)
    old_charge = (
        64 * 1024
        + len(expected["study_highlights"]) * 1280
        + sum(len(value.encode("utf-8")) for value in expected["study_highlights"])
        * 256
    )
    assert old_charge > book.files.read_cache._total
    if paged:

        async def refuse(*args, **kwargs):
            raise ReaderSqlAdmissionError("storage.busy", retryable=True)

        monkeypatch.setattr(epub_state_read, "_read_complete_study", refuse)
    batches = []
    original = epub_state_read.mastered_lexical_keys_statement

    def selected(user_id, learning_language, *, keys):
        batches.append(len(keys))
        return original(user_id, learning_language, keys=keys)

    monkeypatch.setattr(epub_state_read, "mastered_lexical_keys_statement", selected)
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
    assert max(batches) <= 128 and sum(batches) == len(expected["study_highlights"]) + 1
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "stage",
    ["measure", "row", "write", "read_page", "workspace", "output", "partial-sql"],
)
async def test_failed_preparation_cannot_publish_partial_state_or_leak_capacity(
    state_book, monkeypatch, stage
):
    book = state_book
    await reset_cache(book)
    raw, decoded, _ = observe_transport(monkeypatch)
    if stage == "output":
        monkeypatch.setattr(
            projection.StudyOutputSizing,
            "working_bytes",
            property(lambda self: 1 << 40),
        )
    elif stage == "workspace":
        book.budget.total_bytes = 0
    elif stage == "partial-sql":
        original = epub_state_read.read_reader_transport_rows

        async def incomplete(*args, **kwargs):
            if raw:
                raise StorageError("storage.busy", retryable=True)
            return await original(*args, **kwargs)

        monkeypatch.setattr(epub_state_read, "read_reader_transport_rows", incomplete)
    else:
        module, name = (
            (overlays, "study_click_lexical_items")
            if stage == "row"
            else (projection, "_" + stage)
        )
        original = getattr(module, name)

        def failure(*args):
            # Finish actual decode/write/load work so failures can retain its
            # input/output frame. Scratch cleanup must include a completed DB.
            result = original(*args)
            assert result is not None
            raise StorageError("storage.local_io_failed")

        monkeypatch.setattr(module, name, failure)
    response = state_response.epub_state_response(
        book.files,
        book.read,
        requested_source_id=book.source_ids[0],
        user_id="alice",
        session_factory=book.sessions,
    )
    try:
        with pytest.raises(ApplicationError):
            async for _ in response.body_iterator:
                pytest.fail("Failed preparation must not emit partial state")
        assert (raw or stage == "workspace") and all(
            ref() is None for ref in (*raw, *decoded)
        )
    finally:
        await response.body_iterator.aclose()
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize("automatic_gc", [False, True])
@pytest.mark.parametrize("stage", ["measure", "row", "write"])
async def test_canceled_failed_worker_drops_inputs_before_transport_ram_reuse(
    state_book, monkeypatch, automatic_gc, stage
):
    book = state_book
    await reset_cache(book)
    facts = await prepare_epub_facts(book.files, book.read)
    raw, decoded, charges = observe_transport(monkeypatch)
    started, release = threading.Event(), threading.Event()
    module, name = (
        (overlays, "study_click_lexical_items")
        if stage == "row"
        else (projection, "_" + stage)
    )
    original = getattr(module, name)

    def failed(*args):
        result = original(*args)
        assert result is not None
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        started.set()
        assert release.wait(15)
        raise StorageError("storage.local_io_failed")

    monkeypatch.setattr(module, name, failed)

    async def consume():
        async with AsyncExitStack() as owners:
            await epub_state_read.read_epub_state_data(
                book.files,
                book.read,
                facts,
                user_id="alice",
                session_factory=book.sessions,
                owners=owners,
            )
            pytest.fail("cancellation cannot become empty successful state")

    was_enabled = gc.isenabled()
    gc.collect()
    if not automatic_gc:
        gc.disable()
    task = asyncio.create_task(consume())
    try:
        assert await asyncio.to_thread(started.wait, 15)
        assert len(raw) == 3 and decoded and all(ref() is not None for ref in raw)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert book.files.read_cache.used_bytes >= sum(charges)
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert all(ref() is None for ref in (*raw, *decoded))
        assert book.files.read_cache.used_bytes == 0
        with book.files.read_cache.reserve(sum(charges)):
            assert all(ref() is None for ref in raw)
    finally:
        release.set()
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        if was_enabled:
            gc.enable()
    assert_released(book)
