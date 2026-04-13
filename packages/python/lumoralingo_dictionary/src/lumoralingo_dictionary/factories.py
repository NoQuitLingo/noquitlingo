from __future__ import annotations

from lumoralingo_dictionary.runtime.backends import SQLiteDictionaryBackend
from lumoralingo_dictionary.runtime.query import LocalDictionaryQueryService


def create_local_query_service(
    base_dir: str,
    cache_max_size: int = 500,
) -> LocalDictionaryQueryService:
    return LocalDictionaryQueryService(
        backend=SQLiteDictionaryBackend(base_dir=base_dir),
        cache_max_size=cache_max_size,
    )
