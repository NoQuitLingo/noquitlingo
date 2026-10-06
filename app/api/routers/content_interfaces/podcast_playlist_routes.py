from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps.auth import get_current_user_id
from app.core.db import get_db
from app.models.content.podcast_local_list_schemas import (
    PodcastLocalListCommand,
    PodcastLocalListReceipt,
)
from app.services.content.podcast.podcast_local_list_service import (
    replay_podcast_list_command,
)
from app.models.content.podcast_schemas import (
    PodcastPlaylistCreateRequest,
    PodcastPlaylistImportRequest,
    PodcastPlaylistMoveRequest,
    PodcastPlaylistRenameRequest,
    PodcastPlaylistResponse,
)
from app.services.content.podcast.podcast_playlist_service import (
    podcast_playlist_service,
)
from app.services.desktop_local_mutation_service import (
    record_desktop_local_mutation_if_enabled,
)

router = APIRouter()


def _playlist_payload(playlist: dict) -> dict:
    return PodcastPlaylistResponse.model_validate(playlist).model_dump(mode="json")


async def _record_playlist_mutation(
    db: AsyncSession,
    *,
    user_id: str,
    playlist_id: str,
    operation: str,
    payload: dict,
) -> None:
    await record_desktop_local_mutation_if_enabled(
        db,
        user_id=user_id,
        mutation_class="versioned_user_authored_record",
        domain="podcast",
        entity_type="playlist",
        entity_id=playlist_id,
        operation=operation,
        payload=payload,
    )


@router.post("/local-list-command", response_model=PodcastLocalListReceipt)
async def replay_local_list_command(
    req: PodcastLocalListCommand,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    return await replay_podcast_list_command(db, user_id, req)


@router.get("/playlists", response_model=list[PodcastPlaylistResponse])
async def list_podcast_playlists(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    return await podcast_playlist_service.list_playlists(db, user_id)


@router.post(
    "/playlists",
    response_model=PodcastPlaylistResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_podcast_playlist(
    req: PodcastPlaylistCreateRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        playlist = await podcast_playlist_service.create_playlist(db, user_id, req.name)
        await _record_playlist_mutation(
            db,
            user_id=user_id,
            playlist_id=playlist["id"],
            operation="create",
            payload=_playlist_payload(playlist),
        )
        return playlist
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/playlists/import", response_model=list[PodcastPlaylistResponse])
async def import_podcast_playlists(
    req: PodcastPlaylistImportRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        playlists = await podcast_playlist_service.import_playlists(
            db,
            user_id,
            [item.model_dump() for item in req.playlists],
        )
        for playlist in playlists:
            await _record_playlist_mutation(
                db,
                user_id=user_id,
                playlist_id=playlist["id"],
                operation="import",
                payload=_playlist_payload(playlist),
            )
        return playlists
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/playlists/{playlist_id}", response_model=PodcastPlaylistResponse)
async def get_podcast_playlist(
    playlist_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    playlist = await podcast_playlist_service.get_playlist(db, user_id, playlist_id)
    if playlist is None:
        raise HTTPException(status_code=404, detail="Playlist not found")
    return playlist


@router.patch("/playlists/{playlist_id}", response_model=PodcastPlaylistResponse)
async def rename_podcast_playlist(
    playlist_id: str,
    req: PodcastPlaylistRenameRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        playlist = await podcast_playlist_service.rename_playlist(
            db,
            user_id,
            playlist_id,
            req.name,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if playlist is None:
        raise HTTPException(status_code=404, detail="Playlist not found")
    await _record_playlist_mutation(
        db,
        user_id=user_id,
        playlist_id=playlist_id,
        operation="rename",
        payload=_playlist_payload(playlist),
    )
    return playlist


@router.delete("/playlists/{playlist_id}")
async def delete_podcast_playlist(
    playlist_id: str,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    try:
        success = await podcast_playlist_service.delete_playlist(
            db, user_id, playlist_id
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not success:
        raise HTTPException(status_code=404, detail="Playlist not found")
    await _record_playlist_mutation(
        db,
        user_id=user_id,
        playlist_id=playlist_id,
        operation="delete",
        payload={"id": playlist_id},
    )
    return {"success": True}


@router.post(
    "/playlists/{playlist_id}/episodes/{episode_id}",
    response_model=PodcastPlaylistResponse,
)
async def add_episode_to_podcast_playlist(
    playlist_id: str,
    episode_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    playlist = await podcast_playlist_service.add_episode(
        db,
        user_id,
        playlist_id,
        episode_id,
    )
    if playlist is None:
        raise HTTPException(status_code=404, detail="Playlist or episode not found")
    await _record_playlist_mutation(
        db,
        user_id=user_id,
        playlist_id=playlist_id,
        operation="add_episode",
        payload={
            **_playlist_payload(playlist),
            "episode_id": episode_id,
        },
    )
    return playlist


@router.delete(
    "/playlists/{playlist_id}/episodes/{episode_id}",
    response_model=PodcastPlaylistResponse,
)
async def remove_episode_from_podcast_playlist(
    playlist_id: str,
    episode_id: int,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    playlist = await podcast_playlist_service.remove_episode(
        db,
        user_id,
        playlist_id,
        episode_id,
    )
    if playlist is None:
        raise HTTPException(status_code=404, detail="Playlist not found")
    await _record_playlist_mutation(
        db,
        user_id=user_id,
        playlist_id=playlist_id,
        operation="remove_episode",
        payload={
            **_playlist_payload(playlist),
            "episode_id": episode_id,
        },
    )
    return playlist


@router.post(
    "/playlists/{playlist_id}/episodes/{episode_id}/move",
    response_model=PodcastPlaylistResponse,
)
async def move_episode_in_podcast_playlist(
    playlist_id: str,
    episode_id: int,
    req: PodcastPlaylistMoveRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    playlist = await podcast_playlist_service.move_episode(
        db,
        user_id,
        playlist_id,
        episode_id,
        req.direction,
    )
    if playlist is None:
        raise HTTPException(status_code=404, detail="Playlist episode not found")
    await _record_playlist_mutation(
        db,
        user_id=user_id,
        playlist_id=playlist_id,
        operation="move_episode",
        payload={
            **_playlist_payload(playlist),
            "episode_id": episode_id,
            "direction": req.direction,
        },
    )
    return playlist
