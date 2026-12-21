from __future__ import annotations

import asyncio
import logging
from typing import TypeVar
from urllib.parse import quote

import httpx
from pydantic import BaseModel

from app.language_core import DEFAULT_LEARNING_LANGUAGE
from app.services.core.observability import log_event
from lumoralingo_dictionary.schemas.artifact import (
    DictionaryLookupResponse,
    DictionarySourceListResponse,
)

logger = logging.getLogger(__name__)


class DictionaryServiceClientError(RuntimeError):
    pass


_ResponseModel = TypeVar("_ResponseModel", bound=BaseModel)


def validate_remote_dictionary_response(
    model: type[_ResponseModel], payload: object
) -> _ResponseModel:
    try:
        return model.model_validate(payload)
    except Exception:
        # Validation errors can embed the entire selection-bearing payload.
        raise DictionaryServiceClientError(
            "Invalid dictionary service response"
        ) from None


def lookup_language_query(learning_language: str) -> str:
    # The existing, unqualified endpoint and artifacts are English only.
    return (
        ""
        if learning_language == "en"
        else f"?learning_language={quote(learning_language, safe='')}"
    )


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
        return validate_remote_dictionary_response(
            DictionarySourceListResponse, payload
        )

    async def lookup_source(
        self,
        source_id: str,
        word: str,
        *,
        learning_language: str = DEFAULT_LEARNING_LANGUAGE,
    ) -> DictionaryLookupResponse:
        payload = await self._fetch_path(
            f"/api/dictionary/sources/{source_id}/lookup/{quote(word, safe='')}"
            f"{lookup_language_query(learning_language)}"
        )
        return validate_remote_dictionary_response(DictionaryLookupResponse, payload)

    async def lookup_sources(
        self,
        word: str,
        source_ids: list[str] | None = None,
        *,
        learning_language: str = DEFAULT_LEARNING_LANGUAGE,
    ) -> list[DictionaryLookupResponse]:
        selected_source_ids = source_ids
        if source_ids is None or learning_language != "en":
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

    async def _default_source_ids(self, learning_language: str) -> list[str]:
        sources = await self.list_sources()
        return [
            source.source_id
            for source in sources.for_language(learning_language).items
            if source.status == "ready" and "entry" in source.capabilities
        ]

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
        except Exception as exc:
            log_event(
                logger,
                "dictionary.source_lookup_failed",
                level=logging.ERROR,
                fields={"source_id": source_id, "error_type": type(exc).__name__},
            )
            return DictionaryLookupResponse(source_id=source_id, word=word, found=False)

    async def _fetch_path(self, path: str):
        headers = {"X-Dictionary-Service-Key": self._api_key} if self._api_key else None
        try:
            response = await self._get_client().get(
                f"{self._base_url}{path}",
                headers=headers,
            )
            response.raise_for_status()
            return response.json()
        except Exception as exc:
            log_event(
                logger,
                "dictionary.remote_request_failed",
                level=logging.ERROR,
                fields={
                    "error_type": type(exc).__name__,
                    "status_code": (
                        exc.response.status_code
                        if isinstance(exc, httpx.HTTPStatusError)
                        else None
                    ),
                },
            )
            raise DictionaryServiceClientError(
                "Dictionary service request failed"
            ) from None
