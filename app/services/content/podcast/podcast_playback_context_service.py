from __future__ import annotations

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.content.podcast_orm import (
    PodcastPlaybackContext,
    PodcastPlaylist,
    PodcastPlaylistItem,
)
from app.services.core.cache_service import cache_service


class PodcastPlaybackContextService:
    async def record_single_playback(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        episode_id: int,
    ) -> dict:
        return await self._upsert(
            db,
            user_id=user_id,
            mode="single",
            episode_id=episode_id,
            playlist_id=None,
        )

    async def record_playlist_playback(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        playlist_id: str,
        episode_id: int,
    ) -> dict:
        valid = await db.scalar(
            select(PodcastPlaylistItem.id)
            .join(PodcastPlaylist, PodcastPlaylist.id == PodcastPlaylistItem.playlist_id)
            .where(
                PodcastPlaylist.user_id == user_id,
                PodcastPlaylist.id == playlist_id,
                PodcastPlaylistItem.episode_id == episode_id,
            )
        )
        if valid is None:
            raise ValueError("Episode is not in playlist")
        return await self._upsert(
            db,
            user_id=user_id,
            mode="playlist",
            episode_id=episode_id,
            playlist_id=playlist_id,
        )

    async def _upsert(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        mode: str,
        episode_id: int,
        playlist_id: str | None,
    ) -> dict:
        context = await db.get(PodcastPlaybackContext, user_id)
        if context is None:
            context = PodcastPlaybackContext(user_id=user_id)
            db.add(context)
        context.mode = mode
        context.playlist_id = playlist_id
        context.current_episode_id = episode_id
        context.updated_at = utc_now()
        await db.commit()
        await cache_service.bump_version("content", user_id)
        return self._serialize(context)

    def _serialize(self, context: PodcastPlaybackContext) -> dict:
        updated_at: datetime = context.updated_at
        return {
            "mode": context.mode,
            "playlist_id": context.playlist_id,
            "current_episode_id": context.current_episode_id,
            "updated_at": updated_at,
        }


podcast_playback_context_service = PodcastPlaybackContextService()
