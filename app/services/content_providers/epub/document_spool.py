from __future__ import annotations

from collections.abc import Iterator, Sequence
from dataclasses import replace
from typing import overload

from app.services.content_providers.epub.rich_content import RichDocument
from app.services.content_providers.epub.scratch import (
    DiskSequence,
    DiskText,
    EpubScratch,
)


class EpubDocumentSpool(Sequence[RichDocument]):
    """Retain chapter descriptors, never serialize/reload a whole rich chapter.

    Each block and provenance record lives in worker-local scratch storage.
    Repeated book-wide passes read only the fields they actually consume.
    """

    def __init__(self) -> None:
        self.scratch = EpubScratch()
        self._documents: list[RichDocument] = []

    def append(self, document: RichDocument) -> None:
        def spill(values):
            return (
                values
                if isinstance(values, DiskSequence)
                else self.scratch.sequence(values)
            )

        self._documents.append(
            replace(
                document,
                text=document.text
                if isinstance(document.text, DiskText)
                else self.scratch.text(document.text),
                blocks=spill(document.blocks),
                events=spill(document.events),
                dispositions=spill(document.dispositions),
                previous_sentence_anchor_pairs=spill(
                    document.previous_sentence_anchor_pairs
                ),
            )
        )

    def __len__(self) -> int:
        return len(self._documents)

    @overload
    def __getitem__(self, index: int) -> RichDocument: ...

    @overload
    def __getitem__(self, index: slice) -> list[RichDocument]: ...

    def __getitem__(self, index: int | slice) -> RichDocument | list[RichDocument]:
        return self._documents[index]

    def __iter__(self) -> Iterator[RichDocument]:
        return iter(self._documents)
