from __future__ import annotations

from typing import Protocol

from lumoralingo_dictionary.runtime.query import (
    LocalDictionaryQueryService as SharedLocalDictionaryQueryService,
)
from lumoralingo_dictionary.schemas.collins import CollinsWord
from lumoralingo_dictionary.schemas.ldoce import LDOCEWord

from ..config import settings
from .sqlite_backend import SQLiteDictionaryBackend


class DictionaryQueryService(Protocol):
    async def lookup_collins(
        self, word: str, include_raw_html: bool = False
    ) -> CollinsWord: ...

    async def lookup_ldoce(
        self, word: str, include_raw_html: bool = False
    ) -> LDOCEWord: ...

    async def is_ready(self) -> bool: ...


class LocalDictionaryQueryService(SharedLocalDictionaryQueryService):
    def __init__(
        self,
        backend: SQLiteDictionaryBackend | None = None,
        cache_max_size: int | None = None,
    ):
        super().__init__(
            backend=backend or SQLiteDictionaryBackend(),
            cache_max_size=cache_max_size or settings.DICTIONARY_CACHE_MAX_SIZE,
        )


dictionary_query_service: DictionaryQueryService = LocalDictionaryQueryService()
