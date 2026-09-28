"""Byte-admitted SQL snapshots for reader-owned account decorations.

SQL JSON is returned as text, not driver-decoded containers. A size-only query
plans a reservation; the actual data statement independently gates every value
and row count against that reservation in its own snapshot. Concurrent growth
cannot turn a small preflight into unbounded hydration. No SQL session may cross
subsequent JSON decoding/normalization or file/provider work.

This is memory admission, not a disk-backed alternative for arbitrary large
account data. Callers retain the reservation through projection/serialization
and response teardown; never insert these personal snapshots into shared caches.
"""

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
        return tuple(
            tuple(
                json.loads(value)
                if index in self.json_columns and value is not None
                else value
                for index, value in enumerate(row)
            )
            for row in self.rows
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
    json_columns = frozenset(json_columns)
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
    planned = (
        await db.execute(
            select(func.count(), func.coalesce(func.sum(raw_bytes), 0)).select_from(
                source
            )
        )
    ).one()
    count, byte_count = int(planned[0]), int(planned[1])
    # Count also bounds empty/null rows and duplicated count/size driver scalars.
    charge = 64 * 1024 + count * (1024 + len(columns) * 256) + byte_count * expansion
    try:
        owners.enter_context(read_cache.reserve(charge))
    except StorageError as exc:
        if exc.code == "storage.busy":
            raise ReaderSqlAdmissionError(exc.code, retryable=True) from None
        raise

    numbered = select(
        *(value.label(f"value_{index}") for index, value in enumerate(values)),
        func.count().over().label("row_count"),
        func.sum(raw_bytes).over().label("byte_count"),
    ).subquery()
    fits = (numbered.c.row_count <= count) & (numbered.c.byte_count <= byte_count)
    # CASE prevents payload values reaching the driver on a preflight/data race.
    # LIMIT prevents an oversized rejected result's null/control rows doing so.
    guarded = select(
        fits.label("fits"),
        *(
            case((fits, numbered.c[f"value_{index}"]), else_=None)
            for index in range(len(columns))
        ),
    ).limit(count + 1)
    result = await db.execute(guarded)
    try:
        rows = result.all()
        if len(rows) > count or any(not row[0] for row in rows):
            raise StorageError("storage.busy", retryable=True)
        return ReaderSqlRows(tuple(tuple(row[1:]) for row in rows), json_columns)
    finally:
        result.close()
