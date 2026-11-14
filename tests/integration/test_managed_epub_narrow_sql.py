# ruff: noqa: F811 -- shared parameterized SQL/publication fixtures
"""Narrow live reader SQL, not oversized chapter/projection acceptance."""

from contextlib import contextmanager
from dataclasses import FrozenInstanceError

import pytest
from sqlalchemy import delete, event, select, update
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.sql import operators, visitors
from sqlalchemy.sql.elements import Case, Label

from app.core.datetime_utils import utc_now
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import (
    ContentPublication,
    ContentPublicationResource,
)
from app.models.content.library_entry_orm import LibraryEntry
from app.services.content.core.content_payloads import (
    get_source_item_content,
    source_unit_content_options,
)
from app.services.content.index import content_index_query_service as index
from app.services.content.reading.epub_unit_migration import (
    build_epub_unit_alias_payload,
)
from app.services.content.reading.managed_epub_read import (
    recheck_managed_epub_read,
    resolve_managed_epub_read,
)
from app.services.content.subscription import (
    source_subscription_service as subscription,
)
from app.services.core.observability import ApplicationError
from app.services.core.source_id import build_epub_source_id
from tests.helpers.content_publications import publications  # noqa: F401
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book, sql_only  # noqa: F401

pytestmark = pytest.mark.integration

SENTINEL = "SENTINEL-UNNEEDED-READER-BODY-" * 40_000
IDENTITY_KEYS = {
    "local_book_id",
    "source_format",
    "storage_mode",
    "epub_filename",
    "filename",
}


@contextmanager
def narrow_selects(db, *, allow_titles=True):
    """Inspect actual executed SELECT projections, not just the returned DTO.

    JSON key expressions are allowed; the whole JSON column and other large
    columns are not. Compile those expressions on both dialects as well as
    exercising them on the real parameterized database.
    """
    queries = []
    allowed_columns = {
        "source_items": {"id", "item_type", "title", "active_epub_artifact_key"},
        "source_item_units": {"unit_index", "title"},
        "content_sources": {"source_id", "source_type"},
    }

    def inspect_select(_conn, _cursor, sql, _parameters, context, _many):
        assert sql.lstrip().upper().startswith("SELECT"), sql
        statement = context.compiled.statement
        for expression in visitors.iterate(statement):
            if getattr(
                expression, "operator", None
            ) is operators.json_getitem_op and expression.left.compare(
                SourceItem.__table__.c.detail_json
            ):
                # Exact resource revision guards retain their existing authority;
                # every identity predicate must use the small catalog instead.
                assert expression.right.value in {
                    "indexed_pdf_revision",
                    "document_revision",
                }
        columns = list(statement.selected_columns)
        queries.append(columns)
        for column in columns:
            expression = column.element if isinstance(column, Label) else column
            table = getattr(expression, "table", None)
            table_name = getattr(table, "name", None)
            if table_name in allowed_columns:
                assert expression.name in allowed_columns[table_name], str(expression)
                if not allow_titles:
                    assert expression.name != "title", str(expression)
            elif isinstance(expression, Case):
                assert column.name == "classification_sentence_count"
                assert len(expression.whens) == 1
                condition, value = expression.whens[0]
                assert value.left.compare(SourceItemUnit.__table__.c.detail_json)
                assert value.right.value == "sentence_count"
                assert "length" in str(condition)
                assert "active_epub_artifact_key" in str(condition)
            elif getattr(expression, "operator", None) is operators.json_getitem_op:
                assert expression.left.compare(
                    SourceItem.__table__.c.catalog_metadata_json
                )
                assert expression.right.value in IDENTITY_KEYS
            else:
                # Publication/resource owners return their small, exact map rows.
                assert table_name in {
                    "content_publications",
                    "content_publication_resources",
                    "managed_objects",
                }, str(expression)
            for dialect in (sqlite.dialect(), postgresql.dialect()):
                rendered = str(
                    expression.compile(
                        dialect=dialect, compile_kwargs={"literal_binds": True}
                    )
                )
                assert "SENTINEL" not in rendered
                assert rendered not in {
                    "source_items.detail_json",
                    "source_item_units.detail_json",
                    "content_sources.detail_json",
                }

    def forbid_hydration(_session, instance):
        assert not isinstance(instance, (SourceItem, SourceItemUnit, ContentSource))

    engine = db.bind.sync_engine
    event.listen(engine, "before_cursor_execute", inspect_select)
    event.listen(db.sync_session, "loaded_as_persistent", forbid_hydration)
    try:
        yield queries
    finally:
        event.remove(engine, "before_cursor_execute", inspect_select)
        event.remove(db.sync_session, "loaded_as_persistent", forbid_hydration)


async def add_book(db, source_db_id, reference, *, detail=None, user="alice"):
    item = SourceItem(
        source_db_id=source_db_id,
        item_id=reference,
        item_type="book",
        title=reference,
        status="active",
        active_epub_artifact_key="a" * 64,
        detail_json={
            "local_book_id": reference,
            "source_format": "epub",
            "filename": reference + ".epub",
            "storage_mode": "managed",
            **(detail or {}),
        },
    )
    db.add(item)
    await db.flush()
    db.add(LibraryEntry(user_id=user, source_item_id=item.id, status="active"))
    return item


@pytest.mark.asyncio
async def test_reader_selects_only_identity_keys_and_never_hydrates_unrelated_books(
    managed_book, sql_only, monkeypatch
):
    book = managed_book
    async with book.sessions() as db:
        item = await get_source_item_content(db, book.item_id)
        item.detail_json = {
            **item.detail_json,
            "epub_parse_report": {"diagnostics": SENTINEL},
            "toc": [{"body": SENTINEL}],
        }
        item.summary = item.title = SENTINEL
        units = list(
            await db.scalars(
                select(SourceItemUnit)
                .where(SourceItemUnit.source_item_id == item.id)
                .options(source_unit_content_options())
            )
        )
        for unit in units:
            unit.detail_json = {**unit.detail_json, "unused_body": SENTINEL}
            unit.preview = unit.title = SENTINEL
        for ordinal in range(6):
            other = await add_book(
                db,
                item.source_db_id,
                f"unrelated-{ordinal}",
                detail={"unused_body": SENTINEL},
            )
            other.summary = SENTINEL
        await db.commit()

    def no_broad_lookup(*args, **kwargs):
        raise AssertionError("reader must not hydrate the shelf or an ORM identity")

    monkeypatch.setattr(index, "_indexed_reading_matches", no_broad_lookup)
    monkeypatch.setattr(index, "resolve_indexed_epub_artifact_key", no_broad_lookup)
    monkeypatch.setattr(
        subscription, "find_accessible_local_book_by_identity", no_broad_lookup
    )
    async with book.sessions() as db:
        async with sql_only(db):
            with narrow_selects(db) as queries:
                exact = await index.resolve_indexed_epub_unit_resource(
                    db, book.source_ids[1], user_id="alice"
                )
                assert len(queries) == 1
                assert exact.managed_item_id == book.item_id
                assert exact.chapter_index == book.entries[1]["unit_index"]
                assert exact.filename == book.filename
                for reference in book.references:
                    snapshot = (
                        await subscription.find_accessible_local_book_identity_snapshot(
                            db, reference, user_id="alice"
                        )
                    )
                    assert snapshot.id == book.item_id
                    assert snapshot.active_epub_artifact_key == book.artifact_key
                    with pytest.raises(FrozenInstanceError):
                        snapshot.filename = "changed.epub"
                    asset = await index.resolve_indexed_epub_asset_resource(
                        db, build_epub_source_id(reference, 999), user_id="alice"
                    )
                    assert isinstance(asset, index.IndexedEpubAssetResource)
                    assert asset.managed_item_id == book.item_id
                    assert asset.filename == book.filename
                    assert not hasattr(asset, "chapter_index")
                read = await resolve_managed_epub_read(
                    db, user_id="alice", source_id=book.source_ids[1]
                )
                before_recheck = len(queries)
                assert (
                    await recheck_managed_epub_read(db, user_id="alice", read=read)
                    is None
                )
                assert len(queries) - before_recheck == 4
            with narrow_selects(db, allow_titles=False):
                read = await resolve_managed_epub_read(
                    db, user_id="alice", source_id=book.source_ids[0]
                )
                assert not hasattr(read.indexed, "source_title")
                assert not hasattr(read.indexed, "chapter_title")
                await recheck_managed_epub_read(db, user_id="alice", read=read)
                asset = await index.resolve_indexed_epub_asset_resource(
                    db, build_epub_source_id(book.filename, 999), user_id="alice"
                )
                assert asset.managed_item_id == book.item_id


@pytest.mark.asyncio
async def test_narrow_snapshot_keeps_the_existing_identity_ranking_and_filter_policy(
    managed_book, sql_only
):
    book = managed_book
    async with book.sessions() as db:
        source_db_id = await db.scalar(
            select(SourceItem.source_db_id).where(SourceItem.id == book.item_id)
        )
        # Equal-rank book/filename aliases use item ID order, NOT another newly
        # invented precedence among these three fields.
        candidates = []
        for key in (
            "filename",
            "epub_filename",
            "book_id",
            "indexed_epub_book_id",
            "local_book_id",
            "item_id",
        ):
            candidates.append(
                await add_book(
                    db,
                    source_db_id,
                    "collision" if key == "item_id" else f"candidate-{key}",
                    detail={} if key == "item_id" else {key: "collision"},
                )
            )
        await db.commit()
        expected_order = [candidates[i] for i in (5, 4, 3, 0, 1, 2)]
        for expected in expected_order:
            # The legacy/public ORM methods remain available for their callers.
            orm = await subscription.find_accessible_local_book_by_identity(
                db, "collision", user_id="alice"
            )
            assert orm.id == expected.id
            async with sql_only(db):
                with narrow_selects(db):
                    snapshot = (
                        await subscription.find_accessible_local_book_identity_snapshot(
                            db, "collision", user_id="alice"
                        )
                    )
                    assert snapshot.id == orm.id
                    assert (
                        await subscription.find_accessible_local_book_identity_snapshot(
                            db, "collision", user_id="bob"
                        )
                        is None
                    )
            expected.status = "inactive"
            await db.commit()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "key,value",
    [
        ("local_book_id", None),
        ("local_book_id", " \t "),
        ("local_book_id", 123),
        ("local_book_id", {"not": "a string"}),
        ("source_format", None),
        ("source_format", 123),
        ("source_format", " Plain_Text "),
    ],
)
async def test_projected_json_scalars_keep_classification_string_types(
    managed_book, sql_only, key, value
):
    book = managed_book
    async with book.sessions() as db:
        item = await get_source_item_content(db, book.item_id)
        item.detail_json = {**item.detail_json, key: value}
        await db.commit()
        assert (
            await subscription.find_accessible_local_book_by_identity(
                db, book.item_reference, user_id="alice"
            )
            is None
        )
        async with sql_only(db):
            with narrow_selects(db):
                assert (
                    await subscription.find_accessible_local_book_identity_snapshot(
                        db, book.item_reference, user_id="alice"
                    )
                    is None
                )
                for requested in (
                    book.source_ids[0],
                    build_epub_source_id(book.item_reference, 0),
                ):
                    assert (
                        await index.resolve_indexed_epub_asset_resource(
                            db, requested, user_id="alice"
                        )
                        is None
                    )


@pytest.mark.asyncio
@pytest.mark.parametrize("source_format", [" EPUB ", "mobi", "azw", "azw3"])
async def test_supported_format_and_filename_fallback_use_projected_values(
    managed_book, sql_only, source_format
):
    book = managed_book
    async with book.sessions() as db:
        item = await get_source_item_content(db, book.item_id)
        item.detail_json = {
            **item.detail_json,
            "source_format": source_format,
            "epub_filename": 123,  # Must not become the string "123" on PostgreSQL.
            "filename": "  original.epub  ",
        }
        await db.commit()
        async with sql_only(db):
            with narrow_selects(db):
                for requested in (
                    book.source_ids[0],
                    build_epub_source_id(book.item_reference, 0),
                ):
                    resource = await index.resolve_indexed_epub_asset_resource(
                        db, requested, user_id="alice"
                    )
                    assert resource.filename == "original.epub"
                    assert resource.managed_item_id == book.item_id


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change,status",
    [
        ("withdraw", 404),
        ("item-inactive", 404),
        ("source-inactive", 404),
        ("source-type", 404),
        ("plain-text", 404),
        ("not-managed", 404),
        ("artifact", 409),
        ("unit-inactive", 404),
        ("unit-source-id", 404),
        ("unit-index", 409),
        ("unit-revision", 404),
        ("unit-sentence-count", 409),
        ("unit-item", 404),
        ("publication-retired", 404),
        ("package-missing", 404),
    ],
)
async def test_recheck_is_fresh_with_warm_orm_rows_and_rejects_changed_admission(
    managed_book, sql_only, change, status
):
    book = managed_book
    async with book.sessions() as db:
        item = await get_source_item_content(db, book.item_id)
        source = await db.get(ContentSource, item.source_db_id)
        unit = await db.scalar(
            select(SourceItemUnit)
            .where(SourceItemUnit.source_id == book.source_ids[0])
            .options(source_unit_content_options())
        )
        publication = await db.get(ContentPublication, book.publication_id)
        read = await resolve_managed_epub_read(
            db, user_id="alice", source_id=unit.source_id
        )
        assert read.source_id == book.source_ids[0]
        if change == "withdraw":
            statement = (
                update(LibraryEntry)
                .where(
                    LibraryEntry.source_item_id == item.id,
                    LibraryEntry.user_id == "alice",
                )
                .values(status="removed", removed_at=utc_now())
            )
        elif change == "item-inactive":
            statement = (
                update(SourceItem)
                .where(SourceItem.id == item.id)
                .values(status="inactive")
            )
        elif change.startswith("source-"):
            values = (
                {"status": "inactive"}
                if change == "source-inactive"
                else {"source_type": "podcast"}
            )
            statement = (
                update(ContentSource)
                .where(ContentSource.id == source.id)
                .values(**values)
            )
        elif change in {"plain-text", "not-managed", "artifact"}:
            values = (
                {"active_epub_artifact_key": "f" * 64}
                if change == "artifact"
                else {
                    "detail_json": {
                        **item.detail_json,
                        **(
                            {"source_format": "plain_text"}
                            if change == "plain-text"
                            else {"storage_mode": "legacy"}
                        ),
                    }
                }
            )
            statement = (
                update(SourceItem).where(SourceItem.id == item.id).values(**values)
            )
        elif change.startswith("unit-"):
            if change == "unit-item":
                other = await add_book(db, source.id, "another-admitted-item")
                values = {"source_item_id": other.id}
            else:
                values = {
                    "unit-inactive": {"status": "inactive"},
                    "unit-source-id": {
                        "source_id": build_epub_source_id("replacement", 0)
                    },
                    "unit-index": {"unit_index": 999},
                    "unit-revision": {
                        "detail_json": {**unit.detail_json, "artifact_key": "f" * 64}
                    },
                    "unit-sentence-count": {
                        "detail_json": {**unit.detail_json, "sentence_count": 999}
                    },
                }[change]
            statement = (
                update(SourceItemUnit)
                .where(SourceItemUnit.id == unit.id)
                .values(**values)
            )
        elif change == "publication-retired":
            statement = (
                update(ContentPublication)
                .where(ContentPublication.id == publication.id)
                .values(state="retired")
            )
        else:
            statement = delete(ContentPublicationResource).where(
                ContentPublicationResource.publication_id == publication.id,
                ContentPublicationResource.resource_key == "package",
            )
        # Keep stale ORM objects alive while changing the actual database row.
        await db.execute(statement.execution_options(synchronize_session=False))
        await db.commit()
        assert item.status == source.status == unit.status == "active"
        assert item.active_epub_artifact_key == book.artifact_key
        assert unit.source_id == book.source_ids[0]
        assert unit.unit_index == 0
        assert publication.state == "active"
        async with sql_only(db):
            with narrow_selects(db):
                with pytest.raises(ApplicationError) as caught:
                    await recheck_managed_epub_read(db, user_id="alice", read=read)
                assert caught.value.status_code == status
                assert caught.value.headers == {"Cache-Control": "private, no-store"}
                assert (
                    caught.value.safe_message
                    == "This book is unavailable. Reopen it and try again."
                )
                if change in {
                    "withdraw",
                    "item-inactive",
                    "source-inactive",
                    "source-type",
                    "plain-text",
                }:
                    assert (
                        await subscription.find_accessible_local_book_identity_snapshot(
                            db, book.item_reference, user_id="alice"
                        )
                        is None
                    )
                elif change == "artifact":
                    current = await index.resolve_indexed_epub_asset_resource(
                        db,
                        build_epub_source_id(book.item_reference, 0),
                        user_id="alice",
                    )
                    assert current.artifact_key == "f" * 64


@pytest.mark.asyncio
async def test_recheck_uses_canonical_unit_not_a_remapped_alias_or_ordinal(
    managed_book, sql_only, monkeypatch
):
    book = managed_book
    target = book.entries[1]
    legacy = build_epub_source_id(book.item_reference, 0, unit_model_version=2)
    async with book.sessions() as db:
        item = await get_source_item_content(db, book.item_id)
        item.detail_json = {
            **item.detail_json,
            "epub_unit_aliases": build_epub_unit_alias_payload(
                [{**target, "source_id": legacy, "unit_index": 0}], list(book.entries)
            ),
        }
        await db.commit()
        async with sql_only(db):
            read = await resolve_managed_epub_read(
                db, user_id="alice", source_id=legacy
            )
            assert read.source_id == target["source_id"] != book.source_ids[0]
            for version in (1, 3):
                with pytest.raises(ApplicationError) as caught:
                    await resolve_managed_epub_read(
                        db,
                        user_id="alice",
                        source_id=build_epub_source_id(
                            book.item_reference, 0, unit_model_version=version
                        ),
                    )
                assert caught.value.status_code == 404
        item.detail_json = {**item.detail_json, "epub_unit_aliases": {}}
        await db.commit()

        def no_alias_resolution(*args, **kwargs):
            raise AssertionError("recheck must not rebind the admitted canonical read")

        monkeypatch.setattr(
            index, "resolve_indexed_epub_artifact_key", no_alias_resolution
        )
        monkeypatch.setattr(
            subscription,
            "find_accessible_local_book_identity_snapshot",
            no_alias_resolution,
        )
        async with sql_only(db):
            with narrow_selects(db):
                await recheck_managed_epub_read(db, user_id="alice", read=read)
                with pytest.raises(ApplicationError) as caught:
                    await recheck_managed_epub_read(db, user_id="bob", read=read)
                assert caught.value.status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize("outcome", ["found", "missing", "classification-error"])
async def test_alias_snapshot_cursor_is_batched_and_closed_on_every_exit(
    managed_book, monkeypatch, outcome
):
    book = managed_book
    async with book.sessions() as db:
        original = db.stream
        results = []

        async def capture(statement, *args, **kwargs):
            assert statement.get_execution_options()["yield_per"] == 16
            rows = await original(statement, *args, **kwargs)
            results.append(rows)
            return rows

        monkeypatch.setattr(db, "stream", capture)
        if outcome == "classification-error":

            def fail(*args, **kwargs):
                raise RuntimeError("injected classifier failure")

            monkeypatch.setattr(subscription, "is_instance_library_reading_book", fail)
            with pytest.raises(RuntimeError, match="injected classifier failure"):
                await subscription.find_accessible_local_book_identity_snapshot(
                    db, book.filename, user_id="alice"
                )
        else:
            found = await subscription.find_accessible_local_book_identity_snapshot(
                db, book.filename, user_id="bob" if outcome == "missing" else "alice"
            )
            assert (found is not None) == (outcome == "found")
        assert len(results) == 1 and results[0].closed


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "value,expected",
    [
        (0, 0),
        (7, 7),
        (None, None),
        (True, None),
        (7.0, None),
        ("7", None),
        (-1, None),
        (SENTINEL, None),
        ("\u0000" + SENTINEL, None),
        ({"body": SENTINEL}, None),
    ],
    ids=[
        "zero",
        "count",
        "null",
        "bool",
        "float",
        "text",
        "negative",
        "giant",
        "nul-giant",
        "object",
    ],
)
async def test_classification_fallback_count_is_small_typed_and_revision_bound(
    managed_book, monkeypatch, value, expected
):
    book = managed_book
    if (
        isinstance(value, str)
        and value.startswith("\u0000")
        and book.sessions.kw["bind"].dialect.name == "postgresql"
    ):
        pytest.skip(
            "PostgreSQL JSONB rejects U+0000 at the write boundary; this guard regression is SQLite-only"
        )
    async with book.sessions() as db:
        unit = await db.scalar(
            select(SourceItemUnit)
            .where(SourceItemUnit.source_id == book.source_ids[0])
            .options(source_unit_content_options())
        )
        unit.detail_json = {
            **unit.detail_json,
            "artifact_key": book.artifact_key,
            "sentence_count": value,
        }
        await db.commit()
        original_execute = db.execute

        async def inspect_returned_scalar(*args, **kwargs):
            frozen = (await original_execute(*args, **kwargs)).freeze()
            row = frozen().first()
            if isinstance(value, dict) or isinstance(value, str) and len(value) > 20:
                # Discarding a hydrated giant value in Python is too late: the
                # SELECT itself must return NULL, including a NUL-prefixed string.
                assert row.classification_sentence_count is None
            return frozen()

        monkeypatch.setattr(db, "execute", inspect_returned_scalar)
        # Enter SQLite's explicit transaction before SELECT inspection.
        await db.connection()
        with narrow_selects(db, allow_titles=False):
            identity = await index.resolve_indexed_epub_unit_identity(
                db, unit.source_id, user_id="alice"
            )
            assert identity.classification_sentence_count == expected
        unit.detail_json = {**unit.detail_json, "artifact_key": "f" * 64}
        await db.commit()
        await db.connection()
        with narrow_selects(db, allow_titles=False):
            identity = await index.resolve_indexed_epub_unit_identity(
                db, unit.source_id, user_id="alice"
            )
            assert identity.classification_sentence_count is None


@pytest.mark.asyncio
async def test_narrow_lookups_do_not_flush_dirty_or_pending_orm_state(
    managed_book, monkeypatch
):
    book = managed_book
    async with book.sessions() as db:
        item = await db.get(SourceItem, book.item_id)
        read = await resolve_managed_epub_read(
            db, user_id="alice", source_id=book.source_ids[0]
        )
        item.status = (
            "inactive"  # Unflushed local state must not replace SQL admission.
        )
        pending = SourceItem(
            source_db_id=item.source_db_id,
            item_id="pending",
            title="Pending",
            item_type="book",
        )
        db.add(pending)
        db.autoflush = True

        def no_flush(*args, **kwargs):
            raise AssertionError("a reader lookup must never flush caller-owned state")

        with monkeypatch.context() as patch:
            patch.setattr(db.sync_session, "flush", no_flush)
            with narrow_selects(db):
                assert await index.resolve_indexed_epub_unit_resource(
                    db, book.source_ids[0], user_id="alice"
                )
                assert await subscription.find_accessible_local_book_identity_snapshot(
                    db, book.item_reference, user_id="alice"
                )
                assert await index.resolve_indexed_epub_asset_resource(
                    db, build_epub_source_id(book.filename, 0), user_id="alice"
                )
                await recheck_managed_epub_read(db, user_id="alice", read=read)
        assert item in db.dirty and pending in db.new
        assert item.status == "inactive" and pending.id is None
        await db.rollback()
