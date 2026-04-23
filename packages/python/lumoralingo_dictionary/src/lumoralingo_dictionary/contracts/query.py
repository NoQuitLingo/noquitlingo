from __future__ import annotations

from typing import Protocol, runtime_checkable

from lumoralingo_dictionary.schemas.collins import CollinsWord
from lumoralingo_dictionary.schemas.ldoce import LDOCEWord


@runtime_checkable
class DictionaryQueryService(Protocol):
    async def lookup_collins(self, word: str) -> CollinsWord: ...

    async def lookup_ldoce(self, word: str) -> LDOCEWord: ...

    async def is_ready(self) -> bool: ...
