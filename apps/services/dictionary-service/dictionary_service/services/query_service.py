from __future__ import annotations

from lumoralingo_dictionary.contracts import DictionaryQueryService
from lumoralingo_dictionary.runtime.artifact_query import ArtifactDictionaryQueryService

from ..config import settings
from .source_registry_service import dictionary_source_registry


class LocalDictionaryQueryService(ArtifactDictionaryQueryService):
    def __init__(
        self,
        registry=None,
        collins_source_id: str | None = None,
        ldoce_source_id: str | None = None,
        cache_max_size: int | None = None,
    ):
        super().__init__(
            registry=registry or dictionary_source_registry,
            collins_source_id=(
                collins_source_id or settings.DICTIONARY_COLLINS_SOURCE_ID
            ),
            ldoce_source_id=ldoce_source_id or settings.DICTIONARY_LDOCE_SOURCE_ID,
            cache_max_size=cache_max_size or settings.DICTIONARY_CACHE_MAX_SIZE,
        )


dictionary_query_service: DictionaryQueryService = LocalDictionaryQueryService()
