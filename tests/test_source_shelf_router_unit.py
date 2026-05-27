from types import SimpleNamespace
from typing import cast

import pytest
from sqlalchemy import select

from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.models.orm import SourceItem
from app.services.content.reading import remote_reading_cover_cache_service
from app.services.content.subscription import source_subscription_service as subscription_service
from tests.helpers.epub_fixtures import EpubFixtureSpec, EpubResource, write_epub_fixture


def _jpeg_data_uri() -> str:
    import base64
    from io import BytesIO

    from PIL import Image

    output = BytesIO()
    Image.new("RGB", (640, 960), "purple").save(output, format="JPEG")
    return f"data:image/jpeg;base64,{base64.b64encode(output.getvalue()).decode('ascii')}"


async def _get_local_reading_subscription_id(client) -> int:
    subscriptions_resp = await client.get("/api/subscriptions?source_type=reading")
    assert subscriptions_resp.status_code == 200
    local_sub = next(
        item
        for item in subscriptions_resp.json()["items"]
        if item["source_id"] == subscription_service.BUILTIN_READING_SOURCE_ID
    )
    return local_sub["subscription_id"]


async def _refresh_local_reading_subscription(client) -> int:
    subscription_id = await _get_local_reading_subscription_id(client)
    refresh_resp = await client.post(f"/api/subscriptions/{subscription_id}/refresh")
    assert refresh_resp.status_code == 200
    return subscription_id


def _write_epub_cover_fixture(path):
    write_epub_fixture(
        path,
        EpubFixtureSpec(
            title="Converted Local Book",
            resources=[
                EpubResource(
                    item_id="cover-image",
                    href="Images/cover.jpg",
                    data=b"converted-cover",
                    media_type="image/jpeg",
                )
            ],
            cover_id="cover-image",
        ),
    )


def test_build_shelf_item_can_skip_cover_payload():
    item = cast(
        SourceItem,
        SimpleNamespace(
            id=1,
            item_id="episode-1",
            title="Episode",
            cover_url="data:image/jpeg;base64,abc",
            summary="summary",
            item_type="episode",
            detail_json={},
            resources_json={},
            updated_at=None,
            capabilities_json={},
        ),
    )

    full_item = subscription_service.build_shelf_item(item)
    lightweight_item = subscription_service.build_shelf_item(item, include_cover=False)

    assert full_item.cover_url is None
    assert lightweight_item.cover_url is None


def test_build_shelf_item_includes_structured_cover_resource():
    item = cast(
        SourceItem,
        SimpleNamespace(
            id=1,
            item_id="local-book-1",
            title="Local Book",
            cover_url="/api/content/asset?source_id=local-book:local-book-1:0&path=cover",
            summary="summary",
            item_type="book",
            detail_json={
                "local_book_id": "local-book-1",
                "cover": {
                    "thumbnail_asset_key": "local-book/local-book-1/v1-thumb.webp",
                    "version": "v1",
                },
            },
            resources_json={},
            updated_at=None,
            capabilities_json={},
        ),
    )

    full_item = subscription_service.build_shelf_item(item)
    lightweight_item = subscription_service.build_shelf_item(item, include_cover=False)

    assert full_item.cover is not None
    assert full_item.cover.thumbnail_url == (
        "/api/content/asset?source_id=local-book:local-book-1:0&path=cover-thumb&v=v1"
    )
    assert full_item.cover.image_url == (
        "/api/content/asset?source_id=local-book:local-book-1:0&path=cover"
    )
    assert full_item.cover.version == "v1"
    assert lightweight_item.cover is None


def test_build_shelf_item_includes_structured_comic_cover_resource():
    item = cast(
        SourceItem,
        SimpleNamespace(
            id=1,
            item_id="comic-id",
            title="Comic",
            cover_url="/api/content/asset?source_id=comic:comic-id:0&path=cover-thumb&v=v1",
            summary="summary",
            item_type="comic_book",
            detail_json={
                "cover": {
                    "thumbnail_asset_key": "comic/comic-id/v1-thumb.webp",
                    "version": "v1",
                    "thumbnail_mime": "image/webp",
                },
            },
            resources_json={},
            updated_at=None,
            capabilities_json={},
        ),
    )

    full_item = subscription_service.build_shelf_item(item)
    lightweight_item = subscription_service.build_shelf_item(item, include_cover=False)

    assert full_item.cover is not None
    assert full_item.cover.thumbnail_url == (
        "/api/content/asset?source_id=comic:comic-id:0&path=cover-thumb&v=v1"
    )
    assert full_item.cover.image_url == (
        "/api/content/asset?source_id=comic:comic-id:0&path=cover-thumb&v=v1"
    )
    assert full_item.cover.version == "v1"
    assert full_item.cover_url == (
        "/api/content/asset?source_id=comic:comic-id:0&path=cover-thumb&v=v1"
    )
    assert lightweight_item.cover is None


@pytest.mark.asyncio
async def test_subscription_shelf_defaults_to_lightweight_cover_payload(
    client, db_session
):
    source = subscription_service.ContentSource(
        source_id="awesome-english-ebooks-default-lightweight",
        source_type="reading",
        title="Default Lightweight",
        detail_json={},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    subscription = subscription_service.UserSourceSubscription(
        user_id="default_user",
        source_db_id=source.id,
        status="active",
        pinned=False,
    )
    db_session.add(subscription)
    await db_session.flush()

    db_session.add(
        SourceItem(
            source_db_id=source.id,
            item_id="default-lightweight-2026-01-02.epub",
            title="Default Lightweight 2026-01-02",
            cover_url="data:image/jpeg;base64,abc",
            item_type="book",
            status="active",
            detail_json={"published_at": "2026-01-02"},
            capabilities_json={"reading": "native"},
            resources_json={},
        )
    )
    await db_session.commit()

    shelf_resp = await client.get(f"/api/subscriptions/{subscription.id}/shelf")

    assert shelf_resp.status_code == 200
    assert shelf_resp.json()["items"][0]["cover_url"] is None


@pytest.mark.asyncio
async def test_subscription_shelf_repairs_stale_remote_inline_covers(
    client, db_session, monkeypatch, tmp_path
):
    source = subscription_service.ContentSource(
        source_id="awesome-english-ebooks-stale-inline-cover",
        source_type="reading",
        title="Stale Inline Covers",
        detail_json={},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    subscription = subscription_service.UserSourceSubscription(
        user_id="default_user",
        source_db_id=source.id,
        status="active",
        pinned=False,
    )
    db_session.add(subscription)
    await db_session.flush()

    db_session.add(
        SourceItem(
            source_db_id=source.id,
            item_id="stale-inline-cover.epub",
            title="Stale Inline Cover",
            cover_url=_jpeg_data_uri(),
            item_type="book",
            status="active",
            detail_json={"published_at": "2026-01-02"},
            capabilities_json={"reading": "native"},
            resources_json={},
        )
    )
    await db_session.commit()
    monkeypatch.setattr(
        remote_reading_cover_cache_service,
        "content_paths",
        SimpleNamespace(cover_cache=tmp_path / "cache" / "covers"),
    )

    shelf_resp = await client.get(
        f"/api/subscriptions/{subscription.id}/shelf?include_cover=true"
    )

    assert shelf_resp.status_code == 200
    items = shelf_resp.json()["items"]
    assert len(items) == 1
    assert items[0]["cover_url"] is None
    assert items[0]["cover"]["thumbnail_url"].startswith(
        "/api/content/cover-asset?cover_id="
    )
    assert "data:image" not in shelf_resp.text


@pytest.mark.asyncio
async def test_refresh_shelf_and_mode_flows(client, db_session, monkeypatch):
    async def fake_preview(db, rss_url):
        _ = db
        return SimpleNamespace(
            title="Source Feed",
            image_url="https://example.com/feed.jpg",
            description="Feed summary",
            rss_url=rss_url,
            author="Host",
            category="News",
            website_url="https://example.com",
        )

    monkeypatch.setattr(
        subscription_service.podcast_service, "preview_feed", fake_preview
    )

    source_id = subscription_service.build_podcast_source_id(
        "https://example.com/source-feed.rss"
    )
    create_resp = await client.post("/api/subscriptions", json={"source_id": source_id})
    assert create_resp.status_code == 200
    subscription_id = create_resp.json()["subscription"]["subscription_id"]

    feed = PodcastFeed(
        rss_url="https://example.com/source-feed.rss",
        title="Source Feed",
        description="Feed summary",
        author="Host",
        image_url="https://example.com/feed.jpg",
    )
    db_session.add(feed)
    await db_session.flush()

    episode = PodcastEpisode(
        feed_id=feed.id,
        guid="guid-1",
        title="Episode One",
        description="Episode summary",
        audio_url="https://example.com/audio.mp3",
        file_size=123,
        transcript_status="none",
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

    async def fake_queue_episode_transcription(*, db, episode_id, force, **kwargs):
        _ = (db, force, kwargs)
        assert episode_id == episode.id
        return "pending"

    monkeypatch.setattr(
        subscription_service,
        "queue_episode_transcription",
        fake_queue_episode_transcription,
    )

    refresh_resp = await client.post(f"/api/subscriptions/{subscription_id}/refresh")
    assert refresh_resp.status_code == 200
    assert refresh_resp.json()["success"] is True

    shelf_resp = await client.get(f"/api/subscriptions/{subscription_id}/shelf")
    assert shelf_resp.status_code == 200
    shelf_payload = shelf_resp.json()
    assert len(shelf_payload["items"]) == 1

    lightweight_shelf_resp = await client.get(
        f"/api/subscriptions/{subscription_id}/shelf?include_cover=false"
    )
    assert lightweight_shelf_resp.status_code == 200
    lightweight_items = lightweight_shelf_resp.json()["items"]
    assert len(lightweight_items) == 1
    assert lightweight_items[0]["cover_url"] is None

    item_db_id = shelf_payload["items"][0]["item_db_id"]

    modes_resp = await client.get(f"/api/shelf/items/{item_db_id}/modes")
    assert modes_resp.status_code == 200
    assert modes_resp.json()["mode_capabilities"]["podcast_normal"] == "native"

    prepare_resp = await client.post(
        f"/api/shelf/items/{item_db_id}/prepare-mode",
        json={"mode": "podcast_intensive"},
    )
    assert prepare_resp.status_code == 200
    assert prepare_resp.json()["status"] == "pending"

    open_resp = await client.post(
        f"/api/shelf/items/{item_db_id}/open",
        json={"mode": "podcast_normal"},
    )
    assert open_resp.status_code == 200
    assert open_resp.json()["path"] == f"/podcast/feed/{feed.id}"

    item_stmt = select(SourceItem).where(SourceItem.id == item_db_id)
    item_result = await db_session.execute(item_stmt)
    item = item_result.scalar_one()
    assert item.item_id == "guid-1"


@pytest.mark.asyncio
async def test_refresh_shelf_for_builtin_reading_source(client, monkeypatch):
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
                "items_url": "https://example.com/source-items.json",
                "supports": ["reading", "sentence_study"],
            },
        )

    async def fake_fetch_json(url):
        assert url == "https://example.com/source-items.json"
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
                                "download_url": "https://example.com/economist-2026-03-01.epub",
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
        assert url == "https://example.com/economist-2026-03-01.epub"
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

    create_resp = await client.post("/api/subscriptions", json={"source_id": source_id})
    assert create_resp.status_code == 200
    subscription_id = create_resp.json()["subscription"]["subscription_id"]

    refresh_resp = await client.post(f"/api/subscriptions/{subscription_id}/refresh")
    assert refresh_resp.status_code == 200

    shelf_resp = await client.get(f"/api/subscriptions/{subscription_id}/shelf")
    assert shelf_resp.status_code == 200
    items = shelf_resp.json()["items"]
    assert len(items) == 1
    assert items[0]["title"] == "The Economist 2026-03-01"
    assert items[0]["mode_capabilities"]["reading"] == "native"

    download_resp = await client.post(
        f"/api/shelf/items/{items[0]['item_db_id']}/download"
    )
    assert download_resp.status_code == 200
    assert download_resp.json()["download"]["status"] == "completed"

    open_resp = await client.post(
        f"/api/shelf/items/{items[0]['item_db_id']}/open",
        json={"mode": "reading"},
    )
    assert open_resp.status_code == 200
    assert open_resp.json()["path"] == "/reading"

    sentence_study_open_resp = await client.post(
        f"/api/shelf/items/{items[0]['item_db_id']}/open",
        json={"mode": "sentence_study"},
    )
    assert sentence_study_open_resp.status_code == 200
    assert sentence_study_open_resp.json()["path"] == "/sentence-study"


@pytest.mark.asyncio
async def test_shelf_reads_cached_remote_items_after_explicit_refresh(
    client, monkeypatch, tmp_path
):
    source_id = "awesome-english-ebooks-02_new_yorker"

    async def fake_builtin_detail(requested_source_id):
        assert requested_source_id == source_id
        return subscription_service.SourceDetail(
            source_id=source_id,
            source_type=subscription_service.DiscoverSourceType.READING,
            title="New Yorker",
            cover_url=None,
            summary="Weekly index",
            supports=[
                subscription_service.LearningMode.READING,
                subscription_service.LearningMode.SENTENCE_STUDY,
            ],
            detail_json={
                "provider": "builtin",
                "items_url": "https://example.com/new-yorker-items.json",
                "supports": ["reading", "sentence_study"],
            },
        )

    async def fake_fetch_json(url):
        assert url == "https://example.com/new-yorker-items.json"
        return {
            "version": 1,
            "source_id": source_id,
            "items": [
                {
                    "item_id": "02_new_yorker/2025.01.06/new_yorker.2025.01.06.epub",
                    "item_type": "book",
                    "title": "The New Yorker 2025-01-06",
                    "cover_url": _jpeg_data_uri(),
                    "resources": {
                        "native": [
                            {
                                "resource_id": "res_epub_main",
                                "kind": "document",
                                "mime": "application/epub+zip",
                                "download_url": "https://example.com/new-yorker.2025.01.06.epub",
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

    monkeypatch.setattr(
        subscription_service,
        "_get_builtin_discover_source_detail",
        fake_builtin_detail,
    )
    monkeypatch.setattr(subscription_service, "_fetch_json", fake_fetch_json)
    monkeypatch.setattr(
        remote_reading_cover_cache_service,
        "content_paths",
        SimpleNamespace(cover_cache=tmp_path / "cache" / "covers"),
    )

    create_resp = await client.post("/api/subscriptions", json={"source_id": source_id})
    assert create_resp.status_code == 200
    subscription_id = create_resp.json()["subscription"]["subscription_id"]

    shelf_resp = await client.get(f"/api/subscriptions/{subscription_id}/shelf")
    assert shelf_resp.status_code == 200
    assert shelf_resp.json()["items"] == []

    refresh_resp = await client.post(f"/api/subscriptions/{subscription_id}/refresh")
    assert refresh_resp.status_code == 200

    cached_shelf_resp = await client.get(
        f"/api/subscriptions/{subscription_id}/shelf?include_cover=true"
    )
    assert cached_shelf_resp.status_code == 200
    items = cached_shelf_resp.json()["items"]
    assert len(items) == 1
    assert items[0]["title"] == "The New Yorker 2025-01-06"
    assert items[0]["cover_url"] is None
    assert items[0]["cover"]["thumbnail_url"].startswith(
        "/api/content/cover-asset?cover_id="
    )
    assert "data:image" not in cached_shelf_resp.text


@pytest.mark.asyncio
async def test_open_reading_item_requires_completed_download(client, monkeypatch):
    source_id = "awesome-english-ebooks-03_atlantic"

    async def fake_builtin_detail(requested_source_id):
        assert requested_source_id == source_id
        return subscription_service.SourceDetail(
            source_id=source_id,
            source_type=subscription_service.DiscoverSourceType.READING,
            title="Atlantic",
            cover_url=None,
            summary="Weekly index",
            supports=[
                subscription_service.LearningMode.READING,
                subscription_service.LearningMode.SENTENCE_STUDY,
            ],
            detail_json={
                "provider": "builtin",
                "items_url": "https://example.com/atlantic-items.json",
                "supports": ["reading", "sentence_study"],
            },
        )

    async def fake_fetch_json(url):
        assert url == "https://example.com/atlantic-items.json"
        return {
            "version": 1,
            "source_id": source_id,
            "items": [
                {
                    "item_id": "04_atlantic/2026.03.02/Atlantic_2026.03.02.epub",
                    "item_type": "book",
                    "title": "The Atlantic 2026-03-02",
                    "resources": {
                        "native": [
                            {
                                "resource_id": "res_epub_main",
                                "kind": "document",
                                "mime": "application/epub+zip",
                                "download_url": "https://example.com/atlantic.2026.03.02.epub",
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

    monkeypatch.setattr(
        subscription_service,
        "_get_builtin_discover_source_detail",
        fake_builtin_detail,
    )
    monkeypatch.setattr(subscription_service, "_fetch_json", fake_fetch_json)

    create_resp = await client.post("/api/subscriptions", json={"source_id": source_id})
    assert create_resp.status_code == 200
    subscription_id = create_resp.json()["subscription"]["subscription_id"]

    refresh_resp = await client.post(f"/api/subscriptions/{subscription_id}/refresh")
    assert refresh_resp.status_code == 200

    shelf_resp = await client.get(f"/api/subscriptions/{subscription_id}/shelf")
    assert shelf_resp.status_code == 200
    item_db_id = shelf_resp.json()["items"][0]["item_db_id"]

    open_resp = await client.post(
        f"/api/shelf/items/{item_db_id}/open",
        json={"mode": "reading"},
    )
    assert open_resp.status_code == 400
    assert open_resp.json()["detail"] == "Item is not downloaded yet"


@pytest.mark.asyncio
async def test_local_reading_shelf_includes_mobi_only_calibre_book(
    client, monkeypatch, tmp_path
):
    from app.services.content.subscription import source_subscription_refresh as refresh_ops
    from app.services.content.reading.local_book_library import LocalBookFormat, LocalBookRecord

    monkeypatch.setattr(refresh_ops.settings, "EBOOK_CONVERT_BINARY", "ebook-convert")

    mobi = tmp_path / "mobi" / "Don Norman" / "Book (84)" / "Book.mobi"
    mobi.parent.mkdir(parents=True, exist_ok=True)
    mobi.write_bytes(b"mobi")
    cover = mobi.parent / "cover.jpg"
    cover.write_bytes(b"cover-bytes")

    def fake_scan(_root):
        return [
            LocalBookRecord(
                id="local-book-don-norman",
                root=tmp_path,
                folder=mobi.parent,
                title="The Design of Everyday Things",
                author="Don Norman",
                language="eng",
                formats=(LocalBookFormat("mobi", mobi, mobi.stat().st_size),),
                primary_format="mobi",
                primary_path=mobi,
                cover_path=cover,
                metadata_path=mobi.parent / "metadata.opf",
                status="needs_conversion",
            )
        ]

    monkeypatch.setattr(refresh_ops, "scan_local_book_library", fake_scan)

    subscription_id = await _refresh_local_reading_subscription(client)

    shelf_resp = await client.get(
        f"/api/subscriptions/{subscription_id}/shelf?include_cover=true"
    )

    assert shelf_resp.status_code == 200
    [item] = shelf_resp.json()["items"]
    assert item["title"] == "The Design of Everyday Things"
    assert item["item_id"] == "local-book-don-norman"
    assert "MOBI" in item["summary"]
    assert "conversion" in item["summary"].lower()
    assert item["mode_capabilities"]["reading"] == "derivable"
    assert item["cover_url"] == (
        "/api/content/asset?source_id=local-book:local-book-don-norman:0&path=cover"
    )
    second_refresh_resp = await client.post(
        f"/api/subscriptions/{subscription_id}/refresh"
    )
    assert second_refresh_resp.status_code == 200
    assert second_refresh_resp.json()["changed"] == 0


@pytest.mark.asyncio
async def test_local_reading_shelf_does_not_convert_mobi_for_cover_hydration(
    client, monkeypatch, tmp_path
):
    from app.services.content.reading import local_book_metadata_service as metadata_ops
    from app.services.content.subscription import source_subscription_refresh as refresh_ops
    from app.services.content.reading.local_book_library import LocalBookFormat, LocalBookRecord

    paths = SimpleNamespace(
        local_books=tmp_path / "library" / "books",
        downloaded_reading=tmp_path / "downloads" / "reading",
        converted_epub_cache=tmp_path / "cache" / "converted-epub",
    )
    mobi = paths.local_books / "Don Norman" / "Book (84)" / "Book.mobi"
    mobi.parent.mkdir(parents=True, exist_ok=True)
    mobi.write_bytes(b"mobi")

    def fake_scan(_root):
        return [
            LocalBookRecord(
                id="local-book-converted-cover",
                root=paths.local_books,
                folder=mobi.parent,
                title="The Design of Everyday Things",
                author="Don Norman",
                language="eng",
                formats=(LocalBookFormat("mobi", mobi, mobi.stat().st_size),),
                primary_format="mobi",
                primary_path=mobi,
                cover_path=None,
                metadata_path=None,
                status="needs_conversion",
            )
        ]

    conversion_calls = []

    def fail_ensure(record, **_kwargs):
        conversion_calls.append(record.id)
        raise AssertionError("shelf refresh must not convert local books")

    monkeypatch.setattr(refresh_ops, "content_paths", paths)
    monkeypatch.setattr(refresh_ops, "scan_local_book_library", fake_scan)
    monkeypatch.setattr(metadata_ops, "ensure_local_book_epub", fail_ensure)

    subscription_id = await _refresh_local_reading_subscription(client)
    shelf_resp = await client.get(
        f"/api/subscriptions/{subscription_id}/shelf?include_cover=true"
    )

    assert shelf_resp.status_code == 200
    [item] = shelf_resp.json()["items"]
    assert item["cover_url"] is None
    assert item["mode_capabilities"]["reading"] == "derivable"
    assert item["mode_capabilities"]["sentence_study"] == "derivable"
    assert conversion_calls == []


@pytest.mark.asyncio
async def test_local_reading_shelf_reuses_cached_epub_without_reconversion(
    client, monkeypatch, tmp_path
):
    from app.services.content.reading import local_book_cover_service
    from app.services.content.reading import local_book_metadata_service as metadata_ops
    from app.services.content.subscription import source_subscription_refresh as refresh_ops
    from app.services.content.reading.local_book_cache_names import build_local_book_cache_path
    from app.services.content.reading.local_book_library import LocalBookFormat, LocalBookRecord

    paths = SimpleNamespace(
        local_books=tmp_path / "library" / "books",
        downloaded_reading=tmp_path / "downloads" / "reading",
        converted_epub_cache=tmp_path / "cache" / "converted-epub",
    )
    mobi = paths.local_books / "Don Norman" / "Book (84)" / "Book.mobi"
    mobi.parent.mkdir(parents=True, exist_ok=True)
    mobi.write_bytes(b"mobi")

    record = LocalBookRecord(
        id="local-book-cache-reuse",
        root=paths.local_books,
        folder=mobi.parent,
        title="The Design of Everyday Things",
        author="Don Norman",
        language="eng",
        formats=(LocalBookFormat("mobi", mobi, mobi.stat().st_size),),
        primary_format="mobi",
        primary_path=mobi,
        cover_path=None,
        metadata_path=None,
        status="needs_conversion",
    )
    _write_epub_cover_fixture(
        build_local_book_cache_path(record, paths.converted_epub_cache)
    )

    def fake_scan(_root):
        return [record]

    conversion_calls = []

    def fail_ensure(record, **_kwargs):
        conversion_calls.append(record.id)
        raise AssertionError("cached EPUB should skip converter")

    monkeypatch.setattr(refresh_ops, "content_paths", paths)
    monkeypatch.setattr(local_book_cover_service, "content_paths", paths)
    monkeypatch.setattr(refresh_ops, "scan_local_book_library", fake_scan)
    monkeypatch.setattr(metadata_ops, "ensure_local_book_epub", fail_ensure)

    subscription_id = await _refresh_local_reading_subscription(client)

    first_resp = await client.get(
        f"/api/subscriptions/{subscription_id}/shelf?include_cover=true"
    )
    second_resp = await client.get(
        f"/api/subscriptions/{subscription_id}/shelf?include_cover=true"
    )

    assert first_resp.status_code == 200
    assert second_resp.status_code == 200
    [item] = first_resp.json()["items"]
    assert item["cover_url"] == (
        "/api/content/asset?source_id=local-book:local-book-cache-reuse:0&path=cover"
    )
    assert item["mode_capabilities"]["reading"] == "native"
    assert conversion_calls == []


@pytest.mark.asyncio
async def test_local_reading_shelf_persists_metadata_status_when_converter_missing(
    client, db_session, monkeypatch, tmp_path
):
    from app.services.content.reading import book_conversion_service
    from app.services.content.reading import local_book_cover_service
    from app.services.content.reading import local_book_metadata_service as metadata_ops
    from app.services.content.subscription import source_subscription_refresh as refresh_ops
    from app.services.content.reading.book_conversion_service import BookConversionError
    from app.services.content.reading.local_book_library import LocalBookFormat, LocalBookRecord

    paths = SimpleNamespace(
        local_books=tmp_path / "library" / "books",
        downloaded_reading=tmp_path / "downloads" / "reading",
        converted_epub_cache=tmp_path / "cache" / "converted-epub",
    )
    azw3 = paths.local_books / "Magazine" / "Issue.azw3"
    azw3.parent.mkdir(parents=True, exist_ok=True)
    azw3.write_bytes(b"azw3")

    def fake_scan(_root):
        return [
            LocalBookRecord(
                id="local-book-needs-tool",
                root=paths.local_books,
                folder=azw3.parent,
                title="Converted Later",
                author=None,
                language="eng",
                formats=(LocalBookFormat("azw3", azw3, azw3.stat().st_size),),
                primary_format="azw3",
                primary_path=azw3,
                cover_path=None,
                metadata_path=None,
                status="needs_conversion",
            )
        ]

    def fake_ensure(_record, **_kwargs):
        raise BookConversionError(
            "ebook-convert is required to convert MOBI/AZW/AZW3 local books to EPUB."
        )

    monkeypatch.setattr(refresh_ops, "content_paths", paths)
    monkeypatch.setattr(refresh_ops.settings, "EBOOK_CONVERT_BINARY", "")
    monkeypatch.setattr(local_book_cover_service, "content_paths", paths)
    monkeypatch.setattr(book_conversion_service.shutil, "which", lambda _name: None)
    monkeypatch.setattr(refresh_ops, "scan_local_book_library", fake_scan)
    monkeypatch.setattr(metadata_ops, "ensure_local_book_epub", fake_ensure)

    subscription_id = await _refresh_local_reading_subscription(client)
    shelf_resp = await client.get(
        f"/api/subscriptions/{subscription_id}/shelf?include_cover=true"
    )

    assert shelf_resp.status_code == 200
    stmt = select(SourceItem).where(SourceItem.item_id == "local-book-needs-tool")
    result = await db_session.execute(stmt)
    source_item = result.scalar_one()
    detail = source_item.detail_json
    assert detail["metadata_status"] == "needs_tool"
    assert "ebook-convert" in detail["metadata_message"]
    [item] = shelf_resp.json()["items"]
    assert item["mode_capabilities"]["reading"] == "unsupported"
    assert item["mode_capabilities"]["sentence_study"] == "unsupported"


@pytest.mark.asyncio
async def test_local_reading_shelf_refresh_preserves_content_index_status(
    client, db_session, monkeypatch, tmp_path
):
    from app.services.content.subscription import source_subscription_refresh as refresh_ops
    from app.services.content.reading.local_book_library import LocalBookFormat, LocalBookRecord

    azw3 = tmp_path / "library" / "books" / "Dragon Ball" / "Volume 1.azw3"
    azw3.parent.mkdir(parents=True, exist_ok=True)
    azw3.write_bytes(b"azw3")

    def fake_scan(_root):
        return [
            LocalBookRecord(
                id="local-book-dragon-ball",
                root=tmp_path,
                folder=azw3.parent,
                title="Dragon Ball Volume 1",
                author="Akira Toriyama",
                language="zho",
                formats=(LocalBookFormat("azw3", azw3, azw3.stat().st_size),),
                primary_format="azw3",
                primary_path=azw3,
                cover_path=None,
                metadata_path=None,
                status="needs_conversion",
            )
        ]

    monkeypatch.setattr(refresh_ops, "scan_local_book_library", fake_scan)
    monkeypatch.setattr(
        refresh_ops,
        "enrich_local_book_metadata",
        lambda *_args, **_kwargs: SimpleNamespace(
            cover_url=None,
            epub_filename=None,
            metadata_status="ready",
            metadata_message=None,
        ),
    )

    subscription_id = await _refresh_local_reading_subscription(client)
    first_resp = await client.get(f"/api/subscriptions/{subscription_id}/shelf")
    assert first_resp.status_code == 200

    stmt = select(SourceItem).where(SourceItem.item_id == "local-book-dragon-ball")
    result = await db_session.execute(stmt)
    source_item = result.scalar_one()
    detail = dict(source_item.detail_json)
    detail.update(
        {
            "index_status": "failed",
            "index_error": "ebook-convert failed: DRMError",
            "indexed_at": "2026-05-16T00:00:00+00:00",
        }
    )
    source_item.detail_json = detail
    await db_session.commit()

    refresh_resp = await client.post(f"/api/subscriptions/{subscription_id}/refresh")
    assert refresh_resp.status_code == 200

    result = await db_session.execute(stmt)
    refreshed_item = result.scalar_one()
    assert refreshed_item.detail_json["index_status"] == "failed"
    assert refreshed_item.detail_json["index_error"] == "ebook-convert failed: DRMError"
    assert refreshed_item.detail_json["indexed_at"] == "2026-05-16T00:00:00+00:00"


@pytest.mark.asyncio
async def test_open_mobi_local_book_materializes_epub_before_reading(
    client, monkeypatch, tmp_path
):
    from app.services.content.reading import local_book_cover_service
    from app.services.content.reading import local_book_metadata_service as metadata_ops
    from app.services.content.subscription import source_subscription_refresh as refresh_ops
    from app.services.content.subscription import source_subscription_service as service
    from app.services.content.reading.book_conversion_service import BookConversionError
    from app.services.content.reading.local_book_library import LocalBookFormat, LocalBookRecord

    monkeypatch.setattr(refresh_ops.settings, "EBOOK_CONVERT_BINARY", "ebook-convert")

    fake_paths = SimpleNamespace(
        local_books=tmp_path / "library" / "books",
        downloaded_reading=tmp_path / "downloads" / "reading",
        converted_epub_cache=tmp_path / "cache" / "converted-epub",
    )
    monkeypatch.setattr(refresh_ops, "content_paths", fake_paths)
    monkeypatch.setattr(local_book_cover_service, "content_paths", fake_paths)

    mobi = fake_paths.local_books / "Don Norman" / "Book (84)" / "Book.mobi"
    mobi.parent.mkdir(parents=True, exist_ok=True)
    mobi.write_bytes(b"mobi")
    cover = mobi.parent / "cover.jpg"
    cover.write_bytes(b"cover-bytes")

    monkeypatch.setattr(
        refresh_ops,
        "scan_local_book_library",
        lambda _root: [
            LocalBookRecord(
                id="local-book-don-norman",
                root=tmp_path,
                folder=mobi.parent,
                title="The Design of Everyday Things",
                author="Don Norman",
                language="eng",
                formats=(LocalBookFormat("mobi", mobi, mobi.stat().st_size),),
                primary_format="mobi",
                primary_path=mobi,
                cover_path=cover,
                metadata_path=None,
                status="needs_conversion",
            )
        ],
    )

    def fake_refresh_materialize(_record, **_kwargs):
        raise BookConversionError("ebook-convert is required for this test")

    monkeypatch.setattr(metadata_ops, "ensure_local_book_epub", fake_refresh_materialize)

    async def fake_materialize(*, db, item, **_kwargs):
        _ = db
        assert item.item_id == "local-book-don-norman"
        return "local-cache/local-book-don-norman.epub"

    monkeypatch.setattr(service, "materialize_local_book_epub", fake_materialize)

    subscription_id = await _refresh_local_reading_subscription(client)
    shelf_resp = await client.get(f"/api/subscriptions/{subscription_id}/shelf")
    item_db_id = shelf_resp.json()["items"][0]["item_db_id"]

    open_resp = await client.post(
        f"/api/shelf/items/{item_db_id}/open",
        json={"mode": "reading"},
    )

    assert open_resp.status_code == 200
    assert (
        open_resp.json()["query"]["book_id"]
        == "local-cache/local-book-don-norman.epub"
    )


@pytest.mark.asyncio
async def test_open_local_book_conversion_failure_persists_index_problem(
    client, db_session, monkeypatch, tmp_path
):
    from app.services.content.subscription import source_subscription_refresh as refresh_ops
    from app.services.content.subscription import source_subscription_service as service
    from app.services.content.reading.book_conversion_service import BookConversionError
    from app.services.content.reading.local_book_library import LocalBookFormat, LocalBookRecord

    monkeypatch.setattr(refresh_ops.settings, "EBOOK_CONVERT_BINARY", "ebook-convert")

    fake_paths = SimpleNamespace(
        local_books=tmp_path / "library" / "books",
        downloaded_reading=tmp_path / "downloads" / "reading",
        converted_epub_cache=tmp_path / "cache" / "converted-epub",
    )
    monkeypatch.setattr(refresh_ops, "content_paths", fake_paths)
    monkeypatch.setattr(service, "content_paths", fake_paths)

    azw3 = fake_paths.local_books / "DRM" / "Book.azw3"
    azw3.parent.mkdir(parents=True, exist_ok=True)
    azw3.write_bytes(b"azw3")

    monkeypatch.setattr(
        refresh_ops,
        "scan_local_book_library",
        lambda _root: [
            LocalBookRecord(
                id="local-book-drm",
                root=fake_paths.local_books,
                folder=azw3.parent,
                title="DRM Book",
                author=None,
                language="eng",
                formats=(LocalBookFormat("azw3", azw3, azw3.stat().st_size),),
                primary_format="azw3",
                primary_path=azw3,
                cover_path=None,
                metadata_path=None,
                status="needs_conversion",
            )
        ],
    )

    def fail_conversion(_record, **_kwargs):
        raise BookConversionError("ebook-convert failed: DRMError")

    monkeypatch.setattr(service, "ensure_local_book_epub", fail_conversion)

    subscription_id = await _refresh_local_reading_subscription(client)
    shelf_resp = await client.get(f"/api/subscriptions/{subscription_id}/shelf")
    item_db_id = shelf_resp.json()["items"][0]["item_db_id"]

    open_resp = await client.post(
        f"/api/shelf/items/{item_db_id}/open",
        json={"mode": "reading"},
    )

    assert open_resp.status_code == 400
    result = await db_session.execute(
        select(SourceItem).where(SourceItem.item_id == "local-book-drm")
    )
    source_item = result.scalar_one()
    assert source_item.detail_json["index_status"] == "failed"
    assert source_item.detail_json["index_error"] == "ebook-convert failed: DRMError"
    assert source_item.detail_json["metadata_status"] == "failed"
    assert source_item.detail_json["metadata_message"] == (
        "ebook-convert failed: DRMError"
    )


@pytest.mark.asyncio
async def test_open_local_book_with_existing_epub_filename_skips_materialization(
    client, db_session, monkeypatch, tmp_path
):
    source = subscription_service.ContentSource(
        source_id="local-existing-epub-source",
        source_type="reading",
        title="Local Existing EPUB",
        detail_json={},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()

    subscription = subscription_service.UserSourceSubscription(
        user_id="default_user",
        source_db_id=source.id,
        status="active",
        pinned=False,
    )
    db_session.add(subscription)
    await db_session.flush()

    mobi = tmp_path / "Book.mobi"
    mobi.write_bytes(b"mobi")
    source_item = SourceItem(
        source_db_id=source.id,
        item_id="local-book-existing-epub",
        title="Existing EPUB Local Book",
        item_type="book",
        status="active",
        capabilities_json={"reading": "derivable"},
        detail_json={
            "local_book_id": "local-book-existing-epub",
            "source_path": str(mobi),
            "source_format": "mobi",
            "epub_filename": "local-cache/local-book-existing-epub.epub",
        },
        resources_json={},
    )
    db_session.add(source_item)
    await db_session.commit()

    async def fail_materialize(**_kwargs):
        raise AssertionError("existing epub_filename should skip materialization")

    monkeypatch.setattr(
        subscription_service,
        "materialize_local_book_epub",
        fail_materialize,
    )

    open_resp = await client.post(
        f"/api/shelf/items/{source_item.id}/open",
        json={"mode": "reading"},
    )

    assert open_resp.status_code == 200
    assert open_resp.json()["query"]["book_id"] == (
        "local-cache/local-book-existing-epub.epub"
    )


@pytest.mark.asyncio
async def test_open_local_epub_item_does_not_require_download(
    client, monkeypatch, tmp_path
):
    from app.services.content.subscription import source_subscription_refresh as refresh_ops
    from app.services.content.reading.local_book_library import LocalBookFormat, LocalBookRecord

    fake_paths = SimpleNamespace(
        local_books=tmp_path / "library" / "books",
        downloaded_reading=tmp_path / "downloads" / "reading",
        converted_epub_cache=tmp_path / "cache" / "converted-epub",
    )
    monkeypatch.setattr(refresh_ops, "content_paths", fake_paths)

    epub = fake_paths.local_books / "test-book.epub"
    epub.parent.mkdir(parents=True, exist_ok=True)
    epub.write_bytes(b"epub")

    def fake_scan(_root):
        return [
            LocalBookRecord(
                id="local-book-test",
                root=tmp_path,
                folder=epub.parent,
                title="Local Test Book",
                author=None,
                language=None,
                formats=(LocalBookFormat("epub", epub, epub.stat().st_size),),
                primary_format="epub",
                primary_path=epub,
                cover_path=None,
                metadata_path=None,
                status="ready",
            )
        ]

    monkeypatch.setattr(refresh_ops, "scan_local_book_library", fake_scan)

    async def fake_materialize(*, db, item, **_kwargs):
        _ = db
        assert item.item_id == "local-book-test"
        return "local-cache/local-book-test.epub"

    monkeypatch.setattr(
        subscription_service,
        "materialize_local_book_epub",
        fake_materialize,
    )

    subscription_id = await _refresh_local_reading_subscription(client)
    shelf_resp = await client.get(f"/api/subscriptions/{subscription_id}/shelf")
    assert shelf_resp.status_code == 200
    item_db_id = shelf_resp.json()["items"][0]["item_db_id"]

    open_resp = await client.post(
        f"/api/shelf/items/{item_db_id}/open",
        json={"mode": "reading"},
    )
    assert open_resp.status_code == 200
    assert open_resp.json()["path"] == "/reading"
    assert open_resp.json()["query"]["book_id"] == "local-cache/local-book-test.epub"
