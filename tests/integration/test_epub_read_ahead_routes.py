# ruff: noqa: F811 -- shared parameterized SQL/publication fixtures
"""Foreground HTTP hints over real packed EPUB reads, SQL and the shared byte cache.

SQLite/opt-in PostgreSQL and local/fake-S3 use the existing publication fixtures.
The planner, member decoder, cache and projection are never replaced with fakes.
"""

import asyncio
import gzip
import json
import shutil
import threading
from types import SimpleNamespace
from urllib.parse import quote

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.routers.content_interfaces import content_bundle
from app.core.db import Base
from app.db.pragmas import install_sqlite_pragmas
from app.models.content.content_orm import SourceItem
from app.models.content.content_publication_orm import ContentPublicationUnit
from app.services.content.core.bundle_projection import build_core_bundle_payload
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.content_publications import withdraw_content_entry
from app.services.content.core.reading_cache_projection import project_reading_core
from app.services.content.reading import epub_core_response, epub_read_ahead
from app.services.content.reading.epub_import_builder import (
    PACK_NAME,
    build_epub_import_candidate,
)
from app.services.content.reading.managed_epub_read import resolve_managed_epub_read
from app.services.content_providers.epub.artifact_codec import artifact_from_envelope
from app.services.content_providers.epub_provider import EpubLoadResult, EpubProvider
from app.services.core.managed_storage import fingerprint
from app.services.core.s3_storage import S3ObjectStream
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_workspace import StorageWorkspaces
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    write_epub_fixture,
)
from tests.helpers.content_publications import publications  # noqa: F401
from tests.integration.test_epub_managed_import import activate, publication_scope
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app

pytestmark = pytest.mark.integration
CORE = "/api/content/reading/core"


def physical_range(resource):
    delivery = resource.resource.delivery
    start, end = (
        (0, resource.object_size - 1)
        if delivery.kind == "object"
        else (delivery.offset, delivery.offset + delivery.length - 1)
    )
    return resource.object_sha256, start, end


def exact_reads(book, index):
    read = book.reads[index]
    return [physical_range(r) for r in (read.directory, read.package, read.chapter)]


def forward_query(book, index):
    return {
        "source_id": book.source_ids[index],
        "navigation_from_source_id": book.source_ids[index - 1],
        "navigation_from_revision": book.artifact_key,
    }


@pytest_asyncio.fixture(loop_scope="function")
async def reader_book(publications, tmp_path, monkeypatch):
    files, sessions, ids, provider = publications
    source = write_epub_fixture(
        tmp_path / "forward.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id=f"chapter-{index}",
                    href=f"chapter-{index}.xhtml",
                    title=f"Chapter {index}",
                    body=f"<h1>Chapter {index}</h1><p>"
                    + "This is a readable chapter. We follow the story together. " * 6
                    + "</p>",
                )
                for index in range(7)
            ]
        ),
    )
    identity = fingerprint(source)
    output = tmp_path / "candidate"
    await files.work.run(
        build_epub_import_candidate, source, output, filename="forward.epub"
    )
    # Independent whole-canonical oracle; the HTTP path must never load it.
    artifact = artifact_from_envelope(
        json.loads(gzip.decompress((output / PACK_NAME).read_bytes()))
    )
    item_id = ids[1]
    async with sessions() as db:
        item = await get_source_item_content(db, item_id)
        item.checksum = "sha256:" + identity.sha256
        item.status = "processing"
        item.detail_json = {
            **item.detail_json,
            "local_book_id": "forward-book",
            "filename": "forward.epub",
            "storage_mode": "managed",
        }
        await db.commit()
    async with publication_scope(publications, source, identity, output) as candidate:
        publication_id = await activate(sessions, item_id, candidate)
        source_ids = tuple(entry["source_id"] for entry in candidate.index.entries)
    assert len(source_ids) == 7
    source.unlink()
    shutil.rmtree(output)
    async with sessions() as db:
        reads = tuple(
            [
                await resolve_managed_epub_read(db, user_id="alice", source_id=sid)
                for sid in source_ids
            ]
        )
    load = EpubLoadResult(
        reads[0].indexed.filename,
        artifact.package,
        artifact.articles,
        artifact.parse_report,
        artifact,
    )
    expected = []
    for index, sid in enumerate(source_ids):
        bundle = EpubProvider()._bundle_from_load_result(
            load,
            file_ref=load.filename,
            requested_filename=load.filename,
            chapter_index=index,
        )
        expected.append(
            project_reading_core(
                build_core_bundle_payload(bundle, True), sid
            ).model_dump(mode="json", exclude_none=True)
        )
    engine = sessions.kw["bind"]
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    budget = DiskBudget(tmp_path, total_bytes=128 * 1024**2, min_free_bytes=0)
    files.workspaces = StorageWorkspaces(tmp_path / "reader-work", budget, files.work)

    def forbidden(*args, **kwargs):
        raise AssertionError(
            "managed demand or optional refusal cannot use legacy files"
        )

    for name in ("resolve_filename", "_load_epub", "_load_access_epub"):
        monkeypatch.setattr(EpubProvider, name, forbidden)
    monkeypatch.setattr(files, "materialize", forbidden)
    monkeypatch.setattr("app.services.core.managed_storage.fingerprint", forbidden)
    plans = []
    original_plan = epub_read_ahead.resolve_forward_batch_end

    async def checked_plan(db, **kwargs):
        assert db.in_transaction()
        assert kwargs["read"].chapter_batch_end is None
        plans.append(kwargs["read"].source_id)
        return await original_plan(db, **kwargs)

    monkeypatch.setattr(epub_read_ahead, "resolve_forward_batch_end", checked_plan)
    opens = []
    original_open = files.storage.open_read

    def checked_open(receipt, *, start=None, end=None):
        assert engine.pool.checkedout() == 0
        opens.append((receipt.sha256, start, end))
        return original_open(receipt, start=start, end=end)

    monkeypatch.setattr(files.storage, "open_read", checked_open)
    # Check every actual local/provider body read and close too, not just GET start.
    for method in ("read", "close"):
        original = getattr(S3ObjectStream, method)

        def checked_io(*args, _original=original, **kwargs):
            assert engine.pool.checkedout() == 0
            return _original(*args, **kwargs)

        monkeypatch.setattr(S3ObjectStream, method, checked_io)
    provider.calls.clear()
    app = product_app(None, files, sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        yield SimpleNamespace(
            files=files,
            sessions=sessions,
            item_id=item_id,
            publication_id=publication_id,
            artifact_key=reads[0].indexed.artifact_key,
            source_ids=source_ids,
            reads=reads,
            expected=expected,
            opens=opens,
            plans=plans,
            client=client,
            app=app,
        )
    assert len([call for call in provider.calls if call[0] == "get"]) == (
        len(opens) if files.storage.default == "s3" else 0
    )
    assert engine.pool.checkedout() == 0
    assert not files._readers and files.read_cache._users == 0
    assert files.read_cache.used_bytes == files.read_cache._retained
    assert budget.used_bytes == 0
    assert not list(files.workspaces.root.iterdir())


@pytest.mark.asyncio
async def test_first_open_exact_then_forward_fill_reuses_neighbors_without_warming_on_hits(
    reader_book,
):
    book = reader_book
    first = await book.client.get(CORE, params={"source_id": book.source_ids[0]})
    assert first.status_code == 200, first.text
    assert first.json() == book.expected[0]
    assert book.opens == exact_reads(book, 0)
    assert book.plans == []
    before = len(book.opens)
    forward = await book.client.get(CORE, params=forward_query(book, 1))
    assert forward.status_code == 200, forward.text
    assert forward.json() == book.expected[1]
    assert book.opens[before:] == [
        (
            book.reads[1].chapter.object_sha256,
            book.reads[1].chapter.resource.delivery.offset,
            physical_range(book.reads[3].chapter)[2],
        )
    ]
    before = len(book.opens)
    for index in (2, 3):
        neighbor = await book.client.get(CORE, params=forward_query(book, index))
        assert neighbor.status_code == 200, neighbor.text
        assert neighbor.json() == book.expected[index]
        # Containing hits must not warm the next plan, even with valid hints.
        assert len(book.opens) == before
    outside = await book.client.get(CORE, params={"source_id": book.source_ids[4]})
    assert outside.status_code == 200, outside.text
    assert outside.json() == book.expected[4]
    assert book.opens[before:] == [physical_range(book.reads[4].chapter)]
    assert book.plans == list(book.source_ids[1:4])


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "navigation",
    ["no-hints", "source-only", "revision-only", "backward", "jump", "wrong-revision"],
)
async def test_nonforward_or_incomplete_hints_keep_cold_chapter_reads_exact(
    reader_book, navigation
):
    book = reader_book
    index = 2 if navigation == "jump" else 1
    query = forward_query(book, index)
    if navigation == "no-hints":
        query = {"source_id": book.source_ids[index]}
    elif navigation == "source-only":
        query.pop("navigation_from_revision")
    elif navigation == "revision-only":
        query.pop("navigation_from_source_id")
    elif navigation == "backward":
        query["navigation_from_source_id"] = book.source_ids[2]
    elif navigation == "jump":
        query["navigation_from_source_id"] = book.source_ids[0]
    else:
        query["navigation_from_revision"] = "f" * 64
    response = await book.client.get(CORE, params=query)
    assert response.status_code == 200, response.text
    assert response.json() == book.expected[index]
    assert book.opens == exact_reads(book, index)
    assert book.plans == (
        []
        if navigation in {"no-hints", "source-only", "revision-only"}
        else [book.source_ids[index]]
    )


@pytest.mark.asyncio
async def test_exact_cache_hit_does_not_warm_after_receiving_valid_forward_hints(
    reader_book,
):
    book = reader_book
    cold = await book.client.get(CORE, params={"source_id": book.source_ids[1]})
    assert cold.status_code == 200, cold.text
    assert book.opens == exact_reads(book, 1)
    before = len(book.opens)
    warm = await book.client.get(CORE, params=forward_query(book, 1))
    assert warm.status_code == 200, warm.text
    assert warm.json() == cold.json() == book.expected[1]
    assert warm.headers["etag"] == cold.headers["etag"]
    assert book.plans == [book.source_ids[1]]
    assert len(book.opens) == before
    neighbor = await book.client.get(CORE, params={"source_id": book.source_ids[2]})
    assert neighbor.status_code == 200, neighbor.text
    assert neighbor.json() == book.expected[2]
    assert book.opens[before:] == [physical_range(book.reads[2].chapter)]


@pytest.mark.asyncio
@pytest.mark.parametrize("conditional,status", [("*", 304), ('"miss"', 200), ("", 200)])
async def test_conditional_core_never_plans_or_widens_even_on_a_cold_miss(
    reader_book, conditional, status
):
    book = reader_book
    response = await book.client.get(
        CORE,
        params=forward_query(book, 1),
        headers={"If-None-Match": conditional},
    )
    assert response.status_code == status, response.text
    assert response.headers["cache-control"] == "private, max-age=0"
    assert response.headers["x-noquitlingo-local-retention"] == "v1"
    assert response.headers["x-noquitlingo-content-key"] == (
        f"chapter-core/{quote(book.source_ids[1], safe='')}/core-sentences"
    )
    assert (
        response.headers["x-noquitlingo-content-revision"]
        == book.expected[1]["core_revision"]
    )
    assert {value.strip().lower() for value in response.headers["vary"].split(",")} >= {
        "authorization",
        "x-noquitlingo-local-profile-id",
        "x-noquitlingo-delivery-capability",
        "accept-encoding",
        "x-noquitlingo-accept-delivery",
    }
    assert book.plans == []
    assert book.opens == exact_reads(book, 1)
    if status == 200:
        assert response.json() == book.expected[1]
    before = len(book.opens)
    repeated = await book.client.get(
        CORE,
        params=forward_query(book, 1),
        headers={"If-None-Match": response.headers["etag"]},
    )
    assert repeated.status_code == 304
    for header in (
        "cache-control",
        "etag",
        "x-noquitlingo-local-retention",
        "x-noquitlingo-content-key",
        "x-noquitlingo-content-revision",
        "vary",
    ):
        assert repeated.headers[header] == response.headers[header]
    assert not repeated.content
    assert book.plans == []
    assert len(book.opens) == before
    neighbor = await book.client.get(CORE, params={"source_id": book.source_ids[2]})
    assert neighbor.status_code == 200, neighbor.text
    assert book.opens[before:] == [physical_range(book.reads[2].chapter)]


@pytest.mark.asyncio
@pytest.mark.parametrize("missing_index", [0, 2, 3])
async def test_missing_optional_map_declines_or_shortens_without_legacy_fallback(
    reader_book, missing_index
):
    book = reader_book
    async with book.sessions() as db:
        await db.execute(
            delete(ContentPublicationUnit).where(
                ContentPublicationUnit.publication_id == book.publication_id,
                ContentPublicationUnit.source_id == book.source_ids[missing_index],
            )
        )
        await db.commit()
    response = await book.client.get(CORE, params=forward_query(book, 1))
    assert response.status_code == 200, response.text
    assert response.json() == book.expected[1]
    expected = exact_reads(book, 1)
    if missing_index == 3:
        sha, start, _ = expected[-1]
        expected[-1] = (sha, start, physical_range(book.reads[2].chapter)[2])
    assert book.opens == expected
    assert book.plans == [book.source_ids[1]]


@pytest.mark.asyncio
async def test_warmed_neighbor_bytes_never_cache_account_permission(reader_book):
    book = reader_book
    warmed = await book.client.get(CORE, params=forward_query(book, 1))
    assert warmed.status_code == 200, warmed.text
    assert book.opens[-1][2] == physical_range(book.reads[3].chapter)[2]
    before = len(book.opens)
    for index in (1, 2):
        denied = await book.client.get(
            CORE, params=forward_query(book, index), headers={"x-user": "bob"}
        )
        assert denied.status_code == 404, denied.text
    async with book.sessions() as db:
        await withdraw_content_entry(db, item_id=book.item_id, user_id="alice")
        await db.commit()
    for index in (1, 2):
        for headers in ({}, {"If-None-Match": "*"}):
            revoked = await book.client.get(
                CORE, params=forward_query(book, index), headers=headers
            )
            assert revoked.status_code == 404, revoked.text
            assert "etag" not in revoked.headers
    assert len(book.opens) == before
    assert book.plans == [book.source_ids[1]]


@pytest.mark.asyncio
async def test_prepared_core_lane_does_not_plan_or_expand_its_spools(
    reader_book, monkeypatch
):
    book = reader_book
    # Exercise the actual existing prepared owner without a huge parser fixture.
    monkeypatch.setattr(epub_core_response, "_SMALL_PROJECTION_BYTES", 0)
    response = await book.client.get(CORE, params=forward_query(book, 1))
    assert response.status_code == 200, response.text
    assert response.json() == book.expected[1]
    assert response.headers["content-encoding"] == "identity"
    assert book.plans == []
    assert book.opens == exact_reads(book, 1)
    assert book.files.read_cache.used_bytes == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "endpoint", ["/api/content/reading/state", "/api/content/bundle"]
)
async def test_personal_routes_do_not_accept_navigation_hints_or_plan(
    reader_book, endpoint
):
    book = reader_book
    response = await book.client.get(endpoint, params=forward_query(book, 1))
    assert response.status_code == 200, response.text
    assert response.json()["id"] == book.source_ids[1]
    assert book.plans == []
    assert book.opens == exact_reads(book, 1)
    parameters = book.app.openapi()["paths"][endpoint]["get"]["parameters"]
    assert not any(p["name"].startswith("navigation_from_") for p in parameters)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "name,limit",
    [("navigation_from_source_id", 2048), ("navigation_from_revision", 128)],
)
async def test_navigation_query_values_are_bounded_optional_strings(
    reader_book, name, limit
):
    book = reader_book
    query = {**forward_query(book, 1), name: "x" * (limit + 1)}
    rejected = await book.client.get(CORE, params=query)
    assert rejected.status_code == 422, rejected.text
    assert book.opens == []
    assert book.plans == []
    query[name] = "x" * limit
    admitted = await book.client.get(CORE, params=query)
    assert admitted.status_code == 200, admitted.text
    assert admitted.json() == book.expected[1]
    assert book.opens == exact_reads(book, 1)


@pytest.mark.asyncio
async def test_direct_core_call_defaults_to_no_advisory_hint(reader_book):
    book = reader_book
    async with book.sessions() as db:
        response = await content_bundle.get_reading_core(
            source_id=book.source_ids[1],
            user_id="alice",
            db=db,
            session_factory=book.sessions,
            managed_files=book.files,
        )
    assert response.status_code == 200
    assert json.loads(response.body) == book.expected[1]
    assert book.plans == []
    assert book.opens == exact_reads(book, 1)


@pytest.mark.asyncio
@pytest.mark.parametrize("library_database", ["sqlite"], indirect=True)
@pytest.mark.parametrize("withdraw", [False, True])
async def test_forward_fill_releases_single_connection_and_readmits_after_provider_io(
    reader_book, monkeypatch, withdraw
):
    book = reader_book
    engine = create_async_engine(
        book.sessions.kw["bind"].url, pool_size=1, max_overflow=0
    )
    install_sqlite_pragmas(engine, database_url=str(engine.url))
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    started, release = threading.Event(), threading.Event()
    original_open = book.files.storage.open_read
    chapter = physical_range(book.reads[1].chapter)
    batch_end = physical_range(book.reads[3].chapter)[2]

    def blocked_open(receipt, *, start=None, end=None):
        assert engine.pool.checkedout() == 0
        if (receipt.sha256, start) == chapter[:2]:
            assert end == batch_end
            started.set()
            assert release.wait(10)
            assert engine.pool.checkedout() == 0
        return original_open(receipt, start=start, end=end)

    try:
        with monkeypatch.context() as patch:
            patch.setattr(book.files, "_sessions", sessions)
            patch.setattr(book.files.storage, "open_read", blocked_open)
            for method in ("read", "close"):
                original = getattr(S3ObjectStream, method)

                def checked_single_pool(*args, _original=original, **kwargs):
                    assert engine.pool.checkedout() == 0
                    return _original(*args, **kwargs)

                patch.setattr(S3ObjectStream, method, checked_single_pool)
            async with AsyncClient(
                transport=ASGITransport(app=product_app(None, book.files, sessions)),
                base_url="http://test",
            ) as client:
                task = asyncio.create_task(
                    client.get(CORE, params=forward_query(book, 1))
                )
                try:
                    assert await asyncio.to_thread(started.wait, 10)
                    assert not task.done()
                    assert engine.pool.checkedout() == 0
                    async with sessions() as db:
                        assert (
                            await asyncio.wait_for(
                                db.scalar(
                                    select(SourceItem.id).where(
                                        SourceItem.id == book.item_id
                                    )
                                ),
                                2,
                            )
                            == book.item_id
                        )
                        if withdraw:
                            await withdraw_content_entry(
                                db, item_id=book.item_id, user_id="alice"
                            )
                            await db.commit()
                finally:
                    release.set()
                    response = await asyncio.wait_for(task, 10)
                assert response.status_code == (404 if withdraw else 200), response.text
                if not withdraw:
                    assert response.json() == book.expected[1]
    finally:
        release.set()
        await engine.dispose()
    assert book.plans == [book.source_ids[1]]
    assert book.opens == [
        *exact_reads(book, 1)[:2],
        (chapter[0], chapter[1], batch_end),
    ]
