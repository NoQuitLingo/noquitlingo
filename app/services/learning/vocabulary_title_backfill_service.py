from typing import Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.services.content.subscription import source_title_service
from app.services.core.source_id import parse_podcast_episode_source_id


async def resolve_title_info_for_backfill(
    db: AsyncSession,
    *,
    user_id: str,
    source_type: str,
    source_id: Optional[str],
    indexed_info: Optional[source_title_service.SourceTitleInfo] = None,
) -> source_title_service.SourceTitleInfo:
    """Resolve one compatible historical title snapshot from indexed metadata."""

    if indexed_info and indexed_info.display_title:
        return indexed_info

    if source_type == "podcast":
        episode_id = parse_podcast_episode_source_id(source_id)
        if episode_id is not None:
            stmt = (
                select(
                    PodcastFeed.title.label("source_title"),
                    PodcastEpisode.title.label("chapter_title"),
                )
                .join(PodcastFeed, PodcastFeed.id == PodcastEpisode.feed_id)
                .where(PodcastEpisode.id == episode_id)
                .limit(1)
            )
            row = (await db.execute(stmt)).first()
            if row:
                return source_title_service.SourceTitleInfo(
                    source_title=(row.source_title or "").strip() or None,
                    chapter_title=(row.chapter_title or "").strip() or None,
                    canonical_source_id=source_id,
                )

    return source_title_service.SourceTitleInfo(
        canonical_source_id=source_id,
    )
