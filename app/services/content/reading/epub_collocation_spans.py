"""Count/replay cached collocations against bounded sentence-token spans.

Cached JSON is already separately admitted. This removes giant sentence/token
hydration and worst-case occurrence guesses. Oversized intermediate inventories
reduce in private scratch; only surviving results need retained RAM admission.
"""

from contextlib import closing
from dataclasses import dataclass
import json
import sqlite3

from app.services.content.core.reader_sql_snapshot import discard_reader_failure_frames
from app.services.core.managed_storage import StorageError
from app.services.core.scratch_sqlite import ScratchHandles, sqlite_storage_error
from app.services.learning.collocation_span_source import (
    resolve_extent_phrase_spans,
    validate_sentence_extent,
)
from app.services.learning.sentence_study_service import sentence_study_service

_SCAN_RAM = (
    2 * 1024**2
)  # Fixed UTF-8/Unicode-context buffers; phrase data is charged by SQL.
_SCRATCH_RAM = 2 * 1024**2  # One 1 MiB SQLite cache plus fixed reduction buffers.


@dataclass(frozen=True)
class CollocationSizing:
    count: int
    encoded_bytes: int

    def charge(self, copies):
        # Includes normalization lists, nested-noise bookkeeping and all repeated
        # bootstrap/state/bundle model/JSON positions, not merely shared hits.
        return 64 * 1024 + self.count * 4096 + self.encoded_bytes * 64 * copies

    @property
    def scratch_bytes(self):
        # Payloads, normalized keys, fixed span rows, indexes and SQLite pages.
        return 64 * 1024 + self.count * 1536 + self.encoded_bytes * 4


def _candidates(path, sentence, cached):
    scanned = False

    def resolve(tokens, *, requested_span):
        nonlocal scanned
        scanned = True
        return resolve_extent_phrase_spans(
            path,
            offset=sentence.offset,
            size=sentence.size,
            phrase=tokens,
            requested_span=requested_span,
        )

    with closing(
        sentence_study_service.iter_cached_collocations_for_spans(cached, resolve)
    ) as candidates:
        yield from candidates
    if not scanned:
        validate_sentence_extent(path, offset=sentence.offset, size=sentence.size)


def _encoded_size(value):
    return len(
        json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    )


def _measure(path, sentence, cached):
    count = encoded = 0
    with closing(_candidates(path, sentence, cached)) as candidates:
        for item in candidates:
            count += 1
            encoded += _encoded_size(item)
    return CollocationSizing(count, encoded)


def _normalize(path, sentence, cached, sizing):
    values, encoded = [], 0
    with closing(_candidates(path, sentence, cached)) as candidates:
        for item in candidates:
            encoded += _encoded_size(item)
            if len(values) == sizing.count or encoded > sizing.encoded_bytes:
                raise StorageError("storage.integrity_failed")
            values.append(item)
    if len(values) != sizing.count or encoded != sizing.encoded_bytes:
        raise StorageError("storage.integrity_failed")
    return sentence_study_service._remove_nested_collocation_noise(values)


def _reduce(path, sentence, cached, sizing, database):
    """First payload wins, but even duplicate/dropped spans can suppress an outer.

    Match the ordinary nested-noise policy without its complete Python candidate
    list. Only normalized worker-generated values enter this private database.
    """
    try:
        with ScratchHandles() as handles:
            creation = handles.own(database.open("xb"))
            handles.release(creation)
            handles.db = handles.own(sqlite3.connect(database))
            for pragma in (
                "page_size=4096",
                "journal_mode=OFF",
                "synchronous=OFF",
                "temp_store=FILE",
                "cache_size=-1024",
                "trusted_schema=OFF",
                f"max_page_count={sizing.scratch_bytes // 4096}",
            ):
                handles.execute(f"PRAGMA {pragma}")
            handles.execute(
                "CREATE TABLE items (ordinal INTEGER PRIMARY KEY, start INTEGER, "
                "end INTEGER, difficulty INTEGER, text_key TEXT, payload TEXT, "
                "size INTEGER, UNIQUE(start, end, text_key))"
            )
            handles.execute(
                "CREATE TABLE spans (start INTEGER, end INTEGER, difficulty INTEGER, "
                "PRIMARY KEY(start, end)) WITHOUT ROWID"
            )
            count = encoded = 0
            with closing(_candidates(path, sentence, cached)) as candidates:
                for item in candidates:
                    payload = json.dumps(
                        item, ensure_ascii=False, separators=(",", ":")
                    )
                    size = len(payload.encode("utf-8"))
                    count += 1
                    encoded += size
                    if count > sizing.count or encoded > sizing.encoded_bytes:
                        raise StorageError("storage.integrity_failed")
                    start, end, difficulty, key = (
                        sentence_study_service._collocation_noise_fields(item)
                    )
                    handles.execute(
                        "INSERT INTO items VALUES (?, ?, ?, ?, ?, ?, ?) "
                        "ON CONFLICT(start, end, text_key) DO NOTHING",
                        (count, start, end, difficulty, key, payload, size),
                    )
                    handles.execute(
                        "INSERT INTO spans VALUES (?, ?, ?) ON CONFLICT(start, end) "
                        "DO UPDATE SET difficulty=MAX(difficulty, excluded.difficulty)",
                        (start, end, difficulty),
                    )
                    del item, payload, key
            if (count, encoded) != (sizing.count, sizing.encoded_bytes):
                raise StorageError("storage.integrity_failed")
            handles.execute(
                "DELETE FROM items WHERE EXISTS (SELECT 1 FROM spans WHERE "
                "spans.start >= items.start AND spans.start <= items.end "
                "AND spans.end <= items.end "
                "AND (spans.start > items.start OR spans.end < items.end) "
                "AND spans.difficulty > items.difficulty)"
            )
            cursor = handles.own(
                handles.db.execute("SELECT COUNT(*), COALESCE(SUM(size), 0) FROM items")
            )
            remaining = CollocationSizing(*cursor.fetchone())
            handles.release(cursor)
            handles.db.commit()
            return remaining
    except sqlite3.Error as exc:
        raise sqlite_storage_error(exc) from None


def _read_reduced(database, sizing):
    try:
        with ScratchHandles() as handles:
            handles.db = handles.own(
                sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True)
            )
            handles.execute("PRAGMA cache_size=-1024")
            handles.execute("PRAGMA trusted_schema=OFF")
            rows = handles.own(
                handles.db.execute("SELECT payload FROM items ORDER BY ordinal")
            )
            result, encoded = [], 0
            for (payload,) in rows:
                encoded += len(payload.encode("utf-8"))
                if len(result) == sizing.count or encoded > sizing.encoded_bytes:
                    raise StorageError("storage.integrity_failed")
                result.append(json.loads(payload))
            if len(result) != sizing.count or encoded != sizing.encoded_bytes:
                raise StorageError("storage.integrity_failed")
            return result
    except sqlite3.Error as exc:
        raise sqlite_storage_error(exc) from None


async def normalize_spanned_collocations(
    files, path, sentence, cached, *, copies, owners
):
    """Only scalar sizing crosses worker phases; no SQL/native handle crosses them.

    The caller retains cached-input and successful-output charges through final
    serialization/send and clears drained failure frames before retiring them.
    Work is not retried after normalization has started or on integrity failure.
    """
    with files.read_cache.reserve(_SCAN_RAM):
        try:
            sizing = await files.work.run(_measure, path, sentence, cached)
            try:
                owners.enter_context(files.read_cache.reserve(sizing.charge(copies)))
            except StorageError as exc:
                if exc.code != "storage.busy" or files.workspaces is None:
                    raise
            else:
                return await files.work.run(_normalize, path, sentence, cached, sizing)
            # Only untouched preflight refusal changes the reduction plan.
            with files.read_cache.reserve(_SCRATCH_RAM):
                async with files.workspaces.acquire(sizing.scratch_bytes) as workspace:
                    database = workspace.root / "collocations.sqlite"
                    remaining = await files.work.run(
                        _reduce, path, sentence, cached, sizing, database
                    )
                    owners.enter_context(
                        files.read_cache.reserve(remaining.charge(copies))
                    )
                    return await files.work.run(_read_reduced, database, remaining)
        except BaseException as exc:
            # A drained failed worker may retain scanner buffers in its Future.
            # Release unwound work frames before the fixed RAM charge retires;
            # cached inputs/results remain owned by the outer response stack.
            discard_reader_failure_frames(exc)
            raise
