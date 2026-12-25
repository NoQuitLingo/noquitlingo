from __future__ import annotations

from typing import Literal, Protocol, runtime_checkable

DictionarySource = Literal["collins", "ldoce"]


@runtime_checkable
class DictionaryBackend(Protocol):
    async def lookup_html(self, source: DictionarySource, word: str) -> str | None: ...
