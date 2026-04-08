import asyncio
import base64
import hashlib
import logging
import os
import re
import time
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import quote, urlparse
from uuid import uuid4

import httpx
from fastapi.concurrency import run_in_threadpool

from sqlalchemy import case, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.content.source_subscription_schemas import (
    DiscoverSourceType,
    LearningMode,
    ModeCapabilityState,
    DownloadRecordItem,
    DownloadVerifyResponse,
    OpenItemResponse,
    PrepareModeResponse,
    ShelfItem,
    ShelfResourceItem,
    SourceDetail,
    SourceSummary,
)
from app.models.content.podcast_orm import PodcastEpisode
from app.models.orm import (
    ContentSource,
    DownloadRecord,
    SourceItem,
    UserSourceSubscription,
)
from app.services.content.podcast_service import podcast_service
from app.services.content.content_service import content_service
from app.services.content_providers.epub_provider import EpubProvider
from app.services.content_providers.audiobook_provider import AudiobookProvider


DISCOVER_SCHEMA_VERSION = "1.0"
PODCAST_SOURCE_PREFIX = "podcast:rss:"
DISCOVER_FETCH_TIMEOUT_SECONDS = 20.0
_REMOTE_JSON_CACHE: Dict[str, tuple[float, Dict[str, Any]]] = {}
_REMOTE_JSON_REFRESH_TASKS: Dict[str, asyncio.Task[None]] = {}
_REMOTE_JSON_INFLIGHT: Dict[str, asyncio.Task[Dict[str, Any]]] = {}
BUILTIN_SOURCE_PREFIX = "builtin:"
BUILTIN_LOCAL_PROVIDER = "builtin_local"
BUILTIN_READING_SOURCE_ID = "builtin:reading:local"
BUILTIN_AUDIOBOOK_SOURCE_ID = "builtin:audiobook:local"
SHARED_DOWNLOAD_USER_ID = "__lumoralingo_shared_download__"
SHARED_DOWNLOAD_WAIT_SECONDS = 180.0
SHARED_DOWNLOAD_POLL_SECONDS = 0.5
SHARED_DOWNLOAD_STALE_SECONDS = 900.0
_DATE_TOKEN_PATTERN = re.compile(r"(20\d{2})[-./](\d{1,2})[-./](\d{1,2})")

logger = logging.getLogger(__name__)


def _builtin_source_definitions() -> List[Dict[str, Any]]:
    return [
        {
            "source_id": BUILTIN_READING_SOURCE_ID,
            "source_type": DiscoverSourceType.READING,
            "title": "Local EPUB Library",
            "summary": "Auto-managed local EPUB resources.",
        },
        {
            "source_id": BUILTIN_AUDIOBOOK_SOURCE_ID,
            "source_type": DiscoverSourceType.AUDIOBOOK,
            "title": "Local Audiobook Library",
            "summary": "Auto-managed local audiobook resources.",
        },
    ]


def _is_builtin_source_id(source_id: str) -> bool:
    return source_id.startswith(BUILTIN_SOURCE_PREFIX)


def _is_builtin_local_source(source: ContentSource) -> bool:
    if not _is_builtin_source_id(source.source_id):
        return False
    detail = source.detail_json if isinstance(source.detail_json, dict) else {}
    return detail.get("provider") == BUILTIN_LOCAL_PROVIDER


async def _ensure_builtin_local_subscriptions(db: AsyncSession, user_id: str) -> None:
    for entry in _builtin_source_definitions():
        source_id = entry["source_id"]
        source_type: DiscoverSourceType = entry["source_type"]
        supports = _supports_for_source_type(source_type)
        detail_json = {
            "provider": BUILTIN_LOCAL_PROVIDER,
            "supports": [mode.value for mode in supports],
            "auto_managed": True,
            "allow_unsubscribe": False,
        }

        source_stmt = select(ContentSource).where(ContentSource.source_id == source_id)
        source_result = await db.execute(source_stmt)
        source = source_result.scalar_one_or_none()
        if source is None:
            source = ContentSource(
                source_id=source_id,
                source_type=source_type.value,
                title=entry["title"],
                cover_url=None,
                summary=entry["summary"],
                detail_json=detail_json,
                status="active",
            )
            db.add(source)
            await db.flush()
        else:
            source.source_type = source_type.value
            source.title = entry["title"]
            source.summary = entry["summary"]
            source.detail_json = detail_json
            source.status = "active"

        sub_stmt = select(UserSourceSubscription).where(
            UserSourceSubscription.user_id == user_id,
            UserSourceSubscription.source_db_id == source.id,
        )
        sub_result = await db.execute(sub_stmt)
        subscription = sub_result.scalar_one_or_none()
        if subscription is None:
            db.add(
                UserSourceSubscription(
                    user_id=user_id,
                    source_db_id=source.id,
                    status="active",
                    pinned=False,
                )
            )
        else:
            subscription.status = "active"

    await db.commit()


def _encode_rss_url(rss_url: str) -> str:
    encoded = base64.urlsafe_b64encode(rss_url.encode("utf-8")).decode("ascii")
    return encoded.rstrip("=")


def _decode_rss_url(encoded: str) -> str:
    padding = "=" * (-len(encoded) % 4)
    return base64.urlsafe_b64decode(f"{encoded}{padding}".encode("ascii")).decode(
        "utf-8"
    )


def build_podcast_source_id(rss_url: str) -> str:
    return f"{PODCAST_SOURCE_PREFIX}{_encode_rss_url(rss_url)}"


def parse_podcast_source_id(source_id: str) -> str:
    if not source_id.startswith(PODCAST_SOURCE_PREFIX):
        raise ValueError("Unsupported source_id")
    encoded = source_id[len(PODCAST_SOURCE_PREFIX) :]
    if not encoded:
        raise ValueError("Invalid source_id")
    return _decode_rss_url(encoded)


def _normalize_summary(item: Dict) -> Optional[str]:
    return item.get("summary") or item.get("description")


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


async def _fetch_json(url: str) -> Dict[str, Any]:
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


async def prewarm_discover_sources_cache() -> None:
    url = settings.DISCOVER_SOURCES_INDEX_URL.strip()
    if not url:
        return
    try:
        await _fetch_json(url)
    except Exception:
        logger.warning("Discover sources prewarm failed for %s", url, exc_info=True)


def _supports_for_source_type(source_type: DiscoverSourceType) -> List[LearningMode]:
    if source_type == DiscoverSourceType.PODCAST:
        return [LearningMode.PODCAST_NORMAL, LearningMode.PODCAST_INTENSIVE]
    if source_type == DiscoverSourceType.READING:
        return [LearningMode.READING, LearningMode.SENTENCE_STUDY]
    if source_type == DiscoverSourceType.AUDIOBOOK:
        return [LearningMode.AUDIOBOOK_CASUAL, LearningMode.AUDIOBOOK_TIMELINE]
    return []


def _normalize_supports(
    raw: Any, source_type: DiscoverSourceType
) -> List[LearningMode]:
    if not isinstance(raw, list):
        return _supports_for_source_type(source_type)
    supports: List[LearningMode] = []
    for entry in raw:
        if not isinstance(entry, str):
            continue
        try:
            mode = LearningMode(entry)
        except ValueError:
            continue
        if mode not in supports:
            supports.append(mode)
    return supports


def _normalize_mode_capabilities(raw: Any) -> Dict[str, str]:
    if not isinstance(raw, dict):
        return {}
    result: Dict[str, str] = {}
    valid_values = {
        ModeCapabilityState.NATIVE.value,
        ModeCapabilityState.DERIVABLE.value,
        ModeCapabilityState.UNSUPPORTED.value,
    }
    for mode in LearningMode:
        value = raw.get(mode.value)
        if isinstance(value, str) and value in valid_values:
            result[mode.value] = value
    return result


def _safe_source_type(value: Any) -> Optional[DiscoverSourceType]:
    if not isinstance(value, str):
        return None
    try:
        return DiscoverSourceType(value)
    except ValueError:
        return None


def _to_builtin_summary(item: Dict[str, Any]) -> Optional[SourceSummary]:
    source_id = item.get("source_id")
    title = item.get("title")
    source_type = _safe_source_type(item.get("source_type"))
    if not isinstance(source_id, str) or not source_id.strip():
        return None
    if not isinstance(title, str) or not title.strip():
        return None
    if source_type is None:
        return None
    return SourceSummary(
        source_id=source_id.strip(),
        source_type=source_type,
        title=title.strip(),
        cover_url=item.get("cover_url"),
        summary=item.get("summary") or item.get("description"),
        supports=_normalize_supports(item.get("supports"), source_type),
    )


async def _list_builtin_discover_sources(
    q: Optional[str] = None,
) -> List[SourceSummary]:
    url = settings.DISCOVER_SOURCES_INDEX_URL.strip()
    if not url:
        return []
    payload = await _fetch_json(url)
    items_raw = payload.get("sources")
    if not isinstance(items_raw, list):
        return []

    query = (q or "").strip().lower()
    items: List[SourceSummary] = []
    for entry in items_raw:
        if not isinstance(entry, dict):
            continue
        summary = _to_builtin_summary(entry)
        if summary is None:
            continue
        if query:
            hay = " ".join(
                filter(
                    None,
                    [
                        summary.title,
                        summary.summary or "",
                        summary.source_id,
                    ],
                )
            ).lower()
            if query not in hay:
                continue
        items.append(summary)
    return items


async def _get_builtin_discover_source_detail(source_id: str) -> SourceDetail:
    payload = await _fetch_json(settings.DISCOVER_SOURCES_INDEX_URL)
    sources = payload.get("sources")
    if not isinstance(sources, list):
        raise ValueError("Invalid discover index: missing sources")

    match: Optional[Dict[str, Any]] = None
    for entry in sources:
        if isinstance(entry, dict) and entry.get("source_id") == source_id:
            match = entry
            break
    if match is None:
        raise ValueError("Unsupported source_id")

    summary = _to_builtin_summary(match)
    if summary is None:
        raise ValueError("Invalid source metadata")

    detail_json = {
        "provider": "builtin",
        "items_url": match.get("items_url"),
        "supports": [mode.value for mode in summary.supports],
    }
    if isinstance(match.get("updated_at"), str):
        detail_json["updated_at"] = match["updated_at"]

    return SourceDetail(
        source_id=summary.source_id,
        source_type=summary.source_type,
        title=summary.title,
        cover_url=summary.cover_url,
        summary=summary.summary,
        supports=summary.supports,
        detail_json=detail_json,
    )


def _to_podcast_summary(item: Dict) -> Optional[SourceSummary]:
    rss_url = (item.get("rss_url") or "").strip()
    title = (item.get("title") or "").strip()
    if not rss_url or not title:
        return None

    return SourceSummary(
        source_id=build_podcast_source_id(rss_url),
        source_type=DiscoverSourceType.PODCAST,
        title=title,
        cover_url=item.get("artwork_url") or item.get("image_url"),
        summary=_normalize_summary(item),
        supports=_supports_for_source_type(DiscoverSourceType.PODCAST),
    )


async def list_discover_sources(
    db: AsyncSession,
    user_id: str,
    q: Optional[str] = None,
    limit: int = 20,
) -> List[SourceSummary]:
    _ = (db, user_id)
    try:
        builtin_items = await _list_builtin_discover_sources(q=q)
        if builtin_items:
            return builtin_items[:limit]
    except Exception:
        pass

    query = (q or "").strip()
    if query:
        raw = await podcast_service.search_itunes(
            db,
            query,
            user_id=user_id,
            limit=limit,
        )
    else:
        raw = await podcast_service.get_trending_podcasts(
            db,
            user_id=user_id,
            limit=limit,
        )

    items: List[SourceSummary] = []
    seen_ids = set()
    for item in raw:
        summary = _to_podcast_summary(item)
        if not summary or summary.source_id in seen_ids:
            continue
        seen_ids.add(summary.source_id)
        items.append(summary)
    return items


async def get_discover_source_detail(
    db: AsyncSession,
    user_id: str,
    source_id: str,
) -> SourceDetail:
    try:
        rss_url = parse_podcast_source_id(source_id)
    except ValueError:
        try:
            return await _get_builtin_discover_source_detail(source_id)
        except ValueError:
            raise
        except Exception as exc:
            raise ValueError("Unsupported source_id") from exc

    feed = await podcast_service.preview_feed(db, rss_url)

    return SourceDetail(
        source_id=source_id,
        source_type=DiscoverSourceType.PODCAST,
        title=feed.title,
        cover_url=feed.image_url,
        summary=feed.description,
        supports=_supports_for_source_type(DiscoverSourceType.PODCAST),
        detail_json={
            "provider": "builtin",
            "rss_url": feed.rss_url,
            "author": feed.author,
            "category": feed.category,
            "website_url": feed.website_url,
            "supports": [
                mode.value
                for mode in _supports_for_source_type(DiscoverSourceType.PODCAST)
            ],
        },
    )


async def upsert_subscription_from_source_id(
    db: AsyncSession,
    user_id: str,
    source_id: str,
) -> UserSourceSubscription:
    detail = await get_discover_source_detail(db, user_id, source_id)

    source_stmt = select(ContentSource).where(
        ContentSource.source_id == detail.source_id
    )
    source_result = await db.execute(source_stmt)
    source = source_result.scalar_one_or_none()
    if source is None:
        source = ContentSource(
            source_id=detail.source_id,
            source_type=detail.source_type.value,
            title=detail.title,
            cover_url=detail.cover_url,
            summary=detail.summary,
            detail_json=detail.detail_json,
            status="active",
        )
        db.add(source)
        await db.flush()
    else:
        source.source_type = detail.source_type.value
        source.title = detail.title
        source.cover_url = detail.cover_url
        source.summary = detail.summary
        source.detail_json = detail.detail_json
        source.status = "active"

    sub_stmt = select(UserSourceSubscription).where(
        UserSourceSubscription.user_id == user_id,
        UserSourceSubscription.source_db_id == source.id,
    )
    sub_result = await db.execute(sub_stmt)
    subscription = sub_result.scalar_one_or_none()

    if subscription is None:
        subscription = UserSourceSubscription(
            user_id=user_id,
            source_db_id=source.id,
            status="active",
            pinned=False,
        )
        db.add(subscription)
    else:
        subscription.status = "active"

    await db.commit()
    await db.refresh(subscription)
    return subscription


async def list_user_subscriptions(
    db: AsyncSession,
    user_id: str,
) -> List[tuple[UserSourceSubscription, ContentSource]]:
    await _ensure_builtin_local_subscriptions(db, user_id)
    stmt = (
        select(UserSourceSubscription, ContentSource)
        .join(ContentSource, ContentSource.id == UserSourceSubscription.source_db_id)
        .where(UserSourceSubscription.user_id == user_id)
        .where(UserSourceSubscription.status == "active")
        .order_by(
            case((UserSourceSubscription.last_opened_at.is_(None), 1), else_=0),
            UserSourceSubscription.last_opened_at.desc(),
            UserSourceSubscription.created_at.desc(),
        )
    )
    result = await db.execute(stmt)
    return [(row[0], row[1]) for row in result.all()]


async def disable_subscription(
    db: AsyncSession,
    user_id: str,
    subscription_id: int,
) -> bool:
    stmt = (
        select(UserSourceSubscription, ContentSource)
        .join(ContentSource, ContentSource.id == UserSourceSubscription.source_db_id)
        .where(UserSourceSubscription.id == subscription_id)
        .where(UserSourceSubscription.user_id == user_id)
    )
    result = await db.execute(stmt)
    row = result.first()
    if row is None:
        return False

    sub, source = row
    if _is_builtin_local_source(source):
        raise ValueError("Built-in local sources cannot be unsubscribed")

    sub.status = "disabled"
    sub.updated_at = datetime.utcnow()
    await db.commit()
    return True


def _podcast_mode_capabilities() -> Dict[str, str]:
    return {
        LearningMode.PODCAST_NORMAL.value: ModeCapabilityState.NATIVE.value,
        LearningMode.PODCAST_INTENSIVE.value: ModeCapabilityState.DERIVABLE.value,
        LearningMode.READING.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.SENTENCE_STUDY.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.AUDIOBOOK_CASUAL.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.AUDIOBOOK_TIMELINE.value: ModeCapabilityState.UNSUPPORTED.value,
    }


def _reading_mode_capabilities() -> Dict[str, str]:
    return {
        LearningMode.READING.value: ModeCapabilityState.NATIVE.value,
        LearningMode.SENTENCE_STUDY.value: ModeCapabilityState.DERIVABLE.value,
        LearningMode.PODCAST_NORMAL.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.PODCAST_INTENSIVE.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.AUDIOBOOK_CASUAL.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.AUDIOBOOK_TIMELINE.value: ModeCapabilityState.UNSUPPORTED.value,
    }


def _audiobook_mode_capabilities() -> Dict[str, str]:
    return {
        LearningMode.READING.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.SENTENCE_STUDY.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.PODCAST_NORMAL.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.PODCAST_INTENSIVE.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.AUDIOBOOK_CASUAL.value: ModeCapabilityState.NATIVE.value,
        LearningMode.AUDIOBOOK_TIMELINE.value: ModeCapabilityState.DERIVABLE.value,
    }


def _build_podcast_item_resources(
    episode: PodcastEpisode,
) -> Dict[str, List[Dict[str, object]]]:
    return {
        "native": [
            {
                "resource_id": "res_audio_main",
                "kind": "audio",
                "mime": "audio/mpeg",
                "size_bytes": episode.file_size,
                "checksum": None,
                "download_url": f"/api/shelf/items/{episode.id}/download",
            }
        ]
    }


def _convert_old_book_to_item(book: Dict[str, Any]) -> Dict[str, Any]:
    mode_capabilities = {
        LearningMode.READING.value: ModeCapabilityState.NATIVE.value,
        LearningMode.SENTENCE_STUDY.value: ModeCapabilityState.DERIVABLE.value,
        LearningMode.PODCAST_NORMAL.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.PODCAST_INTENSIVE.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.AUDIOBOOK_CASUAL.value: ModeCapabilityState.UNSUPPORTED.value,
        LearningMode.AUDIOBOOK_TIMELINE.value: ModeCapabilityState.UNSUPPORTED.value,
    }
    return {
        "item_id": book.get("book_id"),
        "item_type": "book",
        "title": book.get("title"),
        "published_at": book.get("published_at"),
        "cover_url": book.get("cover_url")
        if isinstance(book.get("cover_url"), str)
        else None,
        "summary": (
            book.get("summary")
            if isinstance(book.get("summary"), str)
            else (
                book.get("description")
                if isinstance(book.get("description"), str)
                else None
            )
        ),
        "author": book.get("author"),
        "lang": book.get("lang"),
        "collection_id": book.get("collection_id"),
        "is_latest": bool(book.get("is_latest", False)),
        "tags": book.get("tags") or [],
        "resources": {
            "native": [
                {
                    "resource_id": "res_epub_main",
                    "kind": "document",
                    "mime": book.get("mime") or "application/epub+zip",
                    "download_url": book.get("url"),
                    "size_bytes": None,
                    "checksum": None,
                }
            ]
        },
        "mode_capabilities": mode_capabilities,
    }


def _coerce_source_items_payload(payload: Dict[str, Any]) -> List[Dict[str, Any]]:
    raw_items = payload.get("items")
    if isinstance(raw_items, list):
        return [item for item in raw_items if isinstance(item, dict)]

    raw_books = payload.get("books")
    if isinstance(raw_books, list):
        return [
            _convert_old_book_to_item(book)
            for book in raw_books
            if isinstance(book, dict)
        ]

    return []


async def refresh_source_items_for_subscription(
    db: AsyncSession,
    user_id: str,
    subscription_id: int,
) -> int:
    sub_stmt = (
        select(UserSourceSubscription, ContentSource)
        .join(ContentSource, ContentSource.id == UserSourceSubscription.source_db_id)
        .where(UserSourceSubscription.id == subscription_id)
        .where(UserSourceSubscription.user_id == user_id)
        .where(UserSourceSubscription.status == "active")
    )
    sub_result = await db.execute(sub_stmt)
    row = sub_result.first()
    if row is None:
        raise ValueError("Subscription not found")

    subscription, source = row
    item_stmt = select(SourceItem).where(SourceItem.source_db_id == source.id)
    item_result = await db.execute(item_stmt)
    existing_items = {item.item_id: item for item in item_result.scalars().all()}

    active_item_ids = set()
    changed = 0
    if source.source_type == DiscoverSourceType.PODCAST.value:
        rss_url = parse_podcast_source_id(source.source_id)
        feed = await podcast_service.get_or_create_feed(db, rss_url)

        episode_stmt = select(PodcastEpisode).where(PodcastEpisode.feed_id == feed.id)
        episode_result = await db.execute(episode_stmt)
        episodes = episode_result.scalars().all()

        for episode in episodes:
            item_id = episode.guid
            active_item_ids.add(item_id)
            payload_capabilities = _podcast_mode_capabilities()
            payload_detail = {
                "feed_id": feed.id,
                "episode_id": episode.id,
                "audio_url": episode.audio_url,
                "duration_seconds": episode.duration_seconds,
                "transcript_status": episode.transcript_status,
            }
            payload_resources = _build_podcast_item_resources(episode)

            existing = existing_items.get(item_id)
            if existing is None:
                db.add(
                    SourceItem(
                        source_db_id=source.id,
                        item_id=item_id,
                        title=episode.title,
                        cover_url=episode.image_url,
                        summary=episode.description,
                        item_type="podcast_episode",
                        size_bytes=episode.file_size,
                        status="active",
                        capabilities_json=payload_capabilities,
                        detail_json=payload_detail,
                        resources_json=payload_resources,
                    )
                )
                changed += 1
                continue

            existing.title = episode.title
            existing.cover_url = episode.image_url
            existing.summary = episode.description
            existing.item_type = "podcast_episode"
            existing.size_bytes = episode.file_size
            existing.status = "active"
            existing.capabilities_json = payload_capabilities
            existing.detail_json = payload_detail
            existing.resources_json = payload_resources
            changed += 1
    elif source.source_type == DiscoverSourceType.READING.value:
        source_detail = (
            source.detail_json if isinstance(source.detail_json, dict) else {}
        )
        items: List[Dict[str, Any]] = []
        if source_detail.get("provider") == BUILTIN_LOCAL_PROVIDER:
            provider = content_service.get_provider("epub")
            if not isinstance(provider, EpubProvider):
                raise ValueError("EPUB provider not available")
            books = await run_in_threadpool(provider.list_books)
            for book in books:
                if not isinstance(book, dict):
                    continue
                filename = str(book.get("filename") or "").strip()
                if not filename:
                    continue
                if not filename.startswith("local/"):
                    continue
                book_id = book.get("id")
                source_item_id = (
                    str(book_id).strip()
                    if isinstance(book_id, str) and book_id.strip()
                    else filename
                )
                cover_path_raw = book.get("cover_path")
                cover_path = ""
                if isinstance(cover_path_raw, str):
                    cover_path = cover_path_raw.strip()
                cover_url = None
                if cover_path:
                    encoded_path = quote(cover_path, safe="")
                    cover_url = (
                        f"/api/content/asset?source_id=epub:{source_item_id}:0&"
                        f"path={encoded_path}"
                    )

                items.append(
                    {
                        "item_id": filename,
                        "item_type": "book",
                        "title": book.get("title") or filename,
                        "cover_url": cover_url,
                        "summary": "Local EPUB resource",
                        "resources": {"native": []},
                        "mode_capabilities": _reading_mode_capabilities(),
                        "size_bytes": book.get("size_bytes"),
                        "book_id": book.get("id"),
                        "filename": filename,
                    }
                )
        else:
            items_url = source_detail.get("items_url")
            if not isinstance(items_url, str) or not items_url.strip():
                raise ValueError("Source items_url is missing")

            _REMOTE_JSON_CACHE.pop(items_url, None)
            payload = await _fetch_json(items_url)
            items = _coerce_source_items_payload(payload)

        for entry in items:
            item_id_raw = entry.get("item_id")
            if not isinstance(item_id_raw, str) or not item_id_raw.strip():
                continue
            item_id: str = item_id_raw.strip()
            title: str = item_id
            title_raw = entry.get("title")
            if isinstance(title_raw, str):
                trimmed_title = title_raw.strip()
                if trimmed_title:
                    title = trimmed_title
            cover_url_value = (
                entry.get("cover_url")
                if isinstance(entry.get("cover_url"), str)
                else None
            )
            summary_value = (
                entry.get("summary") if isinstance(entry.get("summary"), str) else None
            )
            item_type_raw = entry.get("item_type")
            item_type = (
                item_type_raw
                if isinstance(item_type_raw, str) and item_type_raw.strip()
                else "book"
            )

            active_item_ids.add(item_id)
            resources_raw = entry.get("resources")
            resources = resources_raw if isinstance(resources_raw, dict) else {}
            native_resources = resources.get("native")
            size_bytes: Optional[int] = None
            primary_download_url: Optional[str] = None
            if isinstance(native_resources, list) and native_resources:
                first = native_resources[0]
                if isinstance(first, dict):
                    if isinstance(first.get("size_bytes"), int):
                        size_bytes = first["size_bytes"]
                    if isinstance(first.get("download_url"), str):
                        primary_download_url = first["download_url"]

            capabilities = _normalize_mode_capabilities(entry.get("mode_capabilities"))
            if not capabilities:
                capabilities = {
                    LearningMode.READING.value: ModeCapabilityState.NATIVE.value,
                    LearningMode.SENTENCE_STUDY.value: ModeCapabilityState.DERIVABLE.value,
                }

            payload_detail: Dict[str, Any] = {
                "published_at": entry.get("published_at"),
                "author": entry.get("author"),
                "lang": entry.get("lang"),
                "collection_id": entry.get("collection_id"),
                "is_latest": bool(entry.get("is_latest", False)),
                "book_id": entry.get("book_id"),
                "filename": entry.get("filename"),
            }
            if primary_download_url:
                payload_detail["download_url"] = primary_download_url

            existing = existing_items.get(item_id)
            if existing is None:
                db.add(
                    SourceItem(
                        source_db_id=source.id,
                        item_id=item_id,
                        title=title,
                        cover_url=cover_url_value,
                        summary=summary_value,
                        item_type=item_type,
                        size_bytes=size_bytes,
                        status="active",
                        capabilities_json=capabilities,
                        detail_json=payload_detail,
                        resources_json=resources,
                    )
                )
                changed += 1
                continue

            existing.title = title
            existing.cover_url = cover_url_value
            existing.summary = summary_value
            existing.item_type = item_type
            existing.size_bytes = size_bytes
            existing.status = "active"
            existing.capabilities_json = capabilities
            existing.detail_json = payload_detail
            existing.resources_json = resources
            changed += 1
    elif source.source_type == DiscoverSourceType.AUDIOBOOK.value:
        source_detail = (
            source.detail_json if isinstance(source.detail_json, dict) else {}
        )
        if source_detail.get("provider") != BUILTIN_LOCAL_PROVIDER:
            raise ValueError("Unsupported audiobook source provider")

        provider = content_service.get_provider("audiobook")
        if not isinstance(provider, AudiobookProvider):
            raise ValueError("Audiobook provider not available")

        books = await run_in_threadpool(provider.list_audiobooks)
        for book in books:
            if not isinstance(book, dict):
                continue
            item_id_raw = book.get("id")
            if not isinstance(item_id_raw, str) or not item_id_raw.strip():
                continue
            item_id = item_id_raw.strip()
            title_raw = book.get("title")
            title: str = item_id
            if isinstance(title_raw, str):
                trimmed_title = title_raw.strip()
                if trimmed_title:
                    title = trimmed_title
            cover_image_url = (
                book.get("cover_image_url")
                if isinstance(book.get("cover_image_url"), str)
                else None
            )
            description_value = (
                book.get("description")
                if isinstance(book.get("description"), str)
                else None
            )

            active_item_ids.add(item_id)

            payload_detail = {
                "book_id": item_id,
                "author": book.get("author"),
                "description": description_value,
                "track_count": book.get("track_count"),
                "transcript_status": book.get("transcript_status"),
            }
            payload_resources: Dict[str, List[Dict[str, object]]] = {"native": []}
            payload_capabilities = _audiobook_mode_capabilities()

            existing = existing_items.get(item_id)
            if existing is None:
                db.add(
                    SourceItem(
                        source_db_id=source.id,
                        item_id=item_id,
                        title=title,
                        cover_url=cover_image_url,
                        summary=(description_value or "Local audiobook resource"),
                        item_type="audiobook_book",
                        size_bytes=None,
                        status="active",
                        capabilities_json=payload_capabilities,
                        detail_json=payload_detail,
                        resources_json=payload_resources,
                    )
                )
                changed += 1
                continue

            existing.title = title
            existing.cover_url = cover_image_url
            existing.summary = description_value or "Local audiobook resource"
            existing.item_type = "audiobook_book"
            existing.size_bytes = None
            existing.status = "active"
            existing.capabilities_json = payload_capabilities
            existing.detail_json = payload_detail
            existing.resources_json = payload_resources
            changed += 1
    else:
        raise ValueError("Unsupported source type in v1")

    stale_ids = [
        item.id for key, item in existing_items.items() if key not in active_item_ids
    ]
    if stale_ids:
        await db.execute(
            update(SourceItem)
            .where(SourceItem.id.in_(stale_ids))
            .values(status="inactive")
        )

    subscription.last_opened_at = datetime.utcnow()
    await db.commit()
    return changed


def parse_mode_capabilities(
    raw: Optional[Dict],
) -> Dict[LearningMode, ModeCapabilityState]:
    result: Dict[LearningMode, ModeCapabilityState] = {}
    if not isinstance(raw, dict):
        return result
    for mode in LearningMode:
        raw_value = raw.get(mode.value)
        if raw_value in {
            ModeCapabilityState.NATIVE.value,
            ModeCapabilityState.DERIVABLE.value,
            ModeCapabilityState.UNSUPPORTED.value,
        }:
            result[mode] = ModeCapabilityState(raw_value)
    return result


def _normalize_sort_datetime(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value
    return value.astimezone(timezone.utc).replace(tzinfo=None)


def _parse_datetime_value(value: Any) -> Optional[datetime]:
    if not isinstance(value, str):
        return None
    raw = value.strip()
    if not raw:
        return None

    iso_candidate = raw[:-1] + "+00:00" if raw.endswith("Z") else raw
    try:
        return _normalize_sort_datetime(datetime.fromisoformat(iso_candidate))
    except ValueError:
        pass

    try:
        parsed = parsedate_to_datetime(raw)
    except (TypeError, ValueError, IndexError):
        return None
    return _normalize_sort_datetime(parsed)


def _extract_date_token_datetime(value: Any) -> Optional[datetime]:
    if not isinstance(value, str):
        return None
    match = _DATE_TOKEN_PATTERN.search(value)
    if match is None:
        return None

    year = int(match.group(1))
    month = int(match.group(2))
    day = int(match.group(3))
    try:
        return datetime(year, month, day)
    except ValueError:
        return None


def _resolve_item_sort_datetime(item: SourceItem) -> Optional[datetime]:
    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    published = _parse_datetime_value(detail.get("published_at"))
    if published is not None:
        return published

    title_date = _extract_date_token_datetime(item.title)
    if title_date is not None:
        return title_date

    return _extract_date_token_datetime(item.item_id)


def _sort_shelf_source_items(items: List[SourceItem]) -> List[SourceItem]:
    def _sort_key(item: SourceItem) -> tuple[datetime, datetime, int]:
        published_dt = _resolve_item_sort_datetime(item) or datetime.min
        updated_dt_raw = item.updated_at or item.created_at
        updated_dt = (
            _normalize_sort_datetime(updated_dt_raw)
            if isinstance(updated_dt_raw, datetime)
            else datetime.min
        )
        return (published_dt, updated_dt, item.id)

    return sorted(items, key=_sort_key, reverse=True)


def build_shelf_item(item: SourceItem, *, include_cover: bool = True) -> ShelfItem:
    raw_resources = item.resources_json if isinstance(item.resources_json, dict) else {}
    raw_detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    published_at = raw_detail.get("published_at")
    if not isinstance(published_at, str):
        published_at = None
    resources: Dict[str, List[ShelfResourceItem]] = {}
    for key, values in raw_resources.items():
        if not isinstance(values, list):
            continue
        resources[key] = [
            ShelfResourceItem(**entry) for entry in values if isinstance(entry, dict)
        ]

    return ShelfItem(
        item_db_id=item.id,
        item_id=item.item_id,
        title=item.title,
        cover_url=item.cover_url if include_cover else None,
        summary=item.summary,
        item_type=item.item_type,
        published_at=published_at,
        updated_at=item.updated_at,
        mode_capabilities=parse_mode_capabilities(item.capabilities_json),
        resources=resources,
    )


async def list_shelf_items(
    db: AsyncSession,
    user_id: str,
    subscription_id: int,
    *,
    include_cover: bool = True,
) -> List[ShelfItem]:
    sub_stmt = select(UserSourceSubscription).where(
        UserSourceSubscription.id == subscription_id,
        UserSourceSubscription.user_id == user_id,
        UserSourceSubscription.status == "active",
    )
    sub_result = await db.execute(sub_stmt)
    sub = sub_result.scalar_one_or_none()
    if sub is None:
        raise ValueError("Subscription not found")

    source = await db.get(ContentSource, sub.source_db_id)
    should_auto_refresh = source is not None and _is_builtin_local_source(source)

    if should_auto_refresh:
        await refresh_source_items_for_subscription(db, user_id, subscription_id)

    async def _query_items() -> List[SourceItem]:
        items_stmt = (
            select(SourceItem)
            .where(SourceItem.source_db_id == sub.source_db_id)
            .where(SourceItem.status == "active")
        )
        items_result = await db.execute(items_stmt)
        return list(items_result.scalars().all())

    items = await _query_items()
    if not items and source is not None and not _is_builtin_local_source(source):
        await refresh_source_items_for_subscription(db, user_id, subscription_id)
        items = await _query_items()

    sub.last_opened_at = datetime.utcnow()
    await db.commit()
    ordered_items = _sort_shelf_source_items(items)
    return [
        build_shelf_item(item, include_cover=include_cover) for item in ordered_items
    ]


async def get_source_item_or_raise(db: AsyncSession, item_db_id: int) -> SourceItem:
    item = await db.get(SourceItem, item_db_id)
    if item is None:
        raise ValueError("Shelf item not found")
    return item


async def get_source_item_for_user_or_raise(
    db: AsyncSession, user_id: str, item_db_id: int
) -> SourceItem:
    stmt = (
        select(SourceItem)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .join(
            UserSourceSubscription,
            UserSourceSubscription.source_db_id == ContentSource.id,
        )
        .where(SourceItem.id == item_db_id)
        .where(SourceItem.status == "active")
        .where(UserSourceSubscription.user_id == user_id)
        .where(UserSourceSubscription.status == "active")
    )
    result = await db.execute(stmt)
    item = result.scalar_one_or_none()
    if item is None:
        raise ValueError("Shelf item not found")
    return item


async def list_accessible_epub_filenames(
    db: AsyncSession,
    user_id: str,
) -> set[str]:
    stmt = (
        select(SourceItem.item_id)
        .join(DownloadRecord, DownloadRecord.item_db_id == SourceItem.id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(DownloadRecord.user_id == user_id)
        .where(DownloadRecord.status == "completed")
        .where(DownloadRecord.storage_backend == "server_fs")
        .where(SourceItem.item_type == "book")
        .where(ContentSource.source_type == DiscoverSourceType.READING.value)
    )
    result = await db.execute(stmt)
    return {
        item_id
        for (item_id,) in result.fetchall()
        if isinstance(item_id, str) and item_id.strip()
    }


async def _user_has_completed_epub_download(
    db: AsyncSession,
    user_id: str,
    filename: str,
) -> bool:
    stmt = (
        select(DownloadRecord.id)
        .join(SourceItem, SourceItem.id == DownloadRecord.item_db_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(DownloadRecord.user_id == user_id)
        .where(DownloadRecord.status == "completed")
        .where(DownloadRecord.storage_backend == "server_fs")
        .where(SourceItem.item_type == "book")
        .where(SourceItem.item_id == filename)
        .where(ContentSource.source_type == DiscoverSourceType.READING.value)
        .limit(1)
    )
    result = await db.execute(stmt)
    return result.scalar_one_or_none() is not None


async def resolve_user_accessible_epub_filename(
    db: AsyncSession,
    user_id: str,
    item_reference: str,
) -> Optional[str]:
    provider = EpubProvider()
    filename = provider.resolve_filename(item_reference)
    if not filename:
        return None
    if filename.startswith("local/"):
        return filename
    if await _user_has_completed_epub_download(db, user_id=user_id, filename=filename):
        return filename
    return None


async def has_user_completed_native_download(
    db: AsyncSession,
    user_id: str,
    item_db_id: int,
) -> bool:
    stmt = (
        select(DownloadRecord.id)
        .where(DownloadRecord.user_id == user_id)
        .where(DownloadRecord.item_db_id == item_db_id)
        .where(DownloadRecord.storage_backend == "server_fs")
        .where(DownloadRecord.status == "completed")
        .limit(1)
    )
    result = await db.execute(stmt)
    return result.scalar_one_or_none() is not None


def is_local_epub_source_item(item: SourceItem) -> bool:
    if item.item_type != "book":
        return False
    if item.item_id.startswith("local/"):
        return True
    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    filename = detail.get("filename")
    return isinstance(filename, str) and filename.startswith("local/")


def build_open_payload(item: SourceItem, mode: LearningMode) -> OpenItemResponse:
    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    episode_id = detail.get("episode_id")
    feed_id = detail.get("feed_id")
    if item.item_type == "podcast_episode" and isinstance(episode_id, int):
        if mode == LearningMode.PODCAST_NORMAL and isinstance(feed_id, int):
            return OpenItemResponse(
                path=f"/podcast/feed/{feed_id}",
                query={"resume_episode": str(episode_id)},
            )
        if mode == LearningMode.PODCAST_INTENSIVE:
            return OpenItemResponse(
                path=f"/player/podcast/{episode_id}",
                query={"mode": LearningMode.PODCAST_INTENSIVE.value},
            )
    if item.item_type == "book":
        if mode == LearningMode.READING:
            return OpenItemResponse(path="/reading", query={"book_id": item.item_id})
        if mode == LearningMode.SENTENCE_STUDY:
            return OpenItemResponse(
                path="/sentence-study", query={"book_id": item.item_id}
            )
    if item.item_type == "audiobook_book":
        if mode == LearningMode.AUDIOBOOK_CASUAL:
            return OpenItemResponse(
                path=f"/audiobook/{item.item_id}",
                query={},
            )
        if mode == LearningMode.AUDIOBOOK_TIMELINE:
            return OpenItemResponse(
                path=f"/player/audiobook/{item.item_id}",
                query={"mode": LearningMode.AUDIOBOOK_TIMELINE.value},
            )
    raise ValueError("Unsupported mode for this item")


async def prepare_mode_for_item(
    db: AsyncSession,
    user_id: str,
    item: SourceItem,
    mode: LearningMode,
) -> PrepareModeResponse:
    if mode != LearningMode.PODCAST_INTENSIVE:
        raise ValueError("Only podcast_intensive supports prepare-mode in v1")

    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    episode_id = detail.get("episode_id")
    if not isinstance(episode_id, int):
        raise ValueError("Cannot resolve episode_id for prepare-mode")

    episode = await db.get(PodcastEpisode, episode_id)
    if episode is None:
        raise ValueError("Episode not found")

    if episode.transcript_status == "completed":
        await _upsert_derived_download_record(
            db,
            user_id=user_id,
            item=item,
            mode=mode,
            status="completed",
        )
        return PrepareModeResponse(
            item_db_id=item.id,
            mode=mode,
            status="completed",
            message="Transcript already prepared.",
        )

    if episode.transcript_status in {"pending", "processing"}:
        await _upsert_derived_download_record(
            db,
            user_id=user_id,
            item=item,
            mode=mode,
            status="downloading",
        )
        return PrepareModeResponse(
            item_db_id=item.id,
            mode=mode,
            status=episode.transcript_status,
            message="Prepare task already running.",
        )

    from app.api.routers.content_interfaces.podcast_transcription_routes import (
        transcribe_episode,
    )

    await _upsert_derived_download_record(
        db,
        user_id=user_id,
        item=item,
        mode=mode,
        status="queued",
    )

    try:
        _ = await transcribe_episode(
            episode_id=episode_id,
            req=None,
            force=False,
            user_id="source_subscription",
            db=db,
        )
    except Exception as exc:
        await _upsert_derived_download_record(
            db,
            user_id=user_id,
            item=item,
            mode=mode,
            status="failed",
            last_error=str(exc),
        )
        raise

    return PrepareModeResponse(
        item_db_id=item.id,
        mode=mode,
        status="pending",
        message="Prepare task queued. Retry manually if it fails.",
    )


async def _upsert_derived_download_record(
    db: AsyncSession,
    user_id: str,
    item: SourceItem,
    mode: LearningMode,
    status: str,
    last_error: Optional[str] = None,
) -> None:
    stmt = select(DownloadRecord).where(
        DownloadRecord.user_id == user_id,
        DownloadRecord.item_db_id == item.id,
        DownloadRecord.storage_backend == "server_fs",
        DownloadRecord.mode == mode.value,
    )
    result = await db.execute(stmt)
    record = result.scalar_one_or_none()

    if record is None:
        record = DownloadRecord(
            user_id=user_id,
            source_db_id=item.source_db_id,
            item_db_id=item.id,
            mode=mode.value,
            storage_backend="server_fs",
            status=status,
            progress_bytes=0,
            total_bytes=None,
            local_path=None,
            last_error=last_error,
        )
        db.add(record)
    else:
        record.status = status
        record.last_error = last_error

    await db.commit()


def _extract_native_resource_size(item: SourceItem) -> Optional[int]:
    resources = item.resources_json if isinstance(item.resources_json, dict) else {}
    native = resources.get("native")
    if not isinstance(native, list) or not native:
        return None
    first = native[0]
    if not isinstance(first, dict):
        return None
    size = first.get("size_bytes")
    return int(size) if isinstance(size, int) else None


def _extract_native_download_url(item: SourceItem) -> Optional[str]:
    resources = item.resources_json if isinstance(item.resources_json, dict) else {}
    native = resources.get("native")
    if not isinstance(native, list) or not native:
        return None
    first = native[0]
    if not isinstance(first, dict):
        return None
    url = first.get("download_url")
    if isinstance(url, str) and url.strip():
        return url.strip()

    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    fallback = detail.get("audio_url") or detail.get("download_url")
    if isinstance(fallback, str) and fallback.strip():
        return fallback.strip()
    return None


def _to_download_item(
    record: DownloadRecord, source_id: str, item: SourceItem
) -> DownloadRecordItem:
    mode = None
    if record.mode:
        try:
            mode = LearningMode(record.mode)
        except ValueError:
            mode = None
    return DownloadRecordItem(
        download_id=record.id,
        source_id=source_id,
        item_db_id=item.id,
        item_id=item.item_id,
        title=item.title,
        mode=mode,
        storage_backend=record.storage_backend,
        local_path=record.local_path,
        status=record.status,
        progress_bytes=record.progress_bytes,
        total_bytes=record.total_bytes,
        last_verified_at=record.last_verified_at,
        last_error=record.last_error,
        created_at=record.created_at,
        updated_at=record.updated_at,
    )


def _apply_fast_file_check(record: DownloadRecord) -> bool:
    """Return True when record state changed."""
    if record.status not in {"completed", "missing"}:
        return False
    if not record.local_path:
        return False

    path = Path(record.local_path)
    if not path.exists():
        if record.status != "missing" or record.last_error != "Local file not found":
            record.status = "missing"
            record.last_error = "Local file not found"
            return True
        return False

    if record.total_bytes is not None:
        size = path.stat().st_size
        if size != record.total_bytes:
            if record.status != "missing" or record.last_error != "File size mismatch":
                record.status = "missing"
                record.last_error = "File size mismatch"
                return True
            return False

    if record.status == "missing":
        record.status = "completed"
        record.last_error = None
        return True

    return False


def _safe_file_stem(value: str) -> str:
    stem = re.sub(r"[^a-zA-Z0-9._-]+", "_", value).strip("._-")
    return stem or "item"


def _resolve_download_path(
    user_id: str,
    item: SourceItem,
    mode_value: str,
    audio_url: str,
) -> Path:
    if item.item_type == "book":
        relative = Path(item.item_id)
        if relative.is_absolute() or any(part == ".." for part in relative.parts):
            raise ValueError("Invalid item_id path for book resource")
        epub_root = Path(settings.epub_library_dir).resolve()
        target = (epub_root / relative).resolve()
        try:
            if not target.is_relative_to(epub_root):
                raise ValueError("Invalid item_id path for book resource")
        except ValueError:
            raise ValueError("Invalid item_id path for book resource")
        target.parent.mkdir(parents=True, exist_ok=True)
        return target

    parsed = urlparse(audio_url)
    ext = Path(parsed.path).suffix or ".mp3"
    base_dir = settings.content_download_dir / "podcasts" / user_id
    base_dir.mkdir(parents=True, exist_ok=True)
    stem = _safe_file_stem(item.item_id)[:64]
    return base_dir / f"{item.id}_{stem}_{mode_value}{ext}"


def _compute_sha256(file_path: Path) -> str:
    digest = hashlib.sha256()
    with open(file_path, "rb") as file_obj:
        while True:
            chunk = file_obj.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return f"sha256:{digest.hexdigest()}"


def _record_points_to_valid_file(record: DownloadRecord) -> bool:
    if not record.local_path:
        return False
    path = Path(record.local_path)
    if not path.exists():
        return False
    if record.total_bytes is not None and path.stat().st_size != record.total_bytes:
        return False
    return True


def _sync_download_record_from_shared(
    target: DownloadRecord,
    shared: DownloadRecord,
) -> None:
    target.local_path = shared.local_path
    target.status = shared.status
    target.progress_bytes = shared.progress_bytes
    target.total_bytes = shared.total_bytes
    target.etag = shared.etag
    target.checksum = shared.checksum
    target.last_error = shared.last_error


def _is_shared_download_stale(record: DownloadRecord) -> bool:
    if record.status != "downloading":
        return False
    if record.updated_at is None:
        return False
    age = (datetime.utcnow() - record.updated_at).total_seconds()
    return age > SHARED_DOWNLOAD_STALE_SECONDS


async def _get_or_create_download_record(
    db: AsyncSession,
    user_id: str,
    item: SourceItem,
    mode_value: str,
    local_path: str,
    total_size: Optional[int],
) -> DownloadRecord:
    stmt = select(DownloadRecord).where(
        DownloadRecord.user_id == user_id,
        DownloadRecord.item_db_id == item.id,
        DownloadRecord.storage_backend == "server_fs",
        DownloadRecord.mode == mode_value,
    )
    result = await db.execute(stmt)
    existing = result.scalar_one_or_none()
    if existing is not None:
        return existing

    record = DownloadRecord(
        user_id=user_id,
        source_db_id=item.source_db_id,
        item_db_id=item.id,
        mode=mode_value,
        storage_backend="server_fs",
        local_path=local_path,
        status="queued",
        progress_bytes=0,
        total_bytes=total_size,
    )
    db.add(record)
    try:
        await db.commit()
        await db.refresh(record)
        return record
    except IntegrityError:
        await db.rollback()
        result = await db.execute(stmt)
        existing = result.scalar_one_or_none()
        if existing is None:
            raise
        return existing


async def _try_claim_shared_download(
    db: AsyncSession,
    shared_record_id: int,
) -> bool:
    claimable_statuses = ["queued", "failed", "missing", "deleted"]
    claim_token = f"claim:{uuid4().hex}"
    await db.execute(
        update(DownloadRecord)
        .where(DownloadRecord.id == shared_record_id)
        .where(DownloadRecord.user_id == SHARED_DOWNLOAD_USER_ID)
        .where(DownloadRecord.status.in_(claimable_statuses))
        .values(
            status="downloading",
            progress_bytes=0,
            last_error=claim_token,
        )
    )
    await db.commit()
    check = await db.execute(
        select(DownloadRecord.status, DownloadRecord.last_error).where(
            DownloadRecord.id == shared_record_id,
            DownloadRecord.user_id == SHARED_DOWNLOAD_USER_ID,
        )
    )
    row = check.first()
    if row is None:
        return False
    status, last_error = row
    return status == "downloading" and last_error == claim_token


async def _wait_for_shared_download(
    db: AsyncSession,
    shared_record_id: int,
) -> Optional[DownloadRecord]:
    deadline = time.monotonic() + SHARED_DOWNLOAD_WAIT_SECONDS
    while time.monotonic() < deadline:
        result = await db.execute(
            select(DownloadRecord).where(
                DownloadRecord.id == shared_record_id,
                DownloadRecord.user_id == SHARED_DOWNLOAD_USER_ID,
            )
        )
        shared = result.scalar_one_or_none()
        if shared is None:
            return None
        if shared.status in {"completed", "failed", "missing", "deleted"}:
            return shared
        await asyncio.sleep(SHARED_DOWNLOAD_POLL_SECONDS)

    result = await db.execute(
        select(DownloadRecord).where(
            DownloadRecord.id == shared_record_id,
            DownloadRecord.user_id == SHARED_DOWNLOAD_USER_ID,
        )
    )
    return result.scalar_one_or_none()


async def _download_native_resource(
    url: str,
    target_path: Path,
) -> tuple[int, Optional[int], Optional[str]]:
    proxies = settings.PROXY_URL if settings.PROXY_URL else None
    downloaded = 0
    total_bytes: Optional[int] = None
    etag: Optional[str] = None

    async with httpx.AsyncClient(
        timeout=300.0,
        follow_redirects=True,
        proxy=proxies,
        verify=settings.OUTBOUND_SSL_VERIFY,
    ) as client:
        async with client.stream("GET", url) as response:
            response.raise_for_status()
            etag = response.headers.get("etag")
            content_length = response.headers.get("content-length")
            if content_length and content_length.isdigit():
                total_bytes = int(content_length)

            with open(target_path, "wb") as file_obj:
                async for chunk in response.aiter_bytes(chunk_size=64 * 1024):
                    if not chunk:
                        continue
                    file_obj.write(chunk)
                    downloaded += len(chunk)

    return downloaded, total_bytes, etag


async def start_native_download(
    db: AsyncSession,
    user_id: str,
    item_db_id: int,
    mode: Optional[LearningMode],
) -> DownloadRecord:
    item = await db.get(SourceItem, item_db_id)
    if item is None:
        raise ValueError("Shelf item not found")

    capabilities = parse_mode_capabilities(item.capabilities_json)
    if mode is not None:
        target_mode = mode
        if capabilities.get(target_mode) != ModeCapabilityState.NATIVE:
            raise ValueError("Download is only available for native modes")
    else:
        target_mode = next(
            (
                candidate
                for candidate in LearningMode
                if capabilities.get(candidate) == ModeCapabilityState.NATIVE
            ),
            None,
        )
        if target_mode is None:
            raise ValueError("No native downloadable mode found for this item")

    download_url = _extract_native_download_url(item)
    if not download_url:
        raise ValueError("Shelf item has no downloadable native resource")

    mode_value = target_mode.value
    target_path = _resolve_download_path(
        SHARED_DOWNLOAD_USER_ID, item, mode_value, download_url
    )
    total_size = _extract_native_resource_size(item)

    shared_record = await _get_or_create_download_record(
        db,
        user_id=SHARED_DOWNLOAD_USER_ID,
        item=item,
        mode_value=mode_value,
        local_path=str(target_path),
        total_size=total_size,
    )
    record = await _get_or_create_download_record(
        db,
        user_id=user_id,
        item=item,
        mode_value=mode_value,
        local_path=str(target_path),
        total_size=total_size,
    )

    changed = False
    if record.local_path != str(target_path):
        record.local_path = str(target_path)
        changed = True
    if record.total_bytes is None and total_size is not None:
        record.total_bytes = total_size
        changed = True
    if shared_record.local_path != str(target_path):
        shared_record.local_path = str(target_path)
        changed = True
    if shared_record.total_bytes is None and total_size is not None:
        shared_record.total_bytes = total_size
        changed = True

    if shared_record.status == "completed" and not _record_points_to_valid_file(
        shared_record
    ):
        shared_record.status = "missing"
        shared_record.last_error = "Local file not found"
        changed = True

    if _is_shared_download_stale(shared_record):
        shared_record.status = "failed"
        shared_record.last_error = "Stale shared download lock expired"
        changed = True

    if (
        _record_points_to_valid_file(shared_record)
        and shared_record.status == "completed"
    ):
        _sync_download_record_from_shared(record, shared_record)
        await db.commit()
        await db.refresh(record)
        return record

    if record.status in {"failed", "missing", "deleted"}:
        record.last_error = None
        changed = True

    if changed:
        await db.commit()

    claimed = await _try_claim_shared_download(db, shared_record.id)
    if claimed:
        record.status = "downloading"
        record.progress_bytes = 0
        record.last_error = None
        await db.commit()

        temp_path = target_path.with_suffix(target_path.suffix + f".part.{uuid4().hex}")
        target_path.parent.mkdir(parents=True, exist_ok=True)

        try:
            downloaded, downloaded_total, etag = await _download_native_resource(
                download_url,
                temp_path,
            )
            os.replace(temp_path, target_path)
            checksum = _compute_sha256(target_path)

            shared_result = await db.execute(
                select(DownloadRecord).where(DownloadRecord.id == shared_record.id)
            )
            shared_final = shared_result.scalar_one_or_none()
            if shared_final is None:
                raise RuntimeError("Shared download record missing")

            shared_final.status = "completed"
            shared_final.local_path = str(target_path)
            shared_final.progress_bytes = downloaded
            if downloaded_total is not None:
                shared_final.total_bytes = downloaded_total
            shared_final.etag = etag
            shared_final.checksum = checksum
            shared_final.last_error = None

            _sync_download_record_from_shared(record, shared_final)
            await db.commit()
            await db.refresh(record)
            return record
        except Exception as exc:
            if temp_path.exists():
                temp_path.unlink(missing_ok=True)
            shared_result = await db.execute(
                select(DownloadRecord).where(DownloadRecord.id == shared_record.id)
            )
            shared_final = shared_result.scalar_one_or_none()
            if shared_final is not None:
                shared_final.status = "failed"
                shared_final.last_error = str(exc)
            record.status = "failed"
            record.last_error = str(exc)
            await db.commit()
            await db.refresh(record)
            return record

    record.status = "downloading"
    record.progress_bytes = 0
    record.last_error = None
    await db.commit()

    shared_final = await _wait_for_shared_download(db, shared_record.id)
    refreshed_result = await db.execute(
        select(DownloadRecord).where(DownloadRecord.id == record.id)
    )
    refreshed_record = refreshed_result.scalar_one_or_none()
    if refreshed_record is None:
        raise ValueError("Download record not found")

    if (
        shared_final is not None
        and shared_final.status == "completed"
        and _record_points_to_valid_file(shared_final)
    ):
        _sync_download_record_from_shared(refreshed_record, shared_final)
    elif shared_final is not None:
        refreshed_record.status = "failed"
        refreshed_record.last_error = (
            shared_final.last_error or "Shared download did not complete successfully"
        )
    else:
        refreshed_record.status = "failed"
        refreshed_record.last_error = "Shared download timed out"

    await db.commit()
    await db.refresh(refreshed_record)
    return refreshed_record


async def list_download_records(
    db: AsyncSession,
    user_id: str,
) -> List[DownloadRecordItem]:
    stmt = (
        select(DownloadRecord, SourceItem, ContentSource)
        .join(SourceItem, SourceItem.id == DownloadRecord.item_db_id)
        .join(ContentSource, ContentSource.id == DownloadRecord.source_db_id)
        .where(DownloadRecord.user_id == user_id)
        .where(DownloadRecord.status != "deleted")
        .order_by(DownloadRecord.updated_at.desc())
    )
    result = await db.execute(stmt)
    rows = result.all()
    changed = False
    for record, _, _ in rows:
        if _apply_fast_file_check(record):
            changed = True
    if changed:
        await db.commit()
        result = await db.execute(stmt)
        rows = result.all()
    return [
        _to_download_item(record, source.source_id, item)
        for record, item, source in rows
    ]


async def get_download_record(
    db: AsyncSession,
    user_id: str,
    download_id: int,
) -> DownloadRecordItem:
    stmt = (
        select(DownloadRecord, SourceItem, ContentSource)
        .join(SourceItem, SourceItem.id == DownloadRecord.item_db_id)
        .join(ContentSource, ContentSource.id == DownloadRecord.source_db_id)
        .where(DownloadRecord.id == download_id)
        .where(DownloadRecord.user_id == user_id)
    )
    result = await db.execute(stmt)
    row = result.first()
    if row is None:
        raise ValueError("Download record not found")
    record, item, source = row
    if _apply_fast_file_check(record):
        await db.commit()
        result = await db.execute(stmt)
        row = result.first()
        if row is None:
            raise ValueError("Download record not found")
        record, item, source = row
    return _to_download_item(record, source.source_id, item)


async def verify_download_record(
    db: AsyncSession,
    user_id: str,
    download_id: int,
    strict: bool = False,
) -> DownloadVerifyResponse:
    stmt = select(DownloadRecord).where(
        DownloadRecord.id == download_id,
        DownloadRecord.user_id == user_id,
    )
    result = await db.execute(stmt)
    record = result.scalar_one_or_none()
    if record is None:
        raise ValueError("Download record not found")

    if record.local_path:
        path = Path(record.local_path)
        if not path.exists():
            record.status = "missing"
            record.last_error = "Local file not found"
            await db.commit()
            return DownloadVerifyResponse(
                download_id=record.id,
                status=record.status,
                message="File missing.",
            )

        size = path.stat().st_size
        if record.total_bytes is not None and size != record.total_bytes:
            record.status = "missing"
            record.last_error = "File size mismatch"
            await db.commit()
            return DownloadVerifyResponse(
                download_id=record.id,
                status=record.status,
                message="File size mismatch.",
            )

        if strict and record.checksum:
            actual_checksum = _compute_sha256(path)
            if actual_checksum != record.checksum:
                record.status = "missing"
                record.last_error = "Checksum mismatch"
                await db.commit()
                return DownloadVerifyResponse(
                    download_id=record.id,
                    status=record.status,
                    message="Checksum mismatch.",
                )

    record.last_verified_at = datetime.utcnow()
    if record.status == "missing":
        record.status = "completed"
        record.last_error = None
    await db.commit()
    return DownloadVerifyResponse(
        download_id=record.id,
        status=record.status,
        message="Verification completed.",
    )


async def delete_download_record(
    db: AsyncSession,
    user_id: str,
    download_id: int,
) -> bool:
    stmt = select(DownloadRecord).where(
        DownloadRecord.id == download_id,
        DownloadRecord.user_id == user_id,
    )
    result = await db.execute(stmt)
    record = result.scalar_one_or_none()
    if record is None:
        return False
    record.status = "deleted"
    await db.commit()
    return True
