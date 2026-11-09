"""Private, disposable disk-backed values for one EPUB worker.

Managed workers use explicit temporary database files on their admitted volume,
visible to workspace supervision. The connection owns normal cleanup; the
workspace owns termination cleanup. Legacy callers retain SQLite's anonymous,
OS-cleaned temporary database. Neither is a reusable cache. Pickle is used only
for values created by this worker, never for externally supplied EPUB bytes or
canonical artifacts.
"""

from __future__ import annotations

import copyreg
import io
from itertools import chain
import os
from pathlib import Path
import pickle
import sqlite3
import tempfile
import threading
from collections.abc import Iterable, Iterator, Sequence
from types import MappingProxyType
from typing import Any, Generic, TypeVar, overload

from app.services.core.process_workspace import worker_temporary_directory

T = TypeVar("T")


def _mapping_proxy(value):
    return MappingProxyType(value)


def _reduce_mapping_proxy(value):
    return _mapping_proxy, (dict(value),)


def _encode(value: Any) -> bytes:
    stream = io.BytesIO()
    encoder = pickle.Pickler(stream, protocol=pickle.HIGHEST_PROTOCOL)
    encoder.dispatch_table = copyreg.dispatch_table.copy()
    encoder.dispatch_table[MappingProxyType] = _reduce_mapping_proxy
    encoder.dump(value)
    return stream.getvalue()


class _ScratchConnection(sqlite3.Connection):
    owned_path: Path | None = None

    def close(self):
        super().close()
        if self.owned_path is not None:
            self.owned_path.unlink(missing_ok=True)
            self.owned_path = None

    def __del__(self):
        try:
            self.close()
        except Exception:
            pass  # the enclosing worker workspace retains failed cleanup ownership


def open_scratch_database() -> sqlite3.Connection:
    """Generated private file only; never open a caller-supplied SQLite/pickle DB."""
    directory = worker_temporary_directory()
    if directory is None:
        return sqlite3.connect("", check_same_thread=False)
    descriptor, name = tempfile.mkstemp(prefix="epub-", suffix=".sqlite", dir=directory)
    os.close(descriptor)
    path = Path(name)
    try:
        connection = sqlite3.connect(
            path, check_same_thread=False, factory=_ScratchConnection
        )
        connection.owned_path = path
        return connection
    except BaseException:
        path.unlink(missing_ok=True)
        raise


class EpubScratch:
    def __init__(self) -> None:
        self.connection = open_scratch_database()
        self.lock = threading.RLock()
        self._readers: set[sqlite3.Cursor] = set()
        self.connection.executescript("""
            PRAGMA journal_mode=OFF;
            PRAGMA synchronous=OFF;
            PRAGMA cache_size=-8192;
            PRAGMA temp_store=FILE;
            CREATE TABLE records (
                collection INTEGER, ordinal INTEGER, sort_key INTEGER,
                payload BLOB NOT NULL, PRIMARY KEY(collection, ordinal)
            ) WITHOUT ROWID;
            CREATE INDEX record_order ON records(collection, sort_key, ordinal);
        """)
        self.next_collection = 0

    def sequence(self, values: Iterable[T] = ()) -> DiskSequence[T]:
        with self.lock:
            self.next_collection += 1
            result = DiskSequence[T](self, self.next_collection)
            values = iter(values)
            try:
                first = next(values)
            except StopIteration:
                return result

            def records():
                for value in chain((first,), values):
                    encoded = _encode(value)
                    yield (result.collection, result.length, None, encoded)
                    # executemany resumes after insertion. Maintain both pieces
                    # of collection metadata that append normally updates.
                    result.length += 1
                    if len(encoded) > result._max_record_bytes:
                        result._max_record_bytes = len(encoded)

            self.connection.executemany(
                "INSERT INTO records VALUES (?, ?, ?, ?)", records()
            )
            return result

    def text(self, value: str) -> DiskText:
        return DiskText(self.sequence([value]))

    def joined_text(self, parts: Iterable[str]) -> DiskText:
        return DiskText(self.sequence(parts), separator=" ")

    def close(self) -> None:
        """Drain owned readers before closing/unlinking their backing database.

        A suspended iterator may survive in an exception traceback. Its finally
        block observes deregistration rather than closing a cursor after its
        database has already closed. Returned retained-store aliases are not
        migrated or closed by a different temporary store.
        """
        with self.lock:
            for cursor in tuple(self._readers):
                cursor.close()
                self._readers.remove(cursor)
            self.connection.close()

    def __del__(self):
        connection = getattr(self, "connection", None)
        if connection is not None:
            try:
                if hasattr(self, "_readers"):
                    self.close()
                else:
                    connection.close()
            except Exception:
                pass  # the enclosing worker workspace retains failed cleanup ownership


class DiskSequence(Sequence[T], Generic[T]):
    def __init__(self, store: EpubScratch, collection: int) -> None:
        self.store = store
        self.collection = collection
        self.length = 0
        self.sorted = False
        self._max_record_bytes = 0

    def append(self, value: T, *, sort_key: int | None = None) -> None:
        encoded = _encode(value)
        with self.store.lock:
            if self.sorted and sort_key is None:
                sort_key = self.store.connection.execute(
                    "SELECT coalesce(max(sort_key), -1) + 1 FROM records WHERE collection=?",
                    (self.collection,),
                ).fetchone()[0]
            self.store.connection.execute(
                "INSERT INTO records VALUES (?, ?, ?, ?)",
                (self.collection, self.length, sort_key, encoded),
            )
            self.length += 1
            if len(encoded) > self._max_record_bytes:
                self._max_record_bytes = len(encoded)

    def sort(self, *, key) -> None:
        with self.store.lock:
            self.sorted = False
            for ordinal, value in enumerate(self):
                self.store.connection.execute(
                    "UPDATE records SET sort_key=? WHERE collection=? AND ordinal=?",
                    (key(value), self.collection, ordinal),
                )
            self.sorted = True

    def __len__(self) -> int:
        return self.length

    def __iter__(self) -> Iterator[T]:
        return self.iter_range(range(len(self)))

    def iter_range(self, indexes: range) -> Iterator[T]:
        if indexes.step != 1:
            for index in indexes:
                yield self[index]
            return
        order = "sort_key, ordinal" if self.sorted else "ordinal"
        with self.store.lock:
            if (
                not self.sorted
                and isinstance(indexes, range)
                and 0 <= indexes.start <= indexes.stop <= self.length
            ):
                # Append-only unsorted ordinals are dense row ranks. Seek to the
                # slice, rather than replaying its prefix for every unit/pass.
                cursor = self.store.connection.execute(
                    "SELECT payload FROM records WHERE collection=? AND ordinal>=? AND ordinal<? ORDER BY ordinal",
                    (self.collection, indexes.start, indexes.stop),
                )
            else:
                cursor = self.store.connection.execute(
                    f"SELECT payload FROM records WHERE collection=? ORDER BY {order} LIMIT ? OFFSET ?",
                    (self.collection, len(indexes), indexes.start),
                )
            self.store._readers.add(cursor)
        try:
            while True:
                with self.store.lock:
                    # Bound retained encoded payload, not whole decoded objects.
                    # An individual oversized record keeps the old one-row path.
                    page_size = min(
                        128, max(1, (64 * 1024) // max(1, self._max_record_bytes))
                    )
                    rows = cursor.fetchmany(page_size)
                if not rows:
                    break
                for row in rows:
                    with self.store.lock:
                        if cursor not in self.store._readers:
                            cursor.fetchone()  # Preserve closed-cursor failure.
                        # Also reject a directly closed backing connection before
                        # delivering a prefetched row.
                        _ = self.store.connection.in_transaction
                    yield pickle.loads(row[0])
        finally:
            with self.store.lock:
                if cursor in self.store._readers:
                    cursor.close()
                    self.store._readers.remove(cursor)

    @overload
    def __getitem__(self, index: int) -> T: ...

    @overload
    def __getitem__(self, index: slice) -> Sequence[T]: ...

    def __getitem__(self, index: int | slice) -> T | Sequence[T]:
        if isinstance(index, slice):
            return DiskSequenceSlice(self, range(*index.indices(len(self))))
        if index < 0:
            index += self.length
        if not 0 <= index < self.length:
            raise IndexError(index)
        with self.store.lock:
            if self.sorted:
                row = self.store.connection.execute(
                    "SELECT payload FROM records WHERE collection=? ORDER BY sort_key, ordinal LIMIT 1 OFFSET ?",
                    (self.collection, index),
                ).fetchone()
            else:
                row = self.store.connection.execute(
                    "SELECT payload FROM records WHERE collection=? AND ordinal=?",
                    (self.collection, index),
                ).fetchone()
        return pickle.loads(row[0])

    def __deepcopy__(self, memo):
        return self  # These worker-owned sequences are append-only before publication.

    def __eq__(self, other):
        return (
            isinstance(other, Sequence)
            and len(self) == len(other)
            and all(a == b for a, b in zip(self, other))
        )


class DiskSequenceSlice(Sequence[T]):
    def __init__(self, source: DiskSequence[T], indexes: range) -> None:
        self.source = source
        self.indexes = indexes

    def __len__(self) -> int:
        return len(self.indexes)

    def __iter__(self):
        return self.source.iter_range(self.indexes)

    def __getitem__(self, index):
        selected = self.indexes[index]
        return (
            DiskSequenceSlice(self.source, selected)
            if isinstance(selected, range)
            else self.source[selected]
        )

    def __deepcopy__(self, memo):
        return self

    def __eq__(self, other):
        return (
            isinstance(other, Sequence)
            and len(self) == len(other)
            and all(a == b for a, b in zip(self, other))
        )


class DiskText:
    def __init__(self, value: DiskSequence[str], separator: str = "") -> None:
        self.value = value
        self.separator = separator

    def parts(self) -> Iterator[str]:
        for index, part in enumerate(self.value):
            if index:
                yield self.separator
            yield part

    def __str__(self) -> str:
        return "".join(self.parts())

    def __bool__(self) -> bool:
        return any(self.value)

    def __eq__(self, other):
        return str(self) == str(other)

    def __deepcopy__(self, memo):
        return self
