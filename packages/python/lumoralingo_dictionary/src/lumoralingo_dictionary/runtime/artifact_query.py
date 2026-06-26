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
from lumoralingo_dictionary.schemas.artifact import (
    DictionaryLookupResponse,
    DictionarySourceListResponse,
)
from lumoralingo_dictionary.schemas.collins import CollinsWord
from lumoralingo_dictionary.schemas.ldoce import LDOCEWord


logger = logging.getLogger(__name__)


class ArtifactDictionaryQueryService:
    def __init__(
        self,
        *,
        registry: DictionarySourceRegistry,
        collins_source_id: str | None = None,
        ldoce_source_id: str | None = None,
        cache_max_size: int = 500,
    ):
        self._registry = registry
        self._collins_source_id = _normalize_optional_source_id(collins_source_id)
        self._ldoce_source_id = _normalize_optional_source_id(ldoce_source_id)
        self._cache: BoundedResultCache[tuple[str, str], CollinsWord | LDOCEWord] = (
            BoundedResultCache(max_size=cache_max_size)
        )
        self._inflight: dict[tuple[str, str], asyncio.Task] = {}

    async def list_sources(self) -> DictionarySourceListResponse:
        return await self._registry.list_sources()

    async def lookup_source(
        self,
        source_id: str,
        word: str,
    ) -> DictionaryLookupResponse:
        return await self._registry.lookup(source_id, word)

    async def lookup_sources(
        self,
        word: str,
        source_ids: list[str] | None = None,
    ) -> list[DictionaryLookupResponse]:
        selected_source_ids = source_ids or await self._default_source_ids()
        if not selected_source_ids:
            return []
        return await asyncio.gather(
            *(
                self._lookup_source_safely(source_id, word)
                for source_id in selected_source_ids
            )
        )

    async def lookup_collins(self, word: str) -> CollinsWord:
        if not self._collins_source_id:
            return CollinsWord(word=word, found=False)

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
        if not self._ldoce_source_id:
            return LDOCEWord(word=word, found=False)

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
        compatibility_source_ids = [
            source_id
            for source_id in (self._collins_source_id, self._ldoce_source_id)
            if source_id
        ]
        if not compatibility_source_ids:
            return bool(await self._default_source_ids())

        for source_id in compatibility_source_ids:
            try:
                source = await self._registry.get_source(source_id)
            except DictionarySourceNotFoundError:
                return False
            if source.status != "ready" or "entry" not in source.capabilities:
                return False
        return True

    async def _lookup_source_safely(
        self,
        source_id: str,
        word: str,
    ) -> DictionaryLookupResponse:
        try:
            return await self.lookup_source(source_id, word)
        except DictionarySourceNotFoundError:
            return DictionaryLookupResponse(source_id=source_id, word=word, found=False)

    async def _default_source_ids(self) -> list[str]:
        sources = await self._registry.list_sources()
        return [
            source.source_id
            for source in sources.items
            if source.status == "ready" and "entry" in source.capabilities
        ]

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


def _normalize_optional_source_id(value: str | None) -> str | None:
    normalized = (value or "").strip()
    return normalized or None
