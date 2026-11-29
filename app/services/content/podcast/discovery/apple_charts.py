from __future__ import annotations

import asyncio
import json
import logging
import os
import re
from collections.abc import Callable, Iterable
from datetime import datetime
from pathlib import Path
from typing import Any, Mapping

import httpx

from app.config import settings
from app.core.datetime_utils import utc_now
from app.services.content.podcast.podcast_http_client import (
    get_podcast_ssl_verify,
)

from .categories import PRODUCT_PODCAST_CATEGORIES

logger = logging.getLogger(__name__)

_APPLE_V1_URL = "https://itunes.apple.com/{country}/rss/toppodcasts/limit={limit}/genre={category}/json"
_APPLE_V2_URLS = (
    "https://rss.marketingtools.apple.com/api/v2/{country}/podcasts/top/{limit}/podcasts.json",
    "https://rss.applemarketingtools.com/api/v2/{country}/podcasts/top/{limit}/podcasts.json",
)
_APPLE_LOOKUP_URL = "https://itunes.apple.com/lookup"
_COUNTRY_RE = re.compile(r"^[A-Z]{2}$")
_SNAPSHOT_SCHEMA_VERSION = 1
_MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024
_MAX_RESPONSE_BYTES = 4 * 1024 * 1024
_DEFAULT_SNAPSHOT_NAME = "podcast-trending-v1.json"
_BACKGROUND_REFRESH_COUNTRY = "US"
_GLOBAL_ARTWORK_PREWARM_LIMIT = 50

ArtworkPrewarmScheduler = Callable[[Iterable[str | None]], int]


def _noop_artwork_prewarm_scheduler(_source_urls: Iterable[str | None]) -> int:
    return 0


def enrich_trending_results_from_lookup(
    results: list[dict[str, Any]], lookup_items: list[dict[str, Any]]
) -> None:
    lookup_by_id = {
        str(item.get("collectionId")): item
        for item in lookup_items
        if item.get("collectionId") is not None
    }
    for result in results:
        lookup_item = lookup_by_id.get(str(result.get("itunes_id")))
        if not lookup_item:
            continue
        if lookup_item.get("feedUrl"):
            result["rss_url"] = lookup_item["feedUrl"]
        if lookup_item.get("artworkUrl600"):
            result["artwork_url"] = lookup_item["artworkUrl600"]
        if lookup_item.get("collectionExplicitness") is not None:
            result["explicit"] = lookup_item["collectionExplicitness"]
        elif lookup_item.get("trackExplicitness") is not None:
            result["explicit"] = lookup_item["trackExplicitness"]
        if isinstance(lookup_item.get("genres"), list):
            result["genres"] = lookup_item["genres"]
        if lookup_item.get("trackCount") is not None:
            result["episode_count"] = lookup_item["trackCount"]


class AppleChartCache:
    """Apple-only chart retrieval, cache, and last-known-good snapshot."""

    category_ids = tuple(
        category.apple_genre_id for category in PRODUCT_PODCAST_CATEGORIES
    )

    def __init__(
        self,
        snapshot_path: Path | None = None,
        *,
        artwork_prewarm_scheduler: ArtworkPrewarmScheduler | None = None,
    ) -> None:
        self._trending_cache: dict[str, dict[str, Any]] = {}
        self.cache_ttl = 12 * 3600
        self.cache_size = 100
        self._snapshot_path = Path(snapshot_path or self._default_snapshot_path())
        self._snapshot_loaded = False
        self._snapshot_lock = asyncio.Lock()
        self._artwork_prewarm_scheduler = (
            artwork_prewarm_scheduler or _noop_artwork_prewarm_scheduler
        )

    @staticmethod
    def _default_snapshot_path() -> Path:
        return settings.USER_HOME / "cache" / _DEFAULT_SNAPSHOT_NAME

    @staticmethod
    def _country(value: str | None) -> str:
        country = str(value or "US").strip().upper()
        return country if _COUNTRY_RE.fullmatch(country) else "US"

    @classmethod
    def _cache_key(cls, country: str, category_id: str | None) -> str:
        # Keep the historical US keys readable so an existing snapshot remains
        # useful after the provider moved behind the discovery adapter.
        scope = str(category_id) if category_id else "global"
        return scope if country == "US" else f"{country}:{scope}"

    @staticmethod
    def _read_snapshot(path: Path) -> dict[str, dict[str, Any]]:
        if not path.is_file():
            return {}
        if path.stat().st_size > _MAX_SNAPSHOT_BYTES:
            raise ValueError("Podcast trending snapshot exceeds the size limit")

        payload = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(payload, dict):
            raise ValueError("Podcast trending snapshot must be an object")
        if payload.get("schema_version") != _SNAPSHOT_SCHEMA_VERSION:
            raise ValueError("Unsupported podcast trending snapshot version")

        raw_entries = payload.get("entries")
        if not isinstance(raw_entries, dict):
            raise ValueError("Podcast trending snapshot entries must be an object")

        entries: dict[str, dict[str, Any]] = {}
        for raw_key, raw_entry in raw_entries.items():
            if not isinstance(raw_key, str) or not isinstance(raw_entry, dict):
                continue
            raw_timestamp = raw_entry.get("timestamp")
            raw_data = raw_entry.get("data")
            raw_limit = raw_entry.get("requested_limit")
            if (
                not isinstance(raw_timestamp, str)
                or not isinstance(raw_data, list)
                or not raw_data
                or not isinstance(raw_limit, int)
                or raw_limit <= 0
                or raw_limit > 1000
                or len(raw_data) > raw_limit
            ):
                continue
            try:
                timestamp = datetime.fromisoformat(raw_timestamp)
            except ValueError:
                continue
            if timestamp.tzinfo is None:
                continue

            data: list[dict[str, Any]] = []
            for raw_result in raw_data:
                if not isinstance(raw_result, dict):
                    data = []
                    break
                rss_url = raw_result.get("rss_url")
                if not isinstance(rss_url, str) or not rss_url.strip():
                    data = []
                    break
                result = dict(raw_result)
                result["rss_url"] = rss_url.strip()
                result["is_subscribed"] = False
                data.append(result)
            if data:
                entries[raw_key] = {
                    "timestamp": timestamp,
                    "data": data,
                    "requested_limit": raw_limit,
                }
        return entries

    @staticmethod
    def _write_snapshot(path: Path, payload: dict[str, Any]) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        temp_path = path.with_name(f".{path.name}.{os.getpid()}.tmp")
        try:
            with temp_path.open("w", encoding="utf-8", newline="\n") as handle:
                json.dump(payload, handle, ensure_ascii=True, separators=(",", ":"))
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temp_path, path)
        finally:
            temp_path.unlink(missing_ok=True)

    async def _ensure_snapshot_loaded(self) -> None:
        if self._snapshot_loaded:
            return
        async with self._snapshot_lock:
            if self._snapshot_loaded:
                return
            try:
                entries = await asyncio.to_thread(
                    self._read_snapshot, self._snapshot_path
                )
                for cache_key, entry in entries.items():
                    current = self._trending_cache.get(cache_key)
                    if current is None or entry["timestamp"] > current["timestamp"]:
                        self._trending_cache[cache_key] = entry
                if entries:
                    logger.info(
                        "Loaded %s Apple podcast chart snapshots from %s",
                        len(entries),
                        self._snapshot_path,
                    )
            except Exception as error:
                logger.warning(
                    "Failed to load Apple podcast chart snapshot %s: %s",
                    self._snapshot_path,
                    type(error).__name__,
                )
            finally:
                self._snapshot_loaded = True

    async def _persist_snapshot(self) -> None:
        async with self._snapshot_lock:
            entries: dict[str, dict[str, Any]] = {}
            for cache_key, entry in self._trending_cache.items():
                data = entry.get("data")
                timestamp = entry.get("timestamp")
                if (
                    not isinstance(data, list)
                    or not data
                    or not isinstance(timestamp, datetime)
                    or timestamp.tzinfo is None
                    or any(not result.get("rss_url") for result in data)
                ):
                    continue
                entries[cache_key] = {
                    "timestamp": timestamp.isoformat(),
                    "requested_limit": entry.get("requested_limit", len(data)),
                    "data": [{**result, "is_subscribed": False} for result in data],
                }
            if not entries:
                return
            payload = {
                "schema_version": _SNAPSHOT_SCHEMA_VERSION,
                "saved_at": utc_now().isoformat(),
                "entries": entries,
            }
            try:
                await asyncio.to_thread(
                    self._write_snapshot, self._snapshot_path, payload
                )
            except Exception as error:
                logger.warning(
                    "Failed to persist Apple podcast chart snapshot: %s",
                    type(error).__name__,
                )

    async def _get_json(
        self,
        client: httpx.AsyncClient,
        url: str,
        *,
        params: Mapping[str, object] | None = None,
    ) -> dict[str, Any]:
        async with client.stream("GET", url, params=params) as response:
            if 300 <= response.status_code < 400:
                raise RuntimeError(
                    "Apple chart endpoint returned an unexpected redirect"
                )
            response.raise_for_status()
            raw_length = response.headers.get("Content-Length")
            if raw_length:
                try:
                    if int(raw_length) > _MAX_RESPONSE_BYTES:
                        raise RuntimeError(
                            "Apple chart response exceeded the size limit"
                        )
                except ValueError:
                    pass
            chunks: list[bytes] = []
            downloaded = 0
            async for chunk in response.aiter_bytes(chunk_size=64 * 1024):
                downloaded += len(chunk)
                if downloaded > _MAX_RESPONSE_BYTES:
                    raise RuntimeError("Apple chart response exceeded the size limit")
                chunks.append(chunk)
        payload = json.loads(b"".join(chunks))
        if not isinstance(payload, dict):
            raise RuntimeError("Apple chart response was not an object")
        return payload

    async def _fetch_chart(
        self,
        client: httpx.AsyncClient,
        *,
        country: str,
        category_id: str | None,
        limit: int,
    ) -> list[dict[str, Any]]:
        if category_id:
            payload = await self._get_json(
                client,
                _APPLE_V1_URL.format(
                    country=country.lower(), limit=limit, category=category_id
                ),
            )
            raw_entries = payload.get("feed", {}).get("entry", [])
            if isinstance(raw_entries, dict):
                raw_entries = [raw_entries]
            results: list[dict[str, Any]] = []
            for entry in raw_entries if isinstance(raw_entries, list) else []:
                if not isinstance(entry, Mapping):
                    continue
                name = entry.get("im:name")
                artist = entry.get("im:artist")
                image_nodes = entry.get("im:image")
                id_node = entry.get("id")
                category_node = entry.get("category")
                itunes_id = (
                    id_node.get("attributes", {}).get("im:id")
                    if isinstance(id_node, Mapping)
                    else None
                )
                if not itunes_id:
                    continue
                results.append(
                    {
                        "itunes_id": itunes_id,
                        "title": name.get("label")
                        if isinstance(name, Mapping)
                        else name,
                        "author": artist.get("label")
                        if isinstance(artist, Mapping)
                        else artist,
                        "rss_url": None,
                        "artwork_url": (
                            image_nodes[-1].get("label")
                            if isinstance(image_nodes, list)
                            and image_nodes
                            and isinstance(image_nodes[-1], Mapping)
                            else None
                        ),
                        "genre": category_node.get("attributes", {}).get("label")
                        if isinstance(category_node, Mapping)
                        else None,
                        "is_subscribed": False,
                    }
                )
            return results

        last_error: Exception | None = None
        for template in _APPLE_V2_URLS:
            try:
                payload = await self._get_json(
                    client,
                    template.format(country=country.lower(), limit=limit),
                )
                raw_results = payload.get("feed", {}).get("results", [])
                if not isinstance(raw_results, list):
                    raise RuntimeError("Apple chart results were not a list")
                return [
                    {
                        "itunes_id": item.get("id"),
                        "title": item.get("name"),
                        "author": item.get("artistName"),
                        "rss_url": None,
                        "artwork_url": item.get("artworkUrl100"),
                        "genre": (
                            item.get("genres", [{}])[0].get("name")
                            if isinstance(item.get("genres"), list)
                            and item.get("genres")
                            and isinstance(item.get("genres")[0], Mapping)
                            else None
                        ),
                        "genres": item.get("genres"),
                        "is_subscribed": False,
                    }
                    for item in raw_results
                    if isinstance(item, Mapping) and item.get("id")
                ]
            except Exception as error:
                last_error = error
                logger.warning(
                    "Apple chart endpoint failed: endpoint=%s error_type=%s",
                    template.split("/api/", 1)[-1].split("/", 1)[0],
                    type(error).__name__,
                )
        raise last_error or RuntimeError("Apple chart returned no data")

    async def _fetch_lookup(
        self,
        client: httpx.AsyncClient,
        ids: list[str],
    ) -> list[dict[str, Any]]:
        payload = await self._get_json(
            client,
            _APPLE_LOOKUP_URL,
            params={"id": ",".join(ids)},
        )
        raw_results = payload.get("results", [])
        if not isinstance(raw_results, list):
            raise RuntimeError("Apple lookup results were not a list")
        return [item for item in raw_results if isinstance(item, dict)]

    async def _fetch_uncached(
        self,
        *,
        country: str,
        category_id: str | None,
        limit: int,
    ) -> list[dict[str, Any]]:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(20.0, connect=5.0),
            proxy=settings.PROXY_URL or None,
            verify=get_podcast_ssl_verify(),
            follow_redirects=False,
            trust_env=False,
            http2=False,
        ) as client:
            results = await self._fetch_chart(
                client,
                country=country,
                category_id=category_id,
                limit=limit,
            )
            ids = [
                str(result["itunes_id"])
                for result in results
                if result.get("itunes_id")
            ]
            if not ids:
                raise RuntimeError("Apple chart did not include podcast IDs")
            lookup_items: list[dict[str, Any]] = []
            for start in range(0, len(ids), 150):
                last_error: Exception | None = None
                for _attempt in range(2):
                    try:
                        lookup_items.extend(
                            await self._fetch_lookup(client, ids[start : start + 150])
                        )
                        last_error = None
                        break
                    except Exception as error:
                        last_error = error
                if last_error is not None:
                    raise last_error
            enrich_trending_results_from_lookup(results, lookup_items)
            return [result for result in results if result.get("rss_url")]

    async def fetch(
        self,
        *,
        category_id: str | None = None,
        limit: int = 20,
        country: str = "US",
        force_refresh: bool = False,
        raise_on_failure: bool = False,
    ) -> list[dict[str, Any]]:
        await self._ensure_snapshot_loaded()
        normalized_country = self._country(country)
        normalized_limit = min(max(int(limit), 1), self.cache_size)
        cache_key = self._cache_key(normalized_country, category_id)
        now = utc_now()
        entry = self._trending_cache.get(cache_key)
        if entry is not None:
            data = entry.get("data")
            if (
                not isinstance(data, list)
                or not data
                or any(not item.get("rss_url") for item in data)
            ):
                self._trending_cache.pop(cache_key, None)
                entry = None
            elif not force_refresh:
                # Don't make Trending wait for Apple when the scheduled job
                # already refreshes this chart separately.
                refreshed_in_background = (
                    normalized_country == _BACKGROUND_REFRESH_COUNTRY
                    and (category_id is None or category_id in self.category_ids)
                )
                if refreshed_in_background or (
                    (now - entry["timestamp"]).total_seconds() < self.cache_ttl
                    and entry.get("requested_limit", 0) >= normalized_limit
                ):
                    return [dict(item) for item in data[:normalized_limit]]

        upstream_limit = max(
            normalized_limit,
            self.cache_size if normalized_limit >= 20 else normalized_limit,
        )
        try:
            results = await self._fetch_uncached(
                country=normalized_country,
                category_id=category_id,
                limit=upstream_limit,
            )
            if results and normalized_limit >= 20:
                self._trending_cache[cache_key] = {
                    "timestamp": now,
                    "data": results,
                    "requested_limit": upstream_limit,
                }
                await self._persist_snapshot()
            return [dict(item) for item in results[:normalized_limit]]
        except Exception as error:
            logger.warning(
                "Apple chart fetch failed: category=%s error_type=%s",
                category_id or "global",
                type(error).__name__,
            )
            if entry is not None:
                return [dict(item) for item in entry["data"][:normalized_limit]]
            if raise_on_failure:
                raise
            return []

    async def _fetch_trending_upstream(
        self,
        category_id: str | None = None,
        limit: int = 20,
        force_refresh: bool = False,
        raise_on_failure: bool = False,
    ) -> list[dict[str, Any]]:
        """Compatibility name used by older internal podcast callers."""

        return await self.fetch(
            category_id=category_id,
            limit=limit,
            force_refresh=force_refresh,
            raise_on_failure=raise_on_failure,
        )

    async def refresh_trending_cache(self) -> None:
        await self.refresh()

    async def start_cache_refresher(self, initial_delay: int = 0) -> None:
        await self.start_refresher(initial_delay=initial_delay)

    async def get_trending_podcasts(
        self,
        db: Any,
        user_id: str | None = None,
        category_id: str | None = None,
        limit: int = 20,
    ) -> list[dict[str, Any]]:
        results = [
            dict(item)
            for item in await self.fetch(category_id=category_id, limit=limit)
        ]
        if not user_id or not results:
            return results
        # The provider-neutral discovery service owns the normalized identity
        # path. This method only remains for old service imports.
        return results

    def _schedule_global_artwork_prewarm(
        self,
        results: list[dict[str, Any]],
        *,
        country: str,
    ) -> None:
        if country != "US":
            return
        source_urls = [
            item.get("artwork_url") for item in results[:_GLOBAL_ARTWORK_PREWARM_LIMIT]
        ]
        try:
            scheduled = self._artwork_prewarm_scheduler(source_urls)
        except Exception as error:
            logger.warning(
                "Apple global artwork prewarm scheduling failed: error_type=%s",
                type(error).__name__,
            )
            return
        logger.info(
            "Apple global artwork prewarm scheduled: candidates=%s scheduled=%s",
            len(source_urls),
            scheduled,
        )

    async def refresh(self, *, country: str = _BACKGROUND_REFRESH_COUNTRY) -> None:
        normalized_country = self._country(country)
        global_results = await self.fetch(
            country=normalized_country,
            category_id=None,
            limit=self.cache_size,
            force_refresh=True,
            raise_on_failure=True,
        )
        self._schedule_global_artwork_prewarm(
            global_results,
            country=normalized_country,
        )
        for category_id in self.category_ids:
            await asyncio.sleep(1.0)
            await self.fetch(
                country=normalized_country,
                category_id=category_id,
                limit=self.cache_size,
                force_refresh=True,
                raise_on_failure=True,
            )

    async def start_refresher(self, *, initial_delay: int = 0) -> None:
        from app.services.core.deployment_runtime import producer_sleep

        await self._ensure_snapshot_loaded()
        if initial_delay > 0:
            await producer_sleep(initial_delay)
        while True:
            try:
                await self.refresh()
            except asyncio.CancelledError:
                raise
            except Exception as error:
                logger.error(
                    "Apple chart cache refresh failed: %s", type(error).__name__
                )
            await producer_sleep(12 * 3600)
