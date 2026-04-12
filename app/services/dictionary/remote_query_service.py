from __future__ import annotations

import httpx

from packages.python.lumoralingo_dictionary.schemas.collins import CollinsWord
from packages.python.lumoralingo_dictionary.schemas.ldoce import LDOCEWord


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

    async def _fetch(self, source: str, word: str, include_raw_html: bool):
        params = {"include_raw_html": "true"} if include_raw_html else None
        headers = {"X-Dictionary-Service-Key": self._api_key} if self._api_key else None
        async with httpx.AsyncClient(timeout=self._timeout_seconds) as client:
            response = await client.get(
                f"{self._base_url}/api/dictionary/{source}/{word}",
                params=params,
                headers=headers,
            )
            response.raise_for_status()
            return response.json()
