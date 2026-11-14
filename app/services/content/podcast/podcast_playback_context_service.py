from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime
import hashlib
from typing import Any

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastFeed,
    PodcastPlaybackContext,
    PodcastPlaylist,
    PodcastPlaylistItem,
)
from app.services.content.podcast.episode_reads import (
    episode_summary_columns,
    episode_summary_from_row,
)
from app.services.content.podcast.podcast_feed_service import (
    build_episode_progress_fields,
)
from app.services.core.cache_service import cache_service


def _build_feed_artwork_dict(
    feed_id: int, image_url: str | None
) -> dict[str, str | None] | None:
    if not isinstance(image_url, str) or not image_url.strip():
        return None
    return {
        "thumbnail_url": f"/api/podcast/feed/{feed_id}/artwork?variant=thumb",
        "image_url": image_url,
        "version": None,
    }


def _build_episode_artwork_dict(
    episode_id: int,
    image_url: str | None,
) -> dict[str, str | None] | None:
    if not isinstance(image_url, str) or not image_url.strip():
        return None
    return {
        "thumbnail_url": f"/api/podcast/episode/{episode_id}/artwork?variant=thumb",
        "image_url": image_url,
        "version": None,
    }


class PodcastPlaybackContextService:
    _VALID_PROGRESS_FILTERS = {"all", "unfinished", "finished"}

    def _legacy_default_playlist_id(self, user_id: str) -> str:
        digest = hashlib.sha256(user_id.encode("utf-8")).hexdigest()[:32]
        return f"pl_default_queue_{digest}"

    def _is_legacy_default_playlist_id(
        self, user_id: str, playlist_id: str | None
    ) -> bool:
        if not playlist_id:
            return False
        return playlist_id == self._legacy_default_playlist_id(
            user_id
        ) or playlist_id.startswith("pl_default_queue_")

    async def record_single_playback(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        episode_id: int,
    ) -> dict:
        return await self.record_source_playback(
            db,
            user_id=user_id,
            source_type="single",
            source_id=str(episode_id),
            episode_id=episode_id,
        )

    async def record_channel_playback(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        feed_id: int,
        episode_id: int,
        order_mode: str = "ordered",
        source_order: dict[str, Any] | None = None,
    ) -> dict:
        return await self.record_source_playback(
            db,
            user_id=user_id,
            source_type="channel",
            source_id=str(feed_id),
            episode_id=episode_id,
            order_mode=order_mode,
            source_order=source_order,
        )

    async def record_playlist_playback(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        playlist_id: str,
        episode_id: int,
        order_mode: str = "ordered",
        source_order: dict[str, Any] | None = None,
    ) -> dict:
        return await self.record_source_playback(
            db,
            user_id=user_id,
            source_type="playlist",
            source_id=playlist_id,
            episode_id=episode_id,
            order_mode=order_mode,
            source_order=source_order,
        )

    async def record_source_playback(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        source_type: str,
        source_id: str | None,
        episode_id: int,
        order_mode: str = "ordered",
        order_seed: str | None = None,
        source_order: dict[str, Any] | None = None,
    ) -> dict:
        normalized_source_type = self._normalize_source_type(source_type)
        normalized_order_mode = self._normalize_order_mode(order_mode)
        normalized_source_id = await self._validate_source_context(
            db,
            user_id=user_id,
            source_type=normalized_source_type,
            source_id=source_id,
            episode_id=episode_id,
        )
        return await self._upsert(
            db,
            user_id=user_id,
            source_type=normalized_source_type,
            source_id=normalized_source_id,
            episode_id=episode_id,
            order_mode=normalized_order_mode,
            order_seed=order_seed,
            source_order=source_order,
        )

    async def get_current_list_preview(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        limit: int = 20,
    ) -> dict | None:
        context = await db.get(PodcastPlaybackContext, user_id)
        if context is None or context.current_episode_id is None:
            return None

        current_item = await self._load_episode_item(
            db,
            user_id=user_id,
            episode_id=context.current_episode_id,
        )
        if current_item is None:
            return None

        preview_limit = max(1, min(int(limit), 50))
        upcoming = await self._load_upcoming_items(
            db,
            user_id=user_id,
            context=context,
            after_episode_id=context.current_episode_id,
            limit=max(0, preview_limit - 1),
        )
        items = await self._load_source_window_items(
            db,
            user_id=user_id,
            context=context,
            current_item=current_item,
            limit=preview_limit,
        )
        return {
            **self._serialize(context),
            "source_name": await self._resolve_source_name(db, user_id, context),
            "current_episode": current_item,
            "upcoming": upcoming,
            "items": items,
            "is_complete": len(items) < preview_limit,
        }

    async def resolve_next_item(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        finished_episode_id: int | None = None,
    ) -> dict | None:
        context = await db.get(PodcastPlaybackContext, user_id)
        if context is None:
            return None
        after_episode_id = finished_episode_id or context.current_episode_id
        if after_episode_id is None:
            return None
        upcoming = await self._load_upcoming_items(
            db,
            user_id=user_id,
            context=context,
            after_episode_id=after_episode_id,
            limit=1,
        )
        return upcoming[0] if upcoming else None

    async def _validate_source_context(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        source_type: str,
        source_id: str | None,
        episode_id: int,
    ) -> str:
        if source_type == "single":
            episode_exists = await db.scalar(
                select(PodcastEpisode.id).where(PodcastEpisode.id == episode_id)
            )
            if episode_exists is None:
                raise ValueError("Episode not found")
            return str(episode_id)

        if source_type == "playlist":
            if not source_id:
                raise ValueError("Playlist source id is required")
            if self._is_legacy_default_playlist_id(user_id, source_id):
                raise ValueError("Playlist not found")
            valid = await db.scalar(
                select(PodcastPlaylistItem.id)
                .join(
                    PodcastPlaylist,
                    PodcastPlaylist.id == PodcastPlaylistItem.playlist_id,
                )
                .where(
                    PodcastPlaylist.user_id == user_id,
                    PodcastPlaylist.id == source_id,
                    PodcastPlaylistItem.episode_id == episode_id,
                )
            )
            if valid is None:
                raise ValueError("Episode is not in playlist")
            return source_id

        if source_type == "channel":
            if not source_id:
                raise ValueError("Channel source id is required")
            try:
                feed_id = int(source_id)
            except (TypeError, ValueError) as exc:
                raise ValueError("Invalid channel source id") from exc
            valid = await db.scalar(
                select(PodcastEpisode.id)
                .where(
                    PodcastEpisode.id == episode_id,
                    PodcastEpisode.feed_id == feed_id,
                )
                .limit(1)
            )
            if valid is None:
                raise ValueError("Episode is not in channel")
            return str(feed_id)

        raise ValueError("Unsupported podcast source type")

    async def _upsert(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        source_type: str,
        source_id: str,
        episode_id: int,
        order_mode: str,
        order_seed: str | None,
        source_order: dict[str, Any] | None,
    ) -> dict:
        context = await db.get(PodcastPlaybackContext, user_id)
        if context is None:
            context = PodcastPlaybackContext(user_id=user_id)
            db.add(context)
        context.source_type = source_type
        context.source_id = source_id
        context.order_mode = order_mode
        context.order_seed = order_seed
        context.source_order = source_order
        context.current_episode_id = episode_id
        context.mode = source_type
        context.playlist_id = source_id if source_type == "playlist" else None
        context.updated_at = utc_now()
        await db.commit()
        await cache_service.bump_version("content", user_id)
        return self._serialize(context)

    async def _load_upcoming_items(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        context: PodcastPlaybackContext,
        after_episode_id: int,
        limit: int,
    ) -> list[dict]:
        if limit <= 0:
            return []

        source_type = self._context_source_type(context)
        if source_type == "playlist":
            return await self._load_playlist_upcoming_items(
                db,
                user_id=user_id,
                context=context,
                after_episode_id=after_episode_id,
                limit=limit,
            )
        if source_type == "channel":
            return await self._load_channel_upcoming_items(
                db,
                user_id=user_id,
                context=context,
                after_episode_id=after_episode_id,
                limit=limit,
            )
        return []

    async def _load_source_window_items(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        context: PodcastPlaybackContext,
        current_item: dict,
        limit: int,
    ) -> list[dict]:
        source_type = self._context_source_type(context)
        current_episode_id = context.current_episode_id
        if current_episode_id is None:
            return []
        if source_type == "playlist":
            return await self._load_playlist_window_items(
                db,
                user_id=user_id,
                context=context,
                current_item=current_item,
                current_episode_id=current_episode_id,
                limit=limit,
            )
        if source_type == "channel":
            return await self._load_channel_window_items(
                db,
                user_id=user_id,
                context=context,
                current_item=current_item,
                current_episode_id=current_episode_id,
                limit=limit,
            )
        return [current_item]

    async def _load_playlist_window_items(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        context: PodcastPlaybackContext,
        current_item: dict,
        current_episode_id: int,
        limit: int,
    ) -> list[dict]:
        playlist_id = self._context_source_id(context)
        if not playlist_id or self._is_legacy_default_playlist_id(user_id, playlist_id):
            return [current_item]
        current_position = await db.scalar(
            select(PodcastPlaylistItem.position)
            .join(
                PodcastPlaylist, PodcastPlaylist.id == PodcastPlaylistItem.playlist_id
            )
            .where(
                PodcastPlaylist.user_id == user_id,
                PodcastPlaylist.id == playlist_id,
                PodcastPlaylistItem.episode_id == current_episode_id,
            )
        )
        if current_position is None:
            return [current_item]

        previous_limit = max(0, limit - 1)
        previous_rows = await db.execute(
            select(*episode_summary_columns(), PodcastFeed, PodcastEpisodeProgress)
            .select_from(PodcastEpisode)
            .join(
                PodcastPlaylistItem, PodcastPlaylistItem.episode_id == PodcastEpisode.id
            )
            .join(
                PodcastPlaylist, PodcastPlaylist.id == PodcastPlaylistItem.playlist_id
            )
            .join(PodcastFeed, PodcastFeed.id == PodcastEpisode.feed_id)
            .outerjoin(
                PodcastEpisodeProgress,
                and_(
                    PodcastEpisodeProgress.episode_id == PodcastEpisode.id,
                    PodcastEpisodeProgress.user_id == user_id,
                ),
            )
            .where(
                PodcastPlaylist.user_id == user_id,
                PodcastPlaylist.id == playlist_id,
                PodcastPlaylistItem.position < current_position,
            )
            .order_by(PodcastPlaylistItem.position.asc())
            .limit(previous_limit)
        )
        previous = [
            self._serialize_episode_item(row) for row in previous_rows.mappings()
        ]
        remaining = max(0, limit - len(previous) - 1)
        upcoming = await self._load_playlist_upcoming_items(
            db,
            user_id=user_id,
            context=context,
            after_episode_id=current_episode_id,
            limit=remaining,
        )
        return [*previous, current_item, *upcoming]

    async def _load_channel_window_items(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        context: PodcastPlaybackContext,
        current_item: dict,
        current_episode_id: int,
        limit: int,
    ) -> list[dict]:
        source_id = self._context_source_id(context)
        if not source_id:
            return [current_item]
        try:
            feed_id = int(source_id)
        except (TypeError, ValueError):
            return [current_item]

        current_row = await db.execute(
            select(PodcastEpisode.id, PodcastEpisode.published_at).where(
                PodcastEpisode.id == current_episode_id,
                PodcastEpisode.feed_id == feed_id,
            )
        )
        current_episode = current_row.first()
        if current_episode is None:
            return [current_item]

        episode_filters = self._channel_episode_filters(context, feed_id)
        current_published_at = current_episode[1]
        if current_published_at is None:
            previous_position_clause = and_(
                PodcastEpisode.published_at.is_(None),
                PodcastEpisode.id > current_episode_id,
            )
        else:
            previous_position_clause = or_(
                PodcastEpisode.published_at > current_published_at,
                and_(
                    PodcastEpisode.published_at == current_published_at,
                    PodcastEpisode.id > current_episode_id,
                ),
            )

        previous_limit = max(0, limit - 1)
        previous_rows = await db.execute(
            select(*episode_summary_columns(), PodcastFeed, PodcastEpisodeProgress)
            .select_from(PodcastEpisode)
            .join(PodcastFeed, PodcastFeed.id == PodcastEpisode.feed_id)
            .outerjoin(
                PodcastEpisodeProgress,
                and_(
                    PodcastEpisodeProgress.episode_id == PodcastEpisode.id,
                    PodcastEpisodeProgress.user_id == user_id,
                ),
            )
            .where(
                *episode_filters,
                previous_position_clause,
            )
            .order_by(
                PodcastEpisode.published_at.desc().nulls_last(),
                PodcastEpisode.id.desc(),
            )
            .limit(previous_limit)
        )
        previous = [
            self._serialize_episode_item(row) for row in previous_rows.mappings()
        ]
        remaining = max(0, limit - len(previous) - 1)
        upcoming = await self._load_channel_upcoming_items(
            db,
            user_id=user_id,
            context=context,
            after_episode_id=current_episode_id,
            limit=remaining,
        )
        return [*previous, current_item, *upcoming]

    async def _load_playlist_upcoming_items(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        context: PodcastPlaybackContext,
        after_episode_id: int,
        limit: int,
    ) -> list[dict]:
        playlist_id = self._context_source_id(context)
        if not playlist_id:
            return []
        if self._is_legacy_default_playlist_id(user_id, playlist_id):
            return []
        current_position = await db.scalar(
            select(PodcastPlaylistItem.position)
            .join(
                PodcastPlaylist, PodcastPlaylist.id == PodcastPlaylistItem.playlist_id
            )
            .where(
                PodcastPlaylist.user_id == user_id,
                PodcastPlaylist.id == playlist_id,
                PodcastPlaylistItem.episode_id == after_episode_id,
            )
        )
        if current_position is None:
            return []
        rows = await db.execute(
            select(*episode_summary_columns(), PodcastFeed, PodcastEpisodeProgress)
            .select_from(PodcastEpisode)
            .join(
                PodcastPlaylistItem, PodcastPlaylistItem.episode_id == PodcastEpisode.id
            )
            .join(
                PodcastPlaylist, PodcastPlaylist.id == PodcastPlaylistItem.playlist_id
            )
            .join(PodcastFeed, PodcastFeed.id == PodcastEpisode.feed_id)
            .outerjoin(
                PodcastEpisodeProgress,
                and_(
                    PodcastEpisodeProgress.episode_id == PodcastEpisode.id,
                    PodcastEpisodeProgress.user_id == user_id,
                ),
            )
            .where(
                PodcastPlaylist.user_id == user_id,
                PodcastPlaylist.id == playlist_id,
                PodcastPlaylistItem.position > current_position,
            )
            .order_by(PodcastPlaylistItem.position.asc())
            .limit(limit)
        )
        return [self._serialize_episode_item(row) for row in rows.mappings()]

    async def _load_channel_upcoming_items(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        context: PodcastPlaybackContext,
        after_episode_id: int,
        limit: int,
    ) -> list[dict]:
        source_id = self._context_source_id(context)
        if not source_id:
            return []
        try:
            feed_id = int(source_id)
        except (TypeError, ValueError):
            return []

        current_row = await db.execute(
            select(PodcastEpisode.id, PodcastEpisode.published_at).where(
                PodcastEpisode.id == after_episode_id,
                PodcastEpisode.feed_id == feed_id,
            )
        )
        current_episode = current_row.first()
        if current_episode is None:
            return []

        episode_filters = self._channel_episode_filters(context, feed_id)
        current_published_at = current_episode[1]
        if current_published_at is None:
            next_position_clause = and_(
                PodcastEpisode.published_at.is_(None),
                PodcastEpisode.id < after_episode_id,
            )
        else:
            next_position_clause = or_(
                PodcastEpisode.published_at < current_published_at,
                and_(
                    PodcastEpisode.published_at == current_published_at,
                    PodcastEpisode.id < after_episode_id,
                ),
                PodcastEpisode.published_at.is_(None),
            )

        rows = await db.execute(
            select(*episode_summary_columns(), PodcastFeed, PodcastEpisodeProgress)
            .select_from(PodcastEpisode)
            .join(PodcastFeed, PodcastFeed.id == PodcastEpisode.feed_id)
            .outerjoin(
                PodcastEpisodeProgress,
                and_(
                    PodcastEpisodeProgress.episode_id == PodcastEpisode.id,
                    PodcastEpisodeProgress.user_id == user_id,
                ),
            )
            .where(
                *episode_filters,
                next_position_clause,
            )
            .order_by(
                PodcastEpisode.published_at.desc().nulls_last(),
                PodcastEpisode.id.desc(),
            )
            .limit(limit)
        )
        return [self._serialize_episode_item(row) for row in rows.mappings()]

    def _channel_episode_filters(
        self,
        context: PodcastPlaybackContext,
        feed_id: int,
    ) -> list:
        filters = [PodcastEpisode.feed_id == feed_id]
        query = self._source_order_query(context)
        if query:
            filters.append(PodcastEpisode.title.ilike(f"%{query}%"))

        progress_filter = self._source_order_progress_filter(context)
        if progress_filter == "finished":
            filters.append(PodcastEpisodeProgress.is_finished.is_(True))
        elif progress_filter == "unfinished":
            filters.append(
                or_(
                    PodcastEpisodeProgress.id.is_(None),
                    PodcastEpisodeProgress.is_finished.is_(False),
                )
            )
        return filters

    def _source_order_progress_filter(self, context: PodcastPlaybackContext) -> str:
        source_order = (
            context.source_order if isinstance(context.source_order, dict) else {}
        )
        value = source_order.get("progress_filter")
        return value if value in self._VALID_PROGRESS_FILTERS else "all"

    def _source_order_query(self, context: PodcastPlaybackContext) -> str:
        source_order = (
            context.source_order if isinstance(context.source_order, dict) else {}
        )
        value = source_order.get("query")
        return value.strip() if isinstance(value, str) else ""

    async def _load_episode_item(
        self,
        db: AsyncSession,
        *,
        user_id: str,
        episode_id: int,
    ) -> dict | None:
        row = await db.execute(
            select(*episode_summary_columns(), PodcastFeed, PodcastEpisodeProgress)
            .select_from(PodcastEpisode)
            .join(PodcastFeed, PodcastFeed.id == PodcastEpisode.feed_id)
            .outerjoin(
                PodcastEpisodeProgress,
                and_(
                    PodcastEpisodeProgress.episode_id == PodcastEpisode.id,
                    PodcastEpisodeProgress.user_id == user_id,
                ),
            )
            .where(PodcastEpisode.id == episode_id)
        )
        result = row.mappings().first()
        if result is None:
            return None
        return self._serialize_episode_item(result)

    async def _resolve_source_name(
        self,
        db: AsyncSession,
        user_id: str,
        context: PodcastPlaybackContext,
    ) -> str | None:
        source_type = self._context_source_type(context)
        source_id = self._context_source_id(context)
        if source_type == "playlist" and source_id:
            if self._is_legacy_default_playlist_id(user_id, source_id):
                return None
            return await db.scalar(
                select(PodcastPlaylist.name).where(
                    PodcastPlaylist.user_id == user_id,
                    PodcastPlaylist.id == source_id,
                )
            )
        if source_type == "channel" and source_id:
            try:
                feed_id = int(source_id)
            except (TypeError, ValueError):
                return None
            return await db.scalar(
                select(PodcastFeed.title).where(PodcastFeed.id == feed_id)
            )
        return None

    def _serialize_episode_item(self, row: Mapping[str, Any]) -> dict:
        episode = episode_summary_from_row(row)
        feed = row["PodcastFeed"]
        progress = row["PodcastEpisodeProgress"]
        return {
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
                "artwork": _build_episode_artwork_dict(episode.id, episode.image_url),
                "published_at": episode.published_at.isoformat()
                if episode.published_at
                else None,
                "transcript_status": episode.transcript_status,
                **build_episode_progress_fields(episode, progress),
            },
            "feed": {
                "id": feed.id,
                "title": feed.title,
                "description": feed.description,
                "author": feed.author,
                "image_url": feed.image_url,
                "artwork": _build_feed_artwork_dict(feed.id, feed.image_url),
                "rss_url": feed.rss_url,
                "episode_count": None,
                "category": feed.category,
            },
        }

    def _serialize(self, context: PodcastPlaybackContext) -> dict:
        updated_at: datetime = context.updated_at
        source_type = self._context_source_type(context)
        source_id = self._context_source_id(context)
        return {
            "mode": source_type,
            "playlist_id": context.playlist_id,
            "source_type": source_type,
            "source_id": source_id,
            "order_mode": context.order_mode or "ordered",
            "order_seed": context.order_seed,
            "source_order": context.source_order,
            "current_episode_id": context.current_episode_id,
            "updated_at": updated_at,
        }

    def _context_source_type(self, context: PodcastPlaybackContext) -> str:
        return self._normalize_source_type(
            context.source_type or context.mode or "single"
        )

    def _context_source_id(self, context: PodcastPlaybackContext) -> str | None:
        source_type = self._context_source_type(context)
        if context.source_id:
            return context.source_id
        if source_type == "playlist" and context.playlist_id:
            return context.playlist_id
        if source_type == "single" and context.current_episode_id:
            return str(context.current_episode_id)
        return None

    def _normalize_source_type(self, source_type: str) -> str:
        value = (source_type or "single").strip().lower()
        if value == "feed":
            return "channel"
        if value in {"single", "playlist", "channel"}:
            return value
        return "single"

    def _normalize_order_mode(self, order_mode: str) -> str:
        value = (order_mode or "ordered").strip().lower()
        return value if value in {"ordered", "shuffle"} else "ordered"


podcast_playback_context_service = PodcastPlaybackContextService()
