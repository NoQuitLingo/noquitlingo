from __future__ import annotations

import asyncio
import logging
from time import perf_counter

from lumoralingo_dictionary.adapters import entry_to_collins_word, entry_to_ldoce_word
from lumoralingo_dictionary.artifacts import (
    DictionarySourceNotFoundError,
    DictionarySourceRegistry,
)
from lumoralingo_dictionary.runtime.cache import BoundedResultCache
from lumoralingo_dictionary.schemas.collins import CollinsWord
from lumoralingo_dictionary.schemas.ldoce import LDOCEWord


logger = logging.getLogger(__name__)


class ArtifactDictionaryQueryService:
    def __init__(
        self,
        *,
        registry: DictionarySourceRegistry,
        collins_source_id: str,
        ldoce_source_id: str,
        cache_max_size: int = 500,
    ):
        self._registry = registry
        self._collins_source_id = collins_source_id
        self._ldoce_source_id = ldoce_source_id
        self._cache: BoundedResultCache[tuple[str, str], CollinsWord | LDOCEWord] = (
            BoundedResultCache(max_size=cache_max_size)
        )
        self._inflight: dict[tuple[str, str], asyncio.Task] = {}

    async def lookup_collins(self, word: str) -> CollinsWord:
        async def _work() -> CollinsWord:
            try:
                response = await self._registry.lookup(self._collins_source_id, word)
            except DictionarySourceNotFoundError:
                return CollinsWord(word=word, found=False)
            return entry_to_collins_word(
                response.entry if response.found else None,
                word=word,
            )

        result = await self._get_or_create("collins", word, _work)
        assert isinstance(result, CollinsWord)
        return result

    async def lookup_ldoce(self, word: str) -> LDOCEWord:
        async def _work() -> LDOCEWord:
            try:
                response = await self._registry.lookup(self._ldoce_source_id, word)
            except DictionarySourceNotFoundError:
                return LDOCEWord(word=word, found=False)
            return entry_to_ldoce_word(
                response.entry if response.found else None,
                word=word,
            )

        result = await self._get_or_create("ldoce", word, _work)
        assert isinstance(result, LDOCEWord)
        return result

    async def is_ready(self) -> bool:
        for source_id in (self._collins_source_id, self._ldoce_source_id):
            try:
                source = await self._registry.get_source(source_id)
            except DictionarySourceNotFoundError:
                return False
            if source.status != "ready" or "entry" not in source.capabilities:
                return False
        return True

    async def _get_or_create(self, source: str, word: str, factory):
        key = (source, word.strip().lower())
        started_at = perf_counter()
        logger.info("dictionary_lookup_start source=%s word=%s", source, word)
        cached = self._cache.get(key)
        if cached is not None:
            logger.info(
                "dictionary_cache_hit source=%s word=%s latency_ms=%.2f",
                source,
                word,
                (perf_counter() - started_at) * 1000,
            )
            return cached

        existing = self._inflight.get(key)
        if existing is not None:
            return await existing

        task = asyncio.create_task(factory())
        self._inflight[key] = task
        try:
            result = await task
        except Exception:
            logger.exception(
                "dictionary_lookup_error source=%s word=%s latency_ms=%.2f",
                source,
                word,
                (perf_counter() - started_at) * 1000,
            )
            raise
        finally:
            self._inflight.pop(key, None)

        self._cache.set(key, result)
        logger.info(
            "dictionary_lookup_complete source=%s word=%s cache_hit=false found=%s latency_ms=%.2f",
            source,
            word,
            getattr(result, "found", None),
            (perf_counter() - started_at) * 1000,
        )
        return result
