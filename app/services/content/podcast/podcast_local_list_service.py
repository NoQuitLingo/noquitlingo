"""Typed list replay; receipt, list mutation and Local-Only export are atomic."""

from fastapi import HTTPException
from sqlalchemy import delete, select
from sqlalchemy.orm import selectinload
from app.core.datetime_utils import utc_now
from app.db.upsert import insert_for_session, on_conflict_do_nothing_for_session
from app.models.content.podcast_local_list_schemas import (
    PodcastLocalListCommand,
    PodcastLocalListReceipt,
)
from app.models.content.podcast_schemas import PodcastPlaylistResponse
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastFavoriteEpisode,
    PodcastPlaylist,
    PodcastPlaylistItem,
)
from app.services.content.podcast.podcast_playlist_service import (
    podcast_playlist_service,
)
from app.services.core.local_command_receipts import claim_local_command
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)


async def replay_podcast_list_command(
    db, user_id: str, command: PodcastLocalListCommand
):
    receipt, fresh = await claim_local_command(
        db,
        user_id=user_id,
        operation_id=command.operation_id,
        domain="podcast-lists",
        payload=command.model_dump(mode="json"),
    )
    if not fresh:
        return PodcastLocalListReceipt.model_validate(receipt.result)
    result = PodcastLocalListReceipt(operation_id=command.operation_id)
    if command.kind == "favorite":
        if command.favorite:
            if (
                await db.scalar(
                    select(PodcastEpisode.id).where(
                        PodcastEpisode.id == command.episode_id
                    )
                )
                is None
            ):
                raise HTTPException(
                    status_code=404, detail="podcast_episode_unavailable"
                )
            statement = insert_for_session(db, PodcastFavoriteEpisode).values(
                user_id=user_id, episode_id=command.episode_id
            )
            await db.execute(
                on_conflict_do_nothing_for_session(
                    statement,
                    db,
                    constraint="uq_podcast_favorite_episode",
                    index_elements=["user_id", "episode_id"],
                )
            )
        else:
            await db.execute(
                delete(PodcastFavoriteEpisode).where(
                    PodcastFavoriteEpisode.user_id == user_id,
                    PodcastFavoriteEpisode.episode_id == command.episode_id,
                )
            )
        result.episode_id = command.episode_id
        result.favorite = command.favorite
    else:
        if command.playlist_id.startswith("pl_default_queue_"):
            raise HTTPException(status_code=403, detail="podcast_playlist_reserved")
        playlist = await db.scalar(
            select(PodcastPlaylist)
            .where(PodcastPlaylist.id == command.playlist_id)
            .options(selectinload(PodcastPlaylist.items))
            .with_for_update()
        )
        if playlist is not None and playlist.user_id != user_id:
            raise HTTPException(
                status_code=409, detail="podcast_playlist_identity_conflict"
            )
        if command.action == "create":
            if playlist is not None:
                raise HTTPException(
                    status_code=409, detail="podcast_playlist_identity_conflict"
                )
            now = utc_now()
            playlist = PodcastPlaylist(
                id=command.playlist_id,
                user_id=user_id,
                name=command.name,
                created_at=now,
                updated_at=now,
                items=[],
            )
            db.add(playlist)
        elif command.action == "delete":
            if playlist is not None:
                await db.delete(playlist)
            result.deleted = True
        elif playlist is None:
            raise HTTPException(status_code=409, detail="podcast_playlist_removed")
        elif command.action == "rename":
            playlist.name = command.name
        else:
            items = sorted(playlist.items, key=lambda item: item.position)
            target = next(
                (item for item in items if item.episode_id == command.episode_id), None
            )
            if command.action == "add" and target is None:
                if (
                    await db.scalar(
                        select(PodcastEpisode.id).where(
                            PodcastEpisode.id == command.episode_id
                        )
                    )
                    is None
                ):
                    raise HTTPException(
                        status_code=404, detail="podcast_episode_unavailable"
                    )
                target = PodcastPlaylistItem(
                    playlist_id=playlist.id,
                    episode_id=command.episode_id,
                    position=len(items),
                    added_at=utc_now(),
                )
                playlist.items.append(target)
                items.append(target)
            elif command.action == "remove" and target is not None:
                playlist.items.remove(target)
                items.remove(target)
            elif command.action == "move" and target is not None:
                index = items.index(target)
                destination = index + (-1 if command.direction == "up" else 1)
                if 0 <= destination < len(items):
                    items[index], items[destination] = items[destination], items[index]
            for index, item in enumerate(items):
                item.position = index
        if not result.deleted:
            playlist.updated_at = utc_now()
            await db.flush()
            result.playlist = PodcastPlaylistResponse.model_validate(
                podcast_playlist_service._serialize_playlist(playlist, user_id)
            )
    # Validate before recording the exact response. The JSON receipt never holds
    # provider input, credentials or an arbitrary HTTP request.
    result = PodcastLocalListReceipt.model_validate(result.model_dump())
    receipt.result = result.model_dump(mode="json")
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="versioned_user_authored_record",
        domain="podcast",
        entity_type="playlist" if command.kind == "playlist" else "favorite_episode",
        entity_id=command.playlist_id
        if command.kind == "playlist"
        else str(command.episode_id),
        operation=command.action,
        client_mutation_id=command.operation_id,
        payload=receipt.result["playlist"]
        if result.playlist
        else {
            "id": command.playlist_id,
            "episode_id": command.episode_id,
            "is_favorite": command.favorite,
        },
        commit=False,
    )
    await db.commit()
    return result
