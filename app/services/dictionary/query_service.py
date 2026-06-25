from __future__ import annotations

from app.config import settings
from lumoralingo_dictionary.artifacts import (
    DictionarySourceRegistry,
    parse_source_concurrency_limits,
)
from lumoralingo_dictionary.contracts import DictionaryQueryService
from lumoralingo_dictionary.runtime.artifact_query import ArtifactDictionaryQueryService

from app.services.dictionary.remote_query_service import RemoteDictionaryQueryService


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
    registry = DictionarySourceRegistry(
        artifact_dir=settings.DICTIONARY_ARTIFACTS_DIR,
        cache_max_size=settings.DICTIONARY_CACHE_MAX_SIZE,
        source_concurrency_limit=settings.DICTIONARY_SOURCE_CONCURRENCY_LIMIT,
        source_concurrency_limits=parse_source_concurrency_limits(
            settings.DICTIONARY_SOURCE_CONCURRENCY_LIMITS
        ),
    )
    return ArtifactDictionaryQueryService(
        registry=registry,
        collins_source_id=settings.DICTIONARY_COLLINS_SOURCE_ID,
        ldoce_source_id=settings.DICTIONARY_LDOCE_SOURCE_ID,
        cache_max_size=settings.DICTIONARY_CACHE_MAX_SIZE,
    )


dictionary_query_service: DictionaryQueryService = create_dictionary_query_service()
