from datetime import datetime, timezone

import pytest

from app.api.deps.auth import get_current_user_id
from app.main import app
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed


async def _create_episode(db_session, *, title: str = "Episode") -> PodcastEpisode:
    feed = PodcastFeed(
        rss_url=f"https://example.com/{title}.xml",
        title=f"Feed {title}",
        description=None,
        author=None,
        image_url=None,
        website_url=None,
    )
    db_session.add(feed)
    await db_session.flush()
    episode = PodcastEpisode(
        feed_id=feed.id,
        guid=f"guid-{title}",
        title=title,
        description=None,
        audio_url=f"https://example.com/{title}.mp3",
        file_size=None,
        duration_seconds=120,
        image_url=None,
        published_at=datetime.now(timezone.utc),
        transcript_status="none",
    )
    db_session.add(episode)
    await db_session.flush()
    return episode


@pytest.mark.asyncio
async def test_playlist_crud_preserves_episode_order(client, db_session):
    first = await _create_episode(db_session, title="first")
    second = await _create_episode(db_session, title="second")

    created = await client.post("/api/podcast/playlists", json={"name": "Road Trip"})
    assert created.status_code == 201
    playlist_id = created.json()["id"]

    await client.post(f"/api/podcast/playlists/{playlist_id}/episodes/{first.id}")
    await client.post(f"/api/podcast/playlists/{playlist_id}/episodes/{second.id}")

    moved = await client.post(
        f"/api/podcast/playlists/{playlist_id}/episodes/{second.id}/move",
        json={"direction": "up"},
    )
    assert moved.status_code == 200
    assert [item["episode_id"] for item in moved.json()["items"]] == [second.id, first.id]

    renamed = await client.patch(
        f"/api/podcast/playlists/{playlist_id}", json={"name": "Commute"}
    )
    assert renamed.status_code == 200
    assert renamed.json()["name"] == "Commute"

    removed = await client.delete(
        f"/api/podcast/playlists/{playlist_id}/episodes/{second.id}"
    )
    assert removed.status_code == 200
    assert [item["episode_id"] for item in removed.json()["items"]] == [first.id]


@pytest.mark.asyncio
async def test_playlists_are_scoped_to_current_user(client, db_session):
    episode = await _create_episode(db_session, title="scoped")

    created = await client.post("/api/podcast/playlists", json={"name": "Mine"})
    playlist_id = created.json()["id"]
    await client.post(f"/api/podcast/playlists/{playlist_id}/episodes/{episode.id}")

    async def other_user_id():
        return "other-user"

    app.dependency_overrides[get_current_user_id] = other_user_id
    other_user_list = await client.get("/api/podcast/playlists")
    assert other_user_list.status_code == 200
    other_user_playlists = other_user_list.json()
    assert len(other_user_playlists) == 1
    assert other_user_playlists[0]["name"] == "Play Queue"
    assert other_user_playlists[0]["is_default"] is True
    assert other_user_playlists[0]["items"] == []


@pytest.mark.asyncio
async def test_delete_default_playlist_returns_400(client):
    playlists = await client.get("/api/podcast/playlists")
    default_playlist = playlists.json()[0]

    response = await client.delete(f"/api/podcast/playlists/{default_playlist['id']}")

    assert response.status_code == 400
    assert "default playlist" in response.json()["detail"]


@pytest.mark.asyncio
async def test_rename_default_playlist_returns_400(client):
    playlists = await client.get("/api/podcast/playlists")
    default_playlist = playlists.json()[0]

    response = await client.patch(
        f"/api/podcast/playlists/{default_playlist['id']}",
        json={"name": "Other name"},
    )

    assert response.status_code == 400
    assert "default playlist" in response.json()["detail"]


@pytest.mark.asyncio
async def test_import_legacy_playlists_preserves_ids_and_drops_missing_episodes(
    client, db_session
):
    episode = await _create_episode(db_session, title="legacy")
    imported_at = "2026-05-22T08:00:00Z"

    response = await client.post(
        "/api/podcast/playlists/import",
        json={
            "playlists": [
                {
                    "id": "pl_legacy_1",
                    "name": "Legacy list",
                    "created_at": imported_at,
                    "updated_at": imported_at,
                    "items": [
                        {"episode_id": episode.id, "added_at": imported_at},
                        {"episode_id": 999999, "added_at": imported_at},
                    ],
                }
            ]
        },
    )

    assert response.status_code == 200
    data = response.json()
    assert data[0]["id"] == "pl_legacy_1"
    assert data[0]["name"] == "Legacy list"
    assert [item["episode_id"] for item in data[0]["items"]] == [episode.id]

    listed = await client.get("/api/podcast/playlists")
    listed_playlists = listed.json()
    assert listed_playlists[0]["name"] == "Play Queue"
    assert listed_playlists[0]["is_default"] is True
    assert [item["id"] for item in listed_playlists[1:]] == ["pl_legacy_1"]


@pytest.mark.asyncio
async def test_play_queue_play_endpoint_moves_existing_episode_to_end(client, db_session):
    first = await _create_episode(db_session, title="queue-first")
    second = await _create_episode(db_session, title="queue-second")

    first_add = await client.post(f"/api/podcast/play-queue/episodes/{first.id}/play")
    assert first_add.status_code == 200
    assert first_add.json()["name"] == "Play Queue"

    await client.post(f"/api/podcast/play-queue/episodes/{second.id}/play")
    moved = await client.post(f"/api/podcast/play-queue/episodes/{first.id}/play")

    assert moved.status_code == 200
    assert [item["episode_id"] for item in moved.json()["items"]] == [
        second.id,
        first.id,
    ]
