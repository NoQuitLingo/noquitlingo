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

    async def lookup_collins(
        self, word: str, include_raw_html: bool = False
    ) -> CollinsWord:
        payload = await self._fetch("collins", word, include_raw_html)
        return CollinsWord.model_validate(payload)

    async def lookup_ldoce(
        self, word: str, include_raw_html: bool = False
    ) -> LDOCEWord:
        payload = await self._fetch("ldoce", word, include_raw_html)
        return LDOCEWord.model_validate(payload)

    async def is_ready(self) -> bool:
        return True

    async def _fetch(self, source: str, word: str, include_raw_html: bool):
        params = {"include_raw_html": "true"} if include_raw_html else None
        headers = {"X-Dictionary-Service-Key": self._api_key} if self._api_key else None
        logger.info(
            "dictionary_lookup_start source=%s word=%s include_raw_html=%s remote=true",
            source,
            word,
            include_raw_html,
        )
        async with httpx.AsyncClient(timeout=self._timeout_seconds) as client:
            try:
                response = await client.get(
                    f"{self._base_url}/api/dictionary/{source}/{word}",
                    params=params,
                    headers=headers,
                )
                response.raise_for_status()
                payload = response.json()
                logger.info(
                    "dictionary_lookup_complete source=%s word=%s include_raw_html=%s remote=true found=%s",
                    source,
                    word,
                    include_raw_html,
                    payload.get("found"),
                )
                return payload
            except Exception:
                logger.exception(
                    "dictionary_lookup_error source=%s word=%s include_raw_html=%s remote=true",
                    source,
                    word,
                    include_raw_html,
                )
                raise DictionaryServiceClientError(
                    f"Dictionary service lookup failed for source={source} word={word}"
                ) from None
