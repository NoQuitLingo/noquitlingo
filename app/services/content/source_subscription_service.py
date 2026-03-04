import base64
from datetime import datetime
from typing import Dict, List, Optional

from sqlalchemy import case, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.source_subscription_schemas import (
    DiscoverSourceType,
    LearningMode,
    SourceDetail,
    SourceSummary,
)
from app.models.orm import ContentSource, UserSourceSubscription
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
