"""Private, bounded canonical-JSON spans for one admitted EPUB request workspace.

This synchronous owner must run off the event loop. Inputs are already verified
member files, not archives; canonical validation is still required. The caller
reserves raw/index/output disk and retains the workspace through response exit.
Neither an individual string nor a complete container is decoded into a model.
This primitive alone is NOT a replacement for the EPUB projection/overlay policy.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
import re
import sqlite3
from dataclasses import dataclass
from typing import BinaryIO, Iterator, TextIO

from app.services.content_providers.epub.artifact_codec import (
    EpubArtifactCodecError,
    canonical_json_bytes,
)
from app.services.core.managed_storage import StorageError

_CHUNK = 64 * 1024
_MARKER = re.compile(r'["\\\x00-\x1f]')
_NUMBER = re.compile(r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:e[+-][0-9]+)?\Z")


def _invalid():
    return EpubArtifactCodecError("invalid canonical fragment")


class _Reader:
    def __init__(self, stream: TextIO):
        self.stream = stream
        self.buffer = ""
        self.cursor = 0
        self.position = 0
        self.key_hash = None

    def peek(self) -> str:
        if self.cursor == len(self.buffer):
            self.buffer = self.stream.read(_CHUNK)
            self.cursor = 0
        return self.buffer[self.cursor : self.cursor + 1]

    def consume(self, count: int) -> str:
        value = self.buffer[self.cursor : self.cursor + count]
        encoded = value.encode("utf-8")
        self.cursor += count
        self.position += len(encoded)
        if self.key_hash is not None:
            self.key_hash.update(encoded)
        return value

    def expect(self, token: str) -> None:
        for char in token:
            if self.peek() != char:
                raise _invalid()
            self.consume(1)

    def string_chunks(self) -> Iterator[str]:
        """Validate canonical escaping/UTF-8 while yielding bounded decoded text."""
        self.expect('"')
        while self.peek():
            marker = _MARKER.search(self.buffer, self.cursor)
            if marker is None:
                yield self.consume(len(self.buffer) - self.cursor)
                continue
            if marker.start() > self.cursor:
                yield self.consume(marker.start() - self.cursor)
            char = marker.group()
            if char == '"':
                self.consume(1)
                return
            if char != "\\":
                raise _invalid()
            self.consume(1)
            escape = self.peek()
            if not escape:
                raise _invalid()
            encoded = "\\" + self.consume(1)
            if escape == "u":
                for _ in range(4):
                    if not self.peek():
                        raise _invalid()
                    encoded += self.consume(1)
            try:
                decoded = json.loads('"' + encoded + '"')
                if canonical_json_bytes(decoded)[1:-1] != encoded.encode("utf-8"):
                    raise _invalid()
            except (ValueError, UnicodeError):
                raise _invalid() from None
            yield decoded
        raise _invalid()

    def string(self, *, key: bool = False) -> tuple[int, int, bytes | None]:
        start = self.position
        if key:
            self.key_hash = hashlib.sha256()
        try:
            for _ in self.string_chunks():
                pass
            return start, self.position, self.key_hash.digest() if key else None
        finally:
            self.key_hash = None

    def number(self) -> None:
        # Python's canonical float repr is short. Integers need no assembly or
        # int() conversion, including values beyond Python's decimal digit guard.
        prefix = ""
        length = 0
        integer = True
        first_digit = ""
        digit_count = 0
        negative = False
        while (char := self.peek()) and char in "-+0123456789.eE":
            self.consume(1)
            if length < 32:
                prefix += char
            if length == 0 and char == "-":
                negative = True
            elif "0" <= char <= "9" and integer:
                first_digit = first_digit or char
                digit_count += 1
            else:
                integer = False
            length += 1
        if integer:
            if not digit_count or (
                first_digit == "0" and (digit_count > 1 or negative)
            ):
                raise _invalid()
            return
        if length > 32 or not _NUMBER.fullmatch(prefix):
            raise _invalid()
        try:
            if canonical_json_bytes(json.loads(prefix)) != prefix.encode("ascii"):
                raise _invalid()
        except (ValueError, OverflowError):
            raise _invalid() from None


@dataclass(frozen=True)
class FragmentSizing:
    byte_count: int
    token_count: int

    @property
    def index_bytes(self) -> int:
        # Fixed-width rows/indices, not a multiplier of giant string payloads.
        # The index also enforces this actual SQLite page ceiling; exhaustion
        # stays a retryable reservation failure, never invalid content.
        return 64 * 1024 + 512 * self.token_count


def measure_fragment(source: Path) -> FragmentSizing:
    """Size caller-owned verified input before admitting a separate index/output.

    Count potential value nodes (including object keys, conservatively) with
    fixed buffers. This is lexical sizing, NOT a replacement for full canonical
    structure/key-order validation in CanonicalFragmentIndex. Separate raw and
    output workspaces avoid reserving hundreds of bytes for every byte of a giant
    text token while still bounding node-heavy inputs before SQLite allocates.
    """
    with source.open("rt", encoding="utf-8", newline="") as stream:
        reader = _Reader(stream)
        tokens = 0
        try:
            while char := reader.peek():
                if char == '"':
                    reader.string()
                    tokens += 1
                elif char in "{[":
                    reader.consume(1)
                    tokens += 1
                elif char in "tfn":
                    reader.expect({"t": "true", "f": "false", "n": "null"}[char])
                    tokens += 1
                elif char in "-0123456789":
                    reader.number()
                    tokens += 1
                elif char in "}],:":
                    reader.consume(1)
                else:
                    raise _invalid()
        except UnicodeError:
            raise _invalid() from None
        return FragmentSizing(reader.position, tokens)


@dataclass(frozen=True)
class JsonSpan:
    id: int
    kind: str
    start: int
    end: int

    def __post_init__(self):
        if (
            type(self.id) is not int
            or self.id < 1
            or self.kind not in {"object", "array", "string", "number", "bool", "null"}
            or type(self.start) is not int
            or type(self.end) is not int
            or not 0 <= self.start <= self.end
        ):
            raise _invalid()

    @property
    def size(self) -> int:
        return self.end - self.start


class CanonicalFragmentIndex:
    """A newly owned SQLite index; never open an uploaded/preexisting database.

    ``max_index_bytes`` is reserved request capacity, not a JSON/content limit.
    Exhaustion is retryable and the partial index is reclaimed on context exit.
    Keys are located by canonical-token digest, not retained decoded strings.
    Parent links also hold parser state, avoiding a depth-sized Python stack.
    """

    def __init__(self, source: Path, index: Path, *, max_index_bytes: int):
        if type(max_index_bytes) is not int or max_index_bytes < 1:
            raise StorageError("storage.invalid_request")
        self.source, self.path = source, index
        self.maximum = max_index_bytes
        self.connection = None
        self._input = None
        self._compare = None
        self._handles = []
        self._owned = False
        self.root = None

    def __enter__(self):
        try:
            if self.maximum < 4096:
                raise StorageError("storage.capacity_exhausted", retryable=True)
            created = self.path.open("xb")
            self._owned = True  # Register before even the create handle may close.
            self._handles.append(created)
            self._release(created)
            self.connection = sqlite3.connect(self.path, cached_statements=16)
            self._handles.append(self.connection)
            self.connection.execute("PRAGMA page_size=4096")
            self.connection.execute(f"PRAGMA max_page_count={self.maximum // 4096}")
            self.connection.executescript("""
                PRAGMA journal_mode=OFF;
                PRAGMA synchronous=OFF;
                PRAGMA temp_store=FILE;
                PRAGMA cache_size=-1024;
                CREATE TABLE nodes (
                    id INTEGER PRIMARY KEY, parent INTEGER, ordinal INTEGER NOT NULL,
                    kind TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER,
                    key_start INTEGER, key_end INTEGER, key_hash BLOB,
                    children INTEGER NOT NULL DEFAULT 0,
                    UNIQUE(parent, ordinal), UNIQUE(parent, key_hash)
                );
            """)
            self._input = self.source.open("rt", encoding="utf-8", newline="")
            self._handles.append(self._input)
            self._compare = self.source.open("rb", buffering=0)
            self._handles.append(self._compare)
            self._scan()
            self.connection.commit()
            self._capacity()
            return self
        except BaseException as exc:
            try:
                self.close()
            except BaseException:
                # Preserve the validation/capacity cause. Failed handles remain
                # owned for a subsequent close or the enclosing worker teardown.
                pass
            if getattr(exc, "sqlite_errorcode", None) == sqlite3.SQLITE_FULL:
                raise StorageError(
                    "storage.capacity_exhausted", retryable=True
                ) from None
            raise

    def __exit__(self, kind, *_):
        try:
            self.close()
        except BaseException:
            if kind is None:
                raise

    def _release(self, handle):
        if not any(value is handle for value in self._handles):
            return
        handle.close()
        self._handles = [value for value in self._handles if value is not handle]

    def close(self):
        error = None
        for handle in tuple(reversed(self._handles)):
            if handle is self.connection and error is not None:
                continue  # A failed cursor close must remain retryable against a live DB.
            try:
                self._release(handle)
            except BaseException as exc:
                error = error or exc
        if error is not None:
            # Never unlink a DB while a failed close may still own its pages.
            # Unlike a consumed ExitStack callback, these handles remain retryable.
            raise error
        self._input = self._compare = self.connection = None
        if self._owned:
            self.path.unlink(missing_ok=True)
            self._owned = False

    def _capacity(self):
        pages = self.connection.execute("PRAGMA page_count").fetchone()[0]
        page_size = self.connection.execute("PRAGMA page_size").fetchone()[0]
        if pages * page_size > self.maximum:
            raise StorageError("storage.capacity_exhausted", retryable=True)

    def _key_chunks(self, start: int, end: int) -> Iterator[str]:
        # Independent bounded readers let key comparison pause/resume without
        # moving the main parser or retaining an arbitrarily large prior key.
        import io

        class Slice(io.RawIOBase):
            def __init__(inner):
                inner.position = start

            def readable(inner):
                return True

            def readinto(inner, destination):
                self._compare.seek(inner.position)
                value = self._compare.read(min(len(destination), end - inner.position))
                destination[: len(value)] = value
                inner.position += len(value)
                return len(value)

        with io.TextIOWrapper(
            io.BufferedReader(Slice(), buffer_size=_CHUNK), encoding="utf-8", newline=""
        ) as stream:
            yield from _Reader(stream).string_chunks()

    def _ordered_keys(self, previous, current):
        left = self._key_chunks(*previous)
        right = self._key_chunks(*current)
        try:
            a = b = ""
            while True:
                if not a:
                    a = next(left, "")
                if not b:
                    b = next(right, "")
                if not a or not b:
                    return not a and bool(b)
                shared = min(len(a), len(b))
                if a[:shared] != b[:shared]:
                    return a[:shared] < b[:shared]
                a, b = a[shared:], b[shared:]
        finally:
            left.close()
            right.close()

    def _scan(self):
        reader = _Reader(self._input)
        connection = self.connection

        def value(parent, ordinal, key=None):
            start = reader.position
            token = reader.peek()
            kinds = {
                "{": "object",
                "[": "array",
                '"': "string",
                "t": "bool",
                "f": "bool",
                "n": "null",
            }
            kind = kinds.get(token, "number")
            if token in ("{", "["):
                reader.consume(1)
            elif token == '"':
                reader.string()
            elif token in ("t", "f", "n"):
                reader.expect({"t": "true", "f": "false", "n": "null"}[token])
            elif token and token in "-0123456789":
                reader.number()
            else:
                raise _invalid()
            node = connection.execute(
                "INSERT INTO nodes(parent, ordinal, kind, start, end, key_start, key_end, key_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    parent,
                    ordinal,
                    kind,
                    start,
                    None if kind in {"object", "array"} else reader.position,
                    *(key or (None, None, None)),
                ),
            ).lastrowid
            if node % 128 == 0:
                self._capacity()
            return node, kind

        try:
            self._capacity()
            root, kind = value(None, 0)
            current = root if kind in {"object", "array"} else None
            while current is not None:
                parent, kind, children = connection.execute(
                    "SELECT parent, kind, children FROM nodes WHERE id=?", (current,)
                ).fetchone()
                closing = "}" if kind == "object" else "]"
                if reader.peek() == closing:
                    reader.consume(1)
                    connection.execute(
                        "UPDATE nodes SET end=? WHERE id=?", (reader.position, current)
                    )
                    current = parent
                    continue
                if children:
                    reader.expect(",")
                key = None
                if kind == "object":
                    key = reader.string(key=True)
                    if children:
                        previous = connection.execute(
                            "SELECT key_start, key_end FROM nodes WHERE parent=? AND ordinal=?",
                            (current, children - 1),
                        ).fetchone()
                        if not self._ordered_keys(previous, key[:2]):
                            raise _invalid()
                    reader.expect(":")
                child, child_kind = value(current, children, key)
                connection.execute(
                    "UPDATE nodes SET children=children+1 WHERE id=?", (current,)
                )
                if child_kind in {"object", "array"}:
                    current = child
            if reader.peek():
                raise _invalid()
            self.root = self.node(root)
        except (UnicodeError, sqlite3.IntegrityError):
            raise _invalid() from None

    def node(self, node_id: int) -> JsonSpan:
        row = self.connection.execute(
            "SELECT id, kind, start, end FROM nodes WHERE id=?", (node_id,)
        ).fetchone()
        if row is None or row[3] is None:
            raise _invalid()
        return JsonSpan(*row)

    def field(self, parent: JsonSpan, name: str) -> JsonSpan | None:
        digest = hashlib.sha256(canonical_json_bytes(name)).digest()
        row = self.connection.execute(
            "SELECT id, kind, start, end FROM nodes WHERE parent=? AND key_hash=?",
            (parent.id, digest),
        ).fetchone()
        return JsonSpan(*row) if row is not None else None

    def children(self, parent: JsonSpan) -> Iterator[JsonSpan]:
        cursor = self.connection.execute(
            "SELECT id, kind, start, end FROM nodes WHERE parent=? ORDER BY ordinal",
            (parent.id,),
        )
        self._handles.append(cursor)
        try:
            for row in cursor:
                yield JsonSpan(*row)
        finally:
            self._release(cursor)

    def parent(self, span: JsonSpan) -> JsonSpan | None:
        parent_id = self.connection.execute(
            "SELECT parent FROM nodes WHERE id=?", (span.id,)
        ).fetchone()[0]
        return self.node(parent_id) if parent_id is not None else None

    def child_at(self, parent: JsonSpan, ordinal: int) -> JsonSpan | None:
        row = self.connection.execute(
            "SELECT id, kind, start, end FROM nodes WHERE parent=? AND ordinal=?",
            (parent.id, ordinal),
        ).fetchone()
        return JsonSpan(*row) if row is not None else None

    def next_sibling(self, span: JsonSpan) -> JsonSpan | None:
        row = self.connection.execute(
            "SELECT b.id, b.kind, b.start, b.end FROM nodes a JOIN nodes b "
            "ON b.parent=a.parent AND b.ordinal=a.ordinal+1 WHERE a.id=?",
            (span.id,),
        ).fetchone()
        return JsonSpan(*row) if row is not None else None

    def entries(self, parent: JsonSpan) -> Iterator[tuple[JsonSpan, JsonSpan]]:
        """Iterate object key/value tokens without decoding even a giant key."""
        if parent.kind != "object":
            raise _invalid()
        cursor = self.connection.execute(
            "SELECT id, kind, start, end, key_start, key_end FROM nodes WHERE parent=? ORDER BY ordinal",
            (parent.id,),
        )
        self._handles.append(cursor)
        try:
            for row in cursor:
                yield JsonSpan(row[0], "string", row[4], row[5]), JsonSpan(*row[:4])
        finally:
            self._release(cursor)

    def child_count(self, parent: JsonSpan) -> int:
        return self.connection.execute(
            "SELECT children FROM nodes WHERE id=?", (parent.id,)
        ).fetchone()[0]

    def string_chunks(self, span: JsonSpan) -> Iterator[str]:
        if span.kind != "string" or self.root is None or span.end > self.root.end:
            raise _invalid()
        yield from self._key_chunks(span.start, span.end)

    def raw_chunks(self, span: JsonSpan) -> Iterator[bytes]:
        """Reuse the owned handle; interleaved iterators have independent offsets."""
        if self.root is None or span.end > self.root.end:
            raise _invalid()
        position = span.start
        while position < span.end:
            self._compare.seek(position)
            chunk = self._compare.read(min(_CHUNK, span.end - position))
            if not chunk:
                raise StorageError("storage.local_io_failed")
            position += len(chunk)
            yield chunk

    def copy(self, span: JsonSpan, destination: BinaryIO) -> None:
        """Copy one original canonical token without normalizing/assembling it."""
        for chunk in self.raw_chunks(span):
            if destination.write(chunk) != len(chunk):
                raise StorageError("storage.local_io_failed")
