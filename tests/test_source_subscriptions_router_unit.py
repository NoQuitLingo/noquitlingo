from types import SimpleNamespace

import pytest

from app.services.content import source_subscription_service as subscription_service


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
