from __future__ import annotations

from lumoralingo_dictionary.contracts import DictionaryQueryService
from lumoralingo_dictionary.runtime.query import (
    LocalDictionaryQueryService as SharedLocalDictionaryQueryService,
)

from ..config import settings
from .sqlite_backend import SQLiteDictionaryBackend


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
