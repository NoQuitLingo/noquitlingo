from __future__ import annotations

import asyncio
import html
import json
import logging
import math
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any
from urllib.parse import urljoin, urlsplit

from app.config import settings
from app.services.content.podcast.discovery.cache import (
    DiscoveryCacheLoad,
    DiscoveryResponseCache,
    build_discovery_cache_key,
)
from app.services.content.podcast.podcast_feed_fetch import (
    BoundedPodcastFeedFetcher,
)
from app.services.content.podcast.url_policy import (
    UnsafePodcastUrlError,
    validate_podcast_url,
)

logger = logging.getLogger(__name__)

_MAX_CHAPTER_DOCUMENT_BYTES = 2 * 1024 * 1024
_MAX_CHAPTERS = 500
_MAX_JSON_DEPTH = 20
_MAX_JSON_NODES = 20_000
_MAX_CHAPTER_START_SECONDS = 7 * 24 * 60 * 60
_CHAPTER_CACHE_TTL_SECONDS = 12 * 60 * 60
_CHAPTER_FAILURE_CACHE_TTL_SECONDS = 5 * 60
_WHITESPACE_RE = re.compile(r"\s+")
_TAG_RE = re.compile(r"<[^>]+>")


class PodcastChapterDocumentError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True, slots=True)
class _CachedChapterResolution:
    successful: bool
    chapters: tuple[dict[str, Any], ...] = ()


def _clean_text(value: object, *, maximum: int) -> str | None:
    if not isinstance(value, str):
        return None
    normalized = html.unescape(_TAG_RE.sub(" ", value))
    normalized = _WHITESPACE_RE.sub(" ", normalized).strip()
    return normalized[:maximum] if normalized else None


def _coerce_start_seconds(value: object) -> int | float | None:
    if isinstance(value, bool):
        return None
    seconds: float
    if isinstance(value, (int, float)):
        seconds = float(value)
    elif isinstance(value, str):
        normalized = value.strip()
        if not normalized:
            return None
        try:
            if ":" not in normalized:
                seconds = float(normalized)
            else:
                parts = normalized.split(":")
                if len(parts) not in {2, 3}:
                    return None
                values = [float(part) for part in parts]
                seconds = values[-1] + values[-2] * 60
                if len(values) == 3:
                    seconds += values[0] * 3600
        except ValueError:
            return None
    else:
        return None

    if (
        not math.isfinite(seconds)
        or seconds < 0
        or seconds > _MAX_CHAPTER_START_SECONDS
    ):
        return None
    rounded = round(seconds, 3)
    return int(rounded) if rounded.is_integer() else rounded


def _coerce_bool(value: object) -> bool | None:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        normalized = value.strip().lower()
        if normalized in {"true", "1", "yes"}:
            return True
        if normalized in {"false", "0", "no"}:
            return False
    return None


def _safe_related_url(value: object, *, base_url: str) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    candidate = urljoin(base_url, value.strip())
    try:
        return validate_podcast_url(
            candidate,
            allow_private=settings.PODCAST_ALLOW_PRIVATE_FEED_URLS,
        ).value
    except UnsafePodcastUrlError:
        return None


def _validate_json_shape(value: object) -> None:
    nodes = 0
    stack: list[tuple[object, int]] = [(value, 0)]
    while stack:
        current, depth = stack.pop()
        nodes += 1
        if nodes > _MAX_JSON_NODES or depth > _MAX_JSON_DEPTH:
            raise PodcastChapterDocumentError(
                "chapters_json_too_complex",
                "Podcast chapter JSON exceeded structural limits",
            )
        if isinstance(current, dict):
            stack.extend((child, depth + 1) for child in current.values())
        elif isinstance(current, list):
            stack.extend((child, depth + 1) for child in current)


def parse_podcast_chapter_document(
    document: bytes,
    *,
    source_url: str,
) -> list[dict[str, Any]]:
    """Parse Podcasting 2.0 JSON chapters into the backend chapter shape."""

    if not isinstance(document, bytes) or not document:
        raise PodcastChapterDocumentError(
            "chapters_document_empty",
            "Podcast chapter document is empty",
        )
    try:
        payload = json.loads(document)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise PodcastChapterDocumentError(
            "chapters_json_invalid",
            "Podcast chapter document is not valid JSON",
        ) from exc

    _validate_json_shape(payload)
    if not isinstance(payload, Mapping):
        raise PodcastChapterDocumentError(
            "chapters_json_invalid",
            "Podcast chapter document must be an object",
        )
    raw_chapters = payload.get("chapters")
    if not isinstance(raw_chapters, list):
        raise PodcastChapterDocumentError(
            "chapters_json_invalid",
            "Podcast chapter document omitted its chapter list",
        )

    normalized: list[tuple[int, dict[str, Any]]] = []
    for index, raw_chapter in enumerate(raw_chapters[:_MAX_CHAPTERS]):
        if not isinstance(raw_chapter, Mapping):
            continue
        start_seconds = _coerce_start_seconds(
            raw_chapter.get("startTime", raw_chapter.get("start"))
        )
        title = _clean_text(raw_chapter.get("title"), maximum=500)
        if start_seconds is None or title is None:
            continue

        # ``start`` remains the compatibility field used by existing inline
        # chapter data. The explicit seconds field removes unit ambiguity for
        # future Web/Mobile chapter navigation.
        chapter: dict[str, Any] = {
            "start": start_seconds,
            "start_time_seconds": start_seconds,
            "title": title,
        }
        link = _safe_related_url(
            raw_chapter.get("url") or raw_chapter.get("link"),
            base_url=source_url,
        )
        if link:
            chapter["link"] = link
        image_url = _safe_related_url(
            raw_chapter.get("img") or raw_chapter.get("image"),
            base_url=source_url,
        )
        if image_url:
            chapter["image_url"] = image_url
        toc = _coerce_bool(raw_chapter.get("toc"))
        if toc is not None:
            chapter["toc"] = toc
        chapter_id = _clean_text(raw_chapter.get("id"), maximum=200)
        if chapter_id:
            chapter["chapter_id"] = chapter_id
        normalized.append((index, chapter))

    normalized.sort(key=lambda item: (float(item[1]["start_time_seconds"]), item[0]))
    return [chapter for _, chapter in normalized]


def _source_origin(source_url: str) -> str:
    try:
        return urlsplit(source_url).hostname or "unknown"
    except ValueError:
        return "unknown"


class PodcastChapterResolver:
    """Fetch, validate, normalize, and cache publisher chapter documents."""

    def __init__(
        self,
        *,
        fetcher: BoundedPodcastFeedFetcher | Any | None = None,
        cache: DiscoveryResponseCache | None = None,
        max_document_bytes: int = _MAX_CHAPTER_DOCUMENT_BYTES,
        success_ttl_seconds: int = _CHAPTER_CACHE_TTL_SECONDS,
        failure_ttl_seconds: int = _CHAPTER_FAILURE_CACHE_TTL_SECONDS,
        concurrency: int = 4,
    ) -> None:
        self._fetcher = fetcher or BoundedPodcastFeedFetcher(
            timeout_seconds=15.0,
            retry_count=1,
        )
        self._cache = cache or DiscoveryResponseCache(
            max_entries=256,
            max_bytes=8 * 1024 * 1024,
        )
        self._max_document_bytes = max(int(max_document_bytes), 1024)
        self._success_ttl_seconds = max(int(success_ttl_seconds), 1)
        self._failure_ttl_seconds = max(int(failure_ttl_seconds), 1)
        self._concurrency = max(int(concurrency), 1)

    async def resolve(
        self,
        source_url: str,
        *,
        client: Any | None = None,
    ) -> list[dict[str, Any]] | None:
        try:
            validated = validate_podcast_url(
                source_url,
                allow_private=settings.PODCAST_ALLOW_PRIVATE_FEED_URLS,
            )
        except UnsafePodcastUrlError:
            logger.warning("Podcast chapters rejected unsafe source URL")
            return None

        cache_key = build_discovery_cache_key(
            "publisher",
            "chapters",
            {"url": validated.identity},
        )

        async def load() -> DiscoveryCacheLoad[_CachedChapterResolution]:
            try:
                fetched = await self._fetcher.fetch(
                    client,
                    validated.value,
                    max_body_bytes=self._max_document_bytes,
                )
                chapters = parse_podcast_chapter_document(
                    fetched.body,
                    source_url=fetched.final_url or validated.value,
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                # Chapter enrichment is optional. Cache all ordinary publisher
                # failures briefly so malformed or flaky sources cannot turn
                # every feed detail request into a new outbound attempt.
                logger.warning(
                    "Podcast chapters unavailable: origin=%s outcome=%s",
                    _source_origin(validated.value),
                    getattr(exc, "code", type(exc).__name__),
                )
                return DiscoveryCacheLoad(
                    value=_CachedChapterResolution(successful=False),
                    ttl_seconds=self._failure_ttl_seconds,
                )
            return DiscoveryCacheLoad(
                value=_CachedChapterResolution(
                    successful=True,
                    chapters=tuple(chapters),
                ),
                ttl_seconds=self._success_ttl_seconds,
            )

        if client is not None:
            result = await self._cache.get_or_load(cache_key, load)
        else:
            async with self._fetcher.client() as owned_client:
                client = owned_client
                result = await self._cache.get_or_load(cache_key, load)

        if not result.value.successful:
            return None
        return [dict(chapter) for chapter in result.value.chapters]

    async def resolve_many(
        self,
        source_urls: Sequence[str],
        *,
        client: Any | None = None,
    ) -> dict[str, list[dict[str, Any]] | None]:
        unique_urls = tuple(
            dict.fromkeys(
                source_url.strip()
                for source_url in source_urls
                if isinstance(source_url, str) and source_url.strip()
            )
        )
        if not unique_urls:
            return {}

        semaphore = asyncio.Semaphore(self._concurrency)

        async def resolve_one(
            source_url: str,
            selected_client: Any,
        ) -> tuple[str, list[dict[str, Any]] | None]:
            async with semaphore:
                chapters = await self.resolve(source_url, client=selected_client)
            return source_url, chapters

        async def resolve_with_client(selected_client: Any):
            return await asyncio.gather(
                *(
                    resolve_one(source_url, selected_client)
                    for source_url in unique_urls
                )
            )

        if client is not None:
            resolved = await resolve_with_client(client)
        else:
            async with self._fetcher.client() as owned_client:
                resolved = await resolve_with_client(owned_client)
        return dict(resolved)


podcast_chapter_resolver = PodcastChapterResolver()
