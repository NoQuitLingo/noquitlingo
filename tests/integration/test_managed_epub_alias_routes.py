# ruff: noqa: F811 -- shared parameterized SQL/publication fixtures
"""Existing HTTP routes retain canonical units and live private alias admission."""

from contextlib import asynccontextmanager
from types import SimpleNamespace

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import select, update

from app.api.routers.content_interfaces import content_bundle
from app.core.db import Base
from app.core.datetime_utils import utc_now
from app.models.content.content_orm import SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import ContentPublicationResource
from app.models.content.library_entry_orm import LibraryEntry
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.content_publications import withdraw_content_entry
from app.services.content.reading.epub_unit_migration import (
    build_epub_unit_alias_payload,
    merge_epub_unit_alias_payload,
)
from app.services.content_providers.epub_provider import EpubProvider
from app.services.core.source_id import build_epub_source_id
from tests.helpers.content_publications import publications  # noqa: F401
from tests.integration.test_epub_prepared_read import prepared_book, assert_released  # noqa: F401
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app

pytestmark = pytest.mark.integration

ENDPOINTS = (
    "/api/content/reading/core",
    "/api/content/bundle",
    "/api/content/reading/state",
)


@pytest_asyncio.fixture(loop_scope="function")
async def alias_routes(prepared_book, monkeypatch):
    book = prepared_book
    engine = book.sessions.kw["bind"]
    # The publication fixture owns content SQL; real routes also need the actual
    # account overlay/bootstrap tables. Do not replace these with route mocks.
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)

    def forbidden(*args, **kwargs):
        raise AssertionError("managed aliases must not consult legacy files/providers")

    for name in ("resolve_filename", "_load_epub", "_load_access_epub"):
        monkeypatch.setattr(EpubProvider, name, forbidden)
    monkeypatch.setattr(content_bundle, "get_epub_image", forbidden)
    monkeypatch.setattr(book.files, "materialize", forbidden)
    monkeypatch.setattr("app.services.core.managed_storage.fingerprint", forbidden)
    reads = []
    for method in ("read_range", "open_read"):
        original = getattr(book.files.storage, method)

        def checked(*args, _original=original, _method=method, **kwargs):
            assert engine.pool.checkedout() == 0
            reads.append((_method, args[0].sha256, kwargs))
            return _original(*args, **kwargs)

        monkeypatch.setattr(book.files.storage, method, checked)
    async with AsyncClient(
        transport=ASGITransport(app=product_app(None, book.files, book.sessions)),
        base_url="http://test",
    ) as client:
        yield SimpleNamespace(book=book, client=client, reads=reads)
    assert not book.files._readers and book.files.read_cache._users == 0
    assert_released(book)


@pytest.mark.asyncio
async def test_alias_routes_project_canonical_units_without_losing_requested_identity(
    alias_routes,
):
    book, client = alias_routes.book, alias_routes.client
    target = book.entries[1]
    canonical = target["source_id"]
    legacy = build_epub_source_id(book.item_reference, 0, unit_model_version=2)
    requested_ids = dict.fromkeys(
        [build_epub_source_id(ref, target["unit_index"]) for ref in book.references]
        + [legacy]
    )
    payload = build_epub_unit_alias_payload(
        [{**target, "source_id": legacy, "unit_index": 0}], list(book.entries)
    )
    # Separate old-row proofs avoid treating equivalent aliases as overlapping units.
    for requested in requested_ids:
        if requested not in (canonical, legacy):
            payload = merge_epub_unit_alias_payload(
                payload,
                build_epub_unit_alias_payload(
                    [{**target, "source_id": requested}], list(book.entries)
                ),
            )
    async with book.sessions() as db:
        item = await get_source_item_content(db, book.item_id)
        item.detail_json = {**item.detail_json, "epub_unit_aliases": payload}
        await db.commit()
        read = await content_bundle.managed_epub_read.resolve_managed_epub_read(
            db, user_id="alice", source_id=canonical
        )
    # Personal responses independently stream only the directory, package and
    # selected chapter. The small content-only core still shares immutable bytes.
    personal_streams = [
        (
            "open_read",
            read.directory.object_sha256,
            {"start": 0, "end": read.directory.object_size - 1},
        ),
        *[
            (
                "open_read",
                resource.object_sha256,
                {
                    "start": resource.resource.delivery.offset,
                    "end": resource.resource.delivery.offset
                    + resource.resource.delivery.length
                    - 1,
                },
            )
            for resource in (read.package, read.chapter)
        ],
    ]
    expected = {}
    for endpoint in ENDPOINTS:
        before = len(alias_routes.reads)
        response = await client.get(endpoint, params={"source_id": canonical})
        assert response.status_code == 200, response.text
        expected[endpoint] = response.json()
        if endpoint != ENDPOINTS[0]:
            assert alias_routes.reads[before:] == personal_streams, endpoint
    for requested in requested_ids:
        for endpoint in ENDPOINTS:
            before = len(alias_routes.reads)
            response = await client.get(endpoint, params={"source_id": requested})
            assert response.status_code == 200, (requested, response.text)
            assert alias_routes.reads[before:] == (
                [] if endpoint == ENDPOINTS[0] else personal_streams
            ), (endpoint, requested)
            payload = response.json()
            assert payload["id"] == canonical != book.source_ids[0]
            if endpoint != "/api/content/bundle":
                assert payload.pop("requested_source_id") == requested
                oracle = dict(expected[endpoint])
                oracle.pop("requested_source_id")
            else:
                oracle = expected[endpoint]
            assert payload == oracle
        before = len(alias_routes.reads)
        core = await client.get(ENDPOINTS[0], params={"source_id": requested})
        assert core.status_code == 200, core.text
        assert len(alias_routes.reads) == before
        unchanged = await client.get(
            ENDPOINTS[0],
            params={"source_id": requested},
            headers={"If-None-Match": core.headers["etag"]},
        )
        assert unchanged.status_code == 304
        assert len(alias_routes.reads) == before


@pytest.mark.asyncio
async def test_image_aliases_need_no_chapter_and_all_routes_recheck_membership(
    alias_routes,
):
    book, client = alias_routes.book, alias_routes.client
    canonical = book.source_ids[0]
    core = await client.get(ENDPOINTS[0], params={"source_id": canonical})
    assert core.status_code == 200, core.text
    image_path = next(
        block["image_path"]
        for block in core.json()["blocks"]
        if block.get("image_path")
    )
    image_query = {
        "path": image_path,
        "document_revision": book.artifact_key,
    }
    canonical_image = await client.get(
        "/api/content/asset", params={**image_query, "source_id": canonical}
    )
    assert canonical_image.status_code == 200, canonical_image.text
    before = len(alias_routes.reads)
    for ref in dict.fromkeys(book.references):
        # A nonexistent/old chapter may still name this book's image. It must
        # never be mistaken for chapter zero or another ordinal on a core route.
        for requested in (
            build_epub_source_id(ref, 999),
            build_epub_source_id(ref, 0, unit_model_version=1),
            build_epub_source_id(ref, 0, unit_model_version=2),
        ):
            for method in ("GET", "HEAD"):
                image = await client.request(
                    method,
                    "/api/content/asset",
                    params={**image_query, "source_id": requested},
                )
                assert image.status_code == 200, (requested, image.text)
                assert image.content == (
                    canonical_image.content if method == "GET" else b""
                )
                assert (
                    image.headers["content-length"]
                    == canonical_image.headers["content-length"]
                )
            for endpoint in ENDPOINTS:
                denied = await client.get(endpoint, params={"source_id": requested})
                assert denied.status_code == 404, (requested, denied.text)
    assert len(alias_routes.reads) == before
    good_alias = build_epub_source_id(book.filename, 0)
    queries = [(endpoint, {"source_id": good_alias}) for endpoint in ENDPOINTS] + [
        ("/api/content/asset", {**image_query, "source_id": good_alias})
    ]
    for endpoint, query in queries:
        foreign = await client.get(endpoint, params=query, headers={"x-user": "bob"})
        assert foreign.status_code == 404, foreign.text
    stale = await client.get(
        "/api/content/asset",
        params={**image_query, "source_id": good_alias, "document_revision": "f" * 64},
    )
    assert stale.status_code == 409
    async with book.sessions() as db:
        await withdraw_content_entry(db, item_id=book.item_id, user_id="alice")
        await db.commit()
    for endpoint, query in queries:
        revoked = await client.get(
            endpoint, params=query, headers={"If-None-Match": core.headers["etag"]}
        )
        assert revoked.status_code == 404, revoked.text
    for user in ("alice", "bob"):
        head = await client.head(
            "/api/content/asset",
            params={**image_query, "source_id": good_alias},
            headers={"x-user": user, "If-None-Match": "*"},
        )
        assert head.status_code == 404
    assert len(alias_routes.reads) == before


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change,status", [("withdraw", 404), ("artifact", 409), ("unit", 404)]
)
async def test_all_managed_chapter_responses_readmit_after_file_work(
    alias_routes, monkeypatch, change, status
):
    book, client = alias_routes.book, alias_routes.client
    canonical = book.source_ids[0]
    original_core = content_bundle.managed_epub_read.epub_bundle
    original_bundle = (
        content_bundle.epub_bundle_response.prepare_epub_bundle_from_inputs
    )
    original_facts = content_bundle.epub_state_response.prepare_epub_facts

    def no_library_hydration(*args, **kwargs):
        raise AssertionError("post-file managed recheck must not hydrate all books")

    monkeypatch.setattr(
        content_bundle.content_index_query_service,
        "_indexed_reading_matches",
        no_library_hydration,
    )
    initial = await client.get(ENDPOINTS[0], params={"source_id": canonical})
    assert initial.status_code == 200, initial.text
    etag = initial.headers["etag"]

    async def mutate(*, restore=False):
        async with book.sessions() as db:
            if change == "withdraw":
                statement = (
                    update(LibraryEntry)
                    .where(
                        LibraryEntry.source_item_id == book.item_id,
                        LibraryEntry.user_id == "alice",
                    )
                    .values(
                        status="active" if restore else "removed",
                        removed_at=None if restore else utc_now(),
                    )
                )
            elif change == "artifact":
                statement = (
                    update(SourceItem)
                    .where(SourceItem.id == book.item_id)
                    .values(
                        active_epub_artifact_key=book.artifact_key
                        if restore
                        else "f" * 64
                    )
                )
            else:
                statement = (
                    update(SourceItemUnit)
                    .where(SourceItemUnit.source_id == canonical)
                    .values(status="active" if restore else "inactive")
                )
            result = await db.execute(statement)
            assert result.rowcount == 1
            await db.commit()

    preparations = []

    async def after_preparation(endpoint):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        await mutate()
        preparations.append(endpoint)

    # Interrupt actual completed file preparation, not the authorization recheck.
    # Small core and personal responses now have distinct preparation owners.
    async def interrupted_core(*args, **kwargs):
        payload = await original_core(*args, **kwargs)
        await after_preparation(ENDPOINTS[0])
        return payload

    @asynccontextmanager
    async def interrupted_bundle(*args, **kwargs):
        async with original_bundle(*args, **kwargs) as content:
            await after_preparation(ENDPOINTS[1])
            yield content

    async def interrupted_facts(*args, **kwargs):
        facts = await original_facts(*args, **kwargs)
        await after_preparation(ENDPOINTS[2])
        return facts

    monkeypatch.setattr(
        content_bundle.managed_epub_read, "epub_bundle", interrupted_core
    )
    monkeypatch.setattr(
        content_bundle.epub_bundle_response,
        "prepare_epub_bundle_from_inputs",
        interrupted_bundle,
    )
    monkeypatch.setattr(
        content_bundle.epub_state_response, "prepare_epub_facts", interrupted_facts
    )
    for endpoint, conditional in [(path, False) for path in ENDPOINTS] + [
        (ENDPOINTS[0], True)
    ]:
        before = len(preparations)
        try:
            response = await client.get(
                endpoint,
                params={"source_id": canonical},
                headers={"If-None-Match": etag} if conditional else {},
            )
            assert preparations[before:] == [endpoint], (endpoint, conditional)
            assert response.status_code == status, (
                endpoint,
                conditional,
                response.text,
            )
            assert response.headers["cache-control"] == "private, no-store"
        finally:
            await mutate(restore=True)


@pytest.mark.asyncio
@pytest.mark.parametrize("missing", ["artifact", "unit", "package"])
async def test_incomplete_managed_aliases_never_fall_back_to_legacy_readers(
    alias_routes, monkeypatch, missing
):
    book, client = alias_routes.book, alias_routes.client
    async with book.sessions() as db:
        if missing == "artifact":
            item = await db.get(SourceItem, book.item_id)
            item.active_epub_artifact_key = None
        elif missing == "unit":
            unit = await db.scalar(
                select(SourceItemUnit).where(
                    SourceItemUnit.source_id == book.source_ids[0]
                )
            )
            unit.status = "inactive"
        else:
            resource = await db.scalar(
                select(ContentPublicationResource).where(
                    ContentPublicationResource.publication_id == book.publication_id,
                    ContentPublicationResource.resource_key == "package",
                )
            )
            await db.delete(resource)
        await db.commit()

    async def forbidden(*args, **kwargs):
        raise AssertionError("known managed data must not enter legacy resolution")

    monkeypatch.setattr(
        content_bundle.source_subscription_service,
        "resolve_user_accessible_epub_filename",
        forbidden,
    )
    for requested in (book.source_ids[0], build_epub_source_id(book.filename, 0)):
        for endpoint in ENDPOINTS:
            response = await client.get(endpoint, params={"source_id": requested})
            assert response.status_code == 404, response.text
            assert response.headers["cache-control"] == "private, no-store"
    assert not alias_routes.reads
