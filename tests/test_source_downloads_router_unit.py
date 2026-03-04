from types import SimpleNamespace

import pytest

from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.services.content import source_subscription_service as subscription_service


@pytest.mark.asyncio
async def test_download_records_flow(client, db_session, monkeypatch):
    async def fake_preview(db, rss_url):
        _ = db
        return SimpleNamespace(
            title="Download Feed",
            image_url=None,
            description="Feed for downloads",
            rss_url=rss_url,
            author="Host",
            category="Tech",
            website_url="https://example.com",
        )

    monkeypatch.setattr(
        subscription_service.podcast_service, "preview_feed", fake_preview
    )

    source_id = subscription_service.build_podcast_source_id(
        "https://example.com/downloads.rss"
    )
    created = await client.post("/api/subscriptions", json={"source_id": source_id})
    subscription_id = created.json()["subscription"]["subscription_id"]

    feed = PodcastFeed(
        rss_url="https://example.com/downloads.rss", title="Download Feed"
    )
    db_session.add(feed)
    await db_session.flush()
    episode = PodcastEpisode(
        feed_id=feed.id,
        guid="download-guid-1",
        title="Download Episode",
        audio_url="https://example.com/audio.mp3",
        file_size=456,
    )
    db_session.add(episode)
    await db_session.commit()

    async def fake_get_or_create_feed(db, rss_url):
        _ = (db, rss_url)
        return feed

    monkeypatch.setattr(
        subscription_service.podcast_service,
        "get_or_create_feed",
        fake_get_or_create_feed,
    )

    async def fake_download_native_resource(url, target_path):
        _ = url
        target_path.parent.mkdir(parents=True, exist_ok=True)
        target_path.write_bytes(b"a" * 456)
        return 456, 456, "etag-test"

    monkeypatch.setattr(
        subscription_service,
        "_download_native_resource",
        fake_download_native_resource,
    )

    await client.post(f"/api/subscriptions/{subscription_id}/refresh")
    shelf = await client.get(f"/api/subscriptions/{subscription_id}/shelf")
    item_db_id = shelf.json()["items"][0]["item_db_id"]

    download_resp = await client.post(
        f"/api/shelf/items/{item_db_id}/download",
        params={"mode": "podcast_normal"},
    )
    assert download_resp.status_code == 200
    download_id = download_resp.json()["download"]["download_id"]
    local_path = download_resp.json()["download"]["local_path"]

    list_resp = await client.get("/api/downloads")
    assert list_resp.status_code == 200
    assert len(list_resp.json()["items"]) == 1

    get_resp = await client.get(f"/api/downloads/{download_id}")
    assert get_resp.status_code == 200
    assert get_resp.json()["download"]["item_db_id"] == item_db_id

    verify_resp = await client.post(f"/api/downloads/{download_id}/verify")
    assert verify_resp.status_code == 200
    assert verify_resp.json()["status"] == "completed"

    strict_verify = await client.post(
        f"/api/downloads/{download_id}/verify",
        params={"strict": "true"},
    )
    assert strict_verify.status_code == 200
    assert strict_verify.json()["status"] == "completed"

    assert isinstance(local_path, str)
    from pathlib import Path

    Path(local_path).write_bytes(b"tampered")
    strict_after_tamper = await client.post(
        f"/api/downloads/{download_id}/verify",
        params={"strict": "true"},
    )
    assert strict_after_tamper.status_code == 200
    assert strict_after_tamper.json()["status"] == "missing"

    Path(local_path).unlink(missing_ok=True)
    list_after_remove = await client.get("/api/downloads")
    assert list_after_remove.status_code == 200
    assert list_after_remove.json()["items"][0]["status"] == "missing"

    delete_resp = await client.delete(f"/api/downloads/{download_id}")
    assert delete_resp.status_code == 200

    list_after_delete = await client.get("/api/downloads")
    assert list_after_delete.status_code == 200
    assert list_after_delete.json()["items"] == []
