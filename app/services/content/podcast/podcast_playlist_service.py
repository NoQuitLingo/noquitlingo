from __future__ import annotations

from datetime import datetime
import hashlib
from typing import Iterable
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.datetime_utils import parse_datetime_string, utc_now
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastPlaylist,
    PodcastPlaylistItem,
)


DEFAULT_PLAYLIST_NAME = "Play Queue"
PLAY_QUEUE_MAX_ITEMS = 100


class PodcastPlaylistService:
    def _new_playlist_id(self) -> str:
        return f"pl_{uuid4().hex}"

    def _default_playlist_id(self, user_id: str) -> str:
        digest = hashlib.sha256(user_id.encode("utf-8")).hexdigest()[:32]
        return f"pl_default_queue_{digest}"

    def _is_default_playlist_id(self, user_id: str, playlist_id: str) -> bool:
        return playlist_id == self._default_playlist_id(user_id)

    def _normalize_name(self, name: str) -> str:
        trimmed = name.strip()
        if not trimmed:
            raise ValueError("Playlist name is required")
        return trimmed

    async def _load_playlist(
        self,
        db: AsyncSession,
        user_id: str,
        playlist_id: str,
    ) -> PodcastPlaylist | None:
        result = await db.execute(
            select(PodcastPlaylist)
            .options(selectinload(PodcastPlaylist.items))
            .where(
                PodcastPlaylist.id == playlist_id,
                PodcastPlaylist.user_id == user_id,
            )
        )
        return result.scalar_one_or_none()

    async def _episode_exists(self, db: AsyncSession, episode_id: int) -> bool:
        result = await db.execute(
            select(PodcastEpisode.id).where(PodcastEpisode.id == episode_id)
        )
        return result.scalar_one_or_none() is not None

    async def _valid_episode_ids(
        self,
        db: AsyncSession,
        episode_ids: Iterable[int],
    ) -> set[int]:
        unique_ids = list(dict.fromkeys(episode_ids))
        if not unique_ids:
            return set()
        result = await db.execute(
            select(PodcastEpisode.id).where(PodcastEpisode.id.in_(unique_ids))
        )
        return set(result.scalars().all())

    async def ensure_default_playlist(
        self,
        db: AsyncSession,
        user_id: str,
    ) -> PodcastPlaylist:
        playlist_id = self._default_playlist_id(user_id)
        playlist = await self._load_playlist(db, user_id, playlist_id)
        if playlist is not None:
            if playlist.name != DEFAULT_PLAYLIST_NAME:
                playlist.name = DEFAULT_PLAYLIST_NAME
                playlist.updated_at = utc_now()
                await db.commit()
                reloaded = await self._load_playlist(db, user_id, playlist_id)
                assert reloaded is not None
                return reloaded
            return playlist

        now = utc_now()
        playlist = PodcastPlaylist(
            id=playlist_id,
            user_id=user_id,
            name=DEFAULT_PLAYLIST_NAME,
            created_at=now,
            updated_at=now,
            items=[],
        )
        db.add(playlist)
        await db.commit()
        reloaded = await self._load_playlist(db, user_id, playlist_id)
        assert reloaded is not None
        return reloaded

    def _serialize_playlist(self, playlist: PodcastPlaylist, user_id: str) -> dict:
        items = sorted(playlist.items, key=lambda item: item.position)
        return {
            "id": playlist.id,
            "name": playlist.name,
            "is_default": self._is_default_playlist_id(user_id, playlist.id),
            "created_at": playlist.created_at,
            "updated_at": playlist.updated_at,
            "items": [
                {
                    "episode_id": item.episode_id,
                    "added_at": item.added_at,
                }
                for item in items
            ],
        }

    async def list_playlists(self, db: AsyncSession, user_id: str) -> list[dict]:
        await self.ensure_default_playlist(db, user_id)
        result = await db.execute(
            select(PodcastPlaylist)
            .options(selectinload(PodcastPlaylist.items))
            .where(PodcastPlaylist.user_id == user_id)
            .order_by(
                PodcastPlaylist.updated_at.desc(),
                PodcastPlaylist.created_at.desc(),
            )
        )
        serialized = [
            self._serialize_playlist(item, user_id) for item in result.scalars().all()
        ]
        return sorted(serialized, key=lambda item: not item["is_default"])

    async def get_playlist(
        self,
        db: AsyncSession,
        user_id: str,
        playlist_id: str,
    ) -> dict | None:
        playlist = await self._load_playlist(db, user_id, playlist_id)
        if playlist is None:
            return None
        return self._serialize_playlist(playlist, user_id)

    async def create_playlist(
        self,
        db: AsyncSession,
        user_id: str,
        name: str,
        playlist_id: str | None = None,
        created_at: datetime | None = None,
        updated_at: datetime | None = None,
    ) -> dict:
        now = utc_now()
        playlist = PodcastPlaylist(
            id=playlist_id or self._new_playlist_id(),
            user_id=user_id,
            name=self._normalize_name(name),
            created_at=created_at or now,
            updated_at=updated_at or now,
            items=[],
        )
        db.add(playlist)
        await db.commit()
        reloaded = await self._load_playlist(db, user_id, playlist.id)
        assert reloaded is not None
        return self._serialize_playlist(reloaded, user_id)

    async def rename_playlist(
        self,
        db: AsyncSession,
        user_id: str,
        playlist_id: str,
        name: str,
    ) -> dict | None:
        playlist = await self._load_playlist(db, user_id, playlist_id)
        if playlist is None:
            return None
        if self._is_default_playlist_id(user_id, playlist_id):
            raise ValueError("Cannot rename the default playlist")
        playlist.name = self._normalize_name(name)
        playlist.updated_at = utc_now()
        await db.commit()
        reloaded = await self._load_playlist(db, user_id, playlist_id)
        assert reloaded is not None
        return self._serialize_playlist(reloaded, user_id)

    async def delete_playlist(
        self,
        db: AsyncSession,
        user_id: str,
        playlist_id: str,
    ) -> bool:
        playlist = await self._load_playlist(db, user_id, playlist_id)
        if playlist is None:
            return False
        if self._is_default_playlist_id(user_id, playlist_id):
            raise ValueError("Cannot delete the default playlist")
        await db.delete(playlist)
        await db.commit()
        return True

    async def add_episode(
        self,
        db: AsyncSession,
        user_id: str,
        playlist_id: str,
        episode_id: int,
        added_at: datetime | None = None,
    ) -> dict | None:
        playlist = await self._load_playlist(db, user_id, playlist_id)
        if playlist is None or not await self._episode_exists(db, episode_id):
            return None

        items = sorted(playlist.items, key=lambda item: item.position)
        if any(item.episode_id == episode_id for item in items):
            return self._serialize_playlist(playlist, user_id)

        playlist.items.append(
            PodcastPlaylistItem(
                playlist_id=playlist.id,
                episode_id=episode_id,
                position=len(items),
                added_at=added_at or utc_now(),
            )
        )
        playlist.updated_at = utc_now()
        await db.commit()
        reloaded = await self._load_playlist(db, user_id, playlist_id)
        assert reloaded is not None
        return self._serialize_playlist(reloaded, user_id)

    async def append_episode_to_play_queue_for_play(
        self,
        db: AsyncSession,
        user_id: str,
        episode_id: int,
    ) -> dict | None:
        playlist = await self.ensure_default_playlist(db, user_id)
        if not await self._episode_exists(db, episode_id):
            return None

        now = utc_now()
        items = sorted(playlist.items, key=lambda item: item.position)
        target = next((item for item in items if item.episode_id == episode_id), None)
        remaining = [item for item in items if item.episode_id != episode_id]

        for index, item in enumerate(remaining):
            item.position = index

        if target is None:
            target = PodcastPlaylistItem(
                playlist_id=playlist.id,
                episode_id=episode_id,
                position=len(remaining),
                added_at=now,
            )
            playlist.items.append(target)
        else:
            target.position = len(remaining)
            target.added_at = now

        queue_items = [*remaining, target]
        overflow_count = max(0, len(queue_items) - PLAY_QUEUE_MAX_ITEMS)
        for stale_item in queue_items[:overflow_count]:
            await db.delete(stale_item)
            if stale_item in playlist.items:
                playlist.items.remove(stale_item)

        kept_items = queue_items[overflow_count:]
        for index, item in enumerate(kept_items):
            item.position = index

        playlist.updated_at = now
        await db.commit()
        reloaded = await self._load_playlist(db, user_id, playlist.id)
        assert reloaded is not None
        return self._serialize_playlist(reloaded, user_id)

    async def remove_episode(
        self,
        db: AsyncSession,
        user_id: str,
        playlist_id: str,
        episode_id: int,
    ) -> dict | None:
        playlist = await self._load_playlist(db, user_id, playlist_id)
        if playlist is None:
            return None
        items = sorted(playlist.items, key=lambda item: item.position)
        target = next(
            (item for item in items if item.episode_id == episode_id),
            None,
        )
        if target is None:
            return self._serialize_playlist(playlist, user_id)

        await db.delete(target)
        playlist.items.remove(target)
        remaining = [item for item in items if item.id != target.id]
        for index, item in enumerate(remaining):
            item.position = index
        playlist.updated_at = utc_now()
        await db.commit()
        reloaded = await self._load_playlist(db, user_id, playlist_id)
        assert reloaded is not None
        return self._serialize_playlist(reloaded, user_id)

    async def move_episode(
        self,
        db: AsyncSession,
        user_id: str,
        playlist_id: str,
        episode_id: int,
        direction: str,
    ) -> dict | None:
        playlist = await self._load_playlist(db, user_id, playlist_id)
        if playlist is None:
            return None
        items = sorted(playlist.items, key=lambda item: item.position)
        index = next(
            (idx for idx, item in enumerate(items) if item.episode_id == episode_id),
            -1,
        )
        if index < 0:
            return None
        next_index = index - 1 if direction == "up" else index + 1
        if next_index < 0 or next_index >= len(items):
            return self._serialize_playlist(playlist, user_id)

        items[index].position, items[next_index].position = (
            items[next_index].position,
            items[index].position,
        )
        playlist.updated_at = utc_now()
        await db.commit()
        reloaded = await self._load_playlist(db, user_id, playlist_id)
        assert reloaded is not None
        return self._serialize_playlist(reloaded, user_id)

    async def import_playlists(
        self,
        db: AsyncSession,
        user_id: str,
        playlists: list[dict],
    ) -> list[dict]:
        imported: list[dict] = []
        for incoming in playlists:
            name = self._normalize_name(str(incoming.get("name") or ""))
            playlist_id = str(incoming.get("id") or self._new_playlist_id())
            created_at = self._parse_datetime(incoming.get("created_at")) or utc_now()
            updated_at = self._parse_datetime(incoming.get("updated_at")) or created_at
            playlist = await self._load_playlist(db, user_id, playlist_id)
            if playlist is None:
                playlist = PodcastPlaylist(
                    id=playlist_id,
                    user_id=user_id,
                    name=name,
                    created_at=created_at,
                    updated_at=updated_at,
                    items=[],
                )
                db.add(playlist)
                await db.flush()
            else:
                playlist.name = name

            raw_items = incoming.get("items") or []
            episode_ids = [
                int(item.get("episode_id"))
                for item in raw_items
                if isinstance(item, dict) and item.get("episode_id") is not None
            ]
            valid_episode_ids = await self._valid_episode_ids(db, episode_ids)
            existing_ids = {item.episode_id for item in playlist.items}
            next_position = len(playlist.items)
            for item in raw_items:
                if not isinstance(item, dict):
                    continue
                episode_id = item.get("episode_id")
                if episode_id not in valid_episode_ids or episode_id in existing_ids:
                    continue
                playlist.items.append(
                    PodcastPlaylistItem(
                        playlist_id=playlist.id,
                        episode_id=episode_id,
                        position=next_position,
                        added_at=self._parse_datetime(item.get("added_at"))
                        or created_at,
                    )
                )
                existing_ids.add(episode_id)
                next_position += 1

            playlist.updated_at = updated_at
            await db.flush()
            reloaded = await self._load_playlist(db, user_id, playlist.id)
            assert reloaded is not None
            imported.append(self._serialize_playlist(reloaded, user_id))

        await db.commit()
        return imported

    def _parse_datetime(self, value: object) -> datetime | None:
        if isinstance(value, datetime):
            return value
        if isinstance(value, str):
            return parse_datetime_string(value)
        return None


podcast_playlist_service = PodcastPlaylistService()
