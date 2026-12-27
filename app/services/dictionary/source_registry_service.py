from __future__ import annotations

import logging
from urllib.parse import quote

import httpx

from app.config import settings
from app.services.core.observability import log_event
from app.services.dictionary.remote_query_service import (
    DictionaryServiceClientError,
    lookup_language_query,
    validate_remote_dictionary_response,
)
from noquitlingo_dictionary.artifacts import (
    DictionarySourceNotFoundError,
    DictionarySourceRegistry,
    parse_source_concurrency_limits,
)
from noquitlingo_dictionary.artifacts.reader import normalize_resource_path
from noquitlingo_dictionary.schemas.artifact import (
    DictionaryHtmlLookupResponse,
    DictionaryLookupResponse,
    DictionaryResourceLookupResponse,
    DictionarySourceDetail,
    DictionarySourceListResponse,
)

logger = logging.getLogger(__name__)


class RemoteDictionarySourceRequestError(RuntimeError):
    def __init__(self, status_code: int, detail: object) -> None:
        super().__init__(str(detail))
        self.status_code = status_code
        self.detail = detail


class RemoteDictionarySourceService:
    def __init__(self, base_url: str, timeout_seconds: float = 10.0, api_key: str = ""):
        self._base_url = base_url.rstrip("/")
        self._timeout_seconds = timeout_seconds
        self._api_key = api_key.strip()
        self._client: httpx.AsyncClient | None = None

    async def list_sources(self) -> DictionarySourceListResponse:
        payload = await self._fetch("/api/dictionary/sources")
        return validate_remote_dictionary_response(
            DictionarySourceListResponse, payload
        )

    async def get_source(self, source_id: str) -> DictionarySourceDetail:
        payload = await self._fetch(f"/api/dictionary/sources/{source_id}")
        return validate_remote_dictionary_response(DictionarySourceDetail, payload)

    async def lookup(
        self, source_id: str, word: str, *, learning_language: str = "en"
    ) -> DictionaryLookupResponse:
        safe_word = quote(word, safe="")
        payload = await self._fetch(
            f"/api/dictionary/sources/{source_id}/lookup/{safe_word}"
            f"{lookup_language_query(learning_language)}"
        )
        return validate_remote_dictionary_response(DictionaryLookupResponse, payload)

    async def lookup_html(
        self, source_id: str, word: str, *, learning_language: str = "en"
    ) -> DictionaryHtmlLookupResponse:
        safe_word = quote(word, safe="")
        payload = await self._fetch(
            f"/api/dictionary/sources/{source_id}/html/{safe_word}"
            f"{lookup_language_query(learning_language)}"
        )
        return validate_remote_dictionary_response(
            DictionaryHtmlLookupResponse, payload
        )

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

    async def plan_local_import(self, request: dict[str, object]):
        return await self._post_control_json(
            "/api/dictionary/local-imports/plan",
            request,
        )

    async def get_local_import_capabilities(self):
        return await self._fetch_control_json(
            "/api/dictionary/local-imports/capabilities"
        )

    async def start_local_import_job(self, request: dict[str, object]):
        return await self._post_control_json(
            "/api/dictionary/local-imports/jobs",
            request,
        )

    async def list_local_import_jobs(self):
        return await self._fetch_control_json("/api/dictionary/local-imports/jobs")

    async def get_local_import_job(self, job_id: str):
        return await self._fetch_control_json(
            f"/api/dictionary/local-imports/jobs/{job_id}"
        )

    async def cancel_local_import_job(self, job_id: str):
        return await self._post_control_json(
            f"/api/dictionary/local-imports/jobs/{job_id}/cancel",
            {},
        )

    async def retry_local_import_job(self, job_id: str):
        return await self._post_control_json(
            f"/api/dictionary/local-imports/jobs/{job_id}/retry",
            {},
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

    def _headers(self) -> dict[str, str] | None:
        return {"X-Dictionary-Service-Key": self._api_key} if self._api_key else None

    def _control_timeout(self) -> float:
        return max(self._timeout_seconds, 60.0)

    async def _fetch(self, path: str):
        try:
            response = await self._get_client().get(
                f"{self._base_url}{path}", headers=self._headers()
            )
            if response.status_code == 404:
                raise DictionarySourceNotFoundError("Dictionary source not found")
            response.raise_for_status()
            return response.json()
        except DictionarySourceNotFoundError:
            raise
        except Exception as exc:
            log_event(
                logger,
                "dictionary.remote_source_request_failed",
                level=logging.ERROR,
                fields={"error_type": type(exc).__name__},
            )
            raise DictionaryServiceClientError(
                "Dictionary source request failed"
            ) from None

    async def _fetch_resource(self, path: str) -> httpx.Response:
        try:
            response = await self._get_client().get(
                f"{self._base_url}{path}", headers=self._headers()
            )
            if response.status_code == 404:
                raise DictionarySourceNotFoundError("Dictionary resource not found")
            if response.status_code == 422:
                raise ValueError("invalid dictionary resource path")
            response.raise_for_status()
            return response
        except (DictionarySourceNotFoundError, ValueError):
            raise
        except Exception as exc:
            log_event(
                logger,
                "dictionary.remote_resource_request_failed",
                level=logging.ERROR,
                fields={"error_type": type(exc).__name__},
            )
            raise DictionaryServiceClientError(
                "Dictionary resource request failed"
            ) from None

    async def _fetch_control_json(self, path: str):
        try:
            response = await self._get_client().get(
                f"{self._base_url}{path}",
                headers=self._headers(),
                timeout=self._control_timeout(),
            )
            if not response.is_success:
                raise self._control_error(response)
            return response.json()
        except RemoteDictionarySourceRequestError:
            raise
        except Exception:
            logger.exception("remote_dictionary_control_request_failed path=%s", path)
            raise

    async def _post_control_json(self, path: str, payload: dict[str, object]):
        try:
            response = await self._get_client().post(
                f"{self._base_url}{path}",
                json=payload,
                headers=self._headers(),
                timeout=self._control_timeout(),
            )
            if not response.is_success:
                raise self._control_error(response)
            return response.json()
        except RemoteDictionarySourceRequestError:
            raise
        except Exception:
            logger.exception("remote_dictionary_control_request_failed path=%s", path)
            raise

    @staticmethod
    def _control_error(response: httpx.Response) -> RemoteDictionarySourceRequestError:
        detail: object = response.text or response.reason_phrase
        try:
            payload = response.json()
            if isinstance(payload, dict) and "detail" in payload:
                detail = payload["detail"]
            else:
                detail = payload
        except Exception:
            pass
        return RemoteDictionarySourceRequestError(response.status_code, detail)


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
