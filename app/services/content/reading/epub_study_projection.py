"""Private study reduction, typed mastery pages and streamed mandatory arrays.

Raw inputs and individual values have byte admission; aggregate reduction and
output live in request-owned scratch. No application SQL or native SQLite handle
crosses a worker operation. Lookup facts are frozen before mastery exclusion.
"""

from contextlib import AsyncExitStack, asynccontextmanager, closing, contextmanager
from dataclasses import dataclass
from itertools import chain
import json
from pathlib import Path
import sqlite3

from app.models.content.reading_cache_schemas import ReadingUnclearSentence
from app.services.content.core import content_bundle_overlay_service as overlays
from app.services.content.core.reader_sql_snapshot import discard_reader_failure_frames
from app.services.content_providers.epub.span_json import Array
from app.services.core.managed_storage import StorageError
from app.services.core.scratch_sqlite import ScratchHandles, sqlite_storage_error
from app.services.learning.lexical_mastery_service import project_mastered_lexical_keys

_WORKING_RAM = 2 * 1024**2  # One 1 MiB SQLite cache plus fixed driver/control buffers.
_CLICK_BATCH_ROWS = 128
_CLICK_BATCH_BYTES = 16 * 1024


def _json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _lexical_bytes(value):
    return len(value.encode("utf-8")) if isinstance(value, str) else 0


def _click_batches(words, phrases):
    """Bound normalization, not accepted history. A large scalar stays intact.

    Per-batch deduplication is only a work optimization; the scratch primary key
    deduplicates across batches/records. Do not keep a whole row's normalized
    identities or a second, unbounded in-memory set.
    """
    batch, byte_count = [], 0
    for value in chain(words or (), phrases or ()):
        size = _lexical_bytes(value)
        if batch and (
            len(batch) == _CLICK_BATCH_ROWS or byte_count + size > _CLICK_BATCH_BYTES
        ):
            yield batch, byte_count
            batch, byte_count = [], 0
        batch.append(value)
        byte_count += size
    if batch:
        yield batch, byte_count


def measure_study_input_working_bytes(snapshots):
    """Measure before normalization, under the caller's decoded-row reservation.

    The sealed spool is replayed unchanged. Keep the existing conservative Unicode
    expansion for the largest actual batch, rather than the entire click array.
    Lookup words are individual scalars; unclear controls are not normalized.
    """
    maximum = 0
    for words, phrases in snapshots[0].iter_decoded():
        try:
            for _batch, size in _click_batches(words, phrases):
                maximum = max(maximum, size)
        finally:
            # A for-loop obtains the next row before rebinding its variables.
            # Retire this row/batch first, including ignored non-string values.
            words = phrases = _batch = None
    for word, _source in snapshots[1].iter_decoded():
        try:
            maximum = max(maximum, _lexical_bytes(word))
        finally:
            word = _source = None
    return 64 * 1024 + _CLICK_BATCH_ROWS * 1280 + maximum * 512


def _projected_rows(snapshots, learning_language):
    for words, phrases in snapshots[0].iter_decoded():
        try:
            for batch, _ in _click_batches(words, phrases):
                try:
                    for identity in overlays.study_click_lexical_items(
                        batch, (), learning_language
                    ):
                        yield "highlight", identity.canonical_text
                finally:
                    batch = identity = None
        finally:
            words = phrases = None
    for word, _source in snapshots[1].iter_decoded():
        try:
            if (
                text := overlays.project_lookup_word(word, learning_language)
            ) is not None:
                yield "lookup", text
        finally:
            word = _source = text = None
    for row in snapshots[2].iter_decoded():
        try:
            yield "unclear", _json(overlays.project_unclear_record(row))
        finally:
            row = None


def _candidate(value, learning_language):
    # Preserve the ordinary second normalization, including non-idempotent Unicode.
    keys = overlays.study_highlight_lexical_keys(
        {"study_highlights": [value]}, learning_language
    )
    return keys[0] if keys else (None, None)


@dataclass(frozen=True)
class StudyScratchSizing:
    text_count: int
    text_bytes: int
    unclear_count: int
    unclear_bytes: int
    canonical_bytes: int

    @property
    def disk_bytes(self):
        # Original token PK, second-pass columns and covering index. Duplicate
        # candidates over-reserve; no unowned index growth during mastery writes.
        return (
            64 * 1024
            + self.text_count * 1024
            + (self.text_bytes + self.canonical_bytes) * 8
            + self.unclear_count * 512
            + self.unclear_bytes * 2
        )


def _measured_row(counts, kind, value, key):
    index = 2 if kind == "unclear" else 0
    counts[index] += 1
    counts[index + 1] += len(value.encode("utf-8"))
    if key[1] is not None:
        counts[4] += len(key[1].encode("utf-8"))


def _measure(snapshots, learning_language=overlays.DEFAULT_LEARNING_LANGUAGE):
    counts = [0] * 5
    with closing(_projected_rows(snapshots, learning_language)) as rows:
        for kind, value in rows:
            _measured_row(
                counts,
                kind,
                value,
                (None, None)
                if kind == "unclear"
                else _candidate(value, learning_language),
            )
    return StudyScratchSizing(*counts)


@dataclass(frozen=True)
class StudyOutputSizing:
    highlight_count: int
    highlight_bytes: int
    unclear_count: int
    unclear_bytes: int
    lookup_count: int
    canonical_bytes: int
    max_text_bytes: int
    max_unclear_bytes: int

    @property
    def working_bytes(self):
        # Only one value is decoded/validated/encoded at a time. This is not a
        # contract for an arbitrary giant individual lexical/unclear value.
        return (
            _WORKING_RAM
            + 64 * 1024
            + max(self.max_text_bytes, self.max_unclear_bytes) * 256
        )

    @property
    def output_bytes(self):
        # JSON escaping can expand each input byte sixfold. Row framing includes
        # a possible integer lookup index per highlight and Pydantic scalar spelling.
        return (
            64 * 1024
            + 6 * (self.canonical_bytes + self.unclear_bytes)
            + 128 * (self.highlight_count + self.unclear_count)
        )


@dataclass(frozen=True)
class PreparedStudyProjection:
    path: Path
    sizing: StudyOutputSizing
    lookup_count_capped: bool


@contextmanager
def _database(projection, *, writable=False):
    try:
        with ScratchHandles() as handles:
            handles.db = handles.own(
                sqlite3.connect(
                    projection.path.resolve().as_uri()
                    + ("?mode=rw" if writable else "?mode=ro"),
                    uri=True,
                )
            )
            handles.execute("PRAGMA cache_size=-1024")
            handles.execute("PRAGMA trusted_schema=OFF")
            if writable:
                handles.execute("PRAGMA journal_mode=OFF")
                handles.execute("PRAGMA synchronous=OFF")
            yield handles
    except sqlite3.Error as exc:
        raise sqlite_storage_error(exc) from None


def _scalar(handles, statement, parameters=()):
    cursor = handles.own(handles.db.execute(statement, parameters))
    result = cursor.fetchone()
    handles.release(cursor)
    return result


def _output_sizing(handles):
    highlights, text_bytes, lookup_count, canonical_bytes, maximum_text = _scalar(
        handles,
        "SELECT count(*), coalesce(sum(length(CAST(token AS BLOB))), 0), coalesce(sum(looked_up), 0), coalesce(sum(length(CAST(canonical_text AS BLOB))), 0), coalesce(max(length(CAST(canonical_text AS BLOB))), 0) FROM highlights",
    )
    unclear, unclear_bytes, maximum_unclear = _scalar(
        handles,
        "SELECT count(*), coalesce(sum(length(CAST(payload AS BLOB))), 0), coalesce(max(length(CAST(payload AS BLOB))), 0) FROM unclear",
    )
    return StudyOutputSizing(
        highlights,
        text_bytes,
        unclear,
        unclear_bytes,
        lookup_count,
        canonical_bytes,
        maximum_text,
        maximum_unclear,
    )


def _write(
    path, snapshots, sizing, learning_language=overlays.DEFAULT_LEARNING_LANGUAGE
):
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
                "CREATE TABLE highlights(token TEXT NOT NULL PRIMARY KEY, looked_up INTEGER NOT NULL, canonical_type TEXT, canonical_text TEXT, mastered INTEGER NOT NULL DEFAULT 0)",
                "CREATE INDEX candidate_order ON highlights(canonical_text, canonical_type)",
                "CREATE TABLE unclear(ordinal INTEGER PRIMARY KEY, payload TEXT NOT NULL)",
            ):
                handles.execute(statement)
            counts = [0] * 5
            with closing(_projected_rows(snapshots, learning_language)) as rows:
                for kind, value in rows:
                    key = (
                        (None, None)
                        if kind == "unclear"
                        else _candidate(value, learning_language)
                    )
                    _measured_row(counts, kind, value, key)
                    if any(
                        current > planned
                        for current, planned in zip(
                            counts,
                            (
                                sizing.text_count,
                                sizing.text_bytes,
                                sizing.unclear_count,
                                sizing.unclear_bytes,
                                sizing.canonical_bytes,
                            ),
                            strict=True,
                        )
                    ):
                        raise StorageError("storage.integrity_failed")
                    if kind == "unclear":
                        handles.execute(
                            "INSERT INTO unclear VALUES (?, ?)", (counts[2] - 1, value)
                        )
                    else:
                        handles.execute(
                            "INSERT INTO highlights(token, looked_up, canonical_type, canonical_text) VALUES (?, ?, ?, ?) ON CONFLICT(token) DO UPDATE SET looked_up=max(highlights.looked_up, excluded.looked_up)",
                            (value, int(kind == "lookup"), *key),
                        )
            if StudyScratchSizing(*counts) != sizing:
                raise StorageError("storage.integrity_failed")
            handles.db.commit()
            return _output_sizing(handles)
    except BaseException as exc:
        if created and not handles.handles:
            try:
                path.unlink(missing_ok=True)
            except OSError:
                pass  # Preserve failure; caller retains workspace cleanup.
        if isinstance(exc, sqlite3.Error):
            raise sqlite_storage_error(exc) from None
        raise


def _candidate_query(after, limit):
    condition, parameters = "", ()
    if after is not None:
        condition = " AND (canonical_text, canonical_type) > (?, ?)"
        parameters = (after[1], after[0])
    return (
        "SELECT DISTINCT canonical_text, canonical_type FROM highlights WHERE canonical_text IS NOT NULL"
        + condition
        + " ORDER BY canonical_text, canonical_type LIMIT ?",
        (*parameters, limit),
    )


def _measure_page(projection, after, limit):
    query, parameters = _candidate_query(after, limit)
    with _database(projection) as handles:
        return _scalar(
            handles,
            "SELECT count(*), coalesce(sum(length(CAST(canonical_text AS BLOB))), 0) FROM ("
            + query
            + ")",
            parameters,
        )


def _read_page(projection, after, limit, expected):
    query, parameters = _candidate_query(after, limit)
    with _database(projection) as handles:
        actual = _scalar(
            handles,
            "SELECT count(*), coalesce(sum(length(CAST(canonical_text AS BLOB))), 0) FROM ("
            + query
            + ")",
            parameters,
        )
        if actual != expected:
            raise StorageError("storage.integrity_failed")
        cursor = handles.own(handles.db.execute(query, parameters))
        return tuple((row[1], row[0]) for row in cursor)


@asynccontextmanager
async def study_candidate_page(files, projection, after, *, maximum=128):
    """Measure before hydration; shrink only untouched page-memory admission."""
    if type(maximum) is not int or maximum < 1:
        raise StorageError("storage.invalid_request")
    count = maximum
    with files.read_cache.reserve(_WORKING_RAM):
        while True:
            expected = await files.work.run(_measure_page, projection, after, count)
            owner = AsyncExitStack()
            try:
                owner.enter_context(
                    files.read_cache.reserve(
                        64 * 1024 + expected[0] * 1280 + expected[1] * 256
                    )
                )
            except StorageError as exc:
                if exc.code != "storage.busy" or count == 1:
                    raise
                count = max(1, count // 2)
                continue
            break
        keys = None
        async with owner:
            try:
                keys = await files.work.run(
                    _read_page, projection, after, count, expected
                )
                yield keys
            except BaseException as exc:
                keys = None
                discard_reader_failure_frames(exc)
                raise
            finally:
                keys = None


def mark_mastered_study_keys(projection, snapshot):
    """Application SQL is closed; mutate only this request's private scratch."""
    mastered = project_mastered_lexical_keys(snapshot.decode())
    with _database(projection, writable=True) as handles:
        for kind, text in mastered:
            handles.execute(
                "UPDATE highlights SET mastered=1 WHERE canonical_type=? AND canonical_text=?",
                (kind, text),
            )
        handles.db.commit()


@contextmanager
def study_json_fields(projection, *, reading_state=False):
    """Consume study arrays inside one charged blocking encode call."""
    with _database(projection) as handles:
        if _output_sizing(handles) != projection.sizing:
            raise StorageError("storage.integrity_failed")

        def highlights():
            cursor = handles.own(
                handles.db.execute(
                    "SELECT DISTINCT canonical_text FROM highlights WHERE canonical_text IS NOT NULL AND mastered=0 ORDER BY canonical_text"
                )
            )
            for row in cursor:
                yield row[0]

        def lookup_indices():
            # Same ordered groups as study_highlights. Stream just the positions
            # of looked-up groups without retaining strings or an index list.
            cursor = handles.own(
                handles.db.execute(
                    "SELECT max(looked_up) FROM highlights WHERE canonical_text IS NOT NULL AND mastered=0 GROUP BY canonical_text ORDER BY canonical_text"
                )
            )
            for index, (looked_up,) in enumerate(cursor):
                if looked_up:
                    yield index

        def unclear():
            cursor = handles.own(
                handles.db.execute("SELECT payload FROM unclear ORDER BY ordinal")
            )
            for row in cursor:
                value = json.loads(row[0])
                if reading_state:
                    value = ReadingUnclearSentence.model_validate(value).model_dump(
                        mode="json", exclude_none=True
                    )
                yield value

        yield {
            "study_highlights": Array(highlights()),
            "unclear_sentences": Array(unclear()),
            **(
                {"lookup_highlight_indices": Array(lookup_indices())}
                if reading_state
                else {}
            ),
        }


@asynccontextmanager
async def prepare_study_projection(
    files,
    snapshots,
    *,
    max_scan_rows=3000,
    learning_language=overlays.DEFAULT_LEARNING_LANGUAGE,
):
    """Retire raw input references before yielding the owned private reduction."""
    async with AsyncExitStack() as output:
        with files.read_cache.reserve(_WORKING_RAM):
            try:
                sizing = await files.work.run(_measure, snapshots, learning_language)
                workspace = await output.enter_async_context(
                    files.workspaces.acquire(sizing.disk_bytes)
                )
                path = workspace.root / "study.sqlite"
                reduced = await files.work.run(
                    _write, path, snapshots, sizing, learning_language
                )
                capped = snapshots[1].row_count >= max_scan_rows
                snapshots = None
            except BaseException as exc:
                snapshots = None
                discard_reader_failure_frames(exc)
                raise
        yield PreparedStudyProjection(path, reduced, capped)
