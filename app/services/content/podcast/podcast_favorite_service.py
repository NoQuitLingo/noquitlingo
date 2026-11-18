from typing import Any, Dict, List

from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.upsert import insert_for_session, on_conflict_do_nothing_for_session
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastFavoriteEpisode,
    PodcastFeed,
)
from app.services.content.podcast.episode_reads import (
    episode_summary_columns,
    episode_summary_from_row,
)
from app.services.content.podcast.podcast_feed_service import (
    build_episode_artwork_dict,
    build_episode_progress_fields,
    build_feed_artwork_dict,
)


class PodcastFavoriteService:
    async def set_episode_favorite(
        self, db: AsyncSession, user_id: str, episode_id: int
    ) -> bool:
        episode_stmt = select(PodcastEpisode.id).where(PodcastEpisode.id == episode_id)
        episode_result = await db.execute(episode_stmt)
        if episode_result.scalar_one_or_none() is None:
            return False

        stmt = insert_for_session(db, PodcastFavoriteEpisode).values(
            user_id=user_id,
            episode_id=episode_id,
        )
        stmt = on_conflict_do_nothing_for_session(
            stmt,
            db,
            constraint="uq_podcast_favorite_episode",
            index_elements=[
                PodcastFavoriteEpisode.user_id,
                PodcastFavoriteEpisode.episode_id,
            ],
        )
        await db.execute(stmt)
        await db.commit()
        return True

    async def remove_episode_favorite(
        self, db: AsyncSession, user_id: str, episode_id: int
    ) -> bool:
        stmt = select(PodcastFavoriteEpisode).where(
            PodcastFavoriteEpisode.user_id == user_id,
            PodcastFavoriteEpisode.episode_id == episode_id,
        )
        result = await db.execute(stmt)
        favorite = result.scalar_one_or_none()
        if not favorite:
            return False

        await db.delete(favorite)
        await db.commit()
        return True

    async def get_favorite_episode_ids(
        self, db: AsyncSession, user_id: str
    ) -> List[int]:
        stmt = select(PodcastFavoriteEpisode.episode_id).where(
            PodcastFavoriteEpisode.user_id == user_id
        )
        result = await db.execute(stmt)
        return list(result.scalars().all())

    async def get_favorite_episodes(
        self,
        db: AsyncSession,
        user_id: str,
        limit: int = 50,
        offset: int = 0,
    ) -> List[Dict[str, Any]]:
        stmt = (
            select(
                PodcastFavoriteEpisode,
                *episode_summary_columns(),
                PodcastFeed,
                PodcastEpisodeProgress,
            )
            .select_from(PodcastFavoriteEpisode)
            .join(
                PodcastEpisode, PodcastFavoriteEpisode.episode_id == PodcastEpisode.id
            )
            .join(PodcastFeed, PodcastEpisode.feed_id == PodcastFeed.id)
            .outerjoin(
                PodcastEpisodeProgress,
                and_(
                    PodcastEpisodeProgress.episode_id == PodcastEpisode.id,
                    PodcastEpisodeProgress.user_id == user_id,
                ),
            )
            .where(PodcastFavoriteEpisode.user_id == user_id)
            .order_by(PodcastFavoriteEpisode.created_at.desc())
            .limit(limit)
            .offset(offset)
        )

        result = await db.execute(stmt)
        rows = result.mappings()

        items = []
        for row in rows:
            favorite = row["PodcastFavoriteEpisode"]
            episode = episode_summary_from_row(row)
            feed = row["PodcastFeed"]
            progress = row["PodcastEpisodeProgress"]
            progress_fields = build_episode_progress_fields(episode, progress)
            items.append(
                {
                    "episode": {
                        "id": episode.id,
                        "guid": episode.guid,
                        "title": episode.title,
                        "description": episode.description,
                        "audio_url": episode.audio_url,
                        "file_size": episode.file_size,
                        "duration_seconds": episode.duration_seconds,
                        "chapters": episode.chapters,
                        "image_url": episode.image_url,
                        "artwork": build_episode_artwork_dict(
                            episode.id, episode.image_url
                        ),
                        "published_at": episode.published_at.isoformat()
                        if episode.published_at
                        else None,
                        "transcript_status": episode.transcript_status,
                        **progress_fields,
                    },
                    "feed": {
                        "id": feed.id,
                        "title": feed.title,
                        "image_url": feed.image_url,
                        "artwork": build_feed_artwork_dict(feed.id, feed.image_url),
                    },
                    "favorited_at": favorite.created_at.isoformat()
                    if favorite.created_at
                    else None,
                }
            )

        return items
