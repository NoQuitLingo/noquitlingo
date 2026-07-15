from __future__ import annotations

from lumoralingo_dictionary.artifacts import (
    DictionarySourceRegistry,
    parse_source_concurrency_limits,
)

from ..config import settings


dictionary_source_registry = DictionarySourceRegistry(
    artifact_dir=settings.DICTIONARY_ARTIFACTS_DIR,
    cache_max_size=settings.DICTIONARY_CACHE_MAX_SIZE,
    source_concurrency_limit=settings.DICTIONARY_SOURCE_CONCURRENCY_LIMIT,
    source_concurrency_limits=parse_source_concurrency_limits(
        settings.DICTIONARY_SOURCE_CONCURRENCY_LIMITS
    ),
    require_registry=(
        (settings.DICTIONARY_SERVICE_PROFILE or "default").strip().lower()
        == "self-host"
    ),
)
