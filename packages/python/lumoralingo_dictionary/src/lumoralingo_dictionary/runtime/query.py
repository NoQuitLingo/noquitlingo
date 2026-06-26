from __future__ import annotations

import asyncio
import inspect
import logging
from time import perf_counter

from lumoralingo_dictionary.adapters import collins_word_to_entry, ldoce_word_to_entry
from lumoralingo_dictionary.contracts import DictionaryBackend
from lumoralingo_dictionary.parsers.collins import (
    collins_parser,
    extract_collins_cross_reference,
)
from lumoralingo_dictionary.parsers.ldoce import ldoce_parser
from lumoralingo_dictionary.runtime.backends import SQLiteDictionaryBackend
from lumoralingo_dictionary.runtime.cache import BoundedResultCache
from lumoralingo_dictionary.schemas.artifact import (
    DictionaryLookupResponse,
    DictionarySourceListResponse,
    DictionarySourceSummary,
)
from lumoralingo_dictionary.schemas.collins import CollinsWord
from lumoralingo_dictionary.schemas.ldoce import LDOCEWord

logger = logging.getLogger(__name__)


class LocalDictionaryQueryService:
    def __init__(
        self,
        backend: DictionaryBackend | None = None,
        cache_max_size: int = 500,
    ):
        if backend is None:
            raise ValueError(
                "backend is required for shared LocalDictionaryQueryService"
            )
        self._backend = backend
        self._cache: BoundedResultCache[tuple[str, str], CollinsWord | LDOCEWord] = (
            BoundedResultCache(max_size=cache_max_size)
        )
        self._inflight: dict[tuple[str, str], asyncio.Task] = {}
        self._cache_max_size = cache_max_size

    async def list_sources(self) -> DictionarySourceListResponse:
        return DictionarySourceListResponse(
            items=[
                DictionarySourceSummary(
                    source_id="collins",
                    display_name="Collins",
                    kind="local",
                    format="legacy-html",
                    capabilities=["entry"],
                    status="ready",
                ),
                DictionarySourceSummary(
                    source_id="ldoce",
                    display_name="LDOCE",
                    kind="local",
                    format="legacy-html",
                    capabilities=["entry"],
                    status="ready",
                ),
            ]
        )

    async def lookup_source(
        self,
        source_id: str,
        word: str,
    ) -> DictionaryLookupResponse:
        normalized_source_id = source_id.strip().lower()
        if normalized_source_id == "collins":
            parsed = await self.lookup_collins(word)
            entry = (
                collins_word_to_entry(parsed, source_id="collins")
                if parsed.found
                else None
            )
            return DictionaryLookupResponse(
                source_id="collins",
                word=word,
                found=entry is not None,
                entry=entry,
            )
        if normalized_source_id == "ldoce":
            parsed = await self.lookup_ldoce(word)
            entry = (
                ldoce_word_to_entry(parsed, source_id="ldoce") if parsed.found else None
            )
            return DictionaryLookupResponse(
                source_id="ldoce",
                word=word,
                found=entry is not None,
                entry=entry,
            )
        return DictionaryLookupResponse(source_id=source_id, word=word, found=False)

    async def lookup_sources(
        self,
        word: str,
        source_ids: list[str] | None = None,
    ) -> list[DictionaryLookupResponse]:
        selected_source_ids = source_ids or ["collins", "ldoce"]
        return await asyncio.gather(
            *(self.lookup_source(source_id, word) for source_id in selected_source_ids)
        )

    async def lookup_collins(self, word: str) -> CollinsWord:
        async def _work():
            return await self._lookup_collins_uncached(word)

        result = await self._get_or_create("collins", word, _work)
        assert isinstance(result, CollinsWord)
        return result

    async def lookup_ldoce(self, word: str) -> LDOCEWord:
        async def _work():
            html = await self._backend.lookup_html("ldoce", word)
            if not html:
                return LDOCEWord(word=word, found=False)
            return ldoce_parser.parse(html, word)

        result = await self._get_or_create("ldoce", word, _work)
        assert isinstance(result, LDOCEWord)
        return result

    async def is_ready(self) -> bool:
        checker = getattr(self._backend, "is_ready", None)
        if checker is None:
            return True
        result = checker()
        if inspect.isawaitable(result):
            result = await result
        return bool(result)

    async def _lookup_collins_uncached(self, word: str, depth: int = 0) -> CollinsWord:
        html = await self._backend.lookup_html("collins", word)
        if not html:
            return CollinsWord(word=word, found=False)

        parsed = collins_parser.parse(html, word)
        if not (
            parsed.found
            and parsed.entry
            and len(parsed.entry.senses) == 0
            and depth < 2
        ):
            return parsed

        cross_ref = extract_collins_cross_reference(html)
        if not cross_ref or cross_ref.lower() == word.lower():
            return parsed

        ref_parsed = await self._lookup_collins_uncached(cross_ref, depth=depth + 1)
        if ref_parsed.found and ref_parsed.entry and len(ref_parsed.entry.senses) > 0:
            return CollinsWord(
                word=word,
                found=True,
                entry=ref_parsed.entry,
            )
        return parsed

    async def _get_or_create(self, source: str, word: str, factory):
        key = (source, word.lower())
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

        self._cache_result(key, result)
        logger.info(
            "dictionary_lookup_complete source=%s word=%s cache_hit=false found=%s latency_ms=%.2f",
            source,
            word,
            getattr(result, "found", None),
            (perf_counter() - started_at) * 1000,
        )
        return result

    def _cache_result(self, key, result):
        self._cache.set(key, result)


def create_local_dictionary_query_service(
    base_dir: str | None = None,
    cache_max_size: int = 500,
) -> LocalDictionaryQueryService:
    if base_dir is None:
        raise ValueError("base_dir is required when creating a shared backend")
    backend = SQLiteDictionaryBackend(base_dir=base_dir)
    return LocalDictionaryQueryService(
        backend=backend,
        cache_max_size=cache_max_size,
    )
