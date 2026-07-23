import asyncio
from datetime import datetime
import json
import logging
import os
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.datetime_utils import utc_now
from app.models.content.podcast_orm import PodcastFeed, PodcastFeedSubscription

logger = logging.getLogger(__name__)

_SNAPSHOT_SCHEMA_VERSION = 1
_MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024
_DEFAULT_SNAPSHOT_NAME = "podcast-trending-v1.json"


def enrich_trending_results_from_lookup(
    results: List[Dict[str, Any]], lookup_items: List[Dict[str, Any]]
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


class PodcastTrendingService:
    def __init__(self, snapshot_path: Optional[Path] = None) -> None:
        self._trending_cache: Dict[str, Dict[str, Any]] = {}
        self.cache_ttl = 12 * 3600
        self.cache_size = 100
        self._snapshot_path = Path(snapshot_path or self._default_snapshot_path())
        self._snapshot_loaded = False
        self._snapshot_lock = asyncio.Lock()
        self.category_ids = [
            "1301",
            "1303",
            "1304",
            "1305",
            "1309",
            "1310",
            "1311",
            "1314",
            "1315",
            "1316",
            "1318",
            "1321",
            "1323",
            "1324",
            "1325",
            "1482",
            "1483",
            "1484",
            "1486",
            "1487",
            "1488",
            "1489",
        ]

    @staticmethod
    def _default_snapshot_path() -> Path:
        return settings.USER_HOME / "cache" / _DEFAULT_SNAPSHOT_NAME

    @staticmethod
    def _read_snapshot(path: Path) -> Dict[str, Dict[str, Any]]:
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

        entries: Dict[str, Dict[str, Any]] = {}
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

            data: List[Dict[str, Any]] = []
            for raw_result in raw_data:
                if not isinstance(raw_result, dict):
                    data = []
                    break
                rss_url = raw_result.get("rss_url")
                if not isinstance(rss_url, str) or not rss_url.strip():
                    data = []
                    break
                result = raw_result.copy()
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
    def _write_snapshot(path: Path, payload: Dict[str, Any]) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        temp_path = path.with_name(f".{path.name}.{os.getpid()}.tmp")
        try:
            with temp_path.open("w", encoding="utf-8", newline="\n") as handle:
                json.dump(
                    payload,
                    handle,
                    ensure_ascii=True,
                    separators=(",", ":"),
                )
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
                    self._read_snapshot,
                    self._snapshot_path,
                )
                for cache_key, entry in entries.items():
                    current = self._trending_cache.get(cache_key)
                    if current is None or entry["timestamp"] > current["timestamp"]:
                        self._trending_cache[cache_key] = entry
                if entries:
                    logger.info(
                        "Loaded %s podcast trending snapshots from %s",
                        len(entries),
                        self._snapshot_path,
                    )
            except Exception as error:
                logger.warning(
                    "Failed to load podcast trending snapshot %s: %s",
                    self._snapshot_path,
                    error,
                )
            finally:
                self._snapshot_loaded = True

    async def _persist_snapshot(self) -> None:
        async with self._snapshot_lock:
            entries: Dict[str, Dict[str, Any]] = {}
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
                    self._write_snapshot,
                    self._snapshot_path,
                    payload,
                )
            except Exception as error:
                logger.warning(
                    "Failed to persist podcast trending snapshot %s: %s",
                    self._snapshot_path,
                    error,
                )

    async def start_cache_refresher(self, initial_delay: int = 0):
        await self._ensure_snapshot_loaded()

        if initial_delay > 0:
            logger.info(
                f"Podcast cache refresher: Waiting {initial_delay}s before first run..."
            )
            await asyncio.sleep(initial_delay)

        while True:
            try:
                logger.info(
                    f"Starting trending podcast cache refresh (Limit: {self.cache_size})..."
                )
                await self.refresh_trending_cache()
                logger.info("Trending podcast cache refresh complete.")
            except Exception as e:
                logger.error(f"Error refreshing trending cache: {e}")

            await asyncio.sleep(12 * 3600)

    async def refresh_trending_cache(self):
        await self._fetch_trending_upstream(
            category_id=None, limit=self.cache_size, force_refresh=True
        )
        for cat_id in self.category_ids:
            await asyncio.sleep(1.0)
            await self._fetch_trending_upstream(
                category_id=cat_id, limit=self.cache_size, force_refresh=True
            )

    async def _fetch_trending_upstream(
        self,
        category_id: Optional[str] = None,
        limit: int = 20,
        force_refresh: bool = False,
    ) -> List[Dict[str, Any]]:
        await self._ensure_snapshot_loaded()
        cache_key = str(category_id) if category_id else "global"
        now = utc_now()

        if cache_key in self._trending_cache:
            entry = self._trending_cache[cache_key]
            cached_data = entry["data"]
            if not cached_data or any(
                not result.get("rss_url") for result in cached_data
            ):
                self._trending_cache.pop(cache_key, None)
            elif (
                not force_refresh
                and (now - entry["timestamp"]).total_seconds() < self.cache_ttl
            ):
                cached_limit = entry.get("requested_limit", len(cached_data))
                if cached_limit >= limit:
                    return cached_data[:limit]

        proxies = settings.PROXY_URL if settings.PROXY_URL else None
        results: List[Dict[str, Any]] = []

        try:
            if category_id and str(category_id).isdigit():
                url = f"https://itunes.apple.com/us/rss/toppodcasts/limit={limit}/genre={category_id}/json"

                async with httpx.AsyncClient(
                    timeout=15.0,
                    proxy=proxies,
                    follow_redirects=True,
                    verify=settings.OUTBOUND_SSL_VERIFY,
                ) as client:
                    response = await client.get(url)
                    response.raise_for_status()
                    data = response.json()

                feed = data.get("feed", {})
                entries = feed.get("entry", [])

                if isinstance(entries, dict):
                    entries = [entries]

                for entry in entries:
                    try:
                        im_name = entry.get("im:name", {})
                        title = (
                            im_name.get("label")
                            if isinstance(im_name, dict)
                            else im_name
                        )

                        im_artist = entry.get("im:artist", {})
                        author = (
                            im_artist.get("label")
                            if isinstance(im_artist, dict)
                            else im_artist
                        )

                        images = entry.get("im:image", [])
                        artwork_url = None
                        if images and isinstance(images, list):
                            last_img = images[-1]
                            artwork_url = (
                                last_img.get("label")
                                if isinstance(last_img, dict)
                                else last_img
                            )

                        id_node = entry.get("id", {})
                        itunes_id = id_node.get("attributes", {}).get("im:id")

                        cat_node = entry.get("category", {})
                        genre = cat_node.get("attributes", {}).get("label")

                        if itunes_id:
                            results.append(
                                {
                                    "itunes_id": itunes_id,
                                    "title": title,
                                    "author": author,
                                    "rss_url": None,
                                    "artwork_url": artwork_url,
                                    "genre": genre,
                                    "is_subscribed": False,
                                }
                            )
                    except Exception as e:
                        logger.warning(f"Failed to parse V1 entry: {e}")
                        continue

            else:
                url_candidates = [
                    f"https://rss.marketingtools.apple.com/api/v2/us/podcasts/top/{limit}/podcasts.json",
                    f"https://rss.applemarketingtools.com/api/v2/us/podcasts/top/{limit}/podcasts.json",
                ]

                data: Dict[str, Any] = {}
                last_error: Optional[Exception] = None

                async with httpx.AsyncClient(
                    timeout=10.0,
                    proxy=proxies,
                    follow_redirects=True,
                    verify=settings.OUTBOUND_SSL_VERIFY,
                ) as client:
                    for candidate in url_candidates:
                        try:
                            response = await client.get(candidate)
                            if response.status_code in (301, 302, 307, 308):
                                location = response.headers.get("location")
                                if location:
                                    response = await client.get(location)
                            response.raise_for_status()
                            data = response.json()
                            break
                        except Exception as exc:
                            last_error = exc
                            logger.warning(
                                "Trending upstream candidate failed (%s): %s",
                                candidate,
                                exc,
                            )

                if not data:
                    if last_error:
                        raise last_error
                    raise RuntimeError("Trending upstream returned empty response")

                feed = data.get("feed", {})
                for item in feed.get("results", []):
                    genres = item.get("genres", [])
                    primary_genre = genres[0].get("name") if genres else None

                    results.append(
                        {
                            "itunes_id": item.get("id"),
                            "title": item.get("name"),
                            "author": item.get("artistName"),
                            "rss_url": None,
                            "artwork_url": item.get("artworkUrl100"),
                            "genre": primary_genre,
                            "is_subscribed": False,
                        }
                    )

            if results:
                ids = [
                    str(result["itunes_id"])
                    for result in results
                    if result.get("itunes_id")
                ]
                if not ids:
                    raise RuntimeError("Trending podcasts did not include lookup IDs")

                chunk_size = 150
                lookup_items: List[Dict[str, Any]] = []
                lookup_complete = True

                for i in range(0, len(ids), chunk_size):
                    chunk = ids[i : i + chunk_size]
                    ids_str = ",".join(chunk)
                    lookup_url = f"https://itunes.apple.com/lookup?id={ids_str}"

                    lookup_succeeded = False
                    last_lookup_error: Optional[Exception] = None
                    for _attempt in range(2):
                        try:
                            async with httpx.AsyncClient(
                                timeout=20.0,
                                proxy=proxies,
                                follow_redirects=True,
                                verify=settings.OUTBOUND_SSL_VERIFY,
                            ) as client:
                                lookup_response = await client.get(lookup_url)
                                lookup_response.raise_for_status()
                                lookup_data = lookup_response.json()
                                lookup_items.extend(lookup_data.get("results", []))
                            lookup_succeeded = True
                            break
                        except Exception as error:
                            last_lookup_error = error

                    if not lookup_succeeded:
                        lookup_complete = False
                        logger.warning(
                            "Failed to lookup feed URLs batch %s after retry: %s",
                            i,
                            last_lookup_error,
                        )

                if not lookup_complete:
                    raise RuntimeError("Trending podcast lookup was incomplete")

                enrich_trending_results_from_lookup(results, lookup_items)
                results = [result for result in results if result.get("rss_url")]

            if results and limit >= 20:
                self._trending_cache[cache_key] = {
                    "timestamp": now,
                    "data": results,
                    "requested_limit": limit,
                }
                await self._persist_snapshot()

            return results

        except Exception as e:
            logger.error(f"Trending fetch failed: {e}")
            if cache_key in self._trending_cache:
                cached = [
                    result
                    for result in self._trending_cache[cache_key]["data"]
                    if result.get("rss_url")
                ]
                return cached[:limit]
            return []

    async def get_trending_podcasts(
        self,
        db: AsyncSession,
        user_id: Optional[str] = None,
        category_id: Optional[str] = None,
        limit: int = 20,
    ) -> List[Dict[str, Any]]:
        results = await self._fetch_trending_upstream(category_id, limit)
        final_results = [r.copy() for r in results]

        if user_id and db and final_results:
            rss_urls = [r["rss_url"] for r in final_results if r.get("rss_url")]
            if rss_urls:
                try:
                    stmt = (
                        select(PodcastFeed.rss_url)
                        .join(
                            PodcastFeedSubscription,
                            PodcastFeedSubscription.feed_id == PodcastFeed.id,
                        )
                        .where(
                            PodcastFeedSubscription.user_id == user_id,
                            PodcastFeed.rss_url.in_(rss_urls),
                        )
                    )
                    result = await db.execute(stmt)
                    subscribed_urls = set(result.scalars().all())

                    for r in final_results:
                        if r.get("rss_url") in subscribed_urls:
                            r["is_subscribed"] = True
                except Exception as e:
                    logger.error(f"Failed to check subscription status: {e}")

        return final_results


podcast_trending_service = PodcastTrendingService()
