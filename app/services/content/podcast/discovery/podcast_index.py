from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import random
import time
from collections.abc import Awaitable, Callable, Mapping
from datetime import UTC
from email.utils import parsedate_to_datetime
from typing import Any

import httpx

from app.config import settings
from app.services.content.podcast.podcast_http_client import (
    get_podcast_ssl_verify,
)

from .cache import (
    DiscoveryCacheLoad,
    DiscoveryResponseCache,
    build_discovery_cache_key,
)
from .categories import (
    entry_matches_category,
    get_product_category,
    map_provider_categories,
)
from .metrics import PodcastDiscoveryMetrics, podcast_discovery_metrics
from .models import (
    PodcastDiscoveryEntry,
    PodcastDiscoveryProviderDescriptor,
    PodcastSearchQuery,
    PodcastTrendingQuery,
)
from .normalization import (
    clean_text,
    clean_title,
    clean_url,
    coerce_explicit,
    coerce_non_negative_int,
    coerce_positive_int,
    language_matches,
    normalize_language,
    provider_category_values,
)
from .policy import (
    DEFAULT_DISCOVERY_MAX_RESULTS,
    DEFAULT_DISCOVERY_TIMEOUT_SECONDS,
)
from .provider import (
    DiscoveryAuthenticationFailed,
    DiscoveryInvalidResponse,
    DiscoveryNotConfigured,
    DiscoveryRateLimited,
    DiscoveryRequestRejected,
    DiscoveryUnavailable,
)


logger = logging.getLogger(__name__)
PODCAST_INDEX_BASE_URL = "https://api.podcastindex.org/api/1.0"
_DEFAULT_MAX_RESPONSE_BYTES = 4 * 1024 * 1024
_RETRYABLE_STATUS_CODES = frozenset({429, 500, 502, 503, 504})


def build_podcast_index_auth_headers(
    *,
    api_key: str,
    api_secret: str,
    user_agent: str,
    timestamp: int,
) -> dict[str, str]:
    timestamp_text = str(int(timestamp))
    authorization = hashlib.sha1(
        f"{api_key}{api_secret}{timestamp_text}".encode("utf-8")
    ).hexdigest()
    return {
        "User-Agent": user_agent,
        "X-Auth-Key": api_key,
        "X-Auth-Date": timestamp_text,
        "Authorization": authorization,
        "Accept": "application/json",
    }


class PodcastIndexDiscoveryAdapter:
    def __init__(
        self,
        *,
        api_key: str | None = None,
        api_secret: str | None = None,
        user_agent: str | None = None,
        client: httpx.AsyncClient | None = None,
        base_url: str = PODCAST_INDEX_BASE_URL,
        allow_test_base_url: bool = False,
        cache: DiscoveryResponseCache | None = None,
        time_fn: Callable[[], float] = time.time,
        sleep_fn: Callable[[float], Awaitable[None]] = asyncio.sleep,
        jitter_fn: Callable[[float, float], float] = random.uniform,
        max_results: int | None = None,
        max_response_bytes: int = _DEFAULT_MAX_RESPONSE_BYTES,
        max_cache_ttl_seconds: int = 12 * 3600,
        default_cache_ttl_seconds: int = 12 * 3600,
        retry_count: int = 2,
        metrics: PodcastDiscoveryMetrics | None = None,
    ) -> None:
        self._api_key = (
            api_key if api_key is not None else settings.PODCAST_INDEX_API_KEY
        ).strip()
        self._api_secret = (
            api_secret if api_secret is not None else settings.PODCAST_INDEX_API_SECRET
        ).strip()
        self._user_agent = (
            user_agent if user_agent is not None else settings.PODCAST_INDEX_USER_AGENT
        ).strip()
        normalized_base_url = base_url.rstrip("/")
        if normalized_base_url != PODCAST_INDEX_BASE_URL and not allow_test_base_url:
            raise ValueError("Podcast Index base URL overrides are test-only")
        self._base_url = normalized_base_url
        self._client = client
        self._owns_client = client is None
        self._client_lock = asyncio.Lock()
        self._cache = cache or DiscoveryResponseCache()
        self._time = time_fn
        self._sleep = sleep_fn
        self._jitter = jitter_fn
        configured_max_results = (
            DEFAULT_DISCOVERY_MAX_RESULTS if max_results is None else max_results
        )
        self._max_results = max(int(configured_max_results), 1)
        self._max_response_bytes = max(int(max_response_bytes), 1024)
        self._max_cache_ttl_seconds = max(int(max_cache_ttl_seconds), 0)
        self._default_cache_ttl_seconds = min(
            max(int(default_cache_ttl_seconds), 0), self._max_cache_ttl_seconds
        )
        self._retry_count = max(int(retry_count), 0)
        self._metrics = metrics or podcast_discovery_metrics

    @property
    def descriptor(self) -> PodcastDiscoveryProviderDescriptor:
        return PodcastDiscoveryProviderDescriptor(
            id="podcast_index",
            configured=bool(self._api_key and self._api_secret and self._user_agent),
        )

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is not None:
            return self._client
        async with self._client_lock:
            if self._client is None:
                timeout_seconds = max(DEFAULT_DISCOVERY_TIMEOUT_SECONDS, 1.0)
                self._client = httpx.AsyncClient(
                    base_url=self._base_url,
                    timeout=httpx.Timeout(
                        timeout_seconds,
                        connect=min(timeout_seconds, 5.0),
                        pool=min(timeout_seconds, 5.0),
                    ),
                    proxy=settings.PROXY_URL or None,
                    verify=get_podcast_ssl_verify(),
                    follow_redirects=False,
                    trust_env=False,
                    http2=False,
                )
        return self._client

    def _ensure_configured(self) -> None:
        if not self.descriptor.configured:
            raise DiscoveryNotConfigured(
                "Podcast Index is not configured on this server."
            )

    async def search(self, query: PodcastSearchQuery) -> list[PodcastDiscoveryEntry]:
        self._ensure_configured()
        requires_filtering = bool(query.category_slug or query.allowed_languages)
        candidate_limit = (
            min(self._max_results, max(query.limit * 4, query.limit))
            if requires_filtering
            else query.limit
        )
        params: dict[str, object] = {
            "q": query.query,
            "max": candidate_limit,
        }
        if not query.allow_explicit:
            params["clean"] = ""
        payload = await self._request_json(
            operation="search",
            path="/search/byterm",
            params=params,
        )
        entries = self._normalize_feeds(
            payload,
            category_slug=query.category_slug,
            allowed_languages=query.allowed_languages,
            allow_explicit=query.allow_explicit,
        )
        return entries[: query.limit]

    async def trending(
        self, query: PodcastTrendingQuery
    ) -> list[PodcastDiscoveryEntry]:
        self._ensure_configured()
        category = get_product_category(query.category_slug)
        params: dict[str, object] = {
            "max": query.limit,
        }
        if not query.allow_explicit:
            params["clean"] = ""
        if query.allowed_languages:
            params["lang"] = ",".join(query.allowed_languages)
        if category is not None:
            params["cat"] = category.podcast_index_category
        if query.since is not None:
            params["since"] = query.since
        payload = await self._request_json(
            operation="trending",
            path="/podcasts/trending",
            params=params,
        )
        entries = self._normalize_feeds(
            payload,
            category_slug=query.category_slug,
            allowed_languages=query.allowed_languages,
            allow_explicit=query.allow_explicit,
        )
        return entries[: query.limit]

    async def _request_json(
        self,
        *,
        operation: str,
        path: str,
        params: Mapping[str, object],
    ) -> dict[str, Any]:
        cache_key = build_discovery_cache_key(
            "podcast_index", operation, {"path": path, "params": dict(params)}
        )

        async def load() -> DiscoveryCacheLoad[dict[str, Any]]:
            payload, ttl_seconds = await self._request_json_uncached(
                operation=operation,
                path=path,
                params=params,
            )
            return DiscoveryCacheLoad(value=payload, ttl_seconds=ttl_seconds)

        result = await self._cache.get_or_load(cache_key, load)
        self._metrics.record_cache(
            provider="podcast_index",
            hit=result.cache_hit,
        )
        logger.info(
            "Podcast discovery cache: provider=podcast_index operation=%s hit=%s",
            operation,
            result.cache_hit,
        )
        return result.value

    async def _request_json_uncached(
        self,
        *,
        operation: str,
        path: str,
        params: Mapping[str, object],
    ) -> tuple[dict[str, Any], float | None]:
        client = await self._get_client()
        request_url = f"{self._base_url}/{path.lstrip('/')}"
        last_error: DiscoveryUnavailable | DiscoveryRateLimited | None = None

        for attempt in range(self._retry_count + 1):
            headers = build_podcast_index_auth_headers(
                api_key=self._api_key,
                api_secret=self._api_secret,
                user_agent=self._user_agent,
                timestamp=int(self._time()),
            )
            try:
                async with client.stream(
                    "GET", request_url, params=params, headers=headers
                ) as response:
                    status_code = response.status_code
                    if status_code in {401, 403}:
                        raise DiscoveryAuthenticationFailed(
                            "Podcast Index authentication failed. Check server credentials and UTC clock synchronization."
                        )
                    if status_code == 429:
                        retry_after = _parse_retry_after(
                            response.headers.get("Retry-After"), now=self._time()
                        )
                        last_error = DiscoveryRateLimited(
                            "Podcast Index is temporarily rate limited.",
                            retry_after=retry_after,
                        )
                        if attempt < self._retry_count:
                            await self._sleep(
                                _retry_delay(
                                    attempt,
                                    retry_after=retry_after,
                                    jitter_fn=self._jitter,
                                )
                            )
                            continue
                        raise last_error
                    if status_code in _RETRYABLE_STATUS_CODES:
                        last_error = DiscoveryUnavailable(
                            "Podcast Index is temporarily unavailable."
                        )
                        if attempt < self._retry_count:
                            await self._sleep(
                                _retry_delay(
                                    attempt,
                                    retry_after=None,
                                    jitter_fn=self._jitter,
                                )
                            )
                            continue
                        raise last_error
                    if 300 <= status_code < 400:
                        raise DiscoveryInvalidResponse(
                            "Podcast Index returned an unexpected redirect."
                        )
                    if status_code >= 400:
                        raise DiscoveryRequestRejected(
                            "Podcast Index rejected the discovery request."
                        )

                    body = await _read_bounded_body(
                        response, maximum=self._max_response_bytes
                    )
                    ttl_seconds = _cache_ttl_from_headers(
                        response.headers,
                        now=self._time(),
                        maximum=self._max_cache_ttl_seconds,
                        default=self._default_cache_ttl_seconds,
                    )
            except (
                DiscoveryAuthenticationFailed,
                DiscoveryInvalidResponse,
                DiscoveryRequestRejected,
                DiscoveryRateLimited,
                DiscoveryUnavailable,
            ):
                raise
            except (httpx.TimeoutException, httpx.TransportError) as exc:
                last_error = DiscoveryUnavailable("Podcast Index could not be reached.")
                if attempt < self._retry_count:
                    await self._sleep(
                        _retry_delay(
                            attempt,
                            retry_after=None,
                            jitter_fn=self._jitter,
                        )
                    )
                    continue
                raise last_error from exc

            try:
                payload = json.loads(body)
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise DiscoveryInvalidResponse(
                    "Podcast Index returned invalid JSON."
                ) from exc
            _validate_json_shape(payload)
            if not isinstance(payload, dict):
                raise DiscoveryInvalidResponse(
                    "Podcast Index returned an invalid response."
                )
            upstream_status = payload.get("status")
            if upstream_status not in {None, "true", True}:
                raise DiscoveryInvalidResponse(
                    "Podcast Index reported an unsuccessful response."
                )
            logger.info(
                "Podcast discovery upstream: provider=podcast_index operation=%s status=%s",
                operation,
                status_code,
            )
            return payload, ttl_seconds

        if last_error is not None:
            raise last_error
        raise DiscoveryUnavailable("Podcast Index is temporarily unavailable.")

    def _normalize_feeds(
        self,
        payload: Mapping[str, object],
        *,
        category_slug: str | None,
        allowed_languages: tuple[str, ...],
        allow_explicit: bool,
    ) -> list[PodcastDiscoveryEntry]:
        raw_feeds = payload.get("feeds")
        if not isinstance(raw_feeds, list):
            raise DiscoveryInvalidResponse(
                "Podcast Index returned an invalid feed list."
            )

        entries: list[PodcastDiscoveryEntry] = []
        seen_urls: set[str] = set()
        for raw_feed in raw_feeds:
            if not isinstance(raw_feed, Mapping):
                continue
            if _is_truthy_flag(raw_feed.get("dead")):
                continue
            duplicate_id = coerce_positive_int(
                raw_feed.get("duplicateOf") or raw_feed.get("feedDuplicateOf")
            )
            if duplicate_id is not None:
                continue

            title = clean_title(raw_feed.get("title"))
            rss_url = clean_url(raw_feed.get("url"))
            if not title or not rss_url or rss_url in seen_urls:
                continue
            language = normalize_language(raw_feed.get("language"))
            if not language_matches(language, allowed_languages):
                continue
            explicit = coerce_explicit(raw_feed.get("explicit"))
            if explicit is True and not allow_explicit:
                continue

            categories = map_provider_categories(
                provider_category_values(raw_feed.get("categories"))
            )
            if not entry_matches_category(categories, category_slug):
                continue

            seen_urls.add(rss_url)
            entries.append(
                PodcastDiscoveryEntry(
                    title=title,
                    rss_url=rss_url,
                    author=clean_text(
                        raw_feed.get("author") or raw_feed.get("ownerName"),
                        max_length=300,
                    ),
                    artwork_url=clean_url(
                        raw_feed.get("artwork") or raw_feed.get("image")
                    ),
                    description=clean_text(
                        raw_feed.get("description"), max_length=2000
                    ),
                    categories=categories,
                    language=language,
                    episode_count=coerce_non_negative_int(raw_feed.get("episodeCount")),
                    explicit=explicit,
                    is_subscribed=False,
                    itunes_id=coerce_positive_int(raw_feed.get("itunesId")),
                )
            )
        return entries

    async def aclose(self) -> None:
        if self._owns_client and self._client is not None:
            await self._client.aclose()
            self._client = None


async def _read_bounded_body(response: httpx.Response, *, maximum: int) -> bytes:
    raw_length = response.headers.get("Content-Length")
    if raw_length:
        try:
            if int(raw_length) > maximum:
                raise DiscoveryInvalidResponse(
                    "Podcast Index response exceeded the size limit."
                )
        except ValueError:
            pass
    chunks: list[bytes] = []
    downloaded = 0
    async for chunk in response.aiter_bytes():
        downloaded += len(chunk)
        if downloaded > maximum:
            raise DiscoveryInvalidResponse(
                "Podcast Index response exceeded the size limit."
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _validate_json_shape(
    value: object, *, max_depth: int = 20, max_nodes: int = 50_000
) -> None:
    nodes = 0
    stack: list[tuple[object, int]] = [(value, 0)]
    while stack:
        current, depth = stack.pop()
        nodes += 1
        if nodes > max_nodes or depth > max_depth:
            raise DiscoveryInvalidResponse(
                "Podcast Index response exceeded structural limits."
            )
        if isinstance(current, dict):
            stack.extend((item, depth + 1) for item in current.values())
        elif isinstance(current, list):
            stack.extend((item, depth + 1) for item in current)


def _cache_ttl_from_headers(
    headers: Mapping[str, str],
    *,
    now: float,
    maximum: int,
    default: float | None = None,
) -> float | None:
    if maximum <= 0:
        return None
    cache_control = headers.get("Cache-Control", "")
    directives: dict[str, str | None] = {}
    for raw_directive in cache_control.split(","):
        name, separator, raw_value = raw_directive.strip().partition("=")
        if name:
            directives[name.lower()] = (
                raw_value.strip().strip('"') if separator else None
            )
    if "no-store" in directives or "no-cache" in directives:
        return None
    for name in ("s-maxage", "max-age"):
        raw_value = directives.get(name)
        if raw_value is None:
            continue
        try:
            return float(min(max(int(raw_value), 0), maximum)) or None
        except ValueError:
            return None

    expires = headers.get("Expires")
    if not expires:
        return min(max(float(default or 0), 0.0), float(maximum)) or None
    try:
        expires_at = parsedate_to_datetime(expires)
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=UTC)
        ttl = expires_at.timestamp() - now
    except (TypeError, ValueError, OverflowError):
        return None
    return min(max(ttl, 0.0), float(maximum)) or None


def _parse_retry_after(value: str | None, *, now: float) -> int | None:
    if not value:
        return None
    try:
        return max(int(float(value)), 0)
    except ValueError:
        pass
    try:
        retry_at = parsedate_to_datetime(value)
        if retry_at.tzinfo is None:
            retry_at = retry_at.replace(tzinfo=UTC)
        return max(int(retry_at.timestamp() - now), 0)
    except (TypeError, ValueError, OverflowError):
        return None


def _retry_delay(
    attempt: int,
    *,
    retry_after: int | None,
    jitter_fn: Callable[[float, float], float],
) -> float:
    if retry_after is not None:
        return float(retry_after)
    base = min(0.25 * (2**attempt), 1.0)
    return base + jitter_fn(0.0, base * 0.25)


def _is_truthy_flag(value: object) -> bool:
    if value is True or value == 1:
        return True
    return isinstance(value, str) and value.strip().lower() in {"true", "yes", "1"}
