from __future__ import annotations

import asyncio

from noquitlingo_dictionary.artifacts import (
    DictionarySourceNotFoundError,
    DictionarySourceRegistry,
)
from noquitlingo_dictionary.schemas.artifact import (
    DictionaryLookupResponse,
    DictionarySourceListResponse,
)


class ArtifactDictionaryQueryService:
    def __init__(
        self,
        *,
        registry: DictionarySourceRegistry,
    ):
        self._registry = registry

    async def list_sources(self) -> DictionarySourceListResponse:
        return await self._registry.list_sources()

    async def lookup_source(
        self,
        source_id: str,
        word: str,
        *,
        learning_language: str = "en",
    ) -> DictionaryLookupResponse:
        return await self._registry.lookup(
            source_id, word, learning_language=learning_language
        )

    async def lookup_sources(
        self,
        word: str,
        source_ids: list[str] | None = None,
        *,
        learning_language: str = "en",
    ) -> list[DictionaryLookupResponse]:
        ready = await self._default_source_ids(learning_language)
        selected_source_ids = (
            ready
            if source_ids is None
            else [s for s in dict.fromkeys(source_ids) if s in ready]
        )
        if not selected_source_ids:
            return []
        return await asyncio.gather(
            *(
                self._lookup_source_safely(source_id, word, learning_language)
                for source_id in selected_source_ids
            )
        )

    async def is_ready(self) -> bool:
        return bool(await self._default_source_ids())

    async def _lookup_source_safely(
        self,
        source_id: str,
        word: str,
        learning_language: str,
    ) -> DictionaryLookupResponse:
        try:
            return await self.lookup_source(
                source_id, word, learning_language=learning_language
            )
        except DictionarySourceNotFoundError:
            return DictionaryLookupResponse(source_id=source_id, word=word, found=False)

    async def _default_source_ids(self, learning_language: str = "en") -> list[str]:
        sources = await self._registry.list_sources()
        return [
            source.source_id
            for source in sources.for_language(learning_language).items
            if source.status == "ready" and "entry" in source.capabilities
        ]
