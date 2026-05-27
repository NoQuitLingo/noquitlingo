from types import SimpleNamespace

import pytest

from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.services.content.subscription import source_subscription_downloads as download_ops
from app.services.content.subscription import source_subscription_service as subscription_service
from app.services.content.core.resource_paths import ContentResourcePaths


@pytest.mark.asyncio
async def test_download_records_flow(client, db_session, monkeypatch, tmp_path):
    paths = ContentResourcePaths.from_root(tmp_path / "content")
    monkeypatch.setattr(download_ops, "content_paths", paths)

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


@pytest.mark.asyncio
async def test_download_without_mode_auto_picks_native(
    client, db_session, monkeypatch, tmp_path
):
    paths = ContentResourcePaths.from_root(tmp_path / "content")
    monkeypatch.setattr(download_ops, "content_paths", paths)

    source_id = "awesome-english-ebooks-01_economist"

    async def fake_builtin_detail(requested_source_id):
        assert requested_source_id == source_id
        return subscription_service.SourceDetail(
            source_id=source_id,
            source_type=subscription_service.DiscoverSourceType.READING,
            title="Economist",
            cover_url=None,
            summary="Weekly index",
            supports=[
                subscription_service.LearningMode.READING,
                subscription_service.LearningMode.SENTENCE_STUDY,
            ],
            detail_json={
                "provider": "builtin",
                "items_url": "https://example.com/economist-items.json",
                "supports": ["reading", "sentence_study"],
            },
        )

    async def fake_fetch_json(url):
        assert url == "https://example.com/economist-items.json"
        return {
            "version": 1,
            "source_id": source_id,
            "items": [
                {
                    "item_id": "econ-2026-03-01",
                    "item_type": "book",
                    "title": "The Economist 2026-03-01",
                    "resources": {
                        "native": [
                            {
                                "resource_id": "res_epub_main",
                                "kind": "document",
                                "mime": "application/epub+zip",
                                "download_url": "https://example.com/econ.epub",
                            }
                        ]
                    },
                    "mode_capabilities": {
                        "reading": "native",
                        "sentence_study": "derivable",
                    },
                }
            ],
        }

    async def fake_download_native_resource(url, target_path):
        assert url == "https://example.com/econ.epub"
        target_path.parent.mkdir(parents=True, exist_ok=True)
        target_path.write_bytes(b"epub-bytes")
        return len(b"epub-bytes"), len(b"epub-bytes"), "etag-econ"

    monkeypatch.setattr(
        subscription_service,
        "_get_builtin_discover_source_detail",
        fake_builtin_detail,
    )
    monkeypatch.setattr(subscription_service, "_fetch_json", fake_fetch_json)
    monkeypatch.setattr(
        subscription_service,
        "_download_native_resource",
        fake_download_native_resource,
    )

    created = await client.post("/api/subscriptions", json={"source_id": source_id})
    assert created.status_code == 200
    subscription_id = created.json()["subscription"]["subscription_id"]

    refresh = await client.post(f"/api/subscriptions/{subscription_id}/refresh")
    assert refresh.status_code == 200

    shelf = await client.get(f"/api/subscriptions/{subscription_id}/shelf")
    assert shelf.status_code == 200
    item_db_id = shelf.json()["items"][0]["item_db_id"]

    download_resp = await client.post(f"/api/shelf/items/{item_db_id}/download")
    assert download_resp.status_code == 200
    assert download_resp.json()["download"]["mode"] == "reading"
    local_path = download_resp.json()["download"]["local_path"]
    assert isinstance(local_path, str)
    normalized = local_path.replace("\\", "/")
    expected_root = str(paths.downloaded_reading).replace("\\", "/").rstrip("/")
    assert normalized.startswith(expected_root)
    assert normalized.endswith("/econ-2026-03-01")

    download_with_undefined = await client.post(
        f"/api/shelf/items/{item_db_id}/download",
        params={"mode": "undefined"},
    )
    assert download_with_undefined.status_code == 200
    assert download_with_undefined.json()["download"]["mode"] == "reading"
