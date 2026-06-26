from __future__ import annotations

import asyncio
import logging
from urllib.parse import quote

import httpx

from lumoralingo_dictionary.schemas.artifact import (
    DictionaryLookupResponse,
    DictionarySourceListResponse,
)
from lumoralingo_dictionary.schemas.collins import CollinsWord
from lumoralingo_dictionary.schemas.ldoce import LDOCEWord

logger = logging.getLogger(__name__)


class DictionaryServiceClientError(RuntimeError):
    pass


class RemoteDictionaryQueryService:
    def __init__(
        self,
        base_url: str,
        timeout_seconds: float = 10.0,
        api_key: str = "",
    ):
        self._base_url = base_url.rstrip("/")
        self._timeout_seconds = timeout_seconds
        self._api_key = api_key.strip()
        self._client: httpx.AsyncClient | None = None

    async def list_sources(self) -> DictionarySourceListResponse:
        payload = await self._fetch_path("/api/dictionary/sources")
        return DictionarySourceListResponse.model_validate(payload)

    async def lookup_source(
        self,
        source_id: str,
        word: str,
    ) -> DictionaryLookupResponse:
        payload = await self._fetch_path(
            f"/api/dictionary/sources/{source_id}/lookup/{quote(word, safe='')}"
        )
        return DictionaryLookupResponse.model_validate(payload)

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
        payload = await self._fetch("collins", word)
        return CollinsWord.model_validate(payload)

    async def lookup_ldoce(self, word: str) -> LDOCEWord:
        payload = await self._fetch("ldoce", word)
        return LDOCEWord.model_validate(payload)

    async def is_ready(self) -> bool:
        return True

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(timeout=self._timeout_seconds)
        return self._client

    async def aclose(self) -> None:
        if self._client is None:
            return
        await self._client.aclose()
        self._client = None

    async def _default_source_ids(self) -> list[str]:
        sources = await self.list_sources()
        return [
            source.source_id
            for source in sources.items
            if source.status == "ready" and "entry" in source.capabilities
        ]

    async def _lookup_source_safely(
        self,
        source_id: str,
        word: str,
    ) -> DictionaryLookupResponse:
        try:
            return await self.lookup_source(source_id, word)
        except Exception:
            logger.exception(
                "dictionary_source_lookup_error source=%s word=%s remote=true",
                source_id,
                word,
            )
            return DictionaryLookupResponse(source_id=source_id, word=word, found=False)

    async def _fetch(self, source: str, word: str):
        headers = {"X-Dictionary-Service-Key": self._api_key} if self._api_key else None
        logger.info(
            "dictionary_lookup_start source=%s word=%s remote=true",
            source,
            word,
        )
        try:
            response = await self._get_client().get(
                f"{self._base_url}/api/dictionary/{source}/{word}",
                headers=headers,
            )
            response.raise_for_status()
            payload = response.json()
            logger.info(
                "dictionary_lookup_complete source=%s word=%s remote=true found=%s",
                source,
                word,
                payload.get("found"),
            )
            return payload
        except Exception:
            logger.exception(
                "dictionary_lookup_error source=%s word=%s remote=true",
                source,
                word,
            )
            raise DictionaryServiceClientError(
                f"Dictionary service lookup failed for source={source} word={word}"
            ) from None

    async def _fetch_path(self, path: str):
        headers = {"X-Dictionary-Service-Key": self._api_key} if self._api_key else None
        try:
            response = await self._get_client().get(
                f"{self._base_url}{path}",
                headers=headers,
            )
            response.raise_for_status()
            return response.json()
        except Exception:
            logger.exception("dictionary_service_request_failed path=%s", path)
            raise DictionaryServiceClientError(
                f"Dictionary service request failed for path={path}"
            ) from None
