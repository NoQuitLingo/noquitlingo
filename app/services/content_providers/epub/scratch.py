"""Private, disposable disk-backed values for one EPUB worker.

SQLite's empty filename creates an OS-managed temporary database: it is not a
cache, cannot be reopened, and is deleted when the worker's handle closes (also
on termination). Pickle is used only for values created by this worker, never
for EPUB bytes, canonical artifacts, or any externally supplied file.
"""

from __future__ import annotations

import copyreg
import io
import pickle
import sqlite3
import threading
from collections.abc import Iterable, Iterator, Sequence
from types import MappingProxyType
from typing import Any, Generic, TypeVar, overload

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


class EpubScratch:
    def __init__(self) -> None:
        self.connection = sqlite3.connect("", check_same_thread=False)
        self.lock = threading.RLock()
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
            for value in values:
                result.append(value)
            return result

    def text(self, value: str) -> DiskText:
        return DiskText(self.sequence([value]))

    def joined_text(self, parts: Iterable[str]) -> DiskText:
        return DiskText(self.sequence(parts), separator=" ")

    def __del__(self):
        connection = getattr(self, "connection", None)
        if connection is not None:
            connection.close()


class DiskSequence(Sequence[T], Generic[T]):
    def __init__(self, store: EpubScratch, collection: int) -> None:
        self.store = store
        self.collection = collection
        self.length = 0
        self.sorted = False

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
            cursor = self.store.connection.execute(
                f"SELECT payload FROM records WHERE collection=? ORDER BY {order} LIMIT ? OFFSET ?",
                (self.collection, len(indexes), indexes.start),
            )
        try:
            while True:
                with self.store.lock:
                    row = cursor.fetchone()
                if row is None:
                    break
                yield pickle.loads(row[0])
        finally:
            cursor.close()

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
