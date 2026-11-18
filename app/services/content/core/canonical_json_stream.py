"""Bounded scalar scanning and byte emission for private canonical JSON files.

These are off-loop primitives, not a document schema or a general JSON parser.
Domain owners validate structure and retain input/output workspace reservations.
Large strings are consumed as chunks; only small generated controls may be passed
into the writer's ``value`` method. Physical chunking does not change JSON bytes.
"""

import hashlib
import json
import re
from typing import BinaryIO, Callable, Iterator, TextIO

from app.services.core.managed_storage import StorageError

_CHUNK = 64 * 1024
_MARKER = re.compile(r'["\\\x00-\x1f]')
_NUMBER = re.compile(r"-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:e[+-][0-9]+)?\Z")


def canonical_json_bytes(value) -> bytes:
    return json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    ).encode("utf-8")


class CanonicalJsonReader:
    def __init__(
        self,
        stream: TextIO,
        *,
        invalid: Callable[[], Exception],
        digest=None,
    ):
        self.stream = stream
        self.invalid = invalid
        self.digest = digest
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
        if self.digest is not None:
            self.digest.update(encoded)
        return value

    def expect(self, token: str) -> None:
        for char in token:
            if self.peek() != char:
                raise self.invalid()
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
                raise self.invalid()
            self.consume(1)
            escape = self.peek()
            if not escape:
                raise self.invalid()
            encoded = "\\" + self.consume(1)
            if escape == "u":
                for _ in range(4):
                    if not self.peek():
                        raise self.invalid()
                    encoded += self.consume(1)
            try:
                decoded = json.loads('"' + encoded + '"')
                if canonical_json_bytes(decoded)[1:-1] != encoded.encode("utf-8"):
                    raise self.invalid()
            except (ValueError, UnicodeError):
                raise self.invalid() from None
            yield decoded
        raise self.invalid()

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

    def number(self) -> str | None:
        """Validate a canonical number, returning only short scalar tokens.

        Arbitrarily large integer tokens are valid canonical JSON but return None;
        no whole integer is assembled or passed into Python's int digit guard.
        Domain schemas may reject them (for example finite float transcript times).
        """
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
                raise self.invalid()
            return prefix if length <= 32 else None
        if length > 32 or not _NUMBER.fullmatch(prefix):
            raise self.invalid()
        try:
            if canonical_json_bytes(json.loads(prefix)) != prefix.encode("ascii"):
                raise self.invalid()
        except (ValueError, OverflowError):
            raise self.invalid() from None
        return prefix


class BoundedJsonWriter:
    """A caller-owned output's byte ceiling and digest, checked before each write."""

    def __init__(self, destination: BinaryIO, *, maximum: int):
        if type(maximum) is not int or maximum < 0:
            raise StorageError("storage.invalid_request")
        self.destination = destination
        self.maximum = maximum
        self.size = 0
        self.digest = hashlib.sha256()

    def write(self, encoded: bytes) -> int:
        if self.size + len(encoded) > self.maximum:
            raise StorageError("storage.capacity_exhausted", retryable=True)
        for start in range(0, len(encoded), _CHUNK):
            chunk = encoded[start : start + _CHUNK]
            if self.destination.write(chunk) != len(chunk):
                raise StorageError("storage.local_io_failed")
            self.size += len(chunk)
            self.digest.update(chunk)
        return len(encoded)

    def value(self, value) -> None:
        """Emit a small caller-owned control, never an unbounded text/container."""
        self.write(canonical_json_bytes(value))
