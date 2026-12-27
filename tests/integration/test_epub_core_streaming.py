# ruff: noqa: F811 -- shared parameterized SQL/publication fixture owners
"""Product HTTP and final-send lifetime for file-backed EPUB Reading core."""

import asyncio
from contextlib import AsyncExitStack, asynccontextmanager
import gzip
import json
from pathlib import Path
import threading
from types import SimpleNamespace
from urllib.parse import quote

from httpx import ASGITransport, AsyncClient
import pytest
from starlette.middleware.gzip import GZipMiddleware
from starlette.requests import ClientDisconnect

from app.models.content.content_orm import SourceItem
from app.models.content.content_schemas import ContentBundleResponse
from app.services.content.core.bundle_projection import build_core_bundle_payload
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.content_publications import withdraw_content_entry
from app.services.content.core.reading_cache_projection import project_reading_core
from app.services.content.reading import epub_core_response as delivery
from app.services.content.reading import epub_prepared_read
from app.services.content.reading.epub_unit_migration import (
    build_epub_unit_alias_payload,
    merge_epub_unit_alias_payload,
)
from app.services.content.reading.epub_import_builder import (
    build_epub_import_candidate,
    PACK_NAME,
)
from app.services.content.reading.managed_epub_read import (
    epub_bundle,
    resolve_managed_epub_read,
)
from app.services.content_providers.epub.artifact_codec import artifact_from_envelope
from app.services.content_providers.epub_provider import EpubLoadResult, EpubProvider
from app.services.core.managed_storage import fingerprint
from app.services.core.observability import ApplicationError
from app.services.core.source_id import build_epub_source_id
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_read_cache import StorageReadCache
from app.services.core.storage_workspace import StorageWorkspaces
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    write_epub_fixture,
)
from tests.helpers.content_publications import publications  # noqa: F401
from tests.integration.test_epub_managed_import import activate, publication_scope
from tests.integration.test_epub_prepared_read import prepared_book, assert_released  # noqa: F401
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app
from tests.test_managed_byte_response import run_response

pytestmark = pytest.mark.integration


def force_stream(monkeypatch):
    monkeypatch.setattr(delivery, "_SMALL_PROJECTION_BYTES", 0)


def make_response(book, conditional=None):
    return delivery.epub_core_response(
        book.files,
        book.read,
        requested_source_id=book.source_ids[0],
        include_sentences=True,
        if_none_match=conditional,
        session_factory=book.sessions,
        user_id="alice",
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("include_sentences", [True, False])
async def test_product_streamed_core_keeps_wire_identity_conditionals_and_no_sql_during_io(
    prepared_book, monkeypatch, include_sentences
):
    book = prepared_book
    force_stream(monkeypatch)
    requested = book.source_ids[0]
    async with AsyncExitStack() as stack:
        expected = project_reading_core(
            build_core_bundle_payload(
                await epub_bundle(book.files, book.read, stack),
                include_sentences,
            ),
            requested,
        ).model_dump(mode="json", exclude_none=True)
    baseline = book.files.read_cache.used_bytes
    original = book.files.storage.open_read
    opens = []

    def open_read(*args, **kwargs):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        opens.append(kwargs)
        return original(*args, **kwargs)

    monkeypatch.setattr(book.files.storage, "open_read", open_read)
    app = product_app(None, book.files, book.sessions)
    app.add_middleware(GZipMiddleware, minimum_size=1)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        query = {
            "source_id": requested,
            "include_sentences": str(include_sentences).lower(),
        }
        response = await client.get("/api/content/reading/core", params=query)
        assert response.status_code == 200, response.text
        assert response.json() == expected
        assert response.headers["content-encoding"] == "identity"
        assert int(response.headers["content-length"]) == len(response.content)
        assert response.headers["cache-control"] == "private, max-age=0"
        variant = "core-sentences" if include_sentences else "core"
        expected_key = f"chapter-core/{quote(requested, safe='')}/{variant}"
        assert response.headers["x-noquitlingo-local-retention"] == "v1"
        assert response.headers["x-noquitlingo-content-key"] == expected_key
        assert (
            response.headers["x-noquitlingo-content-revision"]
            == expected["core_revision"]
        )
        assert {
            value.strip().lower() for value in response.headers["vary"].split(",")
        } >= {
            "authorization",
            "x-noquitlingo-local-profile-id",
            "x-noquitlingo-delivery-capability",
            "accept-encoding",
            "x-noquitlingo-accept-delivery",
        }
        assert response.headers["etag"].startswith('W/"reading-core-v1-')
        assert len(opens) == 3
        assert_released(book)
        conditional = await client.get(
            "/api/content/reading/core",
            params=query,
            headers={"If-None-Match": response.headers["etag"]},
        )
        assert conditional.status_code == 304
        for header in (
            "cache-control",
            "etag",
            "x-noquitlingo-local-retention",
            "x-noquitlingo-content-key",
            "x-noquitlingo-content-revision",
            "vary",
        ):
            assert conditional.headers[header] == response.headers[header]
        assert not conditional.content
        assert "content-length" not in conditional.headers
        assert (
            len(opens) == 6
        )  # Complete validation; this is not a decoded-content cache.
        assert_released(book)
        denied = await client.get(
            "/api/content/reading/core",
            params=query,
            headers={"x-user": "bob", "If-None-Match": "*"},
        )
        assert denied.status_code == 404
        assert "x-noquitlingo-local-retention" not in denied.headers
        assert len(opens) == 6
    assert book.files.read_cache.used_bytes == baseline


@pytest.mark.asyncio
async def test_streamed_aliases_keep_requested_identity_and_recorded_legacy_mapping(
    prepared_book, monkeypatch
):
    book = prepared_book
    force_stream(monkeypatch)
    target = book.entries[1]
    legacy = build_epub_source_id(book.item_reference, 0, unit_model_version=2)
    app = product_app(None, book.files, book.sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        # A valid current ordinal is not correspondence for a filename alias.
        unmapped = await client.get(
            "/api/content/reading/core",
            params={
                "source_id": build_epub_source_id(book.filename, target["unit_index"])
            },
        )
        assert unmapped.status_code == 404, unmapped.text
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
                        [{**target, "source_id": legacy, "unit_index": 0}],
                        list(book.entries),
                    ),
                ),
            }
            await db.commit()
        expected = await client.get(
            "/api/content/reading/core", params={"source_id": target["source_id"]}
        )
        assert expected.status_code == 200
        oracle = expected.json()
        for requested in (
            build_epub_source_id(book.filename, target["unit_index"]),
            legacy,
        ):
            response = await client.get(
                "/api/content/reading/core", params={"source_id": requested}
            )
            assert response.status_code == 200, response.text
            assert response.json() == {**oracle, "requested_source_id": requested}
            unchanged = await client.get(
                "/api/content/reading/core",
                params={"source_id": requested},
                headers={"If-None-Match": response.headers["etag"]},
            )
            assert unchanged.status_code == 304
        guessed = await client.get(
            "/api/content/reading/core",
            params={
                "source_id": build_epub_source_id(
                    book.item_reference, 0, unit_model_version=1
                )
            },
        )
        assert guessed.status_code == 404
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize("conditional", [None, "*"])
async def test_withdrawal_during_preparation_is_denied_before_200_or_304(
    prepared_book, monkeypatch, conditional
):
    book = prepared_book
    force_stream(monkeypatch)
    original = delivery.prepare_epub_content

    @asynccontextmanager
    async def withdraw(*args, **kwargs):
        async with original(*args, **kwargs) as value:
            async with book.sessions() as db:
                await withdraw_content_entry(db, item_id=book.item_id, user_id="alice")
                await db.commit()
            yield value

    monkeypatch.setattr(delivery, "prepare_epub_content", withdraw)
    app = product_app(None, book.files, book.sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get(
            "/api/content/reading/core",
            params={"source_id": book.source_ids[0]},
            headers={"If-None-Match": conditional} if conditional else {},
        )
        assert response.status_code == 404, response.text
    assert_released(book)


@pytest.mark.asyncio
@pytest.mark.parametrize("conditional", [None, "*"])
async def test_artifact_replacement_after_preparation_is_denied_before_200_or_304(
    prepared_book, monkeypatch, conditional
):
    book = prepared_book
    force_stream(monkeypatch)
    original = delivery.prepare_epub_content
    outputs = []

    @asynccontextmanager
    async def replace_artifact(*args, **kwargs):
        async with original(*args, **kwargs) as value:
            assert value.path.is_file()
            assert book.budget.used_bytes > 0
            outputs.append(value.path)
            async with book.sessions() as db:
                item = await db.get(SourceItem, book.item_id)
                assert item.active_epub_artifact_key == book.artifact_key
                assert book.artifact_key != "f" * 64
                item.active_epub_artifact_key = "f" * 64
                await db.commit()
            yield value

    monkeypatch.setattr(delivery, "prepare_epub_content", replace_artifact)
    app = product_app(None, book.files, book.sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get(
            "/api/content/reading/core",
            params={"source_id": book.source_ids[0]},
            headers={"If-None-Match": conditional} if conditional else {},
        )
        assert response.status_code == 409, response.text
        assert "etag" not in response.headers
    assert len(outputs) == 1
    assert not outputs[0].exists()
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("phase", ["open", "first_read", "late_read"])
async def test_private_output_io_failures_abort_safely_without_fallback_and_release_owners(
    prepared_book, monkeypatch, phase
):
    book = prepared_book
    monkeypatch.setattr(delivery, "_CHUNK", 64)
    original_open = Path.open
    original_storage_open = book.files.storage.open_read
    outputs, handles, reads, resource_opens, fallbacks, sent = [], [], [], [], [], []

    def open_resource(*args, **kwargs):
        resource_opens.append((args, kwargs))
        return original_storage_open(*args, **kwargs)

    def forbidden_fallback(*args, **kwargs):
        fallbacks.append(True)
        raise AssertionError("failed prepared output must not fall back to a provider")

    def open_output(path, mode="r", *args, **kwargs):
        if not (
            mode == "rb"
            and path.name == "body"
            and path.is_relative_to(book.files.workspaces.root)
        ):
            return original_open(path, mode, *args, **kwargs)
        outputs.append(path)
        assert path.stat().st_size > delivery._CHUNK
        private_error = f"synthetic private prepared output: {path}"
        if phase == "open":
            raise OSError(private_error)
        source = original_open(path, mode, *args, **kwargs)
        handles.append(source)

        def read(size):
            reads.append(size)
            if len(reads) == (1 if phase == "first_read" else 2):
                raise OSError(private_error)
            return source.read(size)

        return SimpleNamespace(read=read, close=source.close)

    monkeypatch.setattr(Path, "open", open_output)
    monkeypatch.setattr(book.files.storage, "open_read", open_resource)
    for name in (
        "fetch_sync",
        "_load_epub",
        "_load_access_epub",
        "project_admitted_article",
    ):
        monkeypatch.setattr(EpubProvider, name, forbidden_fallback)

    async def send(message):
        sent.append(message)

    with pytest.raises(ApplicationError) as error:
        await run_response(make_response(book), send=send)
    assert error.value.status_code == 503
    assert error.value.code == "content.resource.unavailable"
    assert error.value.retryable
    assert error.value.safe_params == {}
    assert error.value.__suppress_context__
    assert len(outputs) == 1
    for private in ("synthetic private prepared output", str(outputs[0])):
        assert private not in str(error.value)
        assert private not in str(error.value.headers)
        assert private not in str(sent)
    if phase == "late_read":
        assert [message["type"] for message in sent] == [
            "http.response.start",
            "http.response.body",
        ]
        assert sent[0]["status"] == 200
        assert len(sent[1]["body"]) == delivery._CHUNK
        assert sent[1]["more_body"] is True
        assert int(dict(sent[0]["headers"])[b"content-length"]) > len(sent[1]["body"])
    else:
        assert sent == []
    assert (
        reads == [delivery._CHUNK] * {"open": 0, "first_read": 1, "late_read": 2}[phase]
    )
    assert len(handles) == (0 if phase == "open" else 1)
    assert all(handle.closed for handle in handles)
    assert not outputs[0].exists()
    assert len(resource_opens) == 3
    assert not fallbacks
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "conditional,failure",
    [
        (None, "send"),
        (None, "cancel"),
        (None, "disconnect"),
        ("*", "send"),
        ("*", "cancel"),
    ],
)
async def test_completed_output_remains_owned_through_final_send_and_all_asgi_exits(
    prepared_book, conditional, failure
):
    book = prepared_book
    response = make_response(book, conditional)
    assert_released(book)  # Construction owns no resources, even if never sent.
    final, release, disconnect = asyncio.Event(), asyncio.Event(), asyncio.Event()
    sent = []

    async def send(message):
        sent.append(message)
        if message["type"] == "http.response.body" and not message.get(
            "more_body", False
        ):
            assert book.budget.used_bytes > 0
            assert list(book.files.workspaces.root.rglob("body"))
            final.set()
            await release.wait()
            if failure == "send":
                raise OSError("synthetic final-send failure")

    async def receive():
        await disconnect.wait()
        return {"type": "http.disconnect"}

    task = asyncio.create_task(run_response(response, send=send, receive=receive))
    try:
        await asyncio.wait_for(final.wait(), 10)
        assert not task.done()
        assert book.budget.used_bytes > 0
        assert sent[0]["status"] == (304 if conditional else 200)
        if conditional:
            assert len(sent) == 2
            assert sent[1] == {
                "type": "http.response.body",
                "body": b"",
                "more_body": False,
            }
            headers = dict(sent[0]["headers"])
            assert b"content-length" not in headers
            assert b"content-type" not in headers
        if failure == "cancel":
            task.cancel()
            await asyncio.sleep(0)
            task.cancel()
        elif failure == "disconnect":
            disconnect.set()
        else:
            release.set()
        if failure == "send":
            with pytest.raises(ClientDisconnect):
                await task
        elif failure == "cancel":
            with pytest.raises(asyncio.CancelledError):
                await task
        else:
            await task
    finally:
        release.set()
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("exit_kind", ["cancel", "disconnect"])
async def test_asgi_exit_during_preparation_drains_worker_before_reclaiming_files(
    prepared_book, monkeypatch, exit_kind
):
    book = prepared_book
    started, release = threading.Event(), threading.Event()
    disconnected = asyncio.Event()
    original = epub_prepared_read._project
    sent = []

    def blocked(*args, **kwargs):
        started.set()
        assert release.wait(10)
        return original(*args, **kwargs)

    monkeypatch.setattr(epub_prepared_read, "_project", blocked)

    async def send(message):
        sent.append(message)

    async def receive():
        await disconnected.wait()
        return {"type": "http.disconnect"}

    task = asyncio.create_task(
        run_response(make_response(book), send=send, receive=receive)
    )
    try:
        assert await asyncio.to_thread(started.wait, 10)
        if exit_kind == "cancel":
            task.cancel()
            await asyncio.sleep(0)
            task.cancel()
        else:
            disconnected.set()
        await asyncio.sleep(0)
        assert not task.done()
        assert not sent
        assert book.budget.used_bytes > 0
        assert list(book.files.workspaces.root.iterdir())
    finally:
        release.set()
        if exit_kind == "cancel":
            with pytest.raises(asyncio.CancelledError):
                await task
        else:
            await task
    assert not sent
    assert_released(book)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
async def test_actual_oversized_import_selects_file_lane_without_small_model_reader(
    publications, tmp_path, monkeypatch
):
    files, sessions, ids, _ = publications
    text = (
        " ".join(f"word{ordinal:05d}" for ordinal in range(90000))
        + ". Second sentence. Third sentence."
    )
    source = tmp_path / "large.epub"
    write_epub_fixture(
        source,
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Large chapter",
                    body="<h1>Large chapter</h1><p>" + text + "</p>",
                )
            ]
        ),
    )
    identity = fingerprint(source)
    output = tmp_path / "candidate"
    await files.work.run(
        build_epub_import_candidate, source, output, filename="large.epub"
    )
    artifact = artifact_from_envelope(
        json.loads(gzip.decompress((output / PACK_NAME).read_bytes()))
    )
    expected_bundle = EpubProvider()._bundle_from_load_result(
        EpubLoadResult(
            "large.epub",
            artifact.package,
            artifact.articles,
            artifact.parse_report,
            artifact,
        ),
        file_ref="large.epub",
        requested_filename="large.epub",
        chapter_index=0,
    )
    async with sessions() as db:
        item = await get_source_item_content(db, ids[1])
        item.checksum = "sha256:" + identity.sha256
        item.status = "processing"
        item.detail_json = {
            **item.detail_json,
            "storage_mode": "managed",
            "local_book_id": "large",
        }
        await db.commit()
    async with publication_scope(publications, source, identity, output) as candidate:
        await activate(sessions, ids[1], candidate)
        source_id = candidate.index.entries[0]["source_id"]
    source.unlink()
    async with sessions() as db:
        read = await resolve_managed_epub_read(db, user_id="alice", source_id=source_id)
    assert delivery.needs_prepared_core(read)
    await files.read_cache.aclose()
    files.read_cache = StorageReadCache(total_bytes=20 * 1024**2, retained_bytes=0)
    budget = DiskBudget(tmp_path, total_bytes=128 * 1024**2, min_free_bytes=0)
    files.workspaces = StorageWorkspaces(
        tmp_path / "large-reader-work", budget, files.work
    )
    from app.services.content.reading import managed_epub_read

    async def no_small_model(*args, **kwargs):
        raise AssertionError("oversized core must not hydrate the ordinary model lane")

    monkeypatch.setattr(managed_epub_read, "epub_bundle", no_small_model)
    app = product_app(None, files, sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get(
            "/api/content/reading/core", params={"source_id": source_id}
        )
        assert response.status_code == 200, response.text[:200]
        expected = project_reading_core(
            build_core_bundle_payload(expected_bundle, True), source_id
        ).model_dump(mode="json", exclude_none=True)
        assert response.json() == expected
        assert len(response.content) > 2 * 1024**2
        from app.models.learning.learning_orm import (
            ContentProgress,
            SentenceLearningRecord,
            VocabLearningLog,
        )
        from app.models.learning.lexical_mastery_orm import UserMasteredLexicalItem
        from app.models.orm import SentenceCollocationCache

        async with sessions.kw["bind"].begin() as connection:
            for model in (
                ContentProgress,
                SentenceLearningRecord,
                VocabLearningLog,
                UserMasteredLexicalItem,
                SentenceCollocationCache,
            ):
                await connection.run_sync(model.__table__.create, checkfirst=True)
        state = await client.get(
            "/api/content/reading/state", params={"source_id": source_id}
        )
        assert state.status_code == 200, state.text[:200]
        assert state.json()["core_revision"] == expected["core_revision"]
        assert state.json()["id"] == state.json()["requested_source_id"] == source_id
        assert state.json()["study_highlights"] == []
        assert state.json()["reader_bootstrap"]["navigation"] == {}
        assert "full_text" not in state.json() and "blocks" not in state.json()
        assert len(state.content) < 2048
        optional = await client.get(
            "/api/content/reading/state",
            params={"source_id": source_id, "include_collocation_bootstrap": "true"},
        )
        assert optional.status_code == 200, optional.text[:200]
        bootstrap = optional.json()["collocation_bootstrap"]
        assert bootstrap["cache_hit_count"] == 0
        assert bootstrap["cache_miss_count"] == bootstrap["requested_sentence_count"]
        assert bootstrap["requested_sentence_count"] == len(
            [sentence for sentence in expected["sentences"] if sentence["text"].strip()]
        )
        assert len(optional.content) < 4096
        decorated = await client.get(
            "/api/content/bundle",
            params={"source_id": source_id, "include_collocation_bootstrap": "true"},
        )
        assert decorated.status_code == 200, decorated.text[:200]
        expected_decorated = ContentBundleResponse.model_validate(
            {
                **build_core_bundle_payload(expected_bundle, True),
                "unclear_sentences": [],
                "reader_bootstrap": {
                    **state.json()["reader_bootstrap"],
                    "navigation": {"previous": None, "next": None},
                },
                "collocation_bootstrap": bootstrap,
            }
        ).model_dump(mode="json", exclude_unset=True)
        assert decorated.json() == expected_decorated
        assert len(decorated.content) > 2 * 1024**2
        assert decorated.headers["content-encoding"] == "identity"
        assert decorated.headers["cache-control"] == "private, no-store"
        from app.models.orm import WordBook, WordBookEntry

        async with sessions.kw["bind"].begin() as connection:
            for model in (WordBook, WordBookEntry):
                await connection.run_sync(model.__table__.create, checkfirst=True)
        async with sessions() as db:
            vocabulary = WordBook(code="large-test", name="Synthetic")
            db.add(vocabulary)
            await db.flush()
            db.add_all(
                [
                    WordBookEntry(book_id=vocabulary.id, word=word, sequence=index)
                    for index, word in enumerate(("second", "third", "word"), start=1)
                ]
            )
            db.add(
                UserMasteredLexicalItem(
                    user_id="alice", item_type="word", canonical_text="third"
                )
            )
            await db.commit()
        highlighted = await client.get(
            "/api/content/bundle",
            params={
                "source_id": source_id,
                "include_collocation_bootstrap": "true",
                "book_code": "large-test",
                "min_sequence": 1,
                "max_sequence": 3,
            },
        )
        assert highlighted.status_code == 200, highlighted.text[:200]
        assert highlighted.json() == {**expected_decorated, "highlights": ["second"]}
        assert highlighted.headers["content-encoding"] == "identity"
    assert_released(SimpleNamespace(files=files, budget=budget))
    assert files.read_cache.used_bytes == 0
