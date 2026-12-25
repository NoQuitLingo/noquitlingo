from __future__ import annotations

from typing import Protocol, runtime_checkable

from noquitlingo_dictionary.schemas.artifact import (
    DictionaryLookupResponse,
    DictionarySourceListResponse,
)


@runtime_checkable
class DictionaryQueryService(Protocol):
    async def list_sources(self) -> DictionarySourceListResponse: ...

    async def lookup_source(
        self,
        source_id: str,
        word: str,
        *,
        learning_language: str = "en",
    ) -> DictionaryLookupResponse: ...

    async def lookup_sources(
        self,
        word: str,
        source_ids: list[str] | None = None,
        *,
        learning_language: str = "en",
    ) -> list[DictionaryLookupResponse]: ...

    async def is_ready(self) -> bool: ...
