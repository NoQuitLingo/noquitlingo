"""Row-wise reduction of detached study snapshots into request-owned scratch.

Inputs are replayable detached rows or sealed request-owned raw spools. Their
caller admits raw transport and one expanded row; the final reduced overlay
needs its own RAM charge. No application SQL session crosses these operations.
An individually huge value/final result still needs separate admission.
"""

from contextlib import AsyncExitStack, asynccontextmanager, closing
from dataclasses import dataclass
import json
from pathlib import Path
import sqlite3

from app.services.content.core import content_bundle_overlay_service as overlays
from app.services.content.core.reader_sql_snapshot import discard_reader_failure_frames
from app.services.core.managed_storage import StorageError
from app.services.core.scratch_sqlite import ScratchHandles, sqlite_storage_error

_WORKING_RAM = (
    2 * 1024**2
)  # One 1 MiB SQLite page cache and fixed driver/control buffers.


def _json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _projected_rows(snapshots):
    # Each complete decoded record is temporary; never decode an entire selected
    # history. The original domain helpers retain malformed-data behavior too.
    for words, phrases in snapshots[0].iter_decoded():
        for identity in overlays.study_click_lexical_items(words, phrases):
            yield "highlight", identity.canonical_text
    for word, _ in snapshots[1].iter_decoded():
        if (text := overlays.project_lookup_word(word)) is not None:
            yield "lookup", text
    for row in snapshots[2].iter_decoded():
        yield "unclear", _json(overlays.project_unclear_record(row))


@dataclass(frozen=True)
class StudyScratchSizing:
    text_count: int
    text_bytes: int
    unclear_count: int
    unclear_bytes: int

    @property
    def disk_bytes(self):
        # Text and its uniqueness btree can each own overflow pages. Duplicate
        # input candidates deliberately over-reserve rather than grow unowned.
        return (
            64 * 1024
            + self.text_count * 512
            + self.text_bytes * 8
            + self.unclear_count * 512
            + self.unclear_bytes * 2
        )


def _measure(snapshots):
    counts = [0, 0, 0, 0]
    with closing(_projected_rows(snapshots)) as rows:
        for kind, value in rows:
            index = 2 if kind == "unclear" else 0
            counts[index] += 1
            counts[index + 1] += len(value.encode("utf-8"))
    return StudyScratchSizing(*counts)


@dataclass(frozen=True)
class StudyOutputSizing:
    highlight_count: int
    highlight_bytes: int
    unclear_count: int
    unclear_bytes: int
    lookup_count: int

    @property
    def memory_bytes(self):
        # Include the ordinary second mastery-normalization pass and final
        # Pydantic/state/bundle serialization, not merely retained Python text.
        return (
            64 * 1024
            + self.highlight_count * 1280
            + self.unclear_count * 2048
            + (self.highlight_bytes + self.unclear_bytes) * 256
        )


@dataclass(frozen=True)
class PreparedStudyProjection:
    path: Path
    sizing: StudyOutputSizing
    lookup_count_capped: bool


def _scalar(handles, statement):
    cursor = handles.own(handles.db.execute(statement))
    result = cursor.fetchone()
    handles.release(cursor)
    return result


def _output_sizing(handles):
    highlights, text_bytes, lookup_count = _scalar(
        handles,
        "SELECT count(*), coalesce(sum(length(CAST(token AS BLOB))), 0), coalesce(sum(looked_up), 0) FROM highlights",
    )
    unclear, unclear_bytes = _scalar(
        handles,
        "SELECT count(*), coalesce(sum(length(CAST(payload AS BLOB))), 0) FROM unclear",
    )
    return StudyOutputSizing(
        highlights, text_bytes, unclear, unclear_bytes, lookup_count
    )


def _write(path, snapshots, sizing):
    handles, created = ScratchHandles(), False
    try:
        with handles:
            creation = handles.own(path.open("xb"))
            created = True
            handles.release(creation)
            handles.db = handles.own(sqlite3.connect(path))
            for statement in (
                "PRAGMA page_size=4096",
                "PRAGMA journal_mode=OFF",
                "PRAGMA synchronous=OFF",
                "PRAGMA temp_store=FILE",
                "PRAGMA cache_size=-1024",
                "PRAGMA trusted_schema=OFF",
                f"PRAGMA max_page_count={sizing.disk_bytes // 4096}",
                "CREATE TABLE highlights(token TEXT NOT NULL PRIMARY KEY, looked_up INTEGER NOT NULL)",
                "CREATE TABLE unclear(ordinal INTEGER PRIMARY KEY, payload TEXT NOT NULL)",
            ):
                handles.execute(statement)
            counts = [0, 0, 0, 0]
            with closing(_projected_rows(snapshots)) as rows:
                for kind, value in rows:
                    index = 2 if kind == "unclear" else 0
                    counts[index] += 1
                    counts[index + 1] += len(value.encode("utf-8"))
                    if (
                        counts[0] > sizing.text_count
                        or counts[1] > sizing.text_bytes
                        or counts[2] > sizing.unclear_count
                        or counts[3] > sizing.unclear_bytes
                    ):
                        raise StorageError("storage.integrity_failed")
                    if kind == "unclear":
                        handles.execute(
                            "INSERT INTO unclear VALUES (?, ?)", (counts[2] - 1, value)
                        )
                    else:
                        handles.execute(
                            "INSERT INTO highlights VALUES (?, ?) ON CONFLICT(token) DO UPDATE SET looked_up=max(highlights.looked_up, excluded.looked_up)",
                            (value, int(kind == "lookup")),
                        )
            if StudyScratchSizing(*counts) != sizing:
                raise StorageError("storage.integrity_failed")
            handles.db.commit()
            result = _output_sizing(handles)
        return result
    except BaseException as exc:
        if created and not handles.handles:
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass  # Preserve the primary failure; workspace retains cleanup.
        if isinstance(exc, sqlite3.Error):
            raise sqlite_storage_error(exc) from None
        raise


def _load(projection):
    try:
        with ScratchHandles() as handles:
            handles.db = handles.own(
                sqlite3.connect(
                    projection.path.resolve().as_uri() + "?mode=ro", uri=True
                )
            )
            handles.execute("PRAGMA cache_size=-1024")
            handles.execute("PRAGMA trusted_schema=OFF")
            if _output_sizing(handles) != projection.sizing:
                raise StorageError("storage.integrity_failed")
            cursor = handles.own(
                handles.db.execute("SELECT token FROM highlights ORDER BY token")
            )
            highlights = [row[0] for row in cursor]
            handles.release(cursor)
            cursor = handles.own(
                handles.db.execute("SELECT payload FROM unclear ORDER BY ordinal")
            )
            unclear = [json.loads(row[0]) for row in cursor]
            handles.release(cursor)
            return {
                "study_highlights": highlights,
                "unclear_sentences": unclear,
                "lookup_count": projection.sizing.lookup_count,
                "lookup_count_capped": projection.lookup_count_capped,
            }
    except sqlite3.Error as exc:
        raise sqlite_storage_error(exc) from None


@asynccontextmanager
async def prepare_study_projection(files, snapshots, *, max_scan_rows=3000):
    """Release references to raw snapshots before yielding the private reduction.

    The caller must also drop raw snapshot references before releasing their
    transport/one-row reservations. Only scalar counts and the closed scratch
    database survive this preparation; no native handle crosses worker calls.
    """
    async with AsyncExitStack() as output:
        with files.read_cache.reserve(_WORKING_RAM):
            try:
                sizing = await files.work.run(_measure, snapshots)
                workspace = await output.enter_async_context(
                    files.workspaces.acquire(sizing.disk_bytes)
                )
                path = workspace.root / "study.sqlite"
                reduced = await files.work.run(_write, path, snapshots, sizing)
                capped = snapshots[1].row_count >= max_scan_rows
                snapshots = None
            except BaseException as exc:
                snapshots = None
                discard_reader_failure_frames(exc)
                raise
        yield PreparedStudyProjection(path, reduced, capped)


async def read_study_projection(files, projection, *, owners):
    """Final reduced output stays charged through response projection and send."""
    owners.enter_context(files.read_cache.reserve(projection.sizing.memory_bytes))
    with files.read_cache.reserve(_WORKING_RAM):
        try:
            return await files.work.run(_load, projection)
        except BaseException as exc:
            discard_reader_failure_frames(exc)
            raise
