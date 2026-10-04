# ruff: noqa: F811 -- shared PostgreSQL/SQLite fixture owner
"""Raw SQL transport admission and detached, one-row-at-a-time JSON expansion."""

import asyncio
from contextlib import ExitStack
from dataclasses import FrozenInstanceError
import gc
import json
import tracemalloc
import unicodedata
import weakref

import pytest
import pytest_asyncio
from sqlalchemy import (
    Column,
    Integer,
    JSON,
    MetaData,
    Table,
    Text,
    delete,
    insert,
    null,
    select,
    update,
)

from app.services.content.core.reader_sql_snapshot import (
    ReaderSqlAdmissionError,
    read_reader_rows,
    read_reader_transport_rows,
)
from app.services.core.managed_storage import StorageError
from app.services.core.storage_read_cache import StorageReadCache
from tests.integration.test_library_entries import library_database  # noqa: F401

pytestmark = pytest.mark.integration


class ObservedResult:
    """Inspect actual SQL return values and explicit cursor retirement."""

    def __init__(self, result):
        self.result = result
        self.delivered = None
        self.closed = False

    def one(self):
        self.delivered = self.result.one()
        return self.delivered

    def all(self):
        self.delivered = self.result.all()
        return self.delivered

    def close(self):
        self.closed = True
        self.result.close()


class ObservedSql:
    """Real short SQL phases, with an optional committed write between them."""

    def __init__(self, sessions, before_hydration=None):
        self.sessions = sessions
        self.before_hydration = before_hydration
        self.results = []

    async def execute(self, query):
        if len(self.results) == 1 and self.before_hydration is not None:
            await self.before_hydration()
        async with self.sessions() as db:
            result = ObservedResult(await db.execute(query))
        self.results.append(result)
        return result


@pytest_asyncio.fixture(loop_scope="function")
async def transport_db(library_database):
    engine, sessions = library_database
    table = Table(
        "reader_transport_values",
        MetaData(),
        Column("id", Integer, primary_key=True),
        Column("owner", Text),
        Column("label", Text),
        Column("payload", JSON),
    )
    async with engine.begin() as connection:
        await connection.run_sync(table.create)
    async with sessions() as db:
        await db.execute(
            insert(table),
            [
                {"id": 1, "owner": "alice", "label": "界🙂", "payload": ["A", "Ｂ"]},
                {
                    "id": 2,
                    "owner": "alice",
                    "label": "newest",
                    "payload": {"nested": [1, None]},
                },
                {
                    "id": 3,
                    "owner": "bob",
                    "label": "foreign" * 10000,
                    "payload": ["secret"],
                },
            ],
        )
        await db.commit()
    return engine, sessions, table


@pytest.mark.asyncio
@pytest.mark.parametrize("raw_only", [False, True])
async def test_transport_preserves_selection_and_reserves_raw_plus_one_row(
    transport_db,
    raw_only,
):
    engine, sessions, table = transport_db
    cache = StorageReadCache(total_bytes=2 * 1024**2, retained_bytes=0)
    statement = (
        select(table.c.id, table.c.label, table.c.payload)
        .where(table.c.owner == "alice")
        .order_by(table.c.id.desc())
        .limit(1)
    )
    try:
        with ExitStack() as owners:
            async with sessions() as db:
                transport = await read_reader_transport_rows(
                    db,
                    statement,
                    read_cache=cache,
                    owners=owners,
                    json_columns=(2,),
                    raw_only=raw_only,
                )
            assert engine.pool.checkedout() == 0
            assert transport.rows == ((2, "newest", '{"nested": [1, null]}'),)
            assert transport.json_columns == frozenset({2})
            assert transport.planned_count == 1
            assert transport.planned_bytes == transport.planned_max_row_bytes == 28
            assert cache.used_bytes == 74944 - (28 * 256 if raw_only else 0)
            # Raw spooling defers admission, never permits uncharged decoding.
            with cache.reserve(28 * 256 if raw_only else 0):
                assert tuple(transport.iter_decoded()) == (
                    (2, "newest", {"nested": [1, None]}),
                )
                assert json.loads(transport.rows[0][2]) == {"nested": [1, None]}
            assert not hasattr(transport, "decode")
            with pytest.raises(FrozenInstanceError):
                transport.planned_count = 2
        assert cache.used_bytes == 0
    finally:
        await cache.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("growth", ["text", "json", "count", "sum", "max"])
@pytest.mark.parametrize("raw_only", [False, True])
async def test_current_global_metrics_gate_every_payload_before_driver(
    transport_db, growth, raw_only
):
    _, sessions, table = transport_db
    async with sessions() as db:
        await db.execute(
            update(table)
            .where(table.c.owner == "alice")
            .values(label="abcd", payload=null())
        )
        if growth == "sum":
            await db.execute(update(table).where(table.c.id == 2).values(label="a"))
        await db.commit()
    cache = StorageReadCache(total_bytes=2 * 1024**2, retained_bytes=0)

    async def change_data():
        assert observed.results[0].closed
        assert cache.used_bytes > 0
        async with sessions() as db:
            if growth == "count":
                # Null rows change ONLY count, not sum or largest row size.
                await db.execute(
                    insert(table).values(payload=null()),
                    [
                        {"id": index + 10, "owner": "alice", "label": None}
                        for index in range(1000)
                    ],
                )
            elif growth == "max":
                # Move bytes to the LAST row: count/sum stay 2/8, max rises 4 -> 8.
                # Even the newly empty first row must have all payloads gated.
                await db.execute(update(table).where(table.c.id == 1).values(label=""))
                await db.execute(
                    update(table).where(table.c.id == 2).values(label="abcdefgh")
                )
            else:
                changes = {
                    "text": {"label": "giant界🙂" * 100000},
                    "json": {"payload": ["giant"] * 100000},
                    # Sum rises 5 -> 8 while count/max remain 2/4.
                    "sum": {"label": "abcd"},
                }
                await db.execute(
                    update(table).where(table.c.id == 2).values(**changes[growth])
                )
            await db.commit()

    observed = ObservedSql(sessions, change_data)
    statement = (
        select(table.c.label, table.c.payload)
        .where(table.c.owner == "alice")
        .order_by(table.c.id)
    )
    try:
        with ExitStack() as owners:
            with pytest.raises(StorageError) as error:
                await read_reader_transport_rows(
                    observed,
                    statement,
                    read_cache=cache,
                    owners=owners,
                    json_columns=(1,),
                    raw_only=raw_only,
                )
            assert type(error.value) is StorageError
            assert error.value.code == "storage.busy" and error.value.retryable
            assert len(observed.results) == 2
            plan, hydration = observed.results
            assert tuple(plan.delivered) == (2, 5 if growth == "sum" else 8, 4)
            assert len(hydration.delivered) == (3 if growth == "count" else 2)
            assert all(tuple(row) == (False, None, None) for row in hydration.delivered)
            assert plan.closed and hydration.closed
            assert cache.used_bytes > 0
        assert cache.used_bytes == 0
    finally:
        await cache.aclose()


@pytest.mark.asyncio
async def test_empty_plan_cannot_hydrate_a_new_null_row(transport_db):
    _, sessions, table = transport_db
    cache = StorageReadCache(total_bytes=64 * 1024, retained_bytes=0)

    async def add_row():
        async with sessions() as db:
            await db.execute(
                insert(table).values(id=4, owner="absent", label=None, payload=null())
            )
            await db.commit()

    observed = ObservedSql(sessions, add_row)
    try:
        with ExitStack() as owners:
            with pytest.raises(StorageError) as error:
                await read_reader_transport_rows(
                    observed,
                    select(table.c.label, table.c.payload).where(
                        table.c.owner == "absent"
                    ),
                    read_cache=cache,
                    owners=owners,
                    json_columns=(1,),
                )
            assert type(error.value) is StorageError
            assert error.value.code == "storage.busy" and error.value.retryable
            assert tuple(observed.results[0].delivered) == (0, 0, 0)
            assert [tuple(row) for row in observed.results[1].delivered] == [
                (False, None, None)
            ]
            assert all(result.closed for result in observed.results)
    finally:
        await cache.aclose()


@pytest.mark.asyncio
async def test_refusal_is_distinct_and_never_executes_payload_query(transport_db):
    _, sessions, table = transport_db
    cache = StorageReadCache(total_bytes=64 * 1024, retained_bytes=0)
    observed = ObservedSql(sessions)
    try:
        with ExitStack() as owners:
            with pytest.raises(ReaderSqlAdmissionError) as error:
                await read_reader_transport_rows(
                    observed,
                    select(table.c.payload).where(table.c.owner == "alice"),
                    read_cache=cache,
                    owners=owners,
                    json_columns=(0,),
                )
            assert error.value.code == "storage.busy" and error.value.retryable
            assert len(observed.results) == 1
            assert observed.results[0].closed
            assert cache.used_bytes == 0
    finally:
        await cache.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("shape", ["empty", "null", "empty-text"])
async def test_zero_bytes_still_reserve_row_containers(transport_db, shape):
    _, sessions, table = transport_db
    expected = ()
    if shape != "empty":
        label = None if shape == "null" else ""
        async with sessions() as db:
            await db.execute(
                update(table)
                .where(table.c.owner == "alice")
                .values(label=label, payload=null())
            )
            await db.commit()
        expected = ((label, None), (label, None))
    observed = ObservedSql(sessions)
    cache = StorageReadCache(total_bytes=128 * 1024, retained_bytes=0)
    try:
        with ExitStack() as owners:
            transport = await read_reader_transport_rows(
                observed,
                select(table.c.label, table.c.payload).where(
                    table.c.owner == ("absent" if shape == "empty" else "alice")
                ),
                read_cache=cache,
                owners=owners,
                json_columns=(1,),
            )
            assert transport.rows == tuple(transport.iter_decoded()) == expected
            assert transport.planned_count == len(expected)
            assert transport.planned_bytes == transport.planned_max_row_bytes == 0
            assert cache.used_bytes == (65536 if shape == "empty" else 68608)
            assert len(observed.results) == 2
            assert all(result.closed for result in observed.results)
        assert cache.used_bytes == 0
    finally:
        await cache.aclose()


@pytest.mark.asyncio
async def test_json_scalars_sql_null_and_unmarked_text_keep_existing_semantics(
    transport_db,
):
    _, sessions, table = transport_db
    payloads = [
        JSON.NULL,
        True,
        False,
        123,
        1.25,
        "界🙂\0",
        [None, "Ｂ"],
        {"nested": []},
    ]
    async with sessions() as db:
        await db.execute(delete(table))
        await db.execute(
            insert(table),
            [
                {"id": index, "label": '{"unchanged": true}', "payload": payload}
                for index, payload in enumerate(payloads)
            ],
        )
        await db.execute(insert(table).values(id=len(payloads), payload=null()))
        await db.commit()
    cache = StorageReadCache(total_bytes=1024**2, retained_bytes=0)
    try:
        with ExitStack() as owners:
            async with sessions() as db:
                transport = await read_reader_transport_rows(
                    db,
                    select(
                        table.c.label, table.c.payload, table.c.payload.label("again")
                    ).order_by(table.c.id),
                    read_cache=cache,
                    owners=owners,
                    json_columns=(1, 2),
                )
            expected = [None, *payloads[1:]]
            assert tuple(transport.iter_decoded()) == (
                *[('{"unchanged": true}', payload, payload) for payload in expected],
                (None, None, None),
            )
            assert transport.rows[0] == ('{"unchanged": true}', "null", "null")
            assert transport.rows[-1] == (None, None, None)
            assert all(isinstance(row[1], str) for row in transport.rows[:-1])
            byte_sizes = [
                sum(len(value.encode("utf-8")) for value in row if value is not None)
                for row in transport.rows
            ]
            assert transport.planned_bytes == sum(byte_sizes)
            assert transport.planned_max_row_bytes == max(byte_sizes)
    finally:
        await cache.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("nul", [False, True], ids=["unicode", "sqlite-nul"])
async def test_utf8_bytes_and_one_row_normalization_fit_admission(transport_db, nul):
    engine, sessions, table = transport_db
    if nul and engine.dialect.name != "sqlite":
        pytest.skip(
            "PostgreSQL TEXT disallows U+0000; escaped JSON NUL is covered separately"
        )
    label = ("\0" if nul else "") + "\ufdfa" * 20000 + "🙂"
    async with sessions() as db:
        await db.execute(update(table).where(table.c.id == 1).values(label=label))
        await db.commit()
    cache = StorageReadCache(total_bytes=20 * 1024**2, retained_bytes=0)

    def normalize(transport):
        assert engine.pool.checkedout() == 0
        for (value,) in transport.iter_decoded():
            normalized = unicodedata.normalize("NFKC", value).casefold()
            encoded = json.dumps(normalized, ensure_ascii=False).encode("utf-8")
            assert len(normalized) == 360001 + int(nul)
            assert len(encoded) > len(label.encode("utf-8"))

    tracemalloc.start()
    try:
        with ExitStack() as owners:
            async with sessions() as db:
                transport = await read_reader_transport_rows(
                    db,
                    select(table.c.label).where(table.c.id == 1),
                    read_cache=cache,
                    owners=owners,
                )
            assert transport.rows == ((label,),)
            assert (
                transport.planned_bytes
                == transport.planned_max_row_bytes
                == 60004 + int(nul)
            )
            assert cache.used_bytes == 16387904 + 272 * int(nul)
            await asyncio.to_thread(normalize, transport)
            # Python allocations only: SQL's driver gate does NOT bound SQLite-native RAM.
            _, peak = tracemalloc.get_traced_memory()
            assert peak < cache.used_bytes
        assert cache.used_bytes == 0
    finally:
        tracemalloc.stop()
        await cache.aclose()


@pytest.mark.asyncio
async def test_decoding_is_lazy_and_releases_each_row_without_gc(
    transport_db, monkeypatch
):
    engine, sessions, table = transport_db
    cache = StorageReadCache(total_bytes=1024**2, retained_bytes=0)
    try:
        with ExitStack() as owners:
            async with sessions() as db:
                transport = await read_reader_transport_rows(
                    db,
                    select(table.c.payload)
                    .where(table.c.owner == "alice")
                    .order_by(table.c.id),
                    read_cache=cache,
                    owners=owners,
                    json_columns=(0,),
                )
            session_ref = weakref.ref(db)
            del db
            assert session_ref() is None
            loads = json.loads
            decoded_refs = []

            class DecodedValue:
                def __init__(self, value):
                    self.value = value

            def tracked_loads(raw):
                assert engine.pool.checkedout() == 0
                assert all(ref() is None for ref in decoded_refs)
                value = DecodedValue(loads(raw))
                decoded_refs.append(weakref.ref(value))
                return value

            monkeypatch.setattr(json, "loads", tracked_loads)

            def consume(snapshot):
                was_enabled = gc.isenabled()
                gc.disable()
                try:
                    iterator = snapshot.iter_decoded()
                    assert not decoded_refs
                    row = next(iterator)
                    assert len(decoded_refs) == 1 and row[0].value == ["A", "Ｂ"]
                    del row
                    assert (
                        decoded_refs[0]() is None
                    )  # even while generator is suspended
                    row = next(iterator)
                    assert len(decoded_refs) == 2 and row[0].value == {
                        "nested": [1, None]
                    }
                    del row
                    assert decoded_refs[1]() is None
                    with pytest.raises(StopIteration):
                        next(iterator)
                finally:
                    if was_enabled:
                        gc.enable()

            await asyncio.to_thread(consume, transport)
        assert cache.used_bytes == 0
    finally:
        await cache.aclose()


@pytest.mark.asyncio
async def test_repetitive_history_fits_transport_but_not_aggregate_expansion(
    transport_db,
):
    engine, sessions, table = transport_db
    async with sessions() as db:
        await db.execute(delete(table))
        await db.execute(
            insert(table),
            [{"id": index, "payload": ["repeat word"] * 256} for index in range(512)],
        )
        await db.commit()
    statement = select(table.c.payload).order_by(table.c.id)
    cache = StorageReadCache(total_bytes=32 * 1024**2, retained_bytes=0)
    ordinary = ObservedSql(sessions)
    try:
        with ExitStack() as owners:
            with pytest.raises(ReaderSqlAdmissionError):
                await read_reader_rows(
                    ordinary,
                    statement,
                    read_cache=cache,
                    owners=owners,
                    json_columns=(0,),
                )
            assert len(ordinary.results) == 1 and ordinary.results[0].closed
            assert cache.used_bytes == 0

        def consume(transport):
            assert engine.pool.checkedout() == 0
            count = 0
            for row in transport.iter_decoded():
                assert len(row[0]) == 256
                for token in row[0]:
                    assert (
                        unicodedata.normalize("NFKC", token).casefold() == "repeat word"
                    )
                    count += 1
                del row
            return count

        tracemalloc.start()
        try:
            with ExitStack() as owners:
                async with sessions() as db:
                    transport = await read_reader_transport_rows(
                        db,
                        statement,
                        read_cache=cache,
                        owners=owners,
                        json_columns=(0,),
                    )
                assert transport.planned_count == 512
                assert transport.planned_bytes == 1966080
                assert transport.planned_max_row_bytes == 3840
                assert cache.used_bytes == 33161216
                assert await asyncio.to_thread(consume, transport) == 131072
                # Covers Python raw transport + a consuming worker, not native SQL memory.
                _, peak = tracemalloc.get_traced_memory()
                assert peak < cache.used_bytes
            assert cache.used_bytes == 0
        finally:
            tracemalloc.stop()
    finally:
        await cache.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("empty", [False, True])
async def test_shrinking_snapshot_keeps_planned_bounds_without_synthetic_rows(
    transport_db, empty
):
    _, sessions, table = transport_db
    cache = StorageReadCache(total_bytes=1024**2, retained_bytes=0)

    async def shrink():
        async with sessions() as db:
            if empty:
                await db.execute(delete(table))
            else:
                await db.execute(delete(table).where(table.c.id != 1))
                await db.execute(update(table).values(label="", payload=null()))
            await db.commit()

    observed = ObservedSql(sessions, shrink)
    try:
        with ExitStack() as owners:
            transport = await read_reader_transport_rows(
                observed,
                select(table.c.label, table.c.payload).where(table.c.owner == "alice"),
                read_cache=cache,
                owners=owners,
                json_columns=(1,),
            )
            assert transport.rows == (() if empty else (("", None),))
            assert transport.planned_count == 2
            assert (
                transport.planned_count,
                transport.planned_bytes,
                transport.planned_max_row_bytes,
            ) == tuple(observed.results[0].delivered)
            assert transport.planned_bytes > 0 and transport.planned_max_row_bytes > 0
            assert all(result.closed for result in observed.results)
    finally:
        await cache.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("stage", ["plan", "data", "fetch", "closed-cache"])
async def test_only_busy_preflight_reservation_is_an_admission_error(
    transport_db, stage
):
    _, sessions, table = transport_db
    cache = StorageReadCache(total_bytes=1024**2, retained_bytes=0)
    failure = StorageError("storage.busy", retryable=True)
    if stage == "closed-cache":
        await cache.aclose()

    class FailingSql(ObservedSql):
        async def execute(self, query):
            if (stage == "plan" and not self.results) or (
                stage == "data" and len(self.results) == 1
            ):
                raise failure
            result = await super().execute(query)
            if stage == "fetch" and len(self.results) == 2:

                def fail_fetch():
                    raise failure

                result.all = fail_fetch
            return result

    observed = FailingSql(sessions)
    try:
        with ExitStack() as owners:
            with pytest.raises(StorageError) as error:
                await read_reader_transport_rows(
                    observed,
                    select(table.c.label).where(table.c.owner == "alice"),
                    read_cache=cache,
                    owners=owners,
                )
            assert type(error.value) is StorageError
            if stage == "closed-cache":
                assert error.value.code == "storage.closed"
            else:
                assert error.value is failure
            assert (
                len(observed.results)
                == {"plan": 0, "data": 1, "fetch": 2, "closed-cache": 1}[stage]
            )
            assert all(result.closed for result in observed.results)
        assert cache.used_bytes == 0
    finally:
        await cache.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("invalid", ["no-columns", "negative-json", "past-last-json"])
async def test_invalid_transport_selection_is_rejected_before_sql(
    transport_db, invalid
):
    _, sessions, table = transport_db
    cache = StorageReadCache(total_bytes=1024**2, retained_bytes=0)
    observed = ObservedSql(sessions)
    try:
        with ExitStack() as owners:
            with pytest.raises(StorageError) as error:
                await read_reader_transport_rows(
                    observed,
                    select() if invalid == "no-columns" else select(table.c.payload),
                    read_cache=cache,
                    owners=owners,
                    json_columns={
                        "no-columns": (),
                        "negative-json": (-1,),
                        "past-last-json": (1,),
                    }[invalid],
                )
            assert type(error.value) is StorageError
            assert error.value.code == "storage.invalid_request"
            assert not observed.results and cache.used_bytes == 0
    finally:
        await cache.aclose()


@pytest.mark.asyncio
async def test_json_errors_occur_only_when_that_detached_row_is_consumed(transport_db):
    engine, sessions, table = transport_db
    async with sessions() as db:
        await db.execute(update(table).where(table.c.id == 1).values(label='["valid"]'))
        await db.execute(
            update(table).where(table.c.id == 2).values(label="invalid JSON")
        )
        await db.commit()
    cache = StorageReadCache(total_bytes=1024**2, retained_bytes=0)
    try:
        with ExitStack() as owners:
            async with sessions() as db:
                transport = await read_reader_transport_rows(
                    db,
                    select(table.c.label)
                    .where(table.c.owner == "alice")
                    .order_by(table.c.id),
                    read_cache=cache,
                    owners=owners,
                    json_columns=(0,),
                )
            assert engine.pool.checkedout() == 0
            iterator = transport.iter_decoded()
            assert next(iterator) == (["valid"],)
            with pytest.raises(json.JSONDecodeError):
                next(iterator)
            assert cache.used_bytes > 0
    finally:
        await cache.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("expansion", [255, True, 256.0, "256"])
async def test_ordinary_expansion_floor_remains_strict(transport_db, expansion):
    _, sessions, table = transport_db
    cache = StorageReadCache(total_bytes=1024**2, retained_bytes=0)
    observed = ObservedSql(sessions)
    try:
        with ExitStack() as owners:
            with pytest.raises(StorageError) as error:
                await read_reader_rows(
                    observed,
                    select(table.c.label),
                    read_cache=cache,
                    owners=owners,
                    expansion=expansion,
                )
            assert type(error.value) is StorageError
            assert error.value.code == "storage.invalid_request"
            assert not observed.results and cache.used_bytes == 0
    finally:
        await cache.aclose()


@pytest.mark.asyncio
async def test_ordinary_aggregate_charge_still_allows_byte_redistribution(transport_db):
    _, sessions, table = transport_db
    async with sessions() as db:
        await db.execute(
            update(table).where(table.c.owner == "alice").values(label="abcd")
        )
        await db.commit()
    cache = StorageReadCache(total_bytes=1024**2, retained_bytes=0)

    async def redistribute():
        async with sessions() as db:
            await db.execute(update(table).where(table.c.id == 1).values(label=""))
            await db.execute(
                update(table).where(table.c.id == 2).values(label="abcdefgh")
            )
            await db.commit()

    observed = ObservedSql(sessions, redistribute)
    try:
        with ExitStack() as owners:
            rows = await read_reader_rows(
                observed,
                select(table.c.label)
                .where(table.c.owner == "alice")
                .order_by(table.c.id),
                read_cache=cache,
                owners=owners,
                expansion=512,
            )
            assert rows.rows == rows.decode() == (("",), ("abcdefgh",))
            assert cache.used_bytes == 72192  # 65536 + 2*1280 + 8*512
            assert all(result.closed for result in observed.results)
    finally:
        await cache.aclose()
