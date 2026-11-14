# ruff: noqa: F811 -- shared parameterized SQL/publication fixture owners
"""Decorated bundles retain immutable-file/account owners through final ASGI exit."""

import asyncio
from contextlib import AsyncExitStack, asynccontextmanager
import re
import threading

from httpx import ASGITransport, AsyncClient
import pytest
from starlette.middleware.gzip import GZipMiddleware
from starlette.requests import ClientDisconnect

from app.api.routers.content_interfaces import content_bundle
from app.models.content.content_orm import SourceItem
from app.models.content.content_schemas import ContentBundleResponse
from app.models.learning.learning_orm import SentenceLearningRecord
from app.models.orm import SentenceCollocationCache
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.content_publications import withdraw_content_entry
from app.services.content.reading import epub_bundle_response as delivery
from app.services.content.reading import (
    epub_collocation_read,
    epub_core_response,
    epub_prepared_read,
    epub_study_projection,
    managed_epub_read,
)
from app.services.content.reading.epub_unit_migration import (
    build_epub_unit_alias_payload,
    merge_epub_unit_alias_payload,
)
from app.services.content_providers.epub_provider import EpubProvider
from app.services.core.managed_storage import StorageError
from app.services.core.observability import ApplicationError
from app.services.core.source_id import build_epub_source_id
from app.services.core.storage_read_cache import StorageReadCache
from app.services.learning import sentence_study_service as sentence_study_ops
from tests.helpers.content_publications import publications  # noqa: F401
from tests.integration.test_epub_prepared_read import prepared_book, assert_released  # noqa: F401
from tests.integration.test_epub_state_streaming import (
    ordinary_personal_payload,
    state_book,  # noqa: F401
)
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app
from tests.test_managed_byte_response import run_response

pytestmark = pytest.mark.integration


def make_response(book, *, optional=False):
    return delivery.epub_bundle_response(
        book.files,
        book.read,
        include_sentences=True,
        session_factory=book.sessions,
        user_id="alice",
        include_collocation_bootstrap=optional,
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("include_sentences", [True, False])
@pytest.mark.parametrize("optional", [True, False, "spans"])
async def test_bundle_matches_ordinary_projection_without_hydration_and_with_exact_reads(
    state_book, monkeypatch, include_sentences, optional
):
    book = state_book
    monkeypatch.setattr(sentence_study_ops, "_collocation_cache", {})
    if optional:
        service = sentence_study_ops.sentence_study_service
        async with AsyncExitStack() as owners:
            bundle = await managed_epub_read.epub_bundle(book.files, book.read, owners)
            payload = content_bundle._build_core_bundle_payload(bundle, False)
            sentence = content_bundle._get_sentence_texts_from_bundle_payload(payload)[
                0
            ]
        words = service._tokenize_sentence_words(sentence)
        assert len(words) >= 2
        async with book.sessions() as db:
            db.add(
                SentenceCollocationCache(
                    sentence_hash=service.get_collocation_cache_key(sentence),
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
    app.add_middleware(GZipMiddleware, minimum_size=1)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        query = {
            "source_id": book.source_ids[0],
            "include_sentences": str(include_sentences).lower(),
            "include_collocation_bootstrap": str(bool(optional)).lower(),
            "collocation_anchor_index": 1,
        }
        expected = ContentBundleResponse.model_validate(
            await ordinary_personal_payload(
                book,
                include_sentences=include_sentences,
                include_collocation_bootstrap=bool(optional),
                collocation_anchor_index=1,
            )
        ).model_dump(mode="json", exclude_unset=True)
        assert set(expected["study_highlights"]) == {
            "alpha",
            "cool phrase",
            "they're ready",
        }
        assert expected["unclear_sentences"]
        if optional:
            assert expected["collocation_bootstrap"]["cache_hit_count"] >= 1
            assert expected["collocation_bootstrap"]["entries"][0]["collocations"]
        await book.files.read_cache.aclose()
        book.files.read_cache = StorageReadCache(
            total_bytes=20 * 1024**2, retained_bytes=0
        )
        assert not epub_core_response.needs_prepared_core(book.read)
        span_calls = []
        if optional == "spans":
            original_spanned = epub_collocation_read.normalize_spanned_collocations

            async def spanned(*args, **kwargs):
                span_calls.append(True)
                return await original_spanned(*args, **kwargs)

            monkeypatch.setattr(
                epub_collocation_read, "_working_bytes", lambda *args: 1 << 40
            )
            monkeypatch.setattr(
                epub_collocation_read, "normalize_spanned_collocations", spanned
            )

        def forbidden(*args, **kwargs):
            raise AssertionError("bundle must not hydrate a whole chapter or source")

        for name in ("_load_epub", "_load_access_epub", "project_admitted_article"):
            monkeypatch.setattr(EpubProvider, name, forbidden)
        monkeypatch.setattr(book.files, "materialize", forbidden)
        monkeypatch.setattr(managed_epub_read, "epub_bundle", forbidden)
        original_open = book.files.storage.open_read
        opens = []

        def checked_open(receipt, *, start=None, end=None):
            assert book.sessions.kw["bind"].pool.checkedout() == 0
            opens.append((receipt.sha256, start, end))
            return original_open(receipt, start=start, end=end)

        monkeypatch.setattr(book.files.storage, "open_read", checked_open)
        original_run = book.files.work.run

        async def checked_run(*args, **kwargs):
            assert book.sessions.kw["bind"].pool.checkedout() == 0
            return await original_run(*args, **kwargs)

        monkeypatch.setattr(book.files.work, "run", checked_run)
        actual = await client.get(
            "/api/content/bundle", params=query, headers={"If-None-Match": "*"}
        )
        assert actual.status_code == 200, actual.text
        assert actual.json() == expected
        assert bool(span_calls) == (optional == "spans")
        assert actual.headers["content-encoding"] == "identity"
        assert actual.headers["cache-control"] == "private, no-store"
        assert "etag" not in actual.headers
        assert int(actual.headers["content-length"]) == len(actual.content)
        assert opens == [
            (book.read.directory.object_sha256, 0, book.read.directory.object_size - 1),
            *[
                (
                    resource.object_sha256,
                    resource.resource.delivery.offset,
                    resource.resource.delivery.offset
                    + resource.resource.delivery.length
                    - 1,
                )
                for resource in (book.read.package, book.read.chapter)
            ],
        ]
        assert_released(book)
        assert book.files.read_cache.used_bytes == 0
        denied = await client.get(
            "/api/content/bundle", params=query, headers={"x-user": "bob"}
        )
        assert denied.status_code == 404
        assert len(opens) == 3
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
async def test_bundle_aliases_keep_canonical_identity_and_account_state(
    state_book, monkeypatch
):
    book = state_book
    monkeypatch.setattr(epub_core_response, "_SMALL_PROJECTION_BYTES", 0)
    target = book.entries[0]
    legacy = build_epub_source_id(book.item_reference, 7, unit_model_version=2)
    async with book.sessions() as db:
        item = await get_source_item_content(db, book.item_id)
        item.detail_json = {
            **item.detail_json,
            "epub_unit_aliases": merge_epub_unit_alias_payload(
                build_epub_unit_alias_payload(
                    [
                        {
                            **target,
                            "source_id": build_epub_source_id(
                                book.filename, target["unit_index"]
                            ),
                        }
                    ],
                    list(book.entries),
                ),
                build_epub_unit_alias_payload(
                    [{**target, "source_id": legacy, "unit_index": 7}],
                    list(book.entries),
                ),
            ),
        }
        await db.commit()
    app = product_app(None, book.files, book.sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        expected = await client.get(
            "/api/content/bundle", params={"source_id": target["source_id"]}
        )
        assert expected.status_code == 200, expected.text
        for alias in (
            build_epub_source_id(book.filename, target["unit_index"]),
            legacy,
        ):
            actual = await client.get(
                "/api/content/bundle", params={"source_id": alias}
            )
            assert actual.status_code == 200, actual.text
            assert actual.json() == expected.json()
            assert "requested_source_id" not in actual.json()
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("mutation", ["withdraw", "revision"])
@pytest.mark.parametrize("stage", ["state", "output"])
async def test_bundle_rechecks_after_account_work_and_after_complete_output(
    state_book, monkeypatch, mutation, stage
):
    book = state_book
    monkeypatch.setattr(epub_core_response, "_SMALL_PROJECTION_BYTES", 0)

    async def change():
        async with book.sessions() as db:
            if mutation == "withdraw":
                await withdraw_content_entry(db, item_id=book.item_id, user_id="alice")
            else:
                item = await db.get(SourceItem, book.item_id)
                item.active_epub_artifact_key = "f" * 64
            await db.commit()

    if stage == "state":
        original = delivery.read_epub_state_data

        async def changed(*args, **kwargs):
            result = await original(*args, **kwargs)
            await change()
            return result

        monkeypatch.setattr(delivery, "read_epub_state_data", changed)
    else:
        original = delivery.prepare_epub_bundle_from_inputs

        @asynccontextmanager
        async def changed(*args, **kwargs):
            async with original(*args, **kwargs) as result:
                await change()
                yield result

        monkeypatch.setattr(delivery, "prepare_epub_bundle_from_inputs", changed)
    app = product_app(None, book.files, book.sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        actual = await client.get(
            "/api/content/bundle", params={"source_id": book.source_ids[0]}
        )
        assert actual.status_code == (404 if mutation == "withdraw" else 409), (
            actual.text
        )
        assert "blocks" not in actual.json()
        assert "study_highlights" not in actual.json()
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
async def test_optional_models_retire_before_projection_without_dropping_state(
    state_book, monkeypatch
):
    book = state_book
    await book.files.read_cache.aclose()
    book.files.read_cache = StorageReadCache(total_bytes=20 * 1024**2, retained_bytes=0)
    monkeypatch.setattr(epub_core_response, "_SMALL_PROJECTION_BYTES", 0)
    original_attach = delivery.attach_epub_collocation_snapshot
    retained, attempts, projects, opens = [], [], [], []

    async def costly(*args, **kwargs):
        await original_attach(*args, **kwargs)
        assert "collocation_bootstrap" in args[2]
        kwargs["owners"].enter_context(book.files.read_cache.reserve(8 * 1024**2))
        retained.append(book.files.read_cache.used_bytes)

    original_prepare = delivery.prepare_epub_bundle_from_inputs

    @asynccontextmanager
    async def observed(*args, **kwargs):
        attempts.append(
            (
                "collocation_bootstrap" in kwargs["decorations"],
                book.files.read_cache.used_bytes,
            )
        )
        async with original_prepare(*args, **kwargs) as result:
            yield result

    original_project = epub_prepared_read._project

    def projected(*args, **kwargs):
        projects.append(True)
        return original_project(*args, **kwargs)

    original_open = book.files.storage.open_read

    def opened(*args, **kwargs):
        opens.append(True)
        return original_open(*args, **kwargs)

    monkeypatch.setattr(delivery, "attach_epub_collocation_snapshot", costly)
    monkeypatch.setattr(delivery, "prepare_epub_bundle_from_inputs", observed)
    monkeypatch.setattr(epub_prepared_read, "_project", projected)
    monkeypatch.setattr(book.files.storage, "open_read", opened)
    app = product_app(None, book.files, book.sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        actual = await client.get(
            "/api/content/bundle",
            params={
                "source_id": book.source_ids[0],
                "include_collocation_bootstrap": "true",
            },
        )
        assert actual.status_code == 200, actual.text
        assert actual.json()["study_highlights"]
        assert actual.json()["unclear_sentences"]
        assert "collocation_bootstrap" in actual.json()
    assert len(retained) == 1
    assert [attempt[0] for attempt in attempts] == [True]
    assert retained[0] - attempts[0][1] >= 8 * 1024**2
    assert len(projects) == 1
    assert len(opens) == 3
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
async def test_optional_capacity_is_fail_open_but_integrity_is_not(
    state_book, monkeypatch
):
    book = state_book
    monkeypatch.setattr(epub_core_response, "_SMALL_PROJECTION_BYTES", 0)
    app = product_app(None, book.files, book.sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        query = {"source_id": book.source_ids[0]}
        baseline = await client.get("/api/content/bundle", params=query)
        assert baseline.status_code == 200, baseline.text
        for code, status in (("storage.busy", 200), ("storage.integrity_failed", 502)):

            async def failure(*args, **kwargs):
                raise StorageError(code, retryable=code == "storage.busy")

            monkeypatch.setattr(
                epub_collocation_read, "read_epub_collocation_snapshot", failure
            )
            actual = await client.get(
                "/api/content/bundle",
                params={**query, "include_collocation_bootstrap": "true"},
            )
            assert actual.status_code == status, actual.text
            if status == 200:
                assert actual.json() == baseline.json()
            assert_released(book)
            assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
async def test_mandatory_account_pressure_never_returns_empty_success(state_book):
    book = state_book
    async with book.sessions() as db:
        db.add(
            SentenceLearningRecord(
                user_id="alice",
                source_type="epub",
                source_id=book.source_ids[0],
                sentence_index=0,
                initial_response="clear",
                word_clicks=["giant" * 200000],
            )
        )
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
@pytest.mark.parametrize("failure", ["send", "cancel", "disconnect"])
@pytest.mark.parametrize("optional", [False, True])
async def test_bundle_keeps_only_final_file_and_send_buffers_through_asgi_exit(
    state_book, failure, optional
):
    book = state_book
    response = make_response(book, optional=optional)
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0
    final, release, disconnected = asyncio.Event(), asyncio.Event(), asyncio.Event()

    async def send(message):
        if message["type"] == "http.response.body" and not message.get(
            "more_body", False
        ):
            final.set()
            await release.wait()
            if failure == "send":
                raise OSError("synthetic final-send failure")

    async def receive():
        await disconnected.wait()
        return {"type": "http.disconnect"}

    task = asyncio.create_task(run_response(response, send=send, receive=receive))
    try:
        await asyncio.wait_for(final.wait(), 15)
        assert book.files.read_cache.used_bytes == 3 * 64 * 1024
        assert book.budget.used_bytes > 0
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        retained = [
            path for path in book.files.workspaces.root.rglob("*") if path.is_file()
        ]
        bodies = [path for path in retained if path.name == "body"]
        assert len(bodies) == 1
        guards = [path for path in retained if path != bodies[0]]
        assert len(guards) == 1
        assert re.fullmatch(r"\.exposed-[0-9a-f]{32}", guards[0].name)
        assert guards[0].parent == book.files.workspaces.root
        assert bodies[0].parent.parent == book.files.workspaces.root
        assert not guards[0].is_symlink()
        assert guards[0].read_bytes() == b"native-lifetime-unknown-v1\n"
        if failure == "cancel":
            task.cancel()
            await asyncio.sleep(0)
            task.cancel()
        elif failure == "disconnect":
            disconnected.set()
        else:
            release.set()
        if failure == "disconnect":
            await task
        else:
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
@pytest.mark.parametrize("stage", ["account", "encoding", "projection"])
async def test_cancellation_drains_worker_before_releasing_file_and_account_owners(
    state_book, monkeypatch, stage
):
    book = state_book
    started, release = threading.Event(), threading.Event()
    module, name = {
        "account": (epub_study_projection, "_measure"),
        "encoding": (delivery, "write_bundle_decorations"),
        "projection": (epub_prepared_read, "_project"),
    }[stage]
    original = getattr(module, name)

    def blocked(*args, **kwargs):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        started.set()
        assert release.wait(15)
        return original(*args, **kwargs)

    monkeypatch.setattr(module, name, blocked)
    sent = []

    async def send(message):
        sent.append(message)

    task = asyncio.create_task(
        run_response(make_response(book, optional=True), send=send)
    )
    try:
        assert await asyncio.to_thread(started.wait, 15)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert not sent
        assert book.budget.used_bytes > 0
        assert book.files.read_cache.used_bytes > 0
    finally:
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert not sent
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0
