import pytest

from app.models.orm import ContentSource, SourceItem
from app.services.content.subscription import source_subscription_service


@pytest.mark.asyncio
async def test_discover_source_detail_materializes_remote_reading_items(
    client, db_session, monkeypatch
):
    source_id = "awesome-english-ebooks-01_economist"
    items_url = "https://example.com/economist-items.json"

    async def fake_fetch_json(url):
        if url == source_subscription_service.settings.DISCOVER_SOURCES_INDEX_URL:
            return {
                "sources": [
                    {
                        "source_id": source_id,
                        "source_type": "reading",
                        "title": "The Economist",
                        "summary": "Weekly reading source",
                        "items_url": items_url,
                        "supports": ["reading", "sentence_study"],
                    }
                ]
            }
        if url == items_url:
            return {
                "items": [
                    {
                        "item_id": "economist-2026-03-01.epub",
                        "title": "The Economist 2026-03-01",
                        "item_type": "book",
                        "resources": {
                            "native": [
                                {
                                    "resource_id": "main",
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
                ]
            }
        raise AssertionError(f"Unexpected URL {url}")

    monkeypatch.setattr(source_subscription_service, "_fetch_json", fake_fetch_json)

    response = await client.get(f"/api/discover/sources/{source_id}")

    assert response.status_code == 200
    item_payload = response.json()["source"]["detail_json"]["items"][0]
    assert item_payload["item_id"] == "economist-2026-03-01.epub"
    assert isinstance(item_payload["item_db_id"], int)

    source = (
        await db_session.execute(
            ContentSource.__table__.select().where(ContentSource.source_id == source_id)
        )
    ).first()
    assert source is not None
    item = await db_session.get(SourceItem, item_payload["item_db_id"])
    assert item is not None
    assert item.item_id == "economist-2026-03-01.epub"


@pytest.mark.asyncio
async def test_content_source_summary_route_maps_invalid_collection_to_400(client):
    response = await client.get("/api/content/source-summary?collection=unknown")

    assert response.status_code == 400
    assert "Unsupported collection" in response.json()["detail"]


@pytest.mark.asyncio
async def test_local_source_library_route_returns_builtin_local_items_only(
    client,
    db_session,
):
    local_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    remote_source = ContentSource(
        source_id="remote-reading",
        source_type="reading",
        title="Remote Reading",
        detail_json={"provider": "builtin"},
        status="active",
    )
    db_session.add_all([local_source, remote_source])
    await db_session.flush()
    db_session.add_all(
        [
            SourceItem(
                source_db_id=local_source.id,
                item_id="local-book",
                title="Local Book",
                item_type="book",
                status="active",
                capabilities_json={"reading": "native"},
            ),
            SourceItem(
                source_db_id=remote_source.id,
                item_id="remote-book",
                title="Remote Book",
                item_type="book",
                status="active",
                capabilities_json={"reading": "native"},
            ),
        ]
    )
    await db_session.flush()

    response = await client.get("/api/content/local-source-library")

    assert response.status_code == 200
    payload = response.json()
    assert [source["source_id"] for source in payload["sources"]] == [
        "builtin:reading:local"
    ]
    assert payload["sources"][0]["items"][0]["item_id"] == "local-book"
