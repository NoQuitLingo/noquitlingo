"""Bounded click-array capture, sealed against one complete SQL observation.

Pages are tentative until a single guarded streaming statement reproduces their
length-framed fingerprint. Same-size edits and ABA cannot publish a mixed row.
SQL phases do only bounded transport/hash bookkeeping; file/JSON work runs after
session close. This bounds Python transport, not database-native JSON memory or
arbitrarily large individual values.
"""

from contextlib import AsyncExitStack
from dataclasses import dataclass, field
import hashlib
import json
import struct

from sqlalchemy import (
    BigInteger,
    JSON,
    Text,
    case,
    cast,
    func,
    literal,
    select,
    true,
    union_all,
)

from app.core.db import open_async_session
from app.services.content.core.reader_sql_snapshot import (
    ReaderSqlAdmissionError,
    _Utf8Length,
    _close_inventory_cursor,
    discard_reader_failure_frames,
    read_reader_transport_rows,
)
from app.services.content.reading.managed_epub_read import recheck_managed_epub_read
from app.services.core.managed_storage import StorageError

_PAGE_ROWS = 1024
_PAGE_BYTES = 256 * 1024
_VALUE_BYTES = 64 * 1024
_CONTROL_RAM = 64 * 1024


def _changed():
    return StorageError("storage.busy", retryable=True)


def _queries(statement, identity, row_id, dialect):
    source = statement.where(identity == row_id).add_columns(identity).subquery()
    columns = tuple(source.c)
    if len(columns) != 3 or dialect not in ("sqlite", "postgresql"):
        raise StorageError("storage.invalid_request")
    row_controls = (
        select(
            func.count().label("row_count"),
            func.coalesce(
                func.sum(
                    sum(func.coalesce(_Utf8Length(cast(c, Text)), 0) for c in columns)
                ),
                0,
            ).label("original_bytes"),
        )
        .select_from(source)
        .cte()
    )
    parts = []
    for tag, column in enumerate(columns[:2]):
        kind = (
            func.json_type(column) if dialect == "sqlite" else func.json_typeof(column)
        )
        marker = case(
            (column.is_(None), "sql-null"),
            (kind == "null", "json-null"),
            (kind == "array", "array"),
            else_="invalid",
        )
        parts.append(
            select(
                literal(tag).label("tag"),
                literal(-1).label("ordinal"),
                marker.label("raw"),
            ).select_from(source)
        )
        if dialect == "sqlite":
            entries = func.json_each(
                case((kind == "array", column), else_="[]")
            ).table_valued("key", "value", "type")
            ordinal = cast(entries.c.key, BigInteger)
            raw = case(
                (entries.c.type == "null", "null"),
                (entries.c.type == "true", "true"),
                (entries.c.type == "false", "false"),
                (entries.c.type.in_(("array", "object")), entries.c.value),
                else_=func.json_quote(entries.c.value),
            )
        else:
            # These ORM columns are JSON, not JSONB. Preserve escaped NUL and
            # the JSON type's spelling rather than introducing a JSONB cast.
            entries = (
                func.json_array_elements(
                    case((kind == "array", column), else_=cast(literal("[]"), JSON))
                )
                .table_valued("value", with_ordinality="ordinal")
                .render_derived()
            )
            ordinal = entries.c.ordinal - 1
            raw = cast(entries.c.value, Text)
        parts.append(
            select(
                literal(tag).label("tag"),
                ordinal.label("ordinal"),
                cast(raw, Text).label("raw"),
            ).select_from(source.join(entries, true()))
        )
    values = union_all(*parts).cte()
    value_controls = (
        select(
            func.count().label("value_count"),
            func.coalesce(func.sum(_Utf8Length(values.c.raw)), 0).label("value_bytes"),
            func.coalesce(func.max(_Utf8Length(values.c.raw)), 0).label(
                "max_value_bytes"
            ),
        )
        .select_from(values)
        .cte()
    )
    controls = (
        select(*row_controls.c, *value_controls.c)
        .select_from(row_controls.join(value_controls, true()))
        .cte()
    )
    return values, controls


@dataclass(frozen=True)
class _Plan:
    count: int
    byte_count: int
    maximum: int


def _guarded(values, controls, plan, byte_ceiling):
    fits = (
        (controls.c.row_count == 1)
        & (controls.c.original_bytes <= byte_ceiling)
        & (controls.c.value_count == plan.count)
        & (controls.c.value_bytes <= plan.byte_count)
        & (controls.c.max_value_bytes <= plan.maximum)
    )
    return (
        select(
            fits.label("fits"),
            case((fits, values.c.tag), else_=None).label("tag"),
            case((fits, values.c.ordinal), else_=None).label("ordinal"),
            case((fits, values.c.raw), else_=None).label("raw"),
        )
        .select_from(values.join(controls, true()))
        .order_by(values.c.tag, values.c.ordinal)
    )


@dataclass
class _Capture:
    digest: object = field(default_factory=hashlib.sha256)
    previous: tuple[int, int] | None = None
    count: int = 0
    byte_count: int = 0
    frames: int = 0
    maximum_raw: int = 0
    maximum_frame: int = 0

    def observe(self, row):
        fits, tag, ordinal, raw = row
        if (
            not fits
            or type(tag) is not int
            or type(ordinal) is not int
            or not isinstance(raw, str)
        ):
            raise _changed()
        if self.previous is None:
            valid = (tag, ordinal) == (0, -1)
        else:
            before_tag, before_ordinal = self.previous
            valid = (tag == before_tag and ordinal == before_ordinal + 1) or (
                before_tag == 0 and (tag, ordinal) == (1, -1)
            )
        if not valid:
            raise _changed()
        if ordinal == -1 and raw not in ("sql-null", "json-null", "array"):
            raise StorageError("storage.integrity_failed")
        encoded = raw.encode("utf-8")
        if len(encoded) > _VALUE_BYTES:
            raise _changed()
        self.digest.update(struct.pack(">BqQ", tag, ordinal, len(encoded)))
        self.digest.update(encoded)
        self.previous = tag, ordinal
        self.count += 1
        self.byte_count += len(encoded)


def _append_array_page(source, records, captured):
    by_column = [[], []]
    # The generic guarded transport deliberately makes no outer row-order claim.
    # Membership is a bounded ordered SQL page; restore its order after SQL closes.
    for row in sorted(records.rows, key=lambda row: (row[1] or 0, row[2] or 0)):
        captured.observe(row)
        if row[2] >= 0:
            by_column[row[1]].append(row[3])
    with source.path.open("ab") as stream:
        for tag, values in enumerate(by_column):
            if not values:
                continue
            raw = "[" + ",".join(values) + "]"
            columns = [None, None]
            columns[tag] = raw
            encoded = (
                json.dumps(columns, ensure_ascii=False, separators=(",", ":")) + "\n"
            ).encode("utf-8")
            if (
                len(encoded) > source.maximum_frame_bytes
                or stream.tell() + len(encoded) > source.maximum_file_bytes
            ):
                raise _changed()
            stream.write(encoded)
            captured.frames += 1
            captured.maximum_raw = max(
                captured.maximum_raw, len(raw.encode("utf-8")) + 4
            )
            captured.maximum_frame = max(captured.maximum_frame, len(encoded))


async def _verify_array_row(
    files, read, guarded, plan, captured, *, user_id, session_factory
):
    # A small driver page also fits when one admitted element is unusually large.
    page_rows = min(128, max(1, _PAGE_BYTES // max(1, plan.maximum)))
    # SQLAlchemy's asyncpg server-side adapter fetches 50 rows whenever its
    # buffer is empty, even for fetchmany(1). The iterator's partition size is
    # not the driver's live-payload bound. This conservative lane covers both
    # adapters, capped by the independently limited statement's row count.
    driver_rows = min(plan.count + 1, max(50, page_rows))
    charge = _CONTROL_RAM + driver_rows * (2048 + plan.maximum * 16)
    observed = _Capture()
    with files.read_cache.reserve(charge):
        async with open_async_session(session_factory) as db:
            await recheck_managed_epub_read(db, user_id=user_id, read=read)
            result = await db.stream(
                guarded.limit(plan.count + 1),
                execution_options={"yield_per": page_rows},
            )
            page = row = None
            try:
                async for page in result.partitions(page_rows):
                    for row in page:
                        observed.observe(row)
                        if (
                            observed.count > plan.count
                            or observed.byte_count > plan.byte_count
                        ):
                            raise _changed()
                    page = row = None
            except BaseException as exc:
                page = row = None
                discard_reader_failure_frames(exc)
                raise
            finally:
                await _close_inventory_cursor(result)
    if (
        observed.count != captured.count
        or observed.byte_count != captured.byte_count
        or observed.digest.digest() != captured.digest.digest()
        or observed.previous is None
        or observed.previous[0] != 1
    ):
        raise _changed()


async def spool_click_array_row(
    files,
    read,
    statement,
    identity,
    row_id,
    byte_ceiling,
    source,
    *,
    user_id,
    session_factory,
):
    """Return physical frame sizing only after the entire logical row is sealed."""
    async with open_async_session(session_factory) as db:
        await recheck_managed_epub_read(db, user_id=user_id, read=read)
        values, controls = _queries(
            statement, identity, row_id, db.get_bind().dialect.name
        )
        result = await db.execute(select(controls))
        try:
            rows, original_bytes, count, byte_count, maximum = (
                int(v) for v in result.one()
            )
        finally:
            result.close()
    if rows != 1 or original_bytes > byte_ceiling or count < 2:
        raise _changed()
    if maximum > _VALUE_BYTES:
        raise ReaderSqlAdmissionError("storage.busy", retryable=True)
    plan = _Plan(count, byte_count, maximum)
    guarded = _guarded(values, controls, plan, byte_ceiling)
    captured = _Capture()
    offset = 0
    while offset < plan.count:
        count = min(_PAGE_ROWS, plan.count - offset)
        while True:
            records = None
            async with AsyncExitStack() as page:
                try:
                    async with open_async_session(session_factory) as db:
                        await recheck_managed_epub_read(db, user_id=user_id, read=read)
                        records = await read_reader_transport_rows(
                            db,
                            guarded.offset(offset).limit(count),
                            read_cache=files.read_cache,
                            owners=page,
                            raw_only=True,
                        )
                    if records.row_count != count:
                        raise _changed()
                    if records.planned_bytes > _PAGE_BYTES and count > 1:
                        records = None
                        count = max(1, count // 2)
                        continue
                    await files.work.run(_append_array_page, source, records, captured)
                    records = None
                except ReaderSqlAdmissionError as exc:
                    records = None
                    discard_reader_failure_frames(exc)
                    if count == 1:
                        raise
                    count = max(1, count // 2)
                    continue
                except BaseException as exc:
                    records = None
                    discard_reader_failure_frames(exc)
                    raise
            break
        offset += count
    if captured.count != plan.count or captured.byte_count > plan.byte_count:
        raise _changed()
    await _verify_array_row(
        files,
        read,
        guarded,
        plan,
        captured,
        user_id=user_id,
        session_factory=session_factory,
    )
    return captured.frames, captured.maximum_raw, captured.maximum_frame
