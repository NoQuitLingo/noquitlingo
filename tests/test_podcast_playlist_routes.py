from datetime import datetime, timezone

import pytest

from app.api.deps.auth import get_current_user_id
from app.main import app
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastFeed,
)


async def _create_episode(
    db_session,
    *,
    title: str = "Episode",
    feed: PodcastFeed | None = None,
    published_at: datetime | None = None,
) -> PodcastEpisode:
    if feed is None:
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
        published_at=published_at or datetime.now(timezone.utc),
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
    assert other_user_playlists == []


@pytest.mark.asyncio
async def test_delete_missing_playlist_returns_404(client):
    response = await client.delete("/api/podcast/playlists/pl_missing")

    assert response.status_code == 404


@pytest.mark.asyncio
async def test_rename_missing_playlist_returns_404(client):
    response = await client.patch(
        "/api/podcast/playlists/pl_missing",
        json={"name": "Other name"},
    )

    assert response.status_code == 404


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
    assert [item["id"] for item in listed_playlists] == ["pl_legacy_1"]


@pytest.mark.asyncio
async def test_play_queue_play_endpoint_is_retired(client, db_session):
    first = await _create_episode(db_session, title="queue-first")

    response = await client.post(f"/api/podcast/play-queue/episodes/{first.id}/play")

    assert response.status_code in {404, 405}


@pytest.mark.asyncio
async def test_current_list_preview_includes_items_before_current_episode(client, db_session):
    first = await _create_episode(db_session, title="current-list-first")
    second = await _create_episode(db_session, title="current-list-second")
    third = await _create_episode(db_session, title="current-list-third")

    created = await client.post("/api/podcast/playlists", json={"name": "Road Trip"})
    assert created.status_code == 201
    playlist_id = created.json()["id"]
    await client.post(f"/api/podcast/playlists/{playlist_id}/episodes/{first.id}")
    await client.post(f"/api/podcast/playlists/{playlist_id}/episodes/{second.id}")
    await client.post(f"/api/podcast/playlists/{playlist_id}/episodes/{third.id}")

    context = await client.post(
        "/api/podcast/current-list/context",
        json={
            "source_type": "playlist",
            "source_id": playlist_id,
            "episode_id": second.id,
        },
    )
    assert context.status_code == 200

    response = await client.get("/api/podcast/current-list?limit=25")

    assert response.status_code == 200
    data = response.json()
    assert [item["episode"]["id"] for item in data["items"]] == [
        first.id,
        second.id,
        third.id,
    ]
    assert [item["episode"]["id"] for item in data["upcoming"]] == [third.id]


@pytest.mark.asyncio
async def test_current_list_channel_source_order_honors_unfinished_filter(
    client, db_session
):
    feed = PodcastFeed(
        rss_url="https://example.com/filter-feed.xml",
        title="Filter Feed",
        description=None,
        author=None,
        image_url=None,
        website_url=None,
    )
    db_session.add(feed)
    await db_session.flush()
    newest_unfinished = await _create_episode(
        db_session,
        title="newest-unfinished",
        feed=feed,
        published_at=datetime(2026, 1, 3, tzinfo=timezone.utc),
    )
    finished = await _create_episode(
        db_session,
        title="finished-between",
        feed=feed,
        published_at=datetime(2026, 1, 2, tzinfo=timezone.utc),
    )
    oldest_unfinished = await _create_episode(
        db_session,
        title="oldest-unfinished",
        feed=feed,
        published_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
    )
    db_session.add(
        PodcastEpisodeProgress(
            user_id="default_user",
            episode_id=finished.id,
            position_seconds=120,
            duration_seconds=120,
            is_finished=True,
        )
    )
    await db_session.flush()

    started = await client.post(
        "/api/podcast/session/start-v2",
        json={
            "episode_id": oldest_unfinished.id,
            "listening_mode": "normal",
            "playback_mode": "channel",
            "source_type": "channel",
            "source_id": str(feed.id),
            "order_mode": "ordered",
            "source_order": {"progress_filter": "unfinished"},
        },
    )
    assert started.status_code == 200

    response = await client.get("/api/podcast/current-list?limit=25")

    assert response.status_code == 200
    data = response.json()
    assert [item["episode"]["id"] for item in data["items"]] == [
        newest_unfinished.id,
        oldest_unfinished.id,
    ]
    assert finished.id not in [item["episode"]["id"] for item in data["items"]]
