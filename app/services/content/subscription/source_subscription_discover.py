import asyncio
import logging
import time
from typing import Any, Dict, Optional
from urllib.parse import urlparse

import httpx

from app.config import settings

DISCOVER_FETCH_TIMEOUT_SECONDS = 20.0

_REMOTE_JSON_CACHE: Dict[str, tuple[float, Dict[str, Any]]] = {}
_REMOTE_JSON_REFRESH_TASKS: Dict[str, asyncio.Task[None]] = {}
_REMOTE_JSON_INFLIGHT: Dict[str, asyncio.Task[Dict[str, Any]]] = {}

logger = logging.getLogger(__name__)


def _headers_for_url(url: str) -> Dict[str, str]:
    headers: Dict[str, str] = {}
    token = settings.GITHUB_TOKEN.strip()
    if not token:
        return headers

    host = (urlparse(url).hostname or "").lower()
    if host in {"raw.githubusercontent.com", "api.github.com", "github.com"}:
        headers["Authorization"] = f"Bearer {token}"
        headers["Accept"] = "application/vnd.github+json"
    return headers


def _http_client(headers: Optional[Dict[str, str]] = None) -> httpx.AsyncClient:
    proxies = settings.PROXY_URL if settings.PROXY_URL else None
    return httpx.AsyncClient(
        timeout=DISCOVER_FETCH_TIMEOUT_SECONDS,
        follow_redirects=True,
        proxy=proxies,
        verify=settings.OUTBOUND_SSL_VERIFY,
        headers=headers,
    )


async def _fetch_json_uncached(url: str) -> Dict[str, Any]:
    async with _http_client(headers=_headers_for_url(url)) as client:
        response = await client.get(url)
        response.raise_for_status()
        payload = response.json()
    if not isinstance(payload, dict):
        raise ValueError("Invalid discover JSON payload")
    _REMOTE_JSON_CACHE[url] = (time.time(), payload)
    return payload


def _ensure_background_refresh(url: str) -> None:
    existing = _REMOTE_JSON_REFRESH_TASKS.get(url)
    if existing and not existing.done():
        return

    async def _refresh() -> None:
        try:
            await _fetch_json_uncached(url)
        except Exception:
            logger.warning(
                "Background discover refresh failed for %s", url, exc_info=True
            )
        finally:
            current = _REMOTE_JSON_REFRESH_TASKS.get(url)
            if current is task:
                _REMOTE_JSON_REFRESH_TASKS.pop(url, None)

    task = asyncio.create_task(_refresh())
    _REMOTE_JSON_REFRESH_TASKS[url] = task


async def fetch_discover_json(url: str) -> Dict[str, Any]:
    ttl_seconds = max(int(settings.DISCOVER_REMOTE_CACHE_TTL_SECONDS), 0)
    now = time.time()
    cached = _REMOTE_JSON_CACHE.get(url)
    if cached and ttl_seconds > 0:
        cached_at, payload = cached
        if now - cached_at <= ttl_seconds:
            return payload

    if cached is not None:
        _ensure_background_refresh(url)
        return cached[1]

    inflight = _REMOTE_JSON_INFLIGHT.get(url)
    if inflight and not inflight.done():
        return await inflight

    task = asyncio.create_task(_fetch_json_uncached(url))
    _REMOTE_JSON_INFLIGHT[url] = task
    try:
        return await task
    finally:
        current = _REMOTE_JSON_INFLIGHT.get(url)
        if current is task:
            _REMOTE_JSON_INFLIGHT.pop(url, None)


def invalidate_discover_json(url: str) -> None:
    _REMOTE_JSON_CACHE.pop(url, None)
