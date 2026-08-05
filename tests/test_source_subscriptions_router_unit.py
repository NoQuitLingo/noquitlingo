import pytest

from app.models.orm import ContentSource, SourceItem
from app.services.content.subscription import source_subscription_service


@pytest.mark.asyncio
async def test_discover_source_detail_endpoint_removed(client):
    source_id = "awesome-english-ebooks-01_economist"
    response = await client.get(f"/api/discover/sources/{source_id}")

    assert response.status_code == 404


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
                detail_json={
                    "library_root_kind": "folder",
                    "library_folder_key": "自建/英语",
                    "library_rel_path": "自建/英语/local-book.epub",
                    "original_parent_dirs": ["自建", "英语"],
                },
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
    assert payload["sources"][0]["items"][0]["library_folder"] == {
        "root_kind": "folder",
        "folder_key": "自建/英语",
        "rel_path": "自建/英语/local-book.epub",
        "parent_dirs": ["自建", "英语"],
    }


@pytest.mark.asyncio
async def test_local_source_library_route_searches_before_paginating(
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
    db_session.add(local_source)
    await db_session.flush()
    db_session.add_all(
        [
            SourceItem(
                source_db_id=local_source.id,
                item_id="unrelated",
                title="Unrelated Book",
                item_type="book",
                status="active",
                capabilities_json={"reading": "native"},
            ),
            SourceItem(
                source_db_id=local_source.id,
                item_id="course-101-one",
                title="Course 101 One",
                item_type="book",
                status="active",
                capabilities_json={"reading": "native"},
            ),
            SourceItem(
                source_db_id=local_source.id,
                item_id="course-101-two",
                title="Course 101 Two",
                item_type="book",
                status="active",
                capabilities_json={"reading": "native"},
            ),
        ]
    )
    await db_session.flush()

    response = await client.get(
        "/api/content/local-source-library"
        "?source_id=builtin%3Areading%3Alocal"
        "&search_query=101&items_limit=36&items_offset=0"
    )

    assert response.status_code == 200
    source = response.json()["sources"][0]
    assert [item["item_id"] for item in source["items"]] == [
        "course-101-two",
        "course-101-one",
    ]
    assert source["item_count"] == 2
    assert source["has_more_items"] is False


@pytest.mark.asyncio
async def test_local_source_library_route_returns_collapsed_library_collections(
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
    db_session.add(local_source)
    await db_session.flush()

    series_root = (
        "AliYunPanDownload/文件/来自分享/Magic Tree House 神奇树屋01-55（MOBI+PDF+MP3）"
    )
    db_session.add_all(
        [
            SourceItem(
                source_db_id=local_source.id,
                item_id="mth-01",
                title="01 Dinosaurs Before Dark",
                item_type="book",
                status="active",
                capabilities_json={"reading": "native"},
                detail_json={
                    "library_root_kind": "folder",
                    "library_folder_key": f"{series_root}/01 Dinosaurs Before Dark",
                    "library_rel_path": f"{series_root}/01 Dinosaurs Before Dark/book.epub",
                    "original_parent_dirs": [
                        *series_root.split("/"),
                        "01 Dinosaurs Before Dark",
                    ],
                },
            ),
            SourceItem(
                source_db_id=local_source.id,
                item_id="mth-02",
                title="02 The Knight at Dawn",
                item_type="book",
                status="active",
                capabilities_json={"reading": "native"},
                detail_json={
                    "library_root_kind": "folder",
                    "library_folder_key": f"{series_root}/02 The Knight at Dawn",
                    "library_rel_path": f"{series_root}/02 The Knight at Dawn/book.epub",
                    "original_parent_dirs": [
                        *series_root.split("/"),
                        "02 The Knight at Dawn",
                    ],
                },
            ),
            SourceItem(
                source_db_id=local_source.id,
                item_id="standalone",
                title="Standalone Book",
                item_type="book",
                status="active",
                capabilities_json={"reading": "native"},
                detail_json={
                    "library_root_kind": "folder",
                    "library_folder_key": "自建/英语",
                    "library_rel_path": "自建/英语/standalone.epub",
                    "original_parent_dirs": ["自建", "英语"],
                },
            ),
        ]
    )
    await db_session.flush()

    response = await client.get("/api/content/local-source-library")

    assert response.status_code == 200
    source = response.json()["sources"][0]
    magic_tree_house = next(
        collection
        for collection in source["library_collections"]
        if collection["title"] == "Magic Tree House 神奇树屋01-55（MOBI+PDF+MP3）"
    )
    assert magic_tree_house["origin"] == "fallback"
    assert magic_tree_house["item_count"] == 2
    assert magic_tree_house["match_rules"] == {
        "folder_keys": [],
        "folder_prefixes": [series_root],
        "item_ids": [],
    }
    assert magic_tree_house["pinned_home"] is False


@pytest.mark.asyncio
async def test_local_source_library_route_returns_item_index_status(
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
    db_session.add(local_source)
    await db_session.flush()
    db_session.add(
        SourceItem(
            source_db_id=local_source.id,
            item_id="local-book",
            title="Local Book",
            item_type="book",
            status="active",
            capabilities_json={"reading": "native", "sentence_study": "native"},
            detail_json={
                "index_status": "indexing",
                "index_error": "still working",
                "indexed_units": 12,
                "source_format": "azw3",
            },
        )
    )
    await db_session.flush()

    response = await client.get("/api/content/local-source-library")

    assert response.status_code == 200
    item = response.json()["sources"][0]["items"][0]
    assert item["index_status"] == "indexing"
    assert item["index_error"] == "still working"
    assert item["indexed_units"] == 12
    assert item["source_format"] == "azw3"


@pytest.mark.asyncio
async def test_open_reading_item_rejects_books_that_are_still_indexing(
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
    db_session.add(local_source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=local_source.id,
        item_id="local-book",
        title="Local Book",
        item_type="book",
        status="active",
        capabilities_json={"reading": "native", "sentence_study": "native"},
        detail_json={
            "epub_filename": "local-cache/local-book.epub",
            "index_status": "indexing",
        },
    )
    db_session.add(item)
    await db_session.flush()

    response = await client.post(
        f"/api/shelf/items/{item.id}/open",
        json={"mode": "reading"},
    )

    assert response.status_code == 400
    assert "still being indexed" in response.json()["detail"]


@pytest.mark.asyncio
async def test_open_reading_item_rejects_failed_local_books(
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
    db_session.add(local_source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=local_source.id,
        item_id="drm-book",
        title="DRM Book",
        item_type="book",
        status="active",
        capabilities_json={"reading": "native", "sentence_study": "native"},
        detail_json={
            "epub_filename": "local-cache/drm-book.epub",
            "index_status": "failed",
            "index_error": "ebook-convert failed: DRMError",
        },
    )
    db_session.add(item)
    await db_session.flush()

    response = await client.post(
        f"/api/shelf/items/{item.id}/open",
        json={"mode": "reading"},
    )

    assert response.status_code == 400
    assert "couldn't be indexed" in response.json()["detail"]


@pytest.mark.asyncio
async def test_open_reading_item_allows_too_large_local_books(
    client,
    db_session,
    monkeypatch,
):
    local_source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(local_source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=local_source.id,
        item_id="large-book",
        title="Large Book",
        item_type="book",
        status="active",
        capabilities_json={"reading": "native", "sentence_study": "native"},
        detail_json={
            "local_book_id": "large-book",
            "source_format": "epub",
            "epub_filename": "local-cache/large-book.epub",
            "index_status": "too_many_units",
        },
    )
    db_session.add(item)
    await db_session.flush()

    async def fake_materialize_local_book_epub(*_args, **_kwargs):
        return "local-cache/large-book.epub"

    monkeypatch.setattr(
        source_subscription_service,
        "materialize_local_book_epub",
        fake_materialize_local_book_epub,
    )

    response = await client.post(
        f"/api/shelf/items/{item.id}/open",
        json={"mode": "reading"},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["path"] == "/reading"
    assert payload["query"] == {"book_id": "local-cache/large-book.epub"}


@pytest.mark.asyncio
async def test_open_sentence_study_rejects_too_large_local_books(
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
    db_session.add(local_source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=local_source.id,
        item_id="large-book",
        title="Large Book",
        item_type="book",
        status="active",
        capabilities_json={"reading": "native", "sentence_study": "native"},
        detail_json={
            "local_book_id": "large-book",
            "source_format": "epub",
            "epub_filename": "local-cache/large-book.epub",
            "index_status": "too_many_units",
        },
    )
    db_session.add(item)
    await db_session.flush()

    response = await client.post(
        f"/api/shelf/items/{item.id}/open",
        json={"mode": "sentence_study"},
    )

    assert response.status_code == 400
    assert "too large" in response.json()["detail"]


@pytest.mark.asyncio
async def test_open_reading_item_allows_failed_remote_index_when_downloaded(
    client,
    db_session,
):
    remote_source = ContentSource(
        source_id="remote-reading",
        source_type="reading",
        title="Remote Reading",
        detail_json={"provider": "builtin"},
        status="active",
    )
    db_session.add(remote_source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=remote_source.id,
        item_id="remote-book.epub",
        title="Remote Book",
        item_type="book",
        status="active",
        capabilities_json={"reading": "native", "sentence_study": "native"},
        detail_json={
            "filename": "remote-book.epub",
            "index_status": "failed",
            "index_error": "Parse failed",
        },
    )
    db_session.add(item)
    await db_session.flush()
    from app.models.orm import DownloadRecord

    db_session.add(
        DownloadRecord(
            user_id="default_user",
            source_db_id=remote_source.id,
            item_db_id=item.id,
            mode="reading",
            storage_backend="server_fs",
            status="completed",
            progress_bytes=1,
            total_bytes=1,
        )
    )
    await db_session.flush()

    response = await client.post(
        f"/api/shelf/items/{item.id}/open",
        json={"mode": "reading"},
    )

    assert response.status_code == 200
    assert response.json()["path"] == "/reading"


@pytest.mark.asyncio
async def test_open_reading_item_rejects_unverifiable_local_cache(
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
    db_session.add(local_source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=local_source.id,
        item_id="legacy-book",
        title="Legacy Book",
        item_type="book",
        status="active",
        capabilities_json={"reading": "native", "sentence_study": "native"},
        detail_json={"epub_filename": "local-cache/legacy-book.epub"},
    )
    db_session.add(item)
    await db_session.flush()

    response = await client.post(
        f"/api/shelf/items/{item.id}/open",
        json={"mode": "reading"},
    )

    assert response.status_code == 400
    assert "cannot be verified" in response.json()["detail"]
