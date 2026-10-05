import pytest
from fastapi import HTTPException
from sqlalchemy import func, select
from app.models.content.podcast_local_list_schemas import PodcastLocalListCommand
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed, PodcastFavoriteEpisode
from app.models.core.local_command_orm import LocalCommandReceipt
from app.services.content.podcast import podcast_local_list_service as service


async def episode(db, suffix):
    feed = PodcastFeed(rss_url=f"https://example.test/{suffix}", title=suffix)
    db.add(feed)
    await db.flush()
    value = PodcastEpisode(feed_id=feed.id, guid=suffix, title=suffix, audio_url=f"https://example.test/{suffix}.mp3")
    db.add(value)
    await db.commit()
    return value.id


def command(operation_id, action, **values):
    return PodcastLocalListCommand(operation_id=operation_id, kind="playlist", playlist_id="pl_local_1", action=action, **values)


@pytest.mark.asyncio
async def test_playlist_move_and_create_replay_return_exact_receipts(db_session):
    first, second, third = [await episode(db_session, str(index)) for index in range(3)]
    create = command("create", "create", name="Local list")
    original = await service.replay_podcast_list_command(db_session, "a", create)
    for index, identifier in enumerate((first, second, third)):
        await service.replay_podcast_list_command(db_session, "a", command(f"add:{index}", "add", episode_id=identifier))
    move = command("move", "move", episode_id=third, direction="up")
    result = await service.replay_podcast_list_command(db_session, "a", move)
    assert [item.episode_id for item in result.playlist.items] == [first, third, second]
    replay = await service.replay_podcast_list_command(db_session, "a", move)
    assert replay == result
    # Even after later edits, create retry returns its historical receipt, not
    # a new playlist or an accidental second append/move.
    assert await service.replay_podcast_list_command(db_session, "a", create) == original
    with pytest.raises(HTTPException) as conflict:
        await service.replay_podcast_list_command(db_session, "a", command("move", "move", episode_id=third, direction="down"))
    assert conflict.value.status_code == 409


@pytest.mark.asyncio
async def test_favorite_receipt_rolls_back_with_effect_and_is_account_scoped(db_session, monkeypatch):
    identifier = await episode(db_session, "favorite")
    value = PodcastLocalListCommand(operation_id="favorite:1", kind="favorite", action="set", episode_id=identifier, favorite=True)
    original = service.record_desktop_local_mutation_if_enabled
    async def fail(*args, **kwargs):
        raise RuntimeError("injected transaction failure")
    monkeypatch.setattr(service, "record_desktop_local_mutation_if_enabled", fail)
    with pytest.raises(RuntimeError):
        await service.replay_podcast_list_command(db_session, "a", value)
    await db_session.rollback()
    assert await db_session.scalar(select(func.count()).select_from(LocalCommandReceipt)) == 0
    assert await db_session.scalar(select(func.count()).select_from(PodcastFavoriteEpisode)) == 0
    monkeypatch.setattr(service, "record_desktop_local_mutation_if_enabled", original)
    await service.replay_podcast_list_command(db_session, "a", value)
    await service.replay_podcast_list_command(db_session, "a", value)
    await service.replay_podcast_list_command(db_session, "b", value)
    assert await db_session.scalar(select(func.count()).select_from(PodcastFavoriteEpisode)) == 2
