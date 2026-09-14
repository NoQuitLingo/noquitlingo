from __future__ import annotations

import json
import tempfile
from collections.abc import Iterator, Sequence
from typing import overload

from app.services.content_providers.epub.artifact_codec import (
    _document_from_payload,
    _document_payload,
    canonical_json_bytes,
)
from app.services.content_providers.epub.rich_content import RichDocument


class EpubDocumentSpool(Sequence[RichDocument]):
    """Worker-local scratch storage; retain only one decoded document at a time.

    The anonymous temporary file is reclaimed even when the RSS supervisor kills
    the worker. This is not a persisted artifact or a source of parser identity.
    """

    def __init__(self) -> None:
        self._file = tempfile.TemporaryFile()
        self._offsets: list[tuple[int, int]] = []

    def append(self, document: RichDocument) -> None:
        encoded = canonical_json_bytes(_document_payload(document))
        self._file.seek(0, 2)
        self._offsets.append((self._file.tell(), len(encoded)))
        self._file.write(encoded)

    def __len__(self) -> int:
        return len(self._offsets)

    @overload
    def __getitem__(self, index: int) -> RichDocument: ...

    @overload
    def __getitem__(self, index: slice) -> list[RichDocument]: ...

    def __getitem__(self, index: int | slice) -> RichDocument | list[RichDocument]:
        if isinstance(index, slice):
            return [self[i] for i in range(*index.indices(len(self)))]
        offset, length = self._offsets[index]
        self._file.seek(offset)
        return _document_from_payload(json.loads(self._file.read(length)))

    def __iter__(self) -> Iterator[RichDocument]:
        for index in range(len(self)):
            yield self[index]
