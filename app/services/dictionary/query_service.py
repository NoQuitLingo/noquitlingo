from __future__ import annotations

import asyncio
import logging
from time import perf_counter
from typing import Protocol

from bs4 import BeautifulSoup

from app.config import settings
from lumoralingo_dictionary.parsers.collins import collins_parser
from lumoralingo_dictionary.parsers.ldoce import ldoce_parser
from lumoralingo_dictionary.schemas.collins import CollinsWord
from lumoralingo_dictionary.schemas.ldoce import LDOCEWord
from app.services.dictionary.remote_query_service import RemoteDictionaryQueryService
from app.services.dictionary.sqlite_backend import SQLiteDictionaryBackend

logger = logging.getLogger(__name__)


class DictionaryQueryService(Protocol):
    async def lookup_collins(
        self, word: str, include_raw_html: bool = False
    ) -> CollinsWord: ...

    async def lookup_ldoce(
        self, word: str, include_raw_html: bool = False
    ) -> LDOCEWord: ...


class LocalDictionaryQueryService:
    def __init__(
        self, backend: SQLiteDictionaryBackend | None = None, cache_max_size: int = 500
    ):
        self._backend = backend or SQLiteDictionaryBackend()
        self._cache: dict[tuple[str, str, bool], CollinsWord | LDOCEWord] = {}
        self._inflight: dict[tuple[str, str, bool], asyncio.Task] = {}
        self._cache_max_size = cache_max_size

    async def lookup_collins(
        self, word: str, include_raw_html: bool = False
    ) -> CollinsWord:
        async def _work():
            return await self._lookup_collins_uncached(word, include_raw_html)

        result = await self._get_or_create("collins", word, include_raw_html, _work)
        assert isinstance(result, CollinsWord)
        return result

    async def lookup_ldoce(
        self, word: str, include_raw_html: bool = False
    ) -> LDOCEWord:
        async def _work():
            html = await self._backend.lookup_html("ldoce", word)
            if not html:
                return LDOCEWord(word=word, found=False)
            return ldoce_parser.parse(html, word, include_raw_html=include_raw_html)

        result = await self._get_or_create("ldoce", word, include_raw_html, _work)
        assert isinstance(result, LDOCEWord)
        return result

    async def _lookup_collins_uncached(
        self, word: str, include_raw_html: bool, depth: int = 0
    ) -> CollinsWord:
        html = await self._backend.lookup_html("collins", word)
        if not html:
            return CollinsWord(word=word, found=False)

        parsed = collins_parser.parse(html, word, include_raw_html=include_raw_html)
        if not (
            parsed.found
            and parsed.entry
            and len(parsed.entry.senses) == 0
            and depth < 2
        ):
            return parsed

        soup = BeautifulSoup(html, "lxml")
        cross_ref = collins_parser._extract_cross_reference(soup)
        if not cross_ref or cross_ref.lower() == word.lower():
            return parsed

        ref_parsed = await self._lookup_collins_uncached(
            cross_ref, include_raw_html, depth=depth + 1
        )
        if ref_parsed.found and ref_parsed.entry and len(ref_parsed.entry.senses) > 0:
            return CollinsWord(
                word=word,
                found=True,
                entry=ref_parsed.entry,
                raw_html=html if include_raw_html else None,
            )
        return parsed

    async def _get_or_create(
        self, source: str, word: str, include_raw_html: bool, factory
    ):
        key = (source, word.lower(), include_raw_html)
        started_at = perf_counter()
        logger.info(
            "dictionary_lookup_start source=%s word=%s include_raw_html=%s",
            source,
            word,
            include_raw_html,
        )
        cached = self._cache.get(key)
        if cached is not None:
            logger.info(
                "dictionary_cache_hit source=%s word=%s include_raw_html=%s latency_ms=%.2f",
                source,
                word,
                include_raw_html,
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
                "dictionary_lookup_error source=%s word=%s include_raw_html=%s latency_ms=%.2f",
                source,
                word,
                include_raw_html,
                (perf_counter() - started_at) * 1000,
            )
            raise
        finally:
            self._inflight.pop(key, None)

        self._cache_result(key, result)
        logger.info(
            "dictionary_lookup_complete source=%s word=%s include_raw_html=%s cache_hit=false found=%s latency_ms=%.2f",
            source,
            word,
            include_raw_html,
            getattr(result, "found", None),
            (perf_counter() - started_at) * 1000,
        )
        return result

    def _cache_result(self, key, result):
        if len(self._cache) >= self._cache_max_size:
            keys_to_remove = list(self._cache.keys())[: self._cache_max_size // 2]
            for cache_key in keys_to_remove:
                del self._cache[cache_key]
        self._cache[key] = result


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
    return LocalDictionaryQueryService()


dictionary_query_service: DictionaryQueryService = create_dictionary_query_service()
