from __future__ import annotations

import logging

import httpx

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
