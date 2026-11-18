# ruff: noqa: F811 -- shared real SQLite/PostgreSQL fixture
"""Lookup controls preserve resolution without hydrating migration diagnostics."""

import asyncio
from contextlib import AsyncExitStack, ExitStack
from copy import deepcopy
import json
import threading
import tracemalloc

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import Column, Integer, MetaData, Table, insert, select, update

from app.db.types import AppJSON
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.learning.learning_orm import VocabLearningLog
from app.services.content.core.content_bundle_overlay_service import (
    lookup_alias_statement,
    project_lookup_source_ids,
)
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.library_entries import (
    include_verified_item,
    remove_library_entry,
)
from app.services.content.core.reader_sql_snapshot import (
    ReaderSqlAdmissionError,
    read_reader_control_rows,
    read_reader_rows,
)
from app.services.content.reading import epub_state_read
from app.services.content.reading.epub_alias_projection import LookupAliasControls
from app.services.content.reading.epub_unit_migration import (
    EPUB_UNIT_ALIAS_DETAIL_KEY,
    EPUB_UNIT_ALIAS_SCHEMA_VERSION,
    build_epub_unit_alias_payload,
    merge_epub_unit_alias_payload,
    resolve_epub_unit_alias,
)
from app.services.core.managed_storage import StorageError
from app.services.core.storage_read_cache import StorageReadCache
from app.services.core.source_id import build_epub_source_id
from tests.helpers.content_publications import publications  # noqa: F401
from tests.integration.test_epub_prepared_read import prepared_book, assert_released  # noqa: F401
from tests.integration.test_epub_state_streaming import state_book  # noqa: F401
from tests.helpers.library_runtime import library_database, seed_runtime  # noqa: F401
from tests.integration.test_managed_epub_aliases import managed_book  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app
from tests.integration.test_reader_sql_transport import ObservedSql

pytestmark = pytest.mark.integration


def segment(target, start=0, end=10, new_start=0, total=100, **extra):
    return {
        "source_id": target,
        "old_start": start,
        "old_end": end,
        "new_start": new_start,
        "new_total": total,
        **extra,
    }


def resolved_identity(value):
    return (value.source_id, value.anchor_index, value.total) if value else None


def aliases():
    return {
        "schema_version": EPUB_UNIT_ALIAS_SCHEMA_VERSION,
        "unmapped_source_ids": ["withdrawn"],
        "aliases": {
            "old": {
                "default_source_id": "middle",
                "segments": [
                    segment(
                        "middle",
                        end=20,
                        new_start=50,
                        mapping_mode="proportional",
                        mapping_old_start=0,
                        mapping_old_end=20,
                        physical_sentence_start=10,
                        document_path="old.xhtml",
                    )
                ],
            },
            "middle": {
                "default_source_id": "wrong",
                "segments": [
                    segment("target", start=50, end=100, total=50),
                    segment("wrong", end=50, total=50),
                ],
            },
            "ordered": {
                "segments": [segment("target"), segment("wrong")],
            },
            "withdrawn": {"segments": [segment("target")]},
            "cycle-a": {"segments": [segment("cycle-b")]},
            "cycle-b": {"segments": [segment("cycle-a")]},
            "scalar": False,
            "empty": {"segments": [None, False, "not a mapping", [], {}]},
        },
        "stats": {"private_diagnostic": "ignored"},
    }


@pytest_asyncio.fixture(loop_scope="function")
async def alias_sql(library_database):
    engine, sessions = library_database
    table = Table(
        "reader_alias_controls",
        MetaData(),
        Column("id", Integer, primary_key=True),
        Column("payload", AppJSON),
    )
    async with engine.begin() as connection:
        await connection.run_sync(table.create)
    return engine, sessions, table


async def store(sessions, table, value):
    async with sessions() as db:
        await db.execute(
            insert(table).values(id=1, payload={EPUB_UNIT_ALIAS_DETAIL_KEY: value})
        )
        await db.commit()


def selection(table):
    return select(LookupAliasControls(table.c.payload[EPUB_UNIT_ALIAS_DETAIL_KEY]))


@pytest.mark.asyncio
async def test_sql_projection_preserves_chains_anchors_order_cycles_and_unmapped(
    alias_sql,
):
    _, sessions, table = alias_sql
    original = aliases()
    await store(sessions, table, original)
    async with sessions() as db:
        projected = await db.scalar(selection(table))
    assert set(projected) == {"schema_version", "unmapped_source_ids", "aliases"}
    assert "stats" not in projected
    assert "document_path" not in projected["aliases"]["old"]["segments"][0]
    for source_id in (*original["aliases"], "target", "unknown"):
        for anchor in (None, 0, 3, 19, 90):
            expected = resolve_epub_unit_alias(original, source_id, anchor)
            actual = resolve_epub_unit_alias(projected, source_id, anchor)
            assert resolved_identity(actual) == resolved_identity(expected)
        assert project_lookup_source_ids(
            ((projected,),), source_id
        ) == project_lookup_source_ids(((original,),), source_id)
    # Following default_source_id alone would incorrectly follow middle -> wrong.
    assert resolve_epub_unit_alias(projected, "old").source_id == "target"
    assert resolve_epub_unit_alias(projected, "ordered").source_id == "target"
    assert resolve_epub_unit_alias(projected, "withdrawn") is None
    assert resolve_epub_unit_alias(projected, "cycle-a") is None


@pytest.mark.asyncio
async def test_unused_giant_alias_fields_do_not_enter_reader_admission(alias_sql):
    engine, sessions, table = alias_sql
    original = aliases()
    unused = "診断🙂" * 100000
    original["stats"]["private_diagnostic"] = unused
    original["aliases"]["old"]["segments"][0]["document_path"] = unused
    original["aliases"]["old"]["unused"] = unused
    await store(sessions, table, original)
    cache = StorageReadCache(total_bytes=2 * 1024**2, retained_bytes=0)
    try:
        with ExitStack() as owners:
            async with sessions() as db:
                with pytest.raises(ReaderSqlAdmissionError):
                    await read_reader_rows(
                        db,
                        select(table.c.payload[EPUB_UNIT_ALIAS_DETAIL_KEY]),
                        read_cache=cache,
                        owners=owners,
                        json_columns=(0,),
                    )
            assert cache.used_bytes == 0
            async with sessions() as db:
                rows = await read_reader_rows(
                    db,
                    selection(table),
                    read_cache=cache,
                    owners=owners,
                    json_columns=(0,),
                )
            assert engine.pool.checkedout() == 0
            assert len(rows.rows[0][0].encode("utf-8")) < 5000
            assert unused not in rows.rows[0][0]
            assert project_lookup_source_ids(rows.decode(), "target") == {
                "target",
                "old",
                "ordered",
            }
            assert cache.used_bytes > 0
        assert cache.used_bytes == 0
    finally:
        await cache.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("value", [None, False, "not an object", [1, True, None]])
async def test_root_nonobjects_retain_exact_json_types(alias_sql, value):
    _, sessions, table = alias_sql
    await store(sessions, table, value)
    async with sessions() as db:
        assert await db.scalar(selection(table)) == value


@pytest.mark.asyncio
async def test_consumed_values_keep_boolean_object_array_and_null_types(alias_sql):
    _, sessions, table = alias_sql
    payload = aliases()
    values = [True, False, None, 1, "1", [False, {"source_id": 3}], {"strange": True}]
    for index, value in enumerate(values):
        payload["aliases"][str(index)] = {
            "default_source_id": value,
            "segments": [segment(value, mapping_mode=value)],
        }
    payload["aliases"]["array"] = values
    await store(sessions, table, payload)
    async with sessions() as db:
        projected = await db.scalar(selection(table))
    for index, expected in enumerate(values):
        value = projected["aliases"][str(index)]
        for actual in (
            value["default_source_id"],
            value["segments"][0]["source_id"],
            value["segments"][0]["mapping_mode"],
        ):
            assert json.dumps(actual, sort_keys=True) == json.dumps(
                expected, sort_keys=True
            )
    assert projected["aliases"]["array"] == values


@pytest.mark.asyncio
async def test_real_state_retains_alias_learning_without_large_diagnostic_transport(
    state_book, monkeypatch
):
    book = state_book
    legacy = build_epub_source_id(book.item_reference, 7, unit_model_version=2)
    payload = merge_epub_unit_alias_payload(
        build_epub_unit_alias_payload(
            [
                {
                    **book.entries[0],
                    "source_id": build_epub_source_id(book.filename, 0),
                }
            ],
            list(book.entries),
        ),
        build_epub_unit_alias_payload(
            [{**book.entries[0], "source_id": legacy, "unit_index": 7}],
            list(book.entries),
        ),
    )
    async with book.sessions() as db:
        item = await get_source_item_content(db, book.item_id)
        item.detail_json = {**item.detail_json, EPUB_UNIT_ALIAS_DETAIL_KEY: payload}
        db.add(
            VocabLearningLog(
                user_id="alice",
                source_type="epub",
                source_id=legacy,
                lookup_key="alias-learning",
                word="legacy lookup",
            )
        )
        await db.commit()
    assert legacy in project_lookup_source_ids(((payload,),), book.source_ids[0])
    statement = lookup_alias_statement(
        book.source_ids[0], user_id="alice", item_id=book.item_id
    )
    assert statement is not None, book.source_ids[0]
    async with book.sessions() as db:
        projected = await db.scalar(statement)
    assert legacy in project_lookup_source_ids(((projected,),), book.source_ids[0])
    async with AsyncClient(
        transport=ASGITransport(app=product_app(None, book.files, book.sessions)),
        base_url="http://test",
    ) as client:
        query = {"source_id": book.source_ids[0]}
        baseline = await client.get("/api/content/reading/state", params=query)
        assert baseline.status_code == 200, baseline.text
        assert baseline.json()["reader_bootstrap"]["lookup"]["count"] == 3
        assert "legacy lookup" in baseline.json()["study_highlights"]
        unused = "移行🙂" * 100000
        payload["stats"]["diagnostic"] = unused
        payload["aliases"][legacy]["segments"][0]["document_path"] = unused
        async with book.sessions() as db:
            item = await get_source_item_content(db, book.item_id)
            item.detail_json = {**item.detail_json, EPUB_UNIT_ALIAS_DETAIL_KEY: payload}
            await db.commit()
        await book.files.read_cache.aclose()
        book.files.read_cache = StorageReadCache(
            total_bytes=20 * 1024**2, retained_bytes=0
        )
        run = book.files.work.run

        async def checked_work(*args, **kwargs):
            assert book.sessions.kw["bind"].pool.checkedout() == 0
            return await run(*args, **kwargs)

        monkeypatch.setattr(book.files.work, "run", checked_work)
        result = await client.get("/api/content/reading/state", params=query)
        assert result.status_code == 200, result.text
        assert result.json() == baseline.json()
        assert unused not in result.text
        for alias in (legacy, build_epub_source_id(book.filename, 0)):
            requested = await client.get(
                "/api/content/reading/state", params={"source_id": alias}
            )
            assert requested.status_code == 200, requested.text
            assert requested.json() == {**baseline.json(), "requested_source_id": alias}
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


def large_aliases(target):
    # Roughly the 1,822-unit production graph that exceeded the lexical 256x
    # reservation. These identifiers/segments do not undergo NFKC/casefold.
    payload = aliases()
    payload["aliases"]["old"] = {"segments": [segment(target)]}
    payload["aliases"].update(
        {
            f"old-{index:04d}-" + "x" * 80: {"segments": [segment("unrelated")]}
            for index in range(1800)
        }
    )
    return payload


@pytest.mark.asyncio
async def test_control_profile_admits_large_graph_and_charges_decoding(alias_sql):
    engine, sessions, table = alias_sql
    payload = large_aliases("target")
    # Dense empty containers and wide strings also survive SQL as malformed
    # controls. Charge their real decode; never substitute a small valid model.
    payload["aliases"]["malformed"] = {"segments": [[], {}, ["🙂", "\ufdfa"]] * 300}
    expected = project_lookup_source_ids(((payload,),), "target")
    await store(sessions, table, payload)
    cache = StorageReadCache(total_bytes=64 * 1024**2, retained_bytes=0)
    try:
        with ExitStack() as owners:
            async with sessions() as db:
                with pytest.raises(ReaderSqlAdmissionError):
                    await read_reader_rows(
                        db,
                        selection(table),
                        read_cache=cache,
                        owners=owners,
                        json_columns=(0,),
                    )
            assert cache.used_bytes == 0
            tracemalloc.start()
            try:
                async with sessions() as db:
                    rows = await read_reader_control_rows(
                        db,
                        selection(table),
                        read_cache=cache,
                        owners=owners,
                        json_columns=(0,),
                    )
                assert engine.pool.checkedout() == 0
                assert project_lookup_source_ids(rows.decode(), "target") == expected
                _, peak = tracemalloc.get_traced_memory()
                assert peak < cache.used_bytes < 64 * 1024**2
            finally:
                tracemalloc.stop()
        assert cache.used_bytes == 0
    finally:
        await cache.aclose()


@pytest.mark.asyncio
async def test_large_graph_retires_before_study_without_losing_alias_learning(
    state_book, monkeypatch
):
    book = state_book
    payload = large_aliases(book.source_ids[0])
    async with book.sessions() as db:
        item = await get_source_item_content(db, book.item_id)
        item.detail_json = {**item.detail_json, EPUB_UNIT_ALIAS_DETAIL_KEY: payload}
        db.add(
            VocabLearningLog(
                user_id="alice",
                source_type="epub",
                source_id="old",
                lookup_key="historical-lookup",
                word="retained historical word",
            )
        )
        await db.commit()
    await book.files.read_cache.aclose()
    book.files.read_cache = StorageReadCache(total_bytes=64 * 1024**2, retained_bytes=0)
    original = epub_state_read._read_study

    async def checked_study(*args, **kwargs):
        # Only equivalent IDs, not the 50+ MiB graph reservation, survive.
        assert 0 < book.files.read_cache.used_bytes < 1024**2
        return await original(*args, **kwargs)

    monkeypatch.setattr(epub_state_read, "_read_study", checked_study)
    async with AsyncClient(
        transport=ASGITransport(app=product_app(None, book.files, book.sessions)),
        base_url="http://test",
    ) as client:
        result = await client.get(
            "/api/content/reading/state", params={"source_id": book.source_ids[0]}
        )
        assert result.status_code == 200, result.text
        assert "retained historical word" in result.json()["study_highlights"]
        assert result.json()["reader_bootstrap"]["lookup"]["count"] == 3
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
async def test_alias_decoder_cancellation_drains_before_releasing_charge(
    state_book, monkeypatch
):
    book = state_book
    started, release = threading.Event(), threading.Event()
    original = epub_state_read._project_lookup_ids

    def blocked(*args):
        assert book.sessions.kw["bind"].pool.checkedout() == 0
        started.set()
        assert release.wait(15)
        return original(*args)

    monkeypatch.setattr(epub_state_read, "_project_lookup_ids", blocked)

    async def read_ids():
        async with AsyncExitStack() as owners:
            await epub_state_read._read_lookup_ids(
                book.files,
                book.read,
                user_id="alice",
                session_factory=book.sessions,
                owners=owners,
            )

    task = asyncio.create_task(read_ids())
    try:
        assert await asyncio.to_thread(started.wait, 15)
        task.cancel()
        await asyncio.sleep(0)
        task.cancel()
        assert not task.done()
        assert book.files.read_cache.used_bytes > 0
        release.set()
        with pytest.raises(asyncio.CancelledError):
            await task
    finally:
        release.set()
        if not task.done():
            task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    assert book.files.read_cache.used_bytes == 0
    assert_released(book)


@pytest.mark.asyncio
async def test_exact_indexed_owner_rejects_colliding_foreign_and_inactive_aliases(
    library_database,
):
    engine, sessions = library_database
    foreign, owned, alternate = await seed_runtime(engine, sessions)
    current = build_epub_source_id("0123456789abcdef", 0)
    async with sessions() as db:
        for ordinal, item_id in enumerate((foreign, owned, alternate)):
            item = await db.get(SourceItem, item_id)
            item.active_epub_artifact_key = str(ordinal + 1) * 64
            item.detail_json = {
                "source_format": "epub",
                EPUB_UNIT_ALIAS_DETAIL_KEY: {
                    "schema_version": EPUB_UNIT_ALIAS_SCHEMA_VERSION,
                    "aliases": {f"legacy-{item_id}": {"segments": [segment(current)]}},
                    "unmapped_source_ids": [],
                },
            }
            db.add(
                SourceItemUnit(
                    source_item_id=item_id,
                    source_id=current,
                    source_type="epub",
                    unit_index=1,
                    title="Unit",
                    progress_unit="sentence",
                    status="active",
                )
            )
        await db.flush()
        for user, item_id in (("bob", foreign), ("alice", owned), ("alice", alternate)):
            await include_verified_item(db, user_id=user, item_id=item_id)
        await db.commit()

    async def lookup(user="alice", item_id=None):
        async with sessions() as db:
            return await db.scalar(
                lookup_alias_statement(current, user_id=user, item_id=item_id)
            )

    assert set((await lookup())["aliases"]) == {f"legacy-{owned}"}
    assert set((await lookup("bob"))["aliases"]) == {f"legacy-{foreign}"}
    assert set((await lookup(item_id=alternate))["aliases"]) == {f"legacy-{alternate}"}
    assert await lookup("mallory") is None
    assert await lookup("") is None
    assert await lookup(item_id=foreign) is None
    async with sessions() as db:
        await db.execute(
            update(SourceItemUnit)
            .where(SourceItemUnit.source_item_id == owned)
            .values(status="inactive")
        )
        await db.commit()
    assert await lookup(item_id=owned) is None
    assert set((await lookup())["aliases"]) == {f"legacy-{alternate}"}
    async with sessions() as db:
        await db.execute(
            update(SourceItem)
            .where(SourceItem.id == alternate)
            .values(status="inactive")
        )
        await db.execute(
            update(SourceItemUnit)
            .where(SourceItemUnit.source_item_id == owned)
            .values(status="active")
        )
        await remove_library_entry(db, user_id="alice", item_id=owned)
        await db.commit()
    assert await lookup() is None
    async with sessions() as db:
        await include_verified_item(db, user_id="alice", item_id=owned)
        await db.execute(update(ContentSource).values(status="inactive"))
        await db.commit()
    assert await lookup() is None
    assert engine.pool.checkedout() == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("reader", [read_reader_rows, read_reader_control_rows])
async def test_consumed_control_growth_still_fails_guard_and_releases_cursor(
    alias_sql, reader
):
    engine, sessions, table = alias_sql
    payload = aliases()
    await store(sessions, table, payload)

    async def grow():
        changed = deepcopy(payload)
        changed["aliases"]["old"]["default_source_id"] = "large" * 100000
        async with sessions() as db:
            await db.execute(
                update(table).values(payload={EPUB_UNIT_ALIAS_DETAIL_KEY: changed})
            )
            await db.commit()

    observed = ObservedSql(sessions, grow)
    cache = StorageReadCache(total_bytes=2 * 1024**2, retained_bytes=0)
    try:
        with ExitStack() as owners:
            with pytest.raises(StorageError) as caught:
                await reader(
                    observed,
                    selection(table),
                    read_cache=cache,
                    owners=owners,
                    json_columns=(0,),
                )
            assert type(caught.value) is StorageError
            assert caught.value.code == "storage.busy" and caught.value.retryable
            assert all(result.closed for result in observed.results)
            assert engine.pool.checkedout() == 0
        assert cache.used_bytes == 0
    finally:
        await cache.aclose()
