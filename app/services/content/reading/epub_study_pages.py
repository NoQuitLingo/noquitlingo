"""Demand-only history fallback: frozen membership, live guarded pages, private spool.

No SQL session crosses a worker/file operation. IDs and their byte ceilings are
captured once; updates may contribute values observed by different pages, not a
cross-page transaction snapshot. Missing/ineligible rows or oversized pages fail retryably.
The immutable request-owned spool makes both reduction passes see identical data.
Oversized click arrays use bounded element frames sealed against a complete SQL
observation before replay. Other raw rows and individual values retain admission;
clicked-word normalization runs in small measured batches. The reduced private
database survives into bounded mastery paging and streamed mandatory output.
"""

from contextlib import AsyncExitStack, asynccontextmanager
from dataclasses import dataclass, replace
import json
from pathlib import Path

from app.core.db import open_async_session
from app.models.orm import SentenceLearningRecord, VocabLearningLog
from app.services.content.core.reader_sql_snapshot import (
    ReaderSqlAdmissionError,
    discard_reader_failure_frames,
    read_reader_row_inventory,
    read_reader_transport_rows,
)
from app.services.content.reading.epub_study_array_pages import spool_click_array_row
from app.services.content.reading.epub_study_projection import (
    measure_study_input_working_bytes,
    prepare_study_projection,
)
from app.services.content.reading.managed_epub_read import recheck_managed_epub_read
from app.services.core.managed_storage import StorageError

_PAGE_ROWS = 128
# This chooses a read plan, not a supported-history or individual-value limit.
# Choose it before raw transport AND the subsequent 32x replay reservation.
_CLICK_ROW_BYTES = 64 * 1024
_JSON_COLUMNS = ((0, 1), (), (3,))
_IDENTITIES = (
    SentenceLearningRecord.id,
    VocabLearningLog.id,
    SentenceLearningRecord.id,
)
_ORDERING = (
    (SentenceLearningRecord.updated_at.desc(),),
    (VocabLearningLog.last_looked_up_at.desc(),),
    (),
)
# Outer framing escapes raw SQL JSON strings. This is a byte ceiling, not a
# decoded-object bound; replay separately owns normalization/driver expansion.
_FRAME_EXPANSION = 12
_CONTROL_RAM = 64 * 1024


def _changed():
    return StorageError("storage.busy", retryable=True)


@dataclass(frozen=True)
class StudySpoolRows:
    path: Path
    row_count: int
    column_count: int
    json_columns: tuple[int, ...]
    maximum_frame_bytes: int
    maximum_file_bytes: int
    frame_count: int | None = None  # Logical row_count remains frozen membership.

    def iter_decoded(self):
        # Each iterator closes even when the domain reducer raises halfway
        # through a malformed row. No native handle survives a worker call.
        with self.path.open("rb") as stream:
            consumed = 0
            frames = self.row_count if self.frame_count is None else self.frame_count
            for _ in range(frames):
                encoded = stream.readline(self.maximum_frame_bytes + 1)
                consumed += len(encoded)
                if (
                    not encoded.endswith(b"\n")
                    or len(encoded) > self.maximum_frame_bytes
                    or consumed > self.maximum_file_bytes
                ):
                    raise StorageError("storage.integrity_failed")
                row = json.loads(encoded)
                if not isinstance(row, list) or len(row) != self.column_count:
                    raise StorageError("storage.integrity_failed")
                yield tuple(
                    json.loads(value)
                    if index in self.json_columns and value is not None
                    else value
                    for index, value in enumerate(row)
                )
            if stream.read(1):
                raise StorageError("storage.integrity_failed")


def _create_spools(sources):
    for source in sources:
        with source.path.open("xb"):
            pass


def _append_page(source, transport, selected):
    by_id = {row[-1]: row[:-1] for row in transport.rows}
    expected = [row_id for row_id, _ in selected]
    if len(by_id) != len(transport.rows) or set(by_id) != set(expected):
        raise _changed()
    with source.path.open("ab") as stream:
        for row_id in expected:
            encoded = (
                json.dumps(by_id[row_id], ensure_ascii=False, separators=(",", ":"))
                + "\n"
            ).encode("utf-8")
            if (
                len(encoded) > source.maximum_frame_bytes
                or stream.tell() + len(encoded) > source.maximum_file_bytes
            ):
                raise _changed()
            stream.write(encoded)


async def _spool_selection(
    files,
    read,
    statement,
    identity,
    inventory,
    source,
    *,
    user_id,
    session_factory,
    split_clicks=False,
):
    offset = frame_count = maximum_row = maximum_frame = 0
    while offset < len(inventory.rows):
        row_id, size = inventory.rows[offset]
        if split_clicks and size > _CLICK_ROW_BYTES:
            frames, raw, encoded = await spool_click_array_row(
                files,
                read,
                statement,
                identity,
                row_id,
                size,
                source,
                user_id=user_id,
                session_factory=session_factory,
            )
            frame_count += frames
            maximum_row = max(maximum_row, raw)
            maximum_frame = max(maximum_frame, encoded)
            offset += 1
            continue
        count = min(_PAGE_ROWS, len(inventory.rows) - offset)
        if split_clicks:
            for index, (_, size) in enumerate(inventory.rows[offset : offset + count]):
                if size > _CLICK_ROW_BYTES:
                    count = index
                    break
        while True:
            selected = inventory.rows[offset : offset + count]
            records = None
            async with AsyncExitStack() as page:
                try:
                    async with open_async_session(session_factory) as db:
                        await recheck_managed_epub_read(db, user_id=user_id, read=read)
                        records = await read_reader_transport_rows(
                            db,
                            statement.add_columns(identity).where(
                                identity.in_(row_id for row_id, _ in selected)
                            ),
                            read_cache=files.read_cache,
                            owners=page,
                            json_columns=source.json_columns,
                            raw_only=True,
                        )
                    # Do not let changed pages outgrow the frozen raw-spool plan.
                    # Current SQL also guards its own preflight/data race before
                    # returning any payload to the driver.
                    if (
                        records.planned_count != len(selected)
                        or records.planned_bytes > sum(size for _, size in selected)
                        or records.planned_max_row_bytes
                        > max(size for _, size in selected)
                    ):
                        raise _changed()
                    await files.work.run(_append_page, source, records, selected)
                    records = None
                except ReaderSqlAdmissionError as exc:
                    records = None
                    discard_reader_failure_frames(exc)
                    if count == 1:
                        raise
                    count = max(1, count // 2)
                    continue
                except BaseException as exc:
                    # StorageWork drains started work even on repeated cancel.
                    # Retire hidden Future references before page charge reuse.
                    records = None
                    discard_reader_failure_frames(exc)
                    raise
            break
        raw = max(size for _, size in inventory.rows[offset : offset + count])
        frame_count += count
        maximum_row = max(maximum_row, raw)
        maximum_frame = max(maximum_frame, 1024 + raw * _FRAME_EXPANSION)
        offset += count
    return frame_count, maximum_row, maximum_frame


async def _capture_spools(
    files, read, statements, workspace_owner, *, user_id, session_factory
):
    inventories, inventory = [], None
    async with AsyncExitStack() as metadata:
        try:
            async with open_async_session(session_factory) as db:
                await recheck_managed_epub_read(db, user_id=user_id, read=read)
                for statement, identity, ordering, columns in zip(
                    statements, _IDENTITIES, _ORDERING, _JSON_COLUMNS, strict=True
                ):
                    inventories.append(
                        await read_reader_row_inventory(
                            db,
                            statement,
                            identity_column=identity,
                            order_by=ordering,
                            json_columns=columns,
                            read_cache=files.read_cache,
                            owners=metadata,
                        )
                    )
            ceilings = tuple(
                _CONTROL_RAM
                + len(inventory.rows) * 1024
                + inventory.captured_bytes * _FRAME_EXPANSION
                for inventory in inventories
            )
            workspace = await workspace_owner.enter_async_context(
                files.workspaces.acquire(sum(ceilings))
            )
            sources = tuple(
                StudySpoolRows(
                    workspace.root / f"study-{index}.jsonl",
                    len(inventory.rows),
                    len(statement.selected_columns),
                    columns,
                    1024 + inventory.captured_max_row_bytes * _FRAME_EXPANSION,
                    ceiling,
                )
                for index, (statement, inventory, columns, ceiling) in enumerate(
                    zip(statements, inventories, _JSON_COLUMNS, ceilings, strict=True)
                )
            )
            with files.read_cache.reserve(_CONTROL_RAM):
                await files.work.run(_create_spools, sources)
            sealed, maximum_row = [], 0
            for index, (statement, identity, inventory, source) in enumerate(
                zip(statements, _IDENTITIES, inventories, sources, strict=True)
            ):
                frame_count, raw, maximum_frame = await _spool_selection(
                    files,
                    read,
                    statement,
                    identity,
                    inventory,
                    source,
                    user_id=user_id,
                    session_factory=session_factory,
                    split_clicks=index == 0,
                )
                maximum_row = max(maximum_row, raw)
                sealed.append(
                    replace(
                        source,
                        frame_count=frame_count,
                        maximum_frame_bytes=maximum_frame,
                    )
                )
            return tuple(sealed), maximum_row
        except BaseException as exc:
            discard_reader_failure_frames(exc)
            raise
        finally:
            # Metadata charge retires only after the last worker/page drained.
            # Neither a failed Future nor this frame may keep its inventory.
            inventories = inventory = None


@asynccontextmanager
async def prepare_paged_study_projection(
    files, read, statements, *, learning_language, user_id, session_factory
):
    """Yield only the reduced private database, after raw inputs are retired."""
    async with AsyncExitStack() as reduced_owner:
        async with AsyncExitStack() as raw_owner:
            sources, maximum_row = await _capture_spools(
                files,
                read,
                statements,
                raw_owner,
                user_id=user_id,
                session_factory=session_factory,
            )
            # Outer framing + one decoded JSON row remain live while one small
            # lexical batch normalizes. Admit those lifetimes separately: a large
            # click array must not reserve all its Unicode expansions together.
            # No normalization runs during the sealed spool's sizing pass.
            with files.read_cache.reserve(_CONTROL_RAM + maximum_row * 32):
                try:
                    working_bytes = await files.work.run(
                        measure_study_input_working_bytes, sources
                    )
                    with files.read_cache.reserve(working_bytes):
                        prepared = await reduced_owner.enter_async_context(
                            prepare_study_projection(
                                files, sources, learning_language=learning_language
                            )
                        )
                except BaseException as exc:
                    discard_reader_failure_frames(exc)
                    raise
                finally:
                    sources = None
        yield prepared
