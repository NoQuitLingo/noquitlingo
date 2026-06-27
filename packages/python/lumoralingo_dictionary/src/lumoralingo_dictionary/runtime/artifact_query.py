from __future__ import annotations

import asyncio

from lumoralingo_dictionary.artifacts import (
    DictionarySourceNotFoundError,
    DictionarySourceRegistry,
)
from lumoralingo_dictionary.schemas.artifact import (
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

    async def is_ready(self) -> bool:
        return bool(await self._default_source_ids())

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
