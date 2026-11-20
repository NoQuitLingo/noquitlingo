from __future__ import annotations

import asyncio
import json
import logging
from typing import Any, Mapping

import httpx

from app.config import settings
from app.services.content.podcast.podcast_http_client import (
    get_podcast_ssl_verify,
)

from .apple_charts import AppleChartCache, ArtworkPrewarmScheduler

from .categories import (
    category_refs_for_slug,
    entry_matches_category,
    get_product_category,
    map_provider_categories,
)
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
    provider_category_values,
)
from .provider import (
    DiscoveryInvalidResponse,
    DiscoveryRateLimited,
    DiscoveryRequestRejected,
    DiscoveryUnavailable,
)


logger = logging.getLogger(__name__)
_APPLE_SEARCH_URL = "https://itunes.apple.com/search"
_MAX_RESPONSE_BYTES = 4 * 1024 * 1024


class AppleDiscoveryAdapter:
    def __init__(
        self,
        *,
        client: httpx.AsyncClient | None = None,
        chart_cache: AppleChartCache | None = None,
        artwork_prewarm_scheduler: ArtworkPrewarmScheduler | None = None,
    ) -> None:
        self._client = client
        self._owns_client = client is None
        self._client_lock = asyncio.Lock()
        self._chart_cache = chart_cache or AppleChartCache(
            artwork_prewarm_scheduler=artwork_prewarm_scheduler,
        )

    @property
    def descriptor(self) -> PodcastDiscoveryProviderDescriptor:
        return PodcastDiscoveryProviderDescriptor(id="apple", configured=True)

    async def _get_client(self) -> httpx.AsyncClient:
        if self._client is not None:
            return self._client
        async with self._client_lock:
            if self._client is None:
                self._client = httpx.AsyncClient(
                    timeout=httpx.Timeout(15.0, connect=5.0),
                    proxy=settings.PROXY_URL or None,
                    verify=get_podcast_ssl_verify(),
                    follow_redirects=False,
                    trust_env=False,
                )
        return self._client

    async def _get_json(
        self, url: str, *, params: Mapping[str, object]
    ) -> dict[str, Any]:
        client = await self._get_client()
        try:
            async with client.stream("GET", url, params=params) as response:
                if response.status_code == 429:
                    retry_after = _parse_retry_after(
                        response.headers.get("Retry-After")
                    )
                    raise DiscoveryRateLimited(
                        "The selected podcast discovery is temporarily rate limited.",
                        retry_after=retry_after,
                    )
                if response.status_code >= 500:
                    raise DiscoveryUnavailable(
                        "The selected podcast discovery is temporarily unavailable."
                    )
                if response.status_code >= 400:
                    raise DiscoveryRequestRejected(
                        "The podcast discovery rejected this request."
                    )
                body = await _read_bounded_body(response, _MAX_RESPONSE_BYTES)
        except DiscoveryRateLimited:
            raise
        except (DiscoveryUnavailable, DiscoveryRequestRejected):
            raise
        except httpx.TimeoutException as exc:
            raise DiscoveryUnavailable(
                "The selected podcast discovery timed out."
            ) from exc
        except httpx.TransportError as exc:
            raise DiscoveryUnavailable(
                "The selected podcast discovery could not be reached."
            ) from exc

        try:
            payload = json.loads(body)
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise DiscoveryInvalidResponse(
                "The selected podcast discovery returned an invalid response."
            ) from exc
        if not isinstance(payload, dict):
            raise DiscoveryInvalidResponse(
                "The selected podcast discovery returned an invalid response."
            )
        return payload

    async def search(self, query: PodcastSearchQuery) -> list[PodcastDiscoveryEntry]:
        product_category = get_product_category(query.category_slug)
        params: dict[str, object] = {
            "term": query.query,
            "media": "podcast",
            "entity": "podcast",
            "limit": query.limit,
            "country": query.country,
            "lang": "en_us",
            "explicit": "Yes" if query.allow_explicit else "No",
        }
        if product_category is not None:
            params["genreId"] = product_category.apple_genre_id

        payload = await self._get_json(_APPLE_SEARCH_URL, params=params)
        raw_results = payload.get("results")
        if not isinstance(raw_results, list):
            raise DiscoveryInvalidResponse(
                "The selected podcast discovery returned an invalid response."
            )
        # iTunes Search can return results outside the requested genre.
        return [
            entry
            for entry in self._normalize_items(raw_results, query=query)
            if entry_matches_category(entry.categories, query.category_slug)
        ][: query.limit]

    async def trending(
        self, query: PodcastTrendingQuery
    ) -> list[PodcastDiscoveryEntry]:
        category = get_product_category(query.category_slug)
        try:
            raw_results = await self._chart_cache.fetch(
                category_id=category.apple_genre_id if category else None,
                limit=query.limit,
                country=query.country,
                raise_on_failure=True,
            )
        except Exception as exc:
            raise DiscoveryUnavailable(
                "The selected podcast discovery is temporarily unavailable."
            ) from exc
        if not isinstance(raw_results, list):
            raise DiscoveryInvalidResponse(
                "The selected podcast discovery returned an invalid response."
            )
        return self._normalize_items(raw_results, query=query)[: query.limit]

    async def fetch_trending_raw(
        self,
        *,
        category_id: str | None = None,
        limit: int = 20,
        country: str = "US",
        force_refresh: bool = False,
        raise_on_failure: bool = False,
    ) -> list[dict[str, object]]:
        """Compatibility seam for legacy service callers.

        The cache and all Apple HTTP calls still belong to this adapter; this
        method only preserves the old raw-result shape for non-router callers.
        """

        return await self._chart_cache.fetch(
            category_id=category_id,
            limit=limit,
            country=country,
            force_refresh=force_refresh,
            raise_on_failure=raise_on_failure,
        )

    async def start_cache_refresher(self, *, initial_delay: int = 0) -> None:
        await self._chart_cache.start_refresher(initial_delay=initial_delay)

    async def refresh_cache(self, *, country: str = "US") -> None:
        await self._chart_cache.refresh(country=country)

    def _normalize_items(
        self,
        raw_items: list[object],
        *,
        query: PodcastSearchQuery | PodcastTrendingQuery,
    ) -> list[PodcastDiscoveryEntry]:
        entries: list[PodcastDiscoveryEntry] = []
        seen_urls: set[str] = set()
        selected_refs = (
            category_refs_for_slug(query.category_slug)
            if isinstance(query, PodcastTrendingQuery)
            else ()
        )

        for raw_item in raw_items:
            if not isinstance(raw_item, Mapping):
                continue
            title = clean_title(
                raw_item.get("collectionName")
                or raw_item.get("trackName")
                or raw_item.get("title")
            )
            rss_url = clean_url(raw_item.get("feedUrl") or raw_item.get("rss_url"))
            if not title or not rss_url or rss_url in seen_urls:
                continue
            explicit = coerce_explicit(
                raw_item.get("collectionExplicitness")
                or raw_item.get("trackExplicitness")
                or raw_item.get("explicit")
            )
            if explicit is True and not query.allow_explicit:
                continue

            language = clean_text(
                raw_item.get("language") or raw_item.get("languageCode"),
                max_length=32,
            )
            if (
                language
                and query.allowed_languages
                and not language_matches(language, query.allowed_languages)
            ):
                continue

            category_values = provider_category_values(raw_item.get("genres"))
            category_values.extend(
                provider_category_values(
                    raw_item.get("primaryGenreName") or raw_item.get("genre")
                )
            )
            categories = map_provider_categories(category_values)
            if not categories and selected_refs:
                categories = selected_refs

            seen_urls.add(rss_url)
            entries.append(
                PodcastDiscoveryEntry(
                    title=title,
                    rss_url=rss_url,
                    author=clean_text(
                        raw_item.get("artistName") or raw_item.get("author"),
                        max_length=300,
                    ),
                    artwork_url=clean_url(
                        raw_item.get("artworkUrl600")
                        or raw_item.get("artwork_url")
                        or raw_item.get("artworkUrl100")
                    ),
                    description=clean_text(
                        raw_item.get("description"), max_length=2000
                    ),
                    categories=categories,
                    language=language.lower() if language else None,
                    episode_count=coerce_non_negative_int(
                        raw_item.get("trackCount")
                        if "trackCount" in raw_item
                        else raw_item.get("episode_count")
                    ),
                    explicit=explicit,
                    is_subscribed=False,
                    itunes_id=coerce_positive_int(
                        raw_item.get("collectionId") or raw_item.get("itunes_id")
                    ),
                )
            )
        return entries

    async def aclose(self) -> None:
        if self._owns_client and self._client is not None:
            await self._client.aclose()
            self._client = None


async def _read_bounded_body(response: httpx.Response, maximum: int) -> bytes:
    raw_length = response.headers.get("Content-Length")
    if raw_length:
        try:
            if int(raw_length) > maximum:
                raise DiscoveryInvalidResponse(
                    "The selected podcast discovery response was too large."
                )
        except ValueError:
            pass
    chunks: list[bytes] = []
    downloaded = 0
    async for chunk in response.aiter_bytes():
        downloaded += len(chunk)
        if downloaded > maximum:
            raise DiscoveryInvalidResponse(
                "The selected podcast discovery response was too large."
            )
        chunks.append(chunk)
    return b"".join(chunks)


def _parse_retry_after(value: str | None) -> int | None:
    if not value:
        return None
    try:
        return max(int(float(value)), 0)
    except ValueError:
        return None
