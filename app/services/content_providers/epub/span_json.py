"""Bounded JSON emission from workspace spans and small generated control values.

Containers are single-pass iterables. A Ref copies a fully validated canonical
value, never a model loaded from a complete chapter. The caller owns all indexes,
output handles and reservations in the same blocking operation.
"""

from dataclasses import dataclass
from typing import BinaryIO, Iterable

from app.services.content.core.canonical_json_stream import BoundedJsonWriter
from app.services.content_providers.epub.fragment_index import (
    CanonicalFragmentIndex,
    JsonSpan,
)
from app.services.core.managed_storage import StorageError


@dataclass(frozen=True)
class Ref:
    index: CanonicalFragmentIndex
    span: JsonSpan


@dataclass(frozen=True)
class EncodedJson:
    """One complete private subprojection; handle and byte reservation stay owned.

    Only a successful JsonWriter output may be supplied, never unvalidated input.
    The same blocking owner may rewind/read this handle until final composition.
    """

    source: BinaryIO
    size: int


@dataclass(frozen=True)
class Array:
    values: Iterable


@dataclass(frozen=True)
class Object:
    entries: Iterable[tuple[str | Ref, object]]


class JsonWriter(BoundedJsonWriter):
    """Bounded byte emission extended with validated EPUB spans and iterables."""

    def value(self, value) -> None:
        if isinstance(value, Ref):
            value.index.copy(value.span, self)
        elif isinstance(value, EncodedJson):
            if type(value.size) is not int or value.size < 0:
                raise StorageError("storage.invalid_request")
            if self.size + value.size > self.maximum:
                raise StorageError("storage.capacity_exhausted", retryable=True)
            value.source.flush()
            value.source.seek(0)
            remaining = value.size
            while remaining:
                chunk = value.source.read(min(remaining, 64 * 1024))
                if not chunk or len(chunk) > remaining:
                    raise StorageError("storage.local_io_failed")
                self.write(chunk)
                remaining -= len(chunk)
        elif isinstance(value, Array):
            self.write(b"[")
            for ordinal, item in enumerate(value.values):
                if ordinal:
                    self.write(b",")
                self.value(item)
            self.write(b"]")
        elif isinstance(value, Object):
            self.write(b"{")
            for ordinal, (key, item) in enumerate(value.entries):
                if ordinal:
                    self.write(b",")
                self.value(key)
                self.write(b":")
                self.value(item)
            self.write(b"}")
        else:
            # Only caller-owned small controls/defaults enter this branch.
            # Large strings/metadata must remain Refs, not materialized values.
            super().value(value)
