import base64
import logging
import re
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi.concurrency import run_in_threadpool
from sqlalchemy import case, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from app.config import settings
from app.core.datetime_utils import (
    normalize_instant_for_ordering,
    parse_datetime_string,
    utc_now,
)
from app.models.content.source_subscription_schemas import (
    DiscoverSourceType,
    LearningMode,
    ModeCapabilityState,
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
from app.services.content.podcast.podcast_service import podcast_service
from app.services.content.podcast.podcast_transcription_service import (
    queue_episode_transcription,
)
from app.services.content.core.resource_paths import content_paths
from app.services.content.reading.book_conversion_service import (
    BookConversionError,
    ensure_local_book_epub,
)
from app.services.content.reading.local_book_library import LocalBookFormat, LocalBookRecord
from app.services.content.core.cover_resource_service import (
    build_shelf_cover_resource,
    build_shelf_cover_url,
)
from app.services.content.reading.remote_reading_cover_repair_service import (
    ensure_remote_reading_cover_resource,
)
from app.services.content.reading.remote_reading_cover_cache_service import (
    resolve_remote_reading_cover_id,
)
from app.services.content.subscription.source_subscription_discover import (
    fetch_discover_json,
)
from app.services.content_providers.epub_provider import EpubProvider
from app.services.content.subscription import source_subscription_downloads as download_ops
from app.services.content.subscription import source_subscription_refresh as refresh_ops
from app.services.core.cache_service import cache_service


DISCOVER_SCHEMA_VERSION = "1.0"
PODCAST_SOURCE_PREFIX = "podcast:rss:"
BUILTIN_SOURCE_PREFIX = "builtin:"
BUILTIN_LOCAL_PROVIDER = "builtin_local"
BUILTIN_READING_SOURCE_ID = "builtin:reading:local"
BUILTIN_VISUAL_READING_SOURCE_ID = "builtin:visual-reading:local"
BUILTIN_AUDIOBOOK_SOURCE_ID = "builtin:audiobook:local"
_DATE_TOKEN_PATTERN = re.compile(r"(20\d{2})[-./](\d{1,2})[-./](\d{1,2})")

SHARED_DOWNLOAD_USER_ID = download_ops.SHARED_DOWNLOAD_USER_ID
_download_native_resource = download_ops._download_native_resource
_fetch_json = fetch_discover_json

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
            "source_id": BUILTIN_VISUAL_READING_SOURCE_ID,
            "source_type": DiscoverSourceType.VISUAL_READING,
            "title": "Local Comic Library",
            "summary": "Auto-managed local ZIP/CBZ visual reading resources.",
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
        source = await _ensure_builtin_local_source(db, entry)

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


def _builtin_source_definition_by_id(source_id: str) -> Optional[Dict[str, Any]]:
    for entry in _builtin_source_definitions():
        if entry["source_id"] == source_id:
            return entry
    return None


async def _ensure_builtin_local_source(
    db: AsyncSession,
    entry: Dict[str, Any],
) -> ContentSource:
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
        return source

    source.source_type = source_type.value
    source.title = entry["title"]
    source.summary = entry["summary"]
    source.detail_json = detail_json
    source.status = "active"
    await db.flush()
    return source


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
    sub.updated_at = utc_now()
    await db.commit()
    return True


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
    changed = await _refresh_source_items_for_source(db, source)
    subscription.last_opened_at = utc_now()
    await db.commit()
    return changed


async def refresh_builtin_local_source_items(
    db: AsyncSession,
    source_id: str,
    *,
    commit: bool = True,
) -> int:
    entry = _builtin_source_definition_by_id(source_id)
    if entry is None:
        raise ValueError("Unsupported built-in source")

    source = await _ensure_builtin_local_source(db, entry)
    changed = await _refresh_source_items_for_source(db, source)
    if commit:
        await db.commit()
    else:
        await db.flush()
    return changed


async def _refresh_source_items_for_source(
    db: AsyncSession,
    source: ContentSource,
) -> int:
    item_stmt = select(SourceItem).where(SourceItem.source_db_id == source.id)
    item_result = await db.execute(item_stmt)
    existing_items = {item.item_id: item for item in item_result.scalars().all()}

    active_item_ids = set()
    changed = 0
    if source.source_type == DiscoverSourceType.PODCAST.value:
        rss_url = parse_podcast_source_id(source.source_id)
        changed, active_item_ids = await refresh_ops.refresh_podcast_source_items(
            db=db,
            source=source,
            existing_items=existing_items,
            rss_url=rss_url,
        )
    elif source.source_type == DiscoverSourceType.READING.value:
        changed, active_item_ids = await refresh_ops.refresh_reading_source_items(
            db=db,
            source=source,
            existing_items=existing_items,
            builtin_local_provider=BUILTIN_LOCAL_PROVIDER,
            fetch_json=_fetch_json,
        )
    elif source.source_type == DiscoverSourceType.AUDIOBOOK.value:
        changed, active_item_ids = await refresh_ops.refresh_audiobook_source_items(
            db=db,
            source=source,
            existing_items=existing_items,
            builtin_local_provider=BUILTIN_LOCAL_PROVIDER,
        )
    else:
        raise ValueError("Unsupported source type in v1")

    stale_ids = [
        item.id
        for key, item in existing_items.items()
        if key not in active_item_ids and item.status != "inactive"
    ]
    if stale_ids:
        result = await db.execute(
            update(SourceItem)
            .where(SourceItem.id.in_(stale_ids))
            .values(status="inactive", updated_at=utc_now())
        )
        changed += int(result.rowcount or 0)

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
    return normalize_instant_for_ordering(value)


def _parse_datetime_value(value: Any) -> Optional[datetime]:
    if not isinstance(value, str):
        return None
    raw = value.strip()
    if not raw:
        return None

    parsed = parse_datetime_string(raw)
    if parsed is not None:
        return parsed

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
        return datetime(year, month, day, tzinfo=UTC)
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
        published_dt = _resolve_item_sort_datetime(
            item
        ) or normalize_instant_for_ordering(None)
        updated_dt_raw = item.updated_at or item.created_at
        updated_dt = (
            _normalize_sort_datetime(updated_dt_raw)
            if isinstance(updated_dt_raw, datetime)
            else normalize_instant_for_ordering(None)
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
        cover_url=build_shelf_cover_url(item, include_cover=include_cover),
        cover=build_shelf_cover_resource(item, include_cover=include_cover),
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
    include_cover: bool = False,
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

    async def _query_items() -> List[SourceItem]:
        items_stmt = (
            select(SourceItem)
            .where(SourceItem.source_db_id == sub.source_db_id)
            .where(SourceItem.status == "active")
        )
        if not include_cover:
            items_stmt = items_stmt.options(defer(SourceItem.cover_url))
        items_result = await db.execute(items_stmt)
        return list(items_result.scalars().all())

    items = await _query_items()
    ordered_items = _sort_shelf_source_items(items)
    if include_cover:
        source = await db.get(ContentSource, sub.source_db_id)
        if source is not None and source.source_type == DiscoverSourceType.READING.value:
            for item in ordered_items:
                await ensure_remote_reading_cover_resource(item, source)

    shelf_items = [
        build_shelf_item(item, include_cover=include_cover) for item in ordered_items
    ]
    sub.last_opened_at = utc_now()
    await db.commit()
    return shelf_items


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


async def get_accessible_local_book_source_item(
    db: AsyncSession,
    *,
    user_id: str,
    local_book_id: str,
) -> SourceItem | None:
    stmt = (
        select(SourceItem)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .join(
            UserSourceSubscription,
            UserSourceSubscription.source_db_id == ContentSource.id,
        )
        .where(SourceItem.item_id == local_book_id)
        .where(SourceItem.item_type == "book")
        .where(SourceItem.status == "active")
        .where(ContentSource.source_id == BUILTIN_READING_SOURCE_ID)
        .where(UserSourceSubscription.user_id == user_id)
        .where(UserSourceSubscription.status == "active")
        .limit(1)
    )
    result = await db.execute(stmt)
    return result.scalar_one_or_none()


async def get_accessible_remote_reading_cover_item(
    db: AsyncSession,
    *,
    user_id: str,
    cover_id: str,
    version: str | None = None,
) -> SourceItem | None:
    parsed = resolve_remote_reading_cover_id(cover_id)
    if parsed is None:
        return None
    item_db_id, signed_version = parsed
    if version and version != signed_version:
        return None
    stmt = (
        select(SourceItem)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .join(
            UserSourceSubscription,
            UserSourceSubscription.source_db_id == ContentSource.id,
        )
        .where(SourceItem.id == item_db_id)
        .where(SourceItem.status == "active")
        .where(ContentSource.source_type == DiscoverSourceType.READING.value)
        .where(ContentSource.status == "active")
        .where(UserSourceSubscription.user_id == user_id)
        .where(UserSourceSubscription.status == "active")
        .limit(1)
    )
    result = await db.execute(stmt)
    item = result.scalar_one_or_none()
    if item is None:
        return None
    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    cover_metadata = detail.get("cover") if isinstance(detail.get("cover"), dict) else {}
    if cover_metadata.get("cover_id") != cover_id:
        return None
    if cover_metadata.get("version") != signed_version:
        return None
    return item


async def list_accessible_epub_filenames(
    db: AsyncSession,
    user_id: str,
) -> set[str]:
    stmt = (
        select(SourceItem.item_id, DownloadRecord)
        .join(DownloadRecord, DownloadRecord.item_db_id == SourceItem.id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(DownloadRecord.user_id == user_id)
        .where(DownloadRecord.status.in_({"completed", "missing"}))
        .where(DownloadRecord.storage_backend == "server_fs")
        .where(SourceItem.item_type == "book")
        .where(ContentSource.source_type == DiscoverSourceType.READING.value)
    )
    result = await db.execute(stmt)
    accessible: set[str] = set()
    repaired = False
    for item_id, record in result.fetchall():
        if not isinstance(item_id, str) or not item_id.strip():
            continue
        if record.status == "completed":
            accessible.add(item_id)
            continue
        if _repair_stale_missing_epub_download(record, item_id):
            accessible.add(item_id)
            repaired = True
    if repaired:
        await db.commit()
    return accessible


def _canonical_downloaded_epub_path(filename: str) -> Optional[Path]:
    relative = Path(filename)
    if relative.is_absolute() or any(part == ".." for part in relative.parts):
        return None
    epub_root = content_paths.downloaded_reading.resolve()
    target = (epub_root / relative).resolve()
    try:
        if not target.is_relative_to(epub_root):
            return None
    except ValueError:
        return None
    return target


def _repair_stale_missing_epub_download(
    record: DownloadRecord,
    filename: str,
) -> bool:
    if record.status != "missing":
        return False
    canonical_path = _canonical_downloaded_epub_path(filename)
    if canonical_path is None or not canonical_path.is_file():
        return False
    size_bytes = canonical_path.stat().st_size
    if record.total_bytes is not None and record.total_bytes != size_bytes:
        return False
    record.local_path = str(canonical_path)
    record.status = "completed"
    record.progress_bytes = size_bytes
    if record.total_bytes is None:
        record.total_bytes = size_bytes
    record.last_error = None
    return True


async def _user_has_completed_epub_download(
    db: AsyncSession,
    user_id: str,
    filename: str,
) -> bool:
    stmt = (
        select(DownloadRecord)
        .join(SourceItem, SourceItem.id == DownloadRecord.item_db_id)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .where(DownloadRecord.user_id == user_id)
        .where(DownloadRecord.status.in_({"completed", "missing"}))
        .where(DownloadRecord.storage_backend == "server_fs")
        .where(SourceItem.item_type == "book")
        .where(SourceItem.item_id == filename)
        .where(ContentSource.source_type == DiscoverSourceType.READING.value)
    )
    result = await db.execute(stmt)
    repaired = False
    for record in result.scalars().all():
        if record.status == "completed":
            return True
        if _repair_stale_missing_epub_download(record, filename):
            repaired = True
            break
    if repaired:
        await db.commit()
        return True
    return False


async def resolve_user_accessible_epub_filename(
    db: AsyncSession,
    user_id: str,
    item_reference: str,
) -> Optional[str]:
    provider = EpubProvider()
    filename = provider.resolve_filename(item_reference)
    if filename:
        if is_local_epub_filename(filename):
            return filename
        if await _user_has_completed_epub_download(db, user_id=user_id, filename=filename):
            return filename
    local_filename = await _resolve_user_accessible_local_book_epub_filename(
        db,
        user_id=user_id,
        item_reference=item_reference,
    )
    if local_filename:
        return local_filename
    return None


async def _resolve_user_accessible_local_book_epub_filename(
    db: AsyncSession,
    *,
    user_id: str,
    item_reference: str,
) -> Optional[str]:
    stmt = (
        select(SourceItem)
        .join(ContentSource, ContentSource.id == SourceItem.source_db_id)
        .join(
            UserSourceSubscription,
            UserSourceSubscription.source_db_id == ContentSource.id,
        )
        .where(SourceItem.item_id == item_reference)
        .where(SourceItem.item_type == "book")
        .where(SourceItem.status == "active")
        .where(ContentSource.source_id == BUILTIN_READING_SOURCE_ID)
        .where(UserSourceSubscription.user_id == user_id)
        .where(UserSourceSubscription.status == "active")
        .limit(1)
    )
    result = await db.execute(stmt)
    item = result.scalar_one_or_none()
    if item is None:
        return None

    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    existing_filename = detail.get("epub_filename")
    if isinstance(existing_filename, str) and is_local_epub_filename(existing_filename):
        return existing_filename
    if not isinstance(detail.get("local_book_id"), str):
        return None

    try:
        return await materialize_local_book_epub(db, item, user_id=user_id)
    except ValueError:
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


def is_local_epub_filename(filename: str) -> bool:
    return filename.startswith("local-cache/")


def is_local_epub_source_item(item: SourceItem) -> bool:
    if item.item_type != "book":
        return False
    if is_local_epub_filename(item.item_id):
        return True
    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    if isinstance(detail.get("local_book_id"), str):
        return True
    epub_filename = detail.get("epub_filename")
    if isinstance(epub_filename, str) and is_local_epub_filename(epub_filename):
        return True
    filename = detail.get("filename")
    return isinstance(filename, str) and is_local_epub_filename(filename)


def _local_book_record_from_source_item(item: SourceItem) -> LocalBookRecord:
    detail = item.detail_json if isinstance(item.detail_json, dict) else {}
    source_path_raw = detail.get("source_path")
    source_format = detail.get("source_format")
    local_book_id = detail.get("local_book_id")
    if not isinstance(local_book_id, str) or not local_book_id.strip():
        raise ValueError("Shelf item is not a local book")
    if not isinstance(source_path_raw, str) or not source_path_raw.strip():
        raise ValueError("Local book source path is missing")
    if not isinstance(source_format, str) or not source_format.strip():
        raise ValueError("Local book source format is missing")

    source_path = Path(source_path_raw).expanduser()
    source_root_raw = detail.get("source_root")
    source_folder_raw = detail.get("source_folder")
    root = (
        Path(source_root_raw).expanduser()
        if isinstance(source_root_raw, str) and source_root_raw.strip()
        else source_path.parent
    )
    folder = (
        Path(source_folder_raw).expanduser()
        if isinstance(source_folder_raw, str) and source_folder_raw.strip()
        else source_path.parent
    )
    size_bytes = (
        source_path.stat().st_size if source_path.is_file() else item.size_bytes or 0
    )
    return LocalBookRecord(
        id=local_book_id,
        root=root,
        folder=folder,
        title=item.title,
        author=detail.get("author") if isinstance(detail.get("author"), str) else None,
        language=detail.get("lang") if isinstance(detail.get("lang"), str) else None,
        formats=(
            LocalBookFormat(
                source_format.lower().lstrip("."),
                source_path,
                size_bytes,
            ),
        ),
        primary_format=source_format.lower().lstrip("."),
        primary_path=source_path,
        cover_path=None,
        metadata_path=None,
        status=detail.get("status") if isinstance(detail.get("status"), str) else "ready",
    )


async def materialize_local_book_epub(
    db: AsyncSession,
    item: SourceItem,
    *,
    commit: bool = True,
    user_id: str | None = None,
) -> str:
    detail = dict(item.detail_json) if isinstance(item.detail_json, dict) else {}
    existing_filename = detail.get("epub_filename")
    if isinstance(existing_filename, str) and existing_filename.strip():
        return existing_filename

    record = _local_book_record_from_source_item(item)
    try:
        filename = await run_in_threadpool(
            ensure_local_book_epub,
            record,
            local_epub_dir=content_paths.downloaded_reading,
            converted_epub_dir=content_paths.converted_epub_cache,
            converter_binary=settings.EBOOK_CONVERT_BINARY,
            timeout_seconds=settings.EBOOK_CONVERT_TIMEOUT_SECONDS,
        )
    except BookConversionError as exc:
        message = str(exc)
        now = utc_now()
        detail["index_status"] = "failed"
        detail["index_error"] = message
        detail["metadata_status"] = "failed"
        detail["metadata_message"] = message
        detail["indexed_at"] = now.isoformat()
        item.detail_json = detail
        item.updated_at = now
        if commit:
            await db.commit()
            if user_id:
                await cache_service.bump_version("content", user_id)
        else:
            await db.flush()
        raise ValueError(str(exc)) from exc

    detail["epub_filename"] = filename
    item.detail_json = detail
    capabilities = (
        dict(item.capabilities_json) if isinstance(item.capabilities_json, dict) else {}
    )
    capabilities[LearningMode.READING.value] = ModeCapabilityState.NATIVE.value
    capabilities[LearningMode.SENTENCE_STUDY.value] = ModeCapabilityState.NATIVE.value
    item.capabilities_json = capabilities
    if commit:
        await db.commit()
        if user_id:
            await cache_service.bump_version("content", user_id)
    else:
        await db.flush()
    return filename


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
        book_reference = (
            detail.get("epub_filename")
            if isinstance(detail.get("epub_filename"), str)
            else item.item_id
        )
        if mode == LearningMode.READING:
            return OpenItemResponse(path="/reading", query={"book_id": book_reference})
        if mode == LearningMode.SENTENCE_STUDY:
            return OpenItemResponse(
                path="/sentence-study", query={"book_id": book_reference}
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

    await _upsert_derived_download_record(
        db,
        user_id=user_id,
        item=item,
        mode=mode,
        status="queued",
    )

    try:
        _ = await queue_episode_transcription(
            db=db,
            episode_id=episode_id,
            force=False,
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


async def start_native_download(
    db: AsyncSession,
    user_id: str,
    item_db_id: int,
    mode: Optional[LearningMode],
) -> DownloadRecord:
    download_ops._download_native_resource = _download_native_resource
    return await download_ops.start_native_download(
        db=db,
        user_id=user_id,
        item_db_id=item_db_id,
        mode=mode,
    )


async def list_download_records(
    db: AsyncSession,
    user_id: str,
) -> List[download_ops.DownloadRecordItem]:
    return await download_ops.list_download_records(db=db, user_id=user_id)


async def get_download_record(
    db: AsyncSession,
    user_id: str,
    download_id: int,
) -> download_ops.DownloadRecordItem:
    return await download_ops.get_download_record(
        db=db,
        user_id=user_id,
        download_id=download_id,
    )


async def verify_download_record(
    db: AsyncSession,
    user_id: str,
    download_id: int,
    strict: bool = False,
) -> download_ops.DownloadVerifyResponse:
    return await download_ops.verify_download_record(
        db=db,
        user_id=user_id,
        download_id=download_id,
        strict=strict,
    )


async def delete_download_record(
    db: AsyncSession,
    user_id: str,
    download_id: int,
) -> bool:
    return await download_ops.delete_download_record(
        db=db,
        user_id=user_id,
        download_id=download_id,
    )
