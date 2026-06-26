from __future__ import annotations

import logging
from urllib.parse import quote

import httpx

from app.config import settings
from lumoralingo_dictionary.artifacts import (
    DictionarySourceNotFoundError,
    DictionarySourceRegistry,
    parse_source_concurrency_limits,
)
from lumoralingo_dictionary.artifacts.reader import normalize_resource_path
from lumoralingo_dictionary.schemas.artifact import (
    DictionaryHtmlLookupResponse,
    DictionaryLookupResponse,
    DictionaryResourceLookupResponse,
    DictionarySourceDetail,
    DictionarySourceListResponse,
)

logger = logging.getLogger(__name__)


class RemoteDictionarySourceService:
    def __init__(self, base_url: str, timeout_seconds: float = 10.0, api_key: str = ""):
        self._base_url = base_url.rstrip("/")
        self._timeout_seconds = timeout_seconds
        self._api_key = api_key.strip()
        self._client: httpx.AsyncClient | None = None

    async def list_sources(self) -> DictionarySourceListResponse:
        payload = await self._fetch("/api/dictionary/sources")
        return DictionarySourceListResponse.model_validate(payload)

    async def get_source(self, source_id: str) -> DictionarySourceDetail:
        payload = await self._fetch(f"/api/dictionary/sources/{source_id}")
        return DictionarySourceDetail.model_validate(payload)

    async def lookup(
        self, source_id: str, word: str
    ) -> DictionaryLookupResponse:
        safe_word = quote(word, safe="")
        payload = await self._fetch(
            f"/api/dictionary/sources/{source_id}/lookup/{safe_word}"
        )
        return DictionaryLookupResponse.model_validate(payload)

    async def lookup_html(
        self, source_id: str, word: str
    ) -> DictionaryHtmlLookupResponse:
        safe_word = quote(word, safe="")
        payload = await self._fetch(
            f"/api/dictionary/sources/{source_id}/html/{safe_word}"
        )
        return DictionaryHtmlLookupResponse.model_validate(payload)

    async def lookup_resource(
        self, source_id: str, path: str
    ) -> DictionaryResourceLookupResponse:
        normalized_path = normalize_resource_path(path)
        safe_path = quote(normalized_path, safe="/")
        response = await self._fetch_resource(
            f"/api/dictionary/sources/{source_id}/assets/{safe_path}"
        )
        return DictionaryResourceLookupResponse(
            source_id=source_id,
            path=normalized_path,
            found=True,
            content=response.content,
            media_type=response.headers.get("content-type")
            or "application/octet-stream",
            content_hash=response.headers.get("x-dictionary-resource-hash"),
            content_size_bytes=len(response.content),
        )

    async def aclose(self) -> None:
        if self._client is None:
            return
        await self._client.aclose()
        self._client = None

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(timeout=self._timeout_seconds)
        return self._client

    async def _fetch(self, path: str):
        headers = {"X-Dictionary-Service-Key": self._api_key} if self._api_key else None
        try:
            response = await self._get_client().get(
                f"{self._base_url}{path}", headers=headers
            )
            if response.status_code == 404:
                raise DictionarySourceNotFoundError(path)
            response.raise_for_status()
            return response.json()
        except DictionarySourceNotFoundError:
            raise
        except Exception:
            logger.exception("remote_dictionary_source_request_failed path=%s", path)
            raise

    async def _fetch_resource(self, path: str) -> httpx.Response:
        headers = {"X-Dictionary-Service-Key": self._api_key} if self._api_key else None
        try:
            response = await self._get_client().get(
                f"{self._base_url}{path}", headers=headers
            )
            if response.status_code == 404:
                raise DictionarySourceNotFoundError(path)
            if response.status_code == 422:
                raise ValueError("invalid dictionary resource path")
            response.raise_for_status()
            return response
        except (DictionarySourceNotFoundError, ValueError):
            raise
        except Exception:
            logger.exception("remote_dictionary_resource_request_failed path=%s", path)
            raise


def create_dictionary_source_registry_service():
    mode = (settings.DICTIONARY_QUERY_MODE or "local").strip().lower()
    if mode == "remote":
        return RemoteDictionarySourceService(
            base_url=settings.DICTIONARY_SERVICE_BASE_URL,
            timeout_seconds=settings.DICTIONARY_SERVICE_TIMEOUT_SECONDS,
            api_key=settings.DICTIONARY_SERVICE_API_KEY,
        )
    return DictionarySourceRegistry(
        artifact_dir=settings.DICTIONARY_ARTIFACTS_DIR,
        cache_max_size=settings.DICTIONARY_CACHE_MAX_SIZE,
        source_concurrency_limit=settings.DICTIONARY_SOURCE_CONCURRENCY_LIMIT,
        source_concurrency_limits=parse_source_concurrency_limits(
            settings.DICTIONARY_SOURCE_CONCURRENCY_LIMITS
        ),
    )


dictionary_source_service = create_dictionary_source_registry_service()
