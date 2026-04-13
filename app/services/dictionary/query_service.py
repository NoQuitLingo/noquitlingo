from __future__ import annotations

from app.config import settings
from lumoralingo_dictionary.contracts import DictionaryQueryService
from lumoralingo_dictionary.factories import create_local_query_service
from lumoralingo_dictionary.runtime.query import (
    LocalDictionaryQueryService as SharedLocalDictionaryQueryService,
)
from app.services.dictionary.remote_query_service import RemoteDictionaryQueryService
from app.services.dictionary.sqlite_backend import SQLiteDictionaryBackend


class LocalDictionaryQueryService(SharedLocalDictionaryQueryService):
    def __init__(
        self, backend: SQLiteDictionaryBackend | None = None, cache_max_size: int = 500
    ):
        super().__init__(
            backend=backend or SQLiteDictionaryBackend(), cache_max_size=cache_max_size
        )


def create_dictionary_query_service() -> DictionaryQueryService:
    mode = (settings.DICTIONARY_QUERY_MODE or "local").strip().lower()
    if mode == "remote":
        base_url = settings.DICTIONARY_SERVICE_BASE_URL.strip()
        if not base_url:
            raise ValueError(
                "DICTIONARY_SERVICE_BASE_URL is required when DICTIONARY_QUERY_MODE=remote"
            )
        return RemoteDictionaryQueryService(
            base_url=base_url,
            timeout_seconds=settings.DICTIONARY_SERVICE_TIMEOUT_SECONDS,
            api_key=settings.DICTIONARY_SERVICE_API_KEY,
        )
    return create_local_query_service(base_dir="resources/dictionaries")


dictionary_query_service: DictionaryQueryService = create_dictionary_query_service()
