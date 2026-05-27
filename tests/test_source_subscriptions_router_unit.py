from types import SimpleNamespace

import pytest

from app.models.content.podcast_orm import PodcastFeed, PodcastFeedSubscription
from app.services.content.subscription import source_subscription_service as subscription_service


@pytest.mark.asyncio
async def test_discover_sources_and_detail(client, monkeypatch):
    async def fake_builtin_list(q=None):
        _ = q
        return []

    async def fake_trending(db, user_id=None, limit=20):
        _ = (db, user_id, limit)
        return [
            {
                "title": "The Daily",
                "rss_url": "https://example.com/daily.rss",
                "artwork_url": "https://example.com/cover.jpg",
                "description": "Daily news podcast",
            }
        ]

    async def fake_preview(db, rss_url):
        _ = db
        return SimpleNamespace(
            title="The Daily",
            image_url="https://example.com/cover.jpg",
            description="Daily news podcast",
            rss_url=rss_url,
            author="NYT",
            category="News",
            website_url="https://example.com",
        )

    monkeypatch.setattr(
        subscription_service,
        "_list_builtin_discover_sources",
        fake_builtin_list,
    )
    monkeypatch.setattr(
        subscription_service.podcast_service, "get_trending_podcasts", fake_trending
    )
    monkeypatch.setattr(
        subscription_service.podcast_service, "preview_feed", fake_preview
    )

    response = await client.get("/api/discover/sources")
    assert response.status_code == 200
    payload = response.json()
    assert payload["schema_version"] == "1.0"
    assert len(payload["items"]) == 1

    source_id = payload["items"][0]["source_id"]
    detail_resp = await client.get(f"/api/discover/sources/{source_id}")
    assert detail_resp.status_code == 200
    detail_payload = detail_resp.json()
    assert detail_payload["source"]["title"] == "The Daily"
    assert detail_payload["source"]["supports"] == [
        "podcast_normal",
        "podcast_intensive",
    ]


@pytest.mark.asyncio
async def test_create_list_and_delete_subscription(client, monkeypatch):
    async def fake_builtin_detail(source_id):
        raise ValueError("Unsupported source_id")

    monkeypatch.setattr(
        subscription_service,
        "_get_builtin_discover_source_detail",
        fake_builtin_detail,
    )

    async def fake_preview(db, rss_url):
        _ = db
        return SimpleNamespace(
            title="Daily Tech",
            image_url=None,
            description="Tech updates",
            rss_url=rss_url,
            author="Host",
            category="Technology",
            website_url="https://example.com/tech",
        )

    monkeypatch.setattr(
        subscription_service.podcast_service, "preview_feed", fake_preview
    )

    source_id = subscription_service.build_podcast_source_id(
        "https://example.com/tech.rss"
    )
    create_resp = await client.post("/api/subscriptions", json={"source_id": source_id})
    assert create_resp.status_code == 200
    first_sub_id = create_resp.json()["subscription"]["subscription_id"]

    create_again = await client.post(
        "/api/subscriptions", json={"source_id": source_id}
    )
    assert create_again.status_code == 200
    assert create_again.json()["subscription"]["subscription_id"] == first_sub_id

    list_resp = await client.get("/api/subscriptions")
    assert list_resp.status_code == 200
    list_payload = list_resp.json()
    podcast_items = [
        item for item in list_payload["items"] if item.get("source_type") == "podcast"
    ]
    assert len(podcast_items) == 1
    assert podcast_items[0]["subscription_id"] == first_sub_id

    delete_resp = await client.delete(f"/api/subscriptions/{first_sub_id}")
    assert delete_resp.status_code == 200

    list_after_delete = await client.get("/api/subscriptions")
    assert list_after_delete.status_code == 200
    remaining_items = list_after_delete.json()["items"]
    assert [
        item for item in remaining_items if item.get("source_type") == "podcast"
    ] == []


@pytest.mark.asyncio
async def test_discover_invalid_source_id_returns_400(client):
    response = await client.get("/api/discover/sources/not-supported")
    assert response.status_code == 400


@pytest.mark.asyncio
async def test_content_source_summary_returns_lightweight_counts_and_previews(
    client, db_session
):
    reading_source = subscription_service.ContentSource(
        source_id="reading:summary-fixture",
        source_type="reading",
        title="Summary Reading Feed",
        detail_json={},
        status="active",
    )
    audiobook_source = subscription_service.ContentSource(
        source_id="audiobook:summary-fixture",
        source_type="audiobook",
        title="Summary Audiobooks",
        detail_json={},
        status="active",
    )
    db_session.add_all([reading_source, audiobook_source])
    await db_session.flush()

    reading_subscription = subscription_service.UserSourceSubscription(
        user_id="default_user",
        source_db_id=reading_source.id,
        status="active",
        pinned=False,
    )
    audiobook_subscription = subscription_service.UserSourceSubscription(
        user_id="default_user",
        source_db_id=audiobook_source.id,
        status="active",
        pinned=False,
    )
    db_session.add_all([reading_subscription, audiobook_subscription])
    await db_session.flush()

    reading_item = subscription_service.SourceItem(
        source_db_id=reading_source.id,
        item_id="summary-reading.epub",
        title="Summary Reading",
        cover_url="/covers/reading.jpg",
        item_type="book",
        status="active",
        detail_json={},
        capabilities_json={"reading": "native"},
        resources_json={},
    )
    audiobook_item = subscription_service.SourceItem(
        source_db_id=audiobook_source.id,
        item_id="summary-audio",
        title="Summary Audio",
        cover_url="/covers/audio.jpg",
        item_type="audiobook",
        status="active",
        detail_json={},
        capabilities_json={"audiobook_casual": "native"},
        resources_json={},
    )
    db_session.add_all([reading_item, audiobook_item])
    await db_session.flush()

    db_session.add(
        subscription_service.DownloadRecord(
            user_id="default_user",
            source_db_id=reading_source.id,
            item_db_id=reading_item.id,
            mode="reading",
            storage_backend="server_fs",
            status="completed",
            progress_bytes=1,
        )
    )

    feed = PodcastFeed(
        rss_url="https://example.com/summary.rss",
        title="Summary Podcast",
        image_url="/covers/podcast.jpg",
    )
    db_session.add(feed)
    await db_session.flush()
    db_session.add(
        PodcastFeedSubscription(user_id="default_user", feed_id=feed.id)
    )
    await db_session.commit()

    response = await client.get("/api/content/source-summary")

    assert response.status_code == 200
    payload = response.json()
    assert payload["schema_version"] == "1.0"
    assert payload["collections"]["reading"]["count"] == 1
    assert payload["collections"]["reading"]["previews"][0]["title"] == "Summary Reading"
    assert payload["collections"]["audiobook"]["count"] == 1
    assert payload["collections"]["audiobook"]["previews"][0]["cover_url"] == "/covers/audio.jpg"
    assert payload["collections"]["podcast"]["count"] == 1
    assert payload["collections"]["podcast"]["previews"][0]["title"] == "Summary Podcast"


@pytest.mark.asyncio
async def test_discover_prefers_builtin_index(client, monkeypatch):
    async def fake_builtin_list(q=None):
        _ = q
        return [
            subscription_service.SourceSummary(
                source_id="awesome-english-ebooks-01_economist",
                source_type=subscription_service.DiscoverSourceType.READING,
                title="Economist",
                cover_url=None,
                summary="Weekly EPUB",
                supports=[
                    subscription_service.LearningMode.READING,
                    subscription_service.LearningMode.SENTENCE_STUDY,
                ],
            )
        ]

    monkeypatch.setattr(
        subscription_service,
        "_list_builtin_discover_sources",
        fake_builtin_list,
    )

    response = await client.get("/api/discover/sources")
    assert response.status_code == 200
    payload = response.json()
    assert len(payload["items"]) == 1
    assert payload["items"][0]["source_id"] == "awesome-english-ebooks-01_economist"
    assert payload["items"][0]["source_type"] == "reading"


@pytest.mark.asyncio
async def test_list_user_subscriptions_ensures_builtin_visual_reading_source(db_session):
    rows = await subscription_service.list_user_subscriptions(
        db_session,
        user_id="default_user",
    )

    source_ids = {source.source_id for _sub, source in rows}
    assert subscription_service.BUILTIN_VISUAL_READING_SOURCE_ID in source_ids


@pytest.mark.asyncio
async def test_builtin_visual_reading_source_cannot_be_unsubscribed(db_session):
    rows = await subscription_service.list_user_subscriptions(
        db_session,
        user_id="default_user",
    )
    visual_subscription = next(
        sub
        for sub, source in rows
        if source.source_id == subscription_service.BUILTIN_VISUAL_READING_SOURCE_ID
    )

    with pytest.raises(ValueError, match="Built-in local sources cannot be unsubscribed"):
        await subscription_service.disable_subscription(
            db_session,
            user_id="default_user",
            subscription_id=visual_subscription.id,
        )
