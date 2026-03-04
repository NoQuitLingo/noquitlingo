import base64
from datetime import datetime
from typing import Dict, List, Optional

from sqlalchemy import case, select, update
from sqlalchemy.ext.asyncio import AsyncSession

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
from app.models.orm import ContentSource, SourceItem, UserSourceSubscription
from app.services.content.podcast_service import podcast_service


DISCOVER_SCHEMA_VERSION = "1.0"
PODCAST_SOURCE_PREFIX = "podcast:rss:"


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


def _supports_for_source_type(source_type: DiscoverSourceType) -> List[LearningMode]:
    if source_type == DiscoverSourceType.PODCAST:
        return [LearningMode.PODCAST_NORMAL, LearningMode.PODCAST_INTENSIVE]
    if source_type == DiscoverSourceType.READING:
        return [LearningMode.READING, LearningMode.SENTENCE_STUDY]
    if source_type == DiscoverSourceType.AUDIOBOOK:
        return [LearningMode.AUDIOBOOK_CASUAL, LearningMode.AUDIOBOOK_TIMELINE]
    return []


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
    rss_url = parse_podcast_source_id(source_id)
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
    return result.all()


async def disable_subscription(
    db: AsyncSession,
    user_id: str,
    subscription_id: int,
) -> bool:
    stmt = select(UserSourceSubscription).where(
        UserSourceSubscription.id == subscription_id,
        UserSourceSubscription.user_id == user_id,
    )
    result = await db.execute(stmt)
    sub = result.scalar_one_or_none()
    if sub is None:
        return False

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


def _build_podcast_item_resources(
    episode: PodcastEpisode,
) -> Dict[str, List[Dict[str, Optional[str]]]]:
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
    if source.source_type != DiscoverSourceType.PODCAST.value:
        raise ValueError("Unsupported source type in v1")

    rss_url = parse_podcast_source_id(source.source_id)
    feed = await podcast_service.get_or_create_feed(db, rss_url)

    episode_stmt = select(PodcastEpisode).where(PodcastEpisode.feed_id == feed.id)
    episode_result = await db.execute(episode_stmt)
    episodes = episode_result.scalars().all()

    item_stmt = select(SourceItem).where(SourceItem.source_db_id == source.id)
    item_result = await db.execute(item_stmt)
    existing_items = {item.item_id: item for item in item_result.scalars().all()}

    active_item_ids = set()
    changed = 0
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


def build_shelf_item(item: SourceItem) -> ShelfItem:
    raw_resources = item.resources_json if isinstance(item.resources_json, dict) else {}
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
        cover_url=item.cover_url,
        summary=item.summary,
        item_type=item.item_type,
        mode_capabilities=parse_mode_capabilities(item.capabilities_json),
        resources=resources,
    )


async def list_shelf_items(
    db: AsyncSession,
    user_id: str,
    subscription_id: int,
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

    items_stmt = (
        select(SourceItem)
        .where(SourceItem.source_db_id == sub.source_db_id)
        .where(SourceItem.status == "active")
        .order_by(SourceItem.updated_at.desc())
    )
    items_result = await db.execute(items_stmt)
    items = items_result.scalars().all()

    sub.last_opened_at = datetime.utcnow()
    await db.commit()
    return [build_shelf_item(item) for item in items]


async def get_source_item_or_raise(db: AsyncSession, item_db_id: int) -> SourceItem:
    item = await db.get(SourceItem, item_db_id)
    if item is None:
        raise ValueError("Shelf item not found")
    return item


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
    raise ValueError("Unsupported mode for this item")


async def prepare_mode_for_item(
    db: AsyncSession,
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
        return PrepareModeResponse(
            item_db_id=item.id,
            mode=mode,
            status="completed",
            message="Transcript already prepared.",
        )

    episode.transcript_status = "pending"
    await db.commit()
    return PrepareModeResponse(
        item_db_id=item.id,
        mode=mode,
        status="pending",
        message="Prepare task queued. Retry manually if it fails.",
    )
