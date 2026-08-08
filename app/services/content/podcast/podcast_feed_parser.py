from __future__ import annotations

import hashlib
from datetime import UTC, datetime
from typing import Any, Protocol

import feedparser
from fastapi.concurrency import run_in_threadpool

from app.services.content.podcast.podcast_feed_parsing import (
    parse_chapters,
    parse_chapters_source_url,
    parse_duration,
)


class FeedParseError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def _episode_audio(entry: Any) -> tuple[str | None, int | None]:
    for link in entry.get("links", []):
        if not (
            str(link.get("type", "")).startswith("audio/")
            or link.get("rel") == "enclosure"
        ):
            continue
        audio_url = link.get("href")
        if not audio_url:
            continue
        try:
            file_size = int(link["length"]) if link.get("length") else None
        except (TypeError, ValueError):
            file_size = None
        return str(audio_url), file_size

    for enclosure in entry.get("enclosures", []):
        if not str(enclosure.get("type", "")).startswith("audio/"):
            continue
        audio_url = enclosure.get("href")
        if not audio_url:
            continue
        try:
            file_size = int(enclosure["length"]) if enclosure.get("length") else None
        except (TypeError, ValueError):
            file_size = None
        return str(audio_url), file_size

    return None, None


def _episode_image_url(entry: Any) -> str | None:
    image: Any = entry.get("itunes_image")
    if isinstance(image, dict):
        image = image.get("href")
    if not image and getattr(entry, "image", None):
        image = entry.image.get("href")
    if not image:
        thumbnails = entry.get("media_thumbnail")
        if isinstance(thumbnails, list) and thumbnails:
            first = thumbnails[0]
            if isinstance(first, dict):
                image = first.get("url")
    return str(image).strip() if image else None


def _feed_category(feed: Any) -> str | None:
    if getattr(feed, "itunes_category", None):
        category = feed.get("itunes_category")
        if isinstance(category, dict):
            value = category.get("text")
        elif isinstance(category, list) and category:
            first = category[0]
            value = first.get("text") if isinstance(first, dict) else first
        else:
            value = None
        return str(value).strip() if value else None
    if getattr(feed, "category", None):
        return str(feed.category).strip() or None
    return None


def normalize_feed_document(document: bytes) -> dict[str, Any]:
    """Parse bounded RSS bytes into the compact refresh payload."""

    if not isinstance(document, bytes):
        raise FeedParseError("rss_parser_input_invalid", "RSS parser requires bytes")
    if not document:
        raise FeedParseError("rss_document_empty", "RSS document is empty")

    parsed = feedparser.parse(document)
    feed = parsed.feed
    raw_entries = parsed.entries or []
    if bool(getattr(parsed, "bozo", False)) and not feed and not raw_entries:
        raise FeedParseError("rss_malformed", "RSS document could not be parsed")

    image_url = None
    if getattr(feed, "image", None):
        image_url = feed.image.get("href")
    elif getattr(feed, "itunes_image", None):
        image_url = feed.itunes_image.get("href")

    feed_data = {
        "title": feed.get("title", "Unknown Podcast"),
        "description": feed.get("description") or feed.get("subtitle"),
        "author": feed.get("author") or feed.get("itunes_author"),
        "image_url": str(image_url).strip() if image_url else None,
        "website_url": feed.get("link"),
        "category": _feed_category(feed),
    }

    episodes: list[dict[str, Any]] = []
    for entry in raw_entries:
        audio_url, file_size = _episode_audio(entry)
        if not audio_url:
            continue

        published_at = None
        if entry.get("published_parsed"):
            try:
                published_at = datetime(*entry.published_parsed[:6], tzinfo=UTC)
            except (OverflowError, TypeError, ValueError):
                published_at = None

        raw_guid = entry.get("id") or entry.get("guid")
        guid = (
            str(raw_guid)
            if raw_guid
            else hashlib.md5(audio_url.encode("utf-8")).hexdigest()
        )
        episodes.append(
            {
                "guid": guid,
                "title": entry.get("title", "Untitled Episode"),
                "description": entry.get("summary") or entry.get("description"),
                "audio_url": audio_url,
                "file_size": file_size,
                "duration_seconds": parse_duration(entry.get("itunes_duration")),
                "image_url": _episode_image_url(entry),
                "published_at": published_at,
                "chapters": parse_chapters(entry),
                "chapters_source_url": parse_chapters_source_url(entry),
            }
        )

    return {
        "feed": feed_data,
        "episodes": episodes,
        "source_entry_count": len(raw_entries),
    }


class PodcastFeedParser(Protocol):
    async def parse(self, document: bytes) -> dict[str, Any]: ...


class InProcessPodcastFeedParser:
    """Keep Phase 1 parsing off the event loop while passing bytes directly."""

    async def parse(self, document: bytes) -> dict[str, Any]:
        try:
            return await run_in_threadpool(normalize_feed_document, document)
        except FeedParseError:
            raise
        except Exception as exc:
            raise FeedParseError(
                "rss_parser_failed",
                f"RSS parser failed with {type(exc).__name__}",
            ) from exc
