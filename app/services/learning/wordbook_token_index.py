"""Private disk tokens for matching large wordbooks without a chapter token set.

Only the existing lowercase ASCII-word/Unicode-boundary policy is projected.
The caller supplies bounded, validated full-text chunks and owns disk/RAM/work
admission. These files are request scratch, not a cache or publication authority.
"""

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
import hashlib
from pathlib import Path
import sqlite3

from app.services.core.managed_storage import StorageError

_CHUNK = 16 * 1024
_PAGE = 4096


def _scan(chunks, sink):
    """Flush bounded ASCII prefixes; a later Unicode word character aborts them."""
    pending = bytearray()
    active = blocked = False
    for chunk in chunks:
        # As in wordbook_text: contextual final-sigma lower is always a non-ASCII
        # word character. Chunking cannot change accepted ASCII tokens/boundaries.
        for character in chunk.lower():
            if "a" <= character <= "z":
                if not blocked:
                    active = True
                    pending.append(ord(character))
                    if len(pending) == _CHUNK:
                        sink.write(bytes(pending))
                        pending.clear()
            elif character == "_" or character.isalnum():
                if active:
                    sink.abort()
                    pending.clear()
                    active = False
                blocked = True
            else:
                if active:
                    if pending:
                        sink.write(bytes(pending))
                        pending.clear()
                    sink.commit()
                    active = False
                blocked = False
    if active:
        if pending:
            sink.write(bytes(pending))
        sink.commit()


@dataclass(frozen=True)
class WordbookTokenSizing:
    token_count: int
    text_bytes: int
    peak_text_bytes: int

    def __post_init__(self):
        if (
            any(
                type(value) is not int or value < 0
                for value in (self.token_count, self.text_bytes, self.peak_text_bytes)
            )
            or self.peak_text_bytes < self.text_bytes
        ):
            raise StorageError("storage.invalid_request")

    @property
    def index_bytes(self):
        # Fixed digest/offset/length records plus their lookup btree. Never a
        # per-character charge for a giant valid or ultimately rejected word.
        return 64 * 1024 + self.token_count * 256


class _Sizing:
    def __init__(self):
        self.count = self.size = self.pending = self.peak = 0

    def write(self, data):
        self.pending += len(data)
        self.peak = max(self.peak, self.size + self.pending)

    def commit(self):
        self.count += 1
        self.size += self.pending
        self.pending = 0

    def abort(self):
        self.pending = 0


def measure_wordbook_tokens(chunks: Iterable[str]) -> WordbookTokenSizing:
    """Include provisional prefixes later invalidated by a digit/Unicode suffix."""
    sink = _Sizing()
    _scan(chunks, sink)
    return WordbookTokenSizing(sink.count, sink.size, sink.peak)


def _sqlite_error(exc):
    code = getattr(exc, "sqlite_errorcode", 0) & 0xFF
    if code in {sqlite3.SQLITE_FULL, sqlite3.SQLITE_NOMEM}:
        return StorageError("storage.capacity_exhausted", retryable=True)
    if code in {sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED}:
        return StorageError("storage.busy", retryable=True)
    if code in {
        sqlite3.SQLITE_IOERR,
        sqlite3.SQLITE_CANTOPEN,
        sqlite3.SQLITE_READONLY,
        sqlite3.SQLITE_PERM,
    }:
        return StorageError("storage.local_io_failed")
    return StorageError("storage.integrity_failed")


class _Handles:
    """Keep failed closes owned until cleanup retries; never unlink beneath them."""

    def __init__(self):
        self.handles = []
        self.db = None

    def own(self, handle):
        self.handles.append(handle)
        return handle

    def release(self, handle):
        handle.close()
        self.handles = [value for value in self.handles if value is not handle]

    def execute(self, statement, parameters=()):
        cursor = self.own(self.db.execute(statement, parameters))
        self.release(cursor)

    def close(self):
        error = None
        for handle in tuple(reversed(self.handles)):
            if handle is self.db and error is not None:
                continue  # A failed cursor must retain a live connection.
            try:
                self.release(handle)
            except BaseException as exc:
                error = error or exc
        if error is not None:
            raise error
        self.db = None

    def __enter__(self):
        return self

    def __exit__(self, kind, *_):
        try:
            self.close()
        except BaseException:
            # A bounded teardown retry, not a read/rebuild retry. Keep persistent
            # failures owned and never delete beneath an unclosed native handle.
            try:
                self.close()
            except BaseException:
                pass
            if kind is None:
                raise


class _TokenWriter:
    def __init__(self, handles, destination, sizing):
        self.handles, self.destination, self.sizing = handles, destination, sizing
        self.start = self.pending = self.count = 0
        self.digest = hashlib.sha256()

    def write(self, data):
        if self.start + self.pending + len(data) > self.sizing.peak_text_bytes:
            raise StorageError("storage.capacity_exhausted", retryable=True)
        if self.destination.write(data) != len(data):
            raise StorageError("storage.local_io_failed")
        self.pending += len(data)
        self.digest.update(data)

    def commit(self):
        if self.count == self.sizing.token_count:
            raise StorageError("storage.capacity_exhausted", retryable=True)
        self.handles.execute(
            "INSERT INTO tokens(digest, length, offset) VALUES (?, ?, ?)",
            (self.digest.digest(), self.pending, self.start),
        )
        self.start += self.pending
        self.pending = 0
        self.count += 1
        self.digest = hashlib.sha256()

    def abort(self):
        self.destination.seek(self.start)
        self.destination.truncate()
        self.pending = 0
        self.digest = hashlib.sha256()


def write_wordbook_token_index(
    chunks: Iterable[str], *, database: Path, text: Path, sizing: WordbookTokenSizing
) -> None:
    """Create only new paths; caller retains successful output until matching ends.

    Repeated tokens deliberately remain small disk records. Lookup streams a hash
    bucket and compares actual text, so hash collisions cannot change semantics.
    No live connection/file handle crosses a successful blocking return. A failed
    native close is retained for teardown retry, not treated as successful output.
    """
    created, handles = [], _Handles()
    try:
        with handles:
            creation = handles.own(database.open("xb"))
            created.append(database)  # Before the creation handle can fail close.
            handles.release(creation)
            destination = handles.own(text.open("x+b", buffering=0))
            created.append(text)
            handles.db = handles.own(sqlite3.connect(database))
            handles.execute(f"PRAGMA page_size={_PAGE}")
            handles.execute("PRAGMA journal_mode=OFF")
            handles.execute("PRAGMA synchronous=OFF")
            handles.execute("PRAGMA temp_store=FILE")
            handles.execute("PRAGMA cache_size=-1024")
            handles.execute("PRAGMA trusted_schema=OFF")
            handles.execute(f"PRAGMA max_page_count={sizing.index_bytes // _PAGE}")
            handles.execute(
                "CREATE TABLE tokens(digest BLOB NOT NULL, length INTEGER NOT NULL, offset INTEGER NOT NULL)"
            )
            handles.execute("CREATE INDEX by_digest ON tokens(digest, length)")
            sink = _TokenWriter(handles, destination, sizing)
            _scan(chunks, sink)
            if (sink.count, sink.start, sink.pending) != (
                sizing.token_count,
                sizing.text_bytes,
                0,
            ):
                raise StorageError("storage.integrity_failed")
            handles.db.commit()
    except BaseException as exc:
        if not handles.handles:
            for path in reversed(created):
                try:
                    path.unlink(missing_ok=True)
                except OSError:
                    pass  # Preserve the primary error; workspace still owns it.
        if isinstance(exc, sqlite3.Error):
            raise _sqlite_error(exc) from None
        raise


def match_wordbook_token_index(
    *, database: Path, text: Path, candidates: Sequence[str]
) -> list[str]:
    """Return exact candidate values/multiplicity; candidate memory is admitted.

    SQL reads only fixed-width digest/offset rows. The token file is compared in
    bounded pieces, including giant candidates and deliberate digest collisions.
    It is an internally generated file, never a user-uploaded SQLite database.
    """
    result = []
    try:
        with _Handles() as handles:
            db = handles.db = handles.own(
                sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True)
            )
            source = handles.own(text.open("rb", buffering=0))
            handles.execute("PRAGMA cache_size=-1024")
            handles.execute("PRAGMA trusted_schema=OFF")
            for word in candidates:
                if not word or not all("a" <= character <= "z" for character in word):
                    continue
                digest = hashlib.sha256(word.encode("ascii")).digest()
                rows = handles.own(
                    db.execute(
                        "SELECT offset FROM tokens WHERE digest=? AND length=?",
                        (digest, len(word)),
                    )
                )
                for (offset,) in rows:
                    if type(offset) is not int or offset < 0:
                        raise StorageError("storage.integrity_failed")
                    source.seek(offset)
                    equal, position = True, 0
                    actual_digest = hashlib.sha256()
                    while position < len(word):
                        size = min(_CHUNK, len(word) - position)
                        data = source.read(size)
                        if not data or len(data) > size:
                            raise StorageError("storage.integrity_failed")
                        equal = equal and data == word[
                            position : position + len(data)
                        ].encode("ascii")
                        actual_digest.update(data)
                        position += len(data)
                    if actual_digest.digest() != digest:
                        raise StorageError("storage.integrity_failed")
                    if equal:
                        result.append(word)
                        break
                handles.release(rows)
        return result
    except sqlite3.Error as exc:
        raise _sqlite_error(exc) from None
