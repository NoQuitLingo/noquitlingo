# ruff: noqa: F811 -- shared parameterized SQL/publication fixtures
"""SQL-only EPUB aliases preserve live admission and persisted unit identities."""

from contextlib import asynccontextmanager
from dataclasses import FrozenInstanceError
from pathlib import Path
from types import SimpleNamespace

import pytest
import pytest_asyncio
from sqlalchemy import event, select, text, update

from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import (
    ContentPublication,
    ContentPublicationResource,
    ContentPublicationUnit,
)
from app.models.content.library_entry_orm import LibraryEntry
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.services.content.core import content_progress_service
from app.services.content.core.content_payloads import (
    get_source_item_content,
    source_unit_content_options,
)
from app.services.content.core.content_publications import withdraw_content_entry
from app.services.content.index.content_index_query_service import (
    IndexedEpubAssetResource,
    IndexedEpubUnitIdentity,
    resolve_indexed_epub_asset_resource,
    resolve_indexed_epub_unit_resource,
)
from app.services.content.reading.epub_unit_migration import (
    build_epub_unit_alias_payload,
    merge_epub_unit_alias_payload,
)
from app.services.content.reading.managed_epub_read import (
    resolve_epub_resource,
    resolve_managed_epub_read,
)
from app.services.content.subscription import source_subscription_service
from app.services.content_providers.epub_provider import EpubProvider
from app.services.core.observability import ApplicationError
from app.services.core.source_id import build_epub_source_id
from tests.helpers.content_publications import publications  # noqa: F401
from tests.integration.test_epub_managed_import import (
    activate,
    prepare_input,
    publication_scope,
)
from tests.helpers.library_runtime import library_database  # noqa: F401

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def managed_book(publications, tmp_path):
    files, sessions, ids, provider = publications
    source, _, identity, output = await prepare_input(publications, tmp_path)
    item_id = ids[1]
    async with sessions() as db:
        item = await get_source_item_content(db, item_id)
        item.detail_json = {
            **item.detail_json,
            "local_book_id": "local-book-alias",
            "book_id": "previous-provider-book-id",
            "filename": "original-book.epub",
            "storage_mode": "managed",
        }
        await db.commit()
    async with publication_scope(publications, source, identity, output) as candidate:
        publication_id = await activate(sessions, item_id, candidate)
        entries = tuple(candidate.index.entries)
    source.unlink()
    async with sessions() as db:
        item = await get_source_item_content(db, item_id)
        references = (
            item.item_id,
            *(
                item.detail_json[key]
                for key in (
                    "local_book_id",
                    "indexed_epub_book_id",
                    "book_id",
                    "epub_filename",
                    "filename",
                )
            ),
        )
        return SimpleNamespace(
            files=files,
            sessions=sessions,
            provider=provider,
            item_id=item_id,
            item_reference=item.item_id,
            references=references,
            filename=item.detail_json["epub_filename"],
            artifact_key=item.active_epub_artifact_key,
            publication_id=publication_id,
            entries=entries,
            source_ids=tuple(entry["source_id"] for entry in entries),
        )


async def persist_current_aliases(db, book, target, references):
    item = await get_source_item_content(db, book.item_id)
    aliases = item.detail_json.get("epub_unit_aliases")
    # Prove aliases separately so equivalent spans do not look like overlapping units.
    for reference in dict.fromkeys(references):
        requested = build_epub_source_id(reference, target["unit_index"])
        if requested == target["source_id"]:
            continue
        aliases = merge_epub_unit_alias_payload(
            aliases,
            build_epub_unit_alias_payload(
                [{**target, "source_id": requested}], list(book.entries)
            ),
        )
    item.detail_json = {**item.detail_json, "epub_unit_aliases": aliases}
    await db.commit()


async def persisted_state(db):
    result = []
    for model in (
        ContentSource,
        SourceItem,
        SourceItemUnit,
        LibraryEntry,
        ContentPublication,
        ContentPublicationResource,
        ContentPublicationUnit,
        ManagedObject,
        ManagedObjectPublication,
        ManagedObjectReference,
    ):
        table = model.__table__
        result.append(
            tuple(await db.execute(select(table).order_by(*table.primary_key)))
        )
    result.append(
        tuple(
            await db.execute(text("SELECT * FROM retained_learning ORDER BY user_id"))
        )
    )
    return result


@pytest.fixture
def sql_only(managed_book, monkeypatch):
    @asynccontextmanager
    async def check(db):
        before = await persisted_state(db)
        calls = list(managed_book.provider.calls)

        def forbidden(*args, **kwargs):
            raise AssertionError("alias resolution must perform only SQL reads")

        def select_only(_conn, _cursor, statement, _parameters, _context, _many):
            assert statement.lstrip().upper().startswith("SELECT"), statement

        engine = managed_book.sessions.kw["bind"].sync_engine
        with monkeypatch.context() as patch:
            for name in ("commit", "rollback", "flush"):
                patch.setattr(db, name, forbidden)
            for name in (
                "open",
                "read_bytes",
                "read_text",
                "iterdir",
                "glob",
                "rglob",
                "stat",
            ):
                patch.setattr(Path, name, forbidden)
            patch.setattr(EpubProvider, "__init__", forbidden)
            for name in (
                "list_books",
                "resolve_filename",
                "get_articles",
                "fetch_sync",
            ):
                patch.setattr(EpubProvider, name, forbidden)
            for name in ("materialize", "read_range", "publish"):
                patch.setattr(managed_book.files, name, forbidden)
            patch.setattr(managed_book.files.work, "run", forbidden)
            for name in ("read_range", "publish"):
                patch.setattr(managed_book.files.storage, name, forbidden)
            for name in (
                "ensure_local_book_epub",
                "materialize_local_book_epub_in_sessions",
                "_refresh_source_items_for_source",
            ):
                patch.setattr(source_subscription_service, name, forbidden)
            for name in (
                "prepare_epub_progress_metadata",
                "_parse_oversized_epub_metadata",
                "_resolve_too_large_local_epub_provider_unit_metadata",
            ):
                patch.setattr(content_progress_service, name, forbidden)
            event.listen(engine, "before_cursor_execute", select_only)
            try:
                yield
                assert not db.new and not db.dirty and not db.deleted
            finally:
                event.remove(engine, "before_cursor_execute", select_only)
        assert await persisted_state(db) == before
        assert managed_book.provider.calls == calls

    return check


async def assert_not_found(db, source_id):
    with pytest.raises(ApplicationError) as caught:
        await resolve_managed_epub_read(db, user_id="alice", source_id=source_id)
    assert caught.value.status_code == 404
    assert caught.value.headers == {"Cache-Control": "private, no-store"}


@pytest.mark.asyncio
async def test_exact_and_current_book_and_filename_aliases_bind_canonical_maps(
    managed_book,
    sql_only,
):
    book = managed_book
    target = book.entries[1]
    canonical = target["source_id"]
    async with book.sessions() as db:
        await persist_current_aliases(db, book, target, book.references)
        async with sql_only(db):
            exact = await resolve_indexed_epub_unit_resource(
                db, canonical, user_id="alice"
            )
            asset = await resolve_indexed_epub_asset_resource(
                db, canonical, user_id="alice"
            )
            assert isinstance(asset, IndexedEpubUnitIdentity)
            assert (
                asset.filename,
                asset.artifact_key,
                asset.chapter_index,
                asset.managed_item_id,
            ) == (
                exact.filename,
                exact.artifact_key,
                exact.chapter_index,
                exact.managed_item_id,
            )
            expected = await resolve_managed_epub_read(
                db, user_id="alice", source_id=canonical
            )
            assert expected.source_id == canonical
            assert expected.indexed.chapter_index == target["unit_index"]
            assert expected.chapter.publication_id == book.publication_id
            for reference in book.references:
                requested = build_epub_source_id(reference, target["unit_index"])
                admitted = await source_subscription_service.find_accessible_local_book_by_identity(
                    db, reference, user_id="alice"
                )
                assert admitted.id == book.item_id
                asset = await resolve_indexed_epub_asset_resource(
                    db, requested, user_id="alice"
                )
                assert asset.filename == book.filename
                assert asset.artifact_key == book.artifact_key
                assert asset.managed_item_id == book.item_id
                if requested != canonical:
                    assert isinstance(asset, IndexedEpubAssetResource)
                    assert not hasattr(asset, "chapter_index")
                    with pytest.raises(FrozenInstanceError):
                        asset.filename = "changed.epub"
                read = await resolve_managed_epub_read(
                    db, user_id="alice", source_id=requested
                )
                assert read == expected
                assert (
                    read.source_id == canonical
                )  # Never project a requested alias as codec identity.


@pytest.mark.asyncio
async def test_assets_need_book_admission_not_a_resolvable_chapter(
    managed_book, sql_only
):
    book = managed_book
    async with book.sessions() as db:
        async with sql_only(db):
            for requested in (
                build_epub_source_id(book.filename, 999),
                build_epub_source_id(book.item_reference, 0, unit_model_version=1),
                build_epub_source_id(book.item_reference, 0, unit_model_version=2),
            ):
                asset = await resolve_indexed_epub_asset_resource(
                    db, requested, user_id="alice"
                )
                assert isinstance(asset, IndexedEpubAssetResource)
                image = await resolve_epub_resource(
                    db, user_id="alice", indexed=asset, key="cover"
                )
                assert image.kind == "epub" and image.revision == book.artifact_key
                assert image.publication_id == book.publication_id
                await assert_not_found(db, requested)


@pytest.mark.asyncio
async def test_persisted_legacy_alias_wins_over_ordinal_without_writing_history(
    managed_book,
    sql_only,
):
    book = managed_book
    target = book.entries[1]
    legacy = build_epub_source_id(book.item_reference, 0, unit_model_version=2)
    old_entry = {**target, "source_id": legacy, "unit_index": 0}
    aliases = build_epub_unit_alias_payload([old_entry], list(book.entries))
    async with book.sessions() as db:
        item = await get_source_item_content(db, book.item_id)
        item.detail_json = {**item.detail_json, "epub_unit_aliases": aliases}
        await db.commit()
        async with sql_only(db):
            read = await resolve_managed_epub_read(
                db, user_id="alice", source_id=legacy
            )
            assert read.source_id == target["source_id"] != book.source_ids[0]
            assert read.indexed.chapter_index == target["unit_index"]
            # A recorded u2 mapping is not permission to guess any other old model.
            for version in (1, 3):
                await assert_not_found(
                    db,
                    build_epub_source_id(
                        book.item_reference, 0, unit_model_version=version
                    ),
                )


@pytest.mark.asyncio
async def test_live_admission_rejects_foreign_and_withdrawn_callers_even_after_warm_reads(
    managed_book,
    sql_only,
):
    book = managed_book
    requested_ids = (book.source_ids[0], build_epub_source_id(book.filename, 0))
    async with book.sessions() as db:
        await persist_current_aliases(db, book, book.entries[0], [book.filename])
        async with sql_only(db):
            for requested in requested_ids:
                assert await resolve_managed_epub_read(
                    db, user_id="alice", source_id=requested
                )
                assert (
                    await resolve_managed_epub_read(
                        db, user_id="bob", source_id=requested
                    )
                    is None
                )
                assert (
                    await resolve_indexed_epub_asset_resource(
                        db, requested, user_id="bob"
                    )
                    is None
                )
            assert (
                await source_subscription_service.find_accessible_local_book_by_identity(
                    db, book.filename, user_id="bob"
                )
                is None
            )
        await withdraw_content_entry(db, item_id=book.item_id, user_id="alice")
        await db.commit()
        async with sql_only(db):
            for requested in requested_ids:
                assert (
                    await resolve_managed_epub_read(
                        db, user_id="alice", source_id=requested
                    )
                    is None
                )
                assert (
                    await resolve_indexed_epub_asset_resource(
                        db, requested, user_id="alice"
                    )
                    is None
                )


@pytest.mark.asyncio
async def test_absent_malformed_and_non_epub_source_ids_do_not_enter_managed_reads(
    managed_book,
    sql_only,
):
    book = managed_book
    async with book.sessions() as db:
        async with sql_only(db):
            for source_id in (
                "",
                "not-a-source-id",
                "epub::0",
                f"epub:{book.item_reference}:no-index",
                f"epub:{book.item_reference}@u8:0:extra",
                f"epub:{book.item_reference}@u8:-1",
                f"pdf:{book.item_reference}:0",
                f"plain_text:{book.item_reference}:0",
                build_epub_source_id("not-in-the-library", 0),
            ):
                assert (
                    await resolve_indexed_epub_asset_resource(
                        db, source_id, user_id="alice"
                    )
                    is None
                )
                assert (
                    await resolve_managed_epub_read(
                        db, user_id="alice", source_id=source_id
                    )
                    is None
                )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "corruption", ["missing-artifact", "invalid-artifact", "missing-filename", "pdf"]
)
async def test_known_managed_incomplete_identity_never_invites_legacy_fallback(
    managed_book,
    sql_only,
    corruption,
):
    book = managed_book
    async with book.sessions() as db:
        item = await get_source_item_content(db, book.item_id)
        if corruption == "missing-artifact":
            item.active_epub_artifact_key = None
        elif corruption == "invalid-artifact":
            item.active_epub_artifact_key = "not-an-artifact"
        elif corruption == "missing-filename":
            item.detail_json = {
                k: v
                for k, v in item.detail_json.items()
                if k not in {"epub_filename", "filename"}
            }
        else:
            item.detail_json = {**item.detail_json, "source_format": "pdf"}
        await db.commit()
        async with sql_only(db):
            for requested in (
                book.source_ids[0],
                build_epub_source_id(book.item_reference, 0),
            ):
                with pytest.raises(ApplicationError) as caught:
                    await resolve_indexed_epub_asset_resource(
                        db, requested, user_id="alice"
                    )
                assert caught.value.code == "content.incomplete.publication"
                assert caught.value.status_code == 404
                await assert_not_found(db, requested)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "corruption",
    [
        "unit-inactive",
        "unit-revision",
        "publication-retired",
        "missing-package",
        "wrong-kind",
    ],
)
async def test_known_managed_missing_unit_or_publication_fails_closed(
    managed_book,
    sql_only,
    corruption,
):
    book = managed_book
    async with book.sessions() as db:
        unit = await db.scalar(
            select(SourceItemUnit)
            .where(SourceItemUnit.source_id == book.source_ids[0])
            .options(source_unit_content_options())
        )
        publication = await db.get(ContentPublication, book.publication_id)
        if corruption == "unit-inactive":
            unit.status = "inactive"
        elif corruption == "unit-revision":
            unit.detail_json = {**unit.detail_json, "artifact_key": "f" * 64}
        elif corruption == "publication-retired":
            publication.state = "retired"
        elif corruption == "wrong-kind":
            publication.kind = "pdf"
        else:
            resource = await db.scalar(
                select(ContentPublicationResource).where(
                    ContentPublicationResource.publication_id == book.publication_id,
                    ContentPublicationResource.resource_key == "package",
                )
            )
            await db.delete(resource)
        await db.commit()
        async with sql_only(db):
            for requested in (
                book.source_ids[0],
                build_epub_source_id(book.filename, 0),
            ):
                await assert_not_found(db, requested)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "unavailable", ["item", "source", "other-source", "plain_text"]
)
async def test_inactive_and_non_reading_epub_items_are_not_admitted(
    managed_book,
    sql_only,
    unavailable,
):
    book = managed_book
    async with book.sessions() as db:
        item = await get_source_item_content(db, book.item_id)
        source = await db.get(ContentSource, item.source_db_id)
        if unavailable == "item":
            item.status = "inactive"
        elif unavailable == "source":
            source.status = "inactive"
        elif unavailable == "other-source":
            source.source_id = "another:reading:source"
        else:
            item.detail_json = {
                **item.detail_json,
                "source_format": "plain_text",
                "owner_user_id": "alice",
            }
        await db.commit()
        async with sql_only(db):
            for requested in (
                book.source_ids[0],
                build_epub_source_id(book.filename, 0),
            ):
                assert (
                    await resolve_indexed_epub_asset_resource(
                        db, requested, user_id="alice"
                    )
                    is None
                )
                assert (
                    await resolve_managed_epub_read(
                        db, user_id="alice", source_id=requested
                    )
                    is None
                )


@pytest.mark.asyncio
async def test_non_managed_indexed_resources_still_belong_to_the_legacy_reader(
    managed_book, sql_only
):
    book = managed_book
    async with book.sessions() as db:
        item = await get_source_item_content(db, book.item_id)
        item.detail_json = {
            k: v for k, v in item.detail_json.items() if k != "storage_mode"
        }
        await db.commit()
        async with sql_only(db):
            for requested in (
                book.source_ids[0],
                build_epub_source_id(book.filename, 0),
            ):
                asset = await resolve_indexed_epub_asset_resource(
                    db, requested, user_id="alice"
                )
                assert (
                    asset.artifact_key == book.artifact_key
                    and asset.managed_item_id is None
                )
                assert (
                    await resolve_managed_epub_read(
                        db, user_id="alice", source_id=requested
                    )
                    is None
                )


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["withdraw", "replace-artifact"])
async def test_alias_to_map_handoff_rechecks_admission_and_active_identity(
    managed_book, monkeypatch, change
):
    book = managed_book
    resolve_metadata = content_progress_service.resolve_content_unit_progress_metadata
    alias_resolved = False

    async def resolve_then_change(db, **kwargs):
        nonlocal alias_resolved
        assert kwargs["indexed_only"] is True
        metadata = await resolve_metadata(db, **kwargs)
        alias_resolved = True
        # Inject a persisted change between two SQL phases, not a cached/fake map.
        if change == "withdraw":
            await withdraw_content_entry(db, item_id=book.item_id, user_id="alice")
        else:
            await db.execute(
                update(SourceItem)
                .where(SourceItem.id == book.item_id)
                .values(active_epub_artifact_key="f" * 64)
                .execution_options(synchronize_session=False)
            )
        return metadata

    monkeypatch.setattr(
        content_progress_service,
        "resolve_content_unit_progress_metadata",
        resolve_then_change,
    )
    async with book.sessions() as db:
        await persist_current_aliases(db, book, book.entries[0], [book.filename])
        with pytest.raises(ApplicationError) as caught:
            await resolve_managed_epub_read(
                db,
                user_id="alice",
                source_id=build_epub_source_id(book.filename, 0),
            )
        assert alias_resolved, "alias must resolve before the injected change"
        assert caught.value.status_code == (404 if change == "withdraw" else 409)
        assert caught.value.code == (
            "content.not.found" if change == "withdraw" else "content.revision.changed"
        )


@pytest.mark.asyncio
async def test_identity_snapshot_does_not_trust_a_warm_orm_row(managed_book, sql_only):
    book = managed_book
    async with book.sessions() as db:
        item = await db.get(SourceItem, book.item_id)
        # Simulate a newer persisted identity while this session retains its old ORM row.
        await db.execute(
            update(SourceItem)
            .where(SourceItem.id == item.id)
            .values(active_epub_artifact_key="not-an-artifact")
            .execution_options(synchronize_session=False)
        )
        await db.commit()
        assert item.active_epub_artifact_key == book.artifact_key
        async with sql_only(db):
            await assert_not_found(db, build_epub_source_id(book.filename, 0))
            await assert_not_found(db, book.source_ids[0])
