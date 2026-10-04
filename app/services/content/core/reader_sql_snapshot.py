"""Byte-admitted SQL snapshots for reader-owned account decorations.

SQL JSON is returned as text, not driver-decoded containers. A size-only query
plans a reservation; the actual data statement independently gates every value
and row count against that reservation in its own snapshot. Concurrent growth
cannot turn a small preflight into unbounded hydration. No SQL session may cross
subsequent JSON decoding/normalization or file/provider work.

This is memory admission, not a disk-backed alternative for arbitrary large
account data. Both paths capture the complete raw selected result in one data
statement/session; the driver gate does not bound SQLite's native working memory.
Callers retain the reservation through projection/serialization and response
teardown; never insert these personal snapshots into shared caches.
"""

from array import array
import asyncio
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
import json
import traceback

from sqlalchemy import LargeBinary, Text, case, cast, func, select
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.sql.functions import FunctionElement
from sqlalchemy.types import BigInteger

from app.services.core.managed_storage import StorageError


def discard_reader_failure_frames(error: BaseException) -> None:
    """Release unwound payload references before retiring optional reservations.

    Use only when retiring request-owned failure data AFTER blocking work/inner
    resources have drained, including cancellation that will be re-raised. Worker
    Futures can retain traceback frames long after
    an exception was caught. Clearing only the outer local or suppressing context
    is insufficient; walk both explicit and implicit chains. Executing frames are
    left alone by clear_frames, so the current owner must also drop its own data.
    This deliberately does not change error propagation or cancel active work.
    """
    pending, seen = [error], set()
    while pending:
        current = pending.pop()
        if id(current) in seen:
            continue
        seen.add(id(current))
        traceback.clear_frames(current.__traceback__)
        for chained in (current.__cause__, current.__context__):
            if chained is not None:
                pending.append(chained)


class _Utf8Length(FunctionElement):
    type = BigInteger()
    inherit_cache = True


@compiles(_Utf8Length, "sqlite")
def _sqlite_length(element, compiler, **kw):
    # length(TEXT) stops at U+0000 on SQLite and counts characters, not UTF-8.
    value = next(iter(element.clauses))
    return compiler.process(func.length(cast(value, LargeBinary)), **kw)


@compiles(_Utf8Length, "postgresql")
def _postgres_length(element, compiler, **kw):
    value = next(iter(element.clauses))
    return compiler.process(func.octet_length(value), **kw)


class ReaderSqlAdmissionError(StorageError):
    """Preflight RAM refusal, before any payload reaches the driver.

    A caller with a bounded alternative may change its read plan on this error.
    Do not confuse it with a changed SQL snapshot, worker or provider failure.
    """


@dataclass(frozen=True)
class ReaderSqlRows:
    """Detached raw scalar rows. JSON columns are serialized SQL text."""

    rows: tuple[tuple, ...]
    json_columns: frozenset[int]

    def decode(self) -> tuple[tuple, ...]:
        """Blocking projection phase, only after the owning SQL session closes."""
        return tuple(_decode_reader_row(row, self.json_columns) for row in self.rows)


@dataclass(frozen=True)
class ReaderSqlTransportRows:
    """Complete raw scalar transport, with expansion admitted for only one row.

    No session, cursor or ORM entity is retained. The plan describes admission
    bounds, not necessarily actual sizes if the selected data shrank meanwhile.
    """

    rows: tuple[tuple, ...]
    json_columns: frozenset[int]
    planned_count: int
    planned_bytes: int
    planned_max_row_bytes: int

    @property
    def row_count(self) -> int:
        return len(self.rows)

    def iter_decoded(self) -> Iterator[tuple]:
        """Decode after session close; consume/drop each row before advancing.

        Callers must separately admit retained projection/output data. Collecting
        this iterator defeats the one-row expansion budget.
        """
        for row in self.rows:
            yield _decode_reader_row(row, self.json_columns)


def _decode_reader_row(row, json_columns) -> tuple:
    return tuple(
        json.loads(value) if index in json_columns and value is not None else value
        for index, value in enumerate(row)
    )


async def read_reader_rows(
    db,
    statement,
    *,
    read_cache,
    owners,
    json_columns=(),
    expansion=256,
) -> ReaderSqlRows:
    """Return all selected rows or a retryable capacity failure, never truncation.

    The input statement owns domain filters/order/limits. Every selected column
    must be a scalar, except explicitly named JSON positions converted to text.
    The conservative expansion charge includes containers, Unicode normalization,
    Pydantic projection and serialized output. NFKC can expand one three-byte
    Arabic ligature into 18 characters; one astral character widens every live
    string, including the second mastery-normalization pass. Keep that peak in
    the charge, not just JSON decoding or final output. It is a shared reservation,
    not a per-query cache or a configured supported-content size limit.
    """
    if type(expansion) is not int or expansion < 256:
        raise StorageError("storage.invalid_request")
    return await _read_reader_rows(
        db,
        statement,
        read_cache=read_cache,
        owners=owners,
        json_columns=json_columns,
        expansion=expansion,
    )


async def read_reader_control_rows(
    db, statement, *, read_cache, owners, json_columns=()
) -> ReaderSqlRows:
    """Admit detached controls that are decoded, not lexically normalized.

    The 96x profile covers raw driver strings/copies, JSON containers, Unicode
    widening, temporary resolver containers and retained identifiers. It must
    not be used for NFKC/casefold, Pydantic or content/output expansion; those
    still require read_reader_rows' >=256x profile or separate admission.
    Retain this charge until the decoder/resolver drains and its inputs retire;
    separately admit any result that outlives them. Domain filters and the
    independent data-statement count/byte fence are exactly the same.
    """
    return await _read_reader_rows(
        db,
        statement,
        read_cache=read_cache,
        owners=owners,
        json_columns=json_columns,
        expansion=96,
    )


async def _read_reader_rows(
    db, statement, *, read_cache, owners, json_columns, expansion
) -> ReaderSqlRows:
    json_columns = frozenset(json_columns)
    source, values, raw_bytes = _reader_sql_values(statement, json_columns)
    result = await db.execute(
        select(func.count(), func.coalesce(func.sum(raw_bytes), 0)).select_from(source)
    )
    try:
        planned = result.one()
        count, byte_count = int(planned[0]), int(planned[1])
    finally:
        result.close()
    # Count also bounds empty/null rows and duplicated count/size driver scalars.
    charge = 64 * 1024 + count * (1024 + len(values) * 256) + byte_count * expansion
    _reserve_reader_rows(read_cache, owners, charge)
    rows = await _read_guarded_rows(
        db, values, raw_bytes, count=count, byte_count=byte_count
    )
    return ReaderSqlRows(rows, json_columns)


async def read_reader_transport_rows(
    db,
    statement,
    *,
    read_cache,
    owners,
    json_columns=(),
    raw_only: bool = False,
) -> ReaderSqlTransportRows:
    """Admit raw SQL transport and, by default, one decoded/normalized row.

    Filters/order/limits belong to the input. Explicit JSON positions become
    text. Close SQL before passing detached values to a worker. ``raw_only`` is
    for an undecoded file spool; its caller must separately admit replay and
    normalization before decoding. Both modes retain the same SQL race guards.
    This is not an arbitrary-large-inventory fallback.
    """
    if type(raw_only) is not bool:
        raise StorageError("storage.invalid_request")
    json_columns = frozenset(json_columns)
    source, values, raw_bytes = _reader_sql_values(statement, json_columns)
    result = await db.execute(
        select(
            func.count(),
            func.coalesce(func.sum(raw_bytes), 0),
            func.coalesce(func.max(raw_bytes), 0),
        ).select_from(source)
    )
    try:
        planned = result.one()
        count, byte_count, max_row_bytes = (int(value) for value in planned)
    finally:
        result.close()
    # Raw transport stays live: 16x covers driver string widening/copies/containers.
    # A raw-only caller defers (rather than removes) decoded working admission.
    charge = (
        64 * 1024
        + count * (1024 + len(values) * 256)
        + byte_count * 16
        + (0 if raw_only else max_row_bytes * 256)
    )
    _reserve_reader_rows(read_cache, owners, charge)
    rows = await _read_guarded_rows(
        db,
        values,
        raw_bytes,
        count=count,
        byte_count=byte_count,
        max_row_bytes=max_row_bytes,
    )
    return ReaderSqlTransportRows(rows, json_columns, count, byte_count, max_row_bytes)


_INVENTORY_PAGE_ROWS = 128


class ReaderInventoryRows(Sequence):
    """Compact frozen integer pairs; slicing is a view, not another inventory.

    The producer alone mutates the backing array before publishing this view.
    Consumers admit any expanded page separately; ordinary iteration yields just
    one pair at a time. IDs/sizes are signed database BIGINT controls, not JSON.
    """

    __slots__ = ("_values", "_indices")

    def __init__(self, values: array, indices: range | None = None):
        self._values = values
        self._indices = indices if indices is not None else range(len(values) // 2)

    def __len__(self):
        return len(self._indices)

    def __getitem__(self, index):
        selected = self._indices[index]
        if isinstance(index, slice):
            return ReaderInventoryRows(self._values, selected)
        offset = selected * 2
        return self._values[offset], self._values[offset + 1]


@dataclass(frozen=True)
class ReaderSqlRowInventory:
    """Frozen membership and byte sizes; no payload or complete driver row list."""

    rows: ReaderInventoryRows
    planned_count: int
    planned_bytes: int
    planned_max_row_bytes: int
    captured_bytes: int
    captured_max_row_bytes: int


async def _close_inventory_cursor(result):
    # Repeated cancellation must not retire the inventory loan while its cursor
    # still owns driver buffers. The surrounding short phase owns the session.
    closing = asyncio.create_task(result.close())
    canceled = False
    while not closing.done():
        try:
            await asyncio.shield(closing)
        except asyncio.CancelledError:
            canceled = True
    closing.result()
    if canceled:
        raise asyncio.CancelledError


async def read_reader_row_inventory(
    db,
    statement,
    *,
    identity_column,
    order_by=(),
    read_cache,
    owners,
    json_columns=(),
) -> ReaderSqlRowInventory:
    """Capture frozen controls with bounded driver pages in one SQL snapshot.

    Only numeric metadata crosses the cursor; packing a page performs no JSON
    decoding, worker/file operation or provider wait. The session closes before
    replay. The compact inventory remains charged, including array reallocation;
    it is not an unlimited-inventory or database-native-memory guarantee.
    """
    json_columns = frozenset(json_columns)
    payload_count = len(tuple(statement.selected_columns))
    if not payload_count or not json_columns <= set(range(payload_count)):
        raise StorageError("storage.invalid_request")
    source = statement.add_columns(
        identity_column.label("inventory_identity"),
        func.row_number().over(order_by=tuple(order_by)).label("inventory_ordinal"),
    ).subquery()
    columns = tuple(source.c)
    values = tuple(
        cast(column, Text) if index in json_columns else column
        for index, column in enumerate(columns[:-1])
    )
    raw_bytes = sum(
        func.coalesce(_Utf8Length(cast(column, Text)), 0) for column in values
    )
    # Only numeric controls enter the shared relation. Materializing the domain
    # selection itself could spool every large JSON payload inside the database.
    controls = select(
        columns[-2].label("identity"),
        columns[-1].label("ordinal"),
        raw_bytes.label("raw_bytes"),
    ).cte()
    statistics = select(
        func.count().label("row_count"),
        func.coalesce(func.sum(controls.c.raw_bytes), 0).label("byte_count"),
        func.coalesce(func.max(controls.c.raw_bytes), 0).label("max_row_bytes"),
        func.count(func.distinct(controls.c.identity)).label("identity_count"),
    ).select_from(controls)
    result = await db.execute(statistics)
    try:
        count, byte_count, max_row_bytes, identities = (
            int(value) for value in result.one()
        )
    finally:
        result.close()
    if identities != count:
        raise StorageError("storage.invalid_request")
    page_rows = min(_INVENTORY_PAGE_ROWS, count + 1)
    # Two int64s take 16 bytes/row. 64 covers capacity growth and a simultaneous
    # old/new buffer during reallocation. Driver tuples/ints only occupy one page.
    _reserve_reader_rows(read_cache, owners, 64 * 1024 + page_rows * 1024 + count * 64)
    current = statistics.cte()
    identities_valid = current.c.identity_count == current.c.row_count
    fits = (
        (current.c.row_count <= count)
        & (current.c.byte_count <= byte_count)
        & (current.c.max_row_bytes <= max_row_bytes)
        & identities_valid
    )
    guarded = (
        select(
            fits.label("fits"),
            case((fits, controls.c.identity), else_=None),
            case((fits, controls.c.raw_bytes), else_=None),
            case((fits, controls.c.ordinal), else_=None),
            identities_valid.label("identities_valid"),
        )
        .select_from(controls.join(current, current.c.row_count >= 0))
        .order_by(controls.c.ordinal)
        .limit(count + 1)
    )
    result = await db.stream(guarded, execution_options={"yield_per": page_rows})
    packed = array("q")
    captured_bytes = captured_max = captured_count = 0
    previous_ordinal = 0
    try:
        async for page in result.partitions(page_rows):
            for row in page:
                if not row[4]:
                    raise StorageError("storage.invalid_request")
                if not row[0] or captured_count >= count:
                    raise StorageError("storage.busy", retryable=True)
                identity, size, ordinal = row[1:4]
                if (
                    type(identity) is not int
                    or not -(2**63) <= identity < 2**63
                    or type(size) is not int
                    or not 0 <= size < 2**63
                    or type(ordinal) is not int
                    or ordinal <= previous_ordinal
                ):
                    raise StorageError("storage.invalid_request")
                packed.append(identity)
                packed.append(size)
                captured_bytes += size
                captured_max = max(captured_max, size)
                captured_count += 1
                previous_ordinal = ordinal
        return ReaderSqlRowInventory(
            ReaderInventoryRows(packed),
            count,
            byte_count,
            max_row_bytes,
            captured_bytes,
            captured_max,
        )
    except BaseException as exc:
        packed = None
        discard_reader_failure_frames(exc)
        raise
    finally:
        await _close_inventory_cursor(result)


def _reader_sql_values(statement, json_columns):
    source = statement.subquery()
    columns = tuple(source.c)
    if not columns or not json_columns <= set(range(len(columns))):
        raise StorageError("storage.invalid_request")
    values = tuple(
        cast(column, Text) if index in json_columns else column
        for index, column in enumerate(columns)
    )
    raw_bytes = sum(
        func.coalesce(_Utf8Length(cast(column, Text)), 0) for column in values
    )
    return source, values, raw_bytes


def _reserve_reader_rows(read_cache, owners, charge):
    # Only preflight reserve refusal permits a caller to choose another read plan.
    try:
        owners.enter_context(read_cache.reserve(charge))
    except StorageError as exc:
        if exc.code == "storage.busy":
            raise ReaderSqlAdmissionError(exc.code, retryable=True) from None
        raise


async def _read_guarded_rows(
    db, values, raw_bytes, *, count, byte_count, max_row_bytes=None
) -> tuple[tuple, ...]:
    metrics = [
        func.count().over().label("row_count"),
        func.sum(raw_bytes).over().label("byte_count"),
    ]
    if max_row_bytes is not None:
        metrics.append(func.max(raw_bytes).over().label("max_row_bytes"))
    numbered = select(
        *(value.label(f"value_{index}") for index, value in enumerate(values)),
        *metrics,
    ).subquery()
    fits = (numbered.c.row_count <= count) & (numbered.c.byte_count <= byte_count)
    if max_row_bytes is not None:
        # A fixed count/sum does not bound expansion if bytes move between rows.
        fits &= numbered.c.max_row_bytes <= max_row_bytes
    # CASE prevents payload values reaching the driver on a preflight/data race.
    # LIMIT prevents an oversized rejected result's null/control rows doing so.
    guarded = select(
        fits.label("fits"),
        *(
            case((fits, numbered.c[f"value_{index}"]), else_=None)
            for index in range(len(values))
        ),
    ).limit(count + 1)
    result = await db.execute(guarded)
    try:
        rows = result.all()
        if len(rows) > count or any(not row[0] for row in rows):
            raise StorageError("storage.busy", retryable=True)
        return tuple(tuple(row[1:]) for row in rows)
    finally:
        result.close()
