# ruff: noqa: F811 -- shared parameterized SQL/publication fixture owners
"""Mandatory state uses validated facts, not a discarded complete EPUB body."""

import asyncio
from contextlib import AsyncExitStack
import threading

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import select
from starlette.requests import ClientDisconnect

from app.models.content.content_orm import SourceItem
from app.models.learning.learning_orm import (
    ContentProgress,
    SentenceLearningRecord,
    VocabLearningLog,
)
from app.models.learning.lexical_mastery_orm import UserMasteredLexicalItem
from app.models.orm import SentenceCollocationCache
from app.services.core.managed_storage import StorageError
from app.services.learning.sentence_study_service import sentence_study_service
from app.services.content.core.content_publications import withdraw_content_entry
from app.services.content.reading import epub_core_response, epub_prepared_read
from app.services.content.reading import epub_state_response as delivery
from app.services.content.reading import epub_study_projection, epub_collocation_read
from app.services.content.reading.epub_unit_migration import (
    build_epub_unit_alias_payload,
)
from app.services.core.source_id import build_epub_source_id
from app.services.content_providers.epub_provider import EpubProvider
from app.services.core.observability import ApplicationError
from app.services.core.storage_read_cache import StorageReadCache
from tests.integration.test_content_publications import publications  # noqa: F401
from tests.integration.test_epub_prepared_read import prepared_book, assert_released  # noqa: F401
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app
from tests.test_managed_byte_response import run_response

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def state_book(prepared_book):
    book = prepared_book
    async with book.sessions.kw["bind"].begin() as connection:
        for model in (
            ContentProgress,
            SentenceLearningRecord,
            VocabLearningLog,
            UserMasteredLexicalItem,
            SentenceCollocationCache,
        ):
            await connection.run_sync(model.__table__.create, checkfirst=True)
    async with book.sessions() as db:
        db.add_all(
            [
                SentenceLearningRecord(
                    user_id="alice",
                    source_type="epub",
                    source_id=book.source_ids[0],
                    sentence_index=1,
                    initial_response="unclear",
                    unclear_choice="grammar",
                    word_clicks=["Ａlpha", "KNown", " ", 1],
                    phrase_clicks=["  Cool\u00a0 phrase  ", "They’re ready"],
                    interaction_log=[
                        {"action": "simplify_stage", "stage": 2},
                        {"action": "simplify_stage", "stage": 1},
                        {"action": "ignored", "stage": 99},
                    ],
                ),
                SentenceLearningRecord(
                    user_id="bob",
                    source_type="epub",
                    source_id=book.source_ids[0],
                    sentence_index=1,
                    initial_response="clear",
                    word_clicks=["private" * 100000],
                ),
                VocabLearningLog(
                    user_id="alice",
                    source_type="epub",
                    source_id=book.source_ids[0],
                    lookup_key="lookup-one",
                    word=" ＡLPHA ",
                ),
                VocabLearningLog(
                    user_id="alice",
                    source_type="epub",
                    source_id=book.source_ids[0],
                    lookup_key="lookup-two",
                    word="known",
                ),
                VocabLearningLog(
                    user_id="alice",
                    source_type="epub",
                    source_id=book.source_ids[1],
                    lookup_key="other-unit",
                    word="other chapter",
                ),
                UserMasteredLexicalItem(
                    user_id="alice", item_type="word", canonical_text="known"
                ),
                ContentProgress(
                    user_id="alice",
                    source_type="epub",
                    source_id=book.source_ids[0],
                    anchor_kind="sentence",
                    anchor_index=1,
                ),
            ]
        )
        await db.commit()
    return book


def make_response(book, include_collocation_bootstrap=False):
    return delivery.epub_state_response(
        book.files,
        book.read,
        requested_source_id=book.source_ids[0],
        session_factory=book.sessions,
        user_id="alice",
        include_collocation_bootstrap=include_collocation_bootstrap,
    )


@pytest.mark.asyncio
async def test_state_matches_existing_route_without_hydration_or_sql_during_work(
    state_book, monkeypatch
):
    book = state_book
    app = product_app(None, book.files, book.sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        query = {"source_id": book.source_ids[0]}
        expected = await client.get("/api/content/reading/state", params=query)
        assert expected.status_code == 200, expected.text
        assert set(expected.json()["study_highlights"]) == {
            "alpha",
            "cool phrase",
            "they're ready",
        }
        assert expected.json()["reader_bootstrap"]["lookup"]["count"] == 2
        await book.files.read_cache.aclose()
        book.files.read_cache = StorageReadCache(
            total_bytes=20 * 1024**2, retained_bytes=0
        )
        monkeypatch.setattr(epub_core_response, "_SMALL_PROJECTION_BYTES", 0)

        def forbidden(*args, **kwargs):
            raise AssertionError(
                "state must not assemble chapter content or a complete TOC"
            )

        for name in ("_load_epub", "_load_access_epub", "project_admitted_article"):
            monkeypatch.setattr(EpubProvider, name, forbidden)
        monkeypatch.setattr(epub_prepared_read, "project_article", forbidden)
        monkeypatch.setattr(book.files, "materialize", forbidden)
        original_open = book.files.storage.open_read
        opens = []

        def checked_open(*args, **kwargs):
            assert book.sessions.kw["bind"].pool.checkedout() == 0
            opens.append(True)
            return original_open(*args, **kwargs)

        monkeypatch.setattr(book.files.storage, "open_read", checked_open)
        original_run = book.files.work.run

        async def checked_run(*args, **kwargs):
            assert book.sessions.kw["bind"].pool.checkedout() == 0
            return await original_run(*args, **kwargs)

        monkeypatch.setattr(book.files.work, "run", checked_run)
        actual = await client.get("/api/content/reading/state", params=query)
        assert actual.status_code == 200, actual.text
        assert actual.json() == expected.json()
        assert actual.headers["cache-control"] == "private, no-store"
        assert actual.headers["content-encoding"] == "identity"
        assert int(actual.headers["content-length"]) == len(actual.content)
        assert len(opens) == 3
        assert_released(book)
        assert book.files.read_cache.used_bytes == 0
        # No stale overlay cache: a direct DB mutation is visible on the next read.
        async with book.sessions() as db:
            db.add(
                UserMasteredLexicalItem(
                    user_id="alice", item_type="word", canonical_text="alpha"
                )
            )
            await db.commit()
        fresh = await client.get("/api/content/reading/state", params=query)
        assert "alpha" not in fresh.json()["study_highlights"]
        assert fresh.json()["reader_bootstrap"]["lookup"]["count"] == 2
        before = len(opens)
        denied = await client.get(
            "/api/content/reading/state", params=query, headers={"x-user": "bob"}
        )
        assert denied.status_code == 404
        assert len(opens) == before
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("mutation", ["withdraw", "revision"])
@pytest.mark.parametrize("stage", ["prepare_epub_facts", "read_epub_state_data"])
async def test_state_rechecks_after_preparation_and_after_account_work(
    state_book, monkeypatch, mutation, stage
):
    book = state_book
    monkeypatch.setattr(epub_core_response, "_SMALL_PROJECTION_BYTES", 0)
    original = getattr(delivery, stage)

    async def changed(*args, **kwargs):
        value = await original(*args, **kwargs)
        async with book.sessions() as db:
            if mutation == "withdraw":
                await withdraw_content_entry(db, item_id=book.item_id, user_id="alice")
            else:
                item = await db.get(SourceItem, book.item_id)
                item.active_epub_artifact_key = "f" * 64
            await db.commit()
        return value

    monkeypatch.setattr(delivery, stage, changed)
    app = product_app(None, book.files, book.sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get(
            "/api/content/reading/state", params={"source_id": book.source_ids[0]}
        )
        assert response.status_code == (404 if mutation == "withdraw" else 409), (
            response.text
        )
        assert "study_highlights" not in response.json()
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
async def test_state_aliases_preserve_requested_id_but_overlay_the_canonical_unit(
    state_book, monkeypatch
):
    book = state_book
    monkeypatch.setattr(epub_core_response, "_SMALL_PROJECTION_BYTES", 0)
    target = book.entries[0]
    legacy = build_epub_source_id(book.item_reference, 7, unit_model_version=2)
    async with book.sessions() as db:
        item = await db.get(SourceItem, book.item_id)
        item.detail_json = {
            **item.detail_json,
            "epub_unit_aliases": build_epub_unit_alias_payload(
                [{**target, "source_id": legacy, "unit_index": 7}], list(book.entries)
            ),
        }
        await db.commit()
    app = product_app(None, book.files, book.sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        oracle = await client.get(
            "/api/content/reading/state", params={"source_id": target["source_id"]}
        )
        assert oracle.status_code == 200, oracle.text
        for alias in (
            build_epub_source_id(book.filename, target["unit_index"]),
            legacy,
        ):
            actual = await client.get(
                "/api/content/reading/state", params={"source_id": alias}
            )
            assert actual.status_code == 200, actual.text
            assert actual.json() == {**oracle.json(), "requested_source_id": alias}
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
async def test_optional_bootstrap_matches_existing_cache_projection_with_only_three_reads(
    state_book, monkeypatch
):
    from app.api.routers.content_interfaces import content_bundle
    from app.services.content.reading import managed_epub_read

    book = state_book
    async with AsyncExitStack() as owners:
        bundle = await managed_epub_read.epub_bundle(book.files, book.read, owners)
        payload = content_bundle._build_core_bundle_payload(
            bundle, include_sentences=False
        )
        sentence = content_bundle._get_sentence_texts_from_bundle_payload(payload)[0]
    words = sentence_study_service._tokenize_sentence_words(sentence)
    assert len(words) >= 2
    async with book.sessions() as db:
        db.add(
            SentenceCollocationCache(
                sentence_hash=sentence_study_service.get_collocation_cache_key(
                    sentence
                ),
                sentence_preview="synthetic",
                collocations=[
                    {
                        "text": " ".join(words[:2]),
                        "start_word_idx": 0,
                        "end_word_idx": 1,
                        "difficulty": 2,
                    }
                ],
            )
        )
        await db.commit()
    app = product_app(None, book.files, book.sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        query = {
            "source_id": book.source_ids[0],
            "include_collocation_bootstrap": "true",
        }
        expected = await client.get("/api/content/reading/state", params=query)
        assert expected.status_code == 200, expected.text
        assert expected.json()["collocation_bootstrap"]["cache_hit_count"] >= 1
        await book.files.read_cache.aclose()
        book.files.read_cache = StorageReadCache(
            total_bytes=20 * 1024**2, retained_bytes=0
        )
        monkeypatch.setattr(epub_core_response, "_SMALL_PROJECTION_BYTES", 0)
        opens = []
        original = book.files.storage.open_read

        def counted(*args, **kwargs):
            assert book.sessions.kw["bind"].pool.checkedout() == 0
            opens.append(True)
            return original(*args, **kwargs)

        async def forbidden(*args, **kwargs):
            raise AssertionError(
                "optional bootstrap must not hydrate the complete chapter"
            )

        monkeypatch.setattr(book.files.storage, "open_read", counted)
        monkeypatch.setattr(managed_epub_read, "epub_bundle", forbidden)
        actual = await client.get("/api/content/reading/state", params=query)
        assert actual.status_code == 200, actual.text
        assert actual.json() == expected.json()
        assert len(opens) == 3
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
async def test_optional_capacity_omits_only_the_snapshot_but_integrity_never_fails_open(
    state_book, monkeypatch
):
    book = state_book
    monkeypatch.setattr(epub_core_response, "_SMALL_PROJECTION_BYTES", 0)
    app = product_app(None, book.files, book.sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        query = {"source_id": book.source_ids[0]}
        baseline = await client.get("/api/content/reading/state", params=query)
        assert baseline.status_code == 200, baseline.text
        for code, status in (("storage.busy", 200), ("storage.integrity_failed", 502)):

            async def failure(*args, **kwargs):
                raise StorageError(code, retryable=code == "storage.busy")

            monkeypatch.setattr(
                epub_collocation_read, "read_epub_collocation_snapshot", failure
            )
            actual = await client.get(
                "/api/content/reading/state",
                params={**query, "include_collocation_bootstrap": "true"},
            )
            assert actual.status_code == status, actual.text
            if status == 200:
                assert actual.json() == baseline.json()
                assert "collocation_bootstrap" not in actual.json()
            assert_released(book)
            assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
async def test_account_capacity_failure_never_becomes_empty_success(state_book):
    book = state_book
    async with book.sessions() as db:
        record = await db.scalar(
            select(SentenceLearningRecord).where(
                SentenceLearningRecord.user_id == "alice"
            )
        )
        record.word_clicks = ["unbounded" * 100000]
        await db.commit()
    sent = []

    async def send(message):
        sent.append(message)

    with pytest.raises(ApplicationError) as caught:
        await run_response(make_response(book), send=send)
    assert caught.value.status_code == 503
    assert caught.value.retryable
    assert sent == []
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["send", "cancel"])
@pytest.mark.parametrize("include_collocation_bootstrap", [False, True])
async def test_state_retains_account_reservations_through_final_send(
    state_book, failure, include_collocation_bootstrap
):
    book = state_book
    response = make_response(book, include_collocation_bootstrap)
    assert book.files.read_cache.used_bytes == 0
    final, release = asyncio.Event(), asyncio.Event()

    async def send(message):
        if message["type"] == "http.response.body" and not message.get(
            "more_body", False
        ):
            final.set()
            await release.wait()
            raise OSError("synthetic failed send")

    task = asyncio.create_task(run_response(response, send=send))
    try:
        await asyncio.wait_for(final.wait(), 15)
        assert book.files.read_cache.used_bytes > 0
        assert book.budget.used_bytes == 0
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        if failure == "cancel":
            task.cancel()
            await asyncio.sleep(0)
            task.cancel()
        else:
            release.set()
        with pytest.raises(
            asyncio.CancelledError if failure == "cancel" else ClientDisconnect
        ):
            await task
    finally:
        release.set()
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("include_collocation_bootstrap", [False, True])
async def test_cancel_during_account_normalization_drains_worker_before_memory_release(
    state_book, monkeypatch, include_collocation_bootstrap
):
    book = state_book
    started, release = threading.Event(), threading.Event()
    original = epub_study_projection._measure

    def blocked(*args):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        started.set()
        assert release.wait(15)
        return original(*args)

    monkeypatch.setattr(epub_study_projection, "_measure", blocked)
    task = asyncio.create_task(
        run_response(make_response(book, include_collocation_bootstrap))
    )
    try:
        assert await asyncio.to_thread(started.wait, 15)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert book.files.read_cache.used_bytes > 0
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    finally:
        release.set()
        await asyncio.gather(task, return_exceptions=True)
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0
