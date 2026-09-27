import pytest
from sqlalchemy import select

from app.models.orm import ContentSource, LibraryEntry, SourceItem
from app.services.content.subscription import source_subscription_service
from tests.helpers.session_factories import borrowed_session_factory


async def _include_items(db, *item_ids):
    ids = list(
        await db.scalars(select(SourceItem.id).where(SourceItem.item_id.in_(item_ids)))
    )
    assert len(ids) == len(item_ids)
    db.add_all(
        LibraryEntry(user_id="default_user", source_item_id=item_id) for item_id in ids
    )
    await db.flush()


def _instance_book_detail(item_id: str) -> dict[str, str]:
    return {"local_book_id": item_id, "source_format": "epub"}


@pytest.mark.asyncio
async def test_discover_source_detail_endpoint_removed(client):
    source_id = "awesome-english-ebooks-01_economist"
    response = await client.get(f"/api/discover/sources/{source_id}")

    assert response.status_code == 404


@pytest.mark.asyncio
async def test_content_source_summary_route_maps_invalid_collection_to_400(client):
    response = await client.get("/api/content/source-summary?collection=unknown")

    assert response.status_code == 400
    error = response.json()
    assert error == {
        "error": "request.invalid",
        "message": "The request could not be completed.",
        "params": {},
        "retryable": False,
        "request_id": error["request_id"],
    }
    assert error["request_id"]
    assert "Unsupported collection" not in response.text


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
                    **_instance_book_detail("local-book"),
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

    await _include_items(db_session, "local-book")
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
                detail_json=_instance_book_detail("unrelated"),
            ),
            SourceItem(
                source_db_id=local_source.id,
                item_id="course-101-one",
                title="Course 101 One",
                item_type="book",
                status="active",
                capabilities_json={"reading": "native"},
                detail_json=_instance_book_detail("course-101-one"),
            ),
            SourceItem(
                source_db_id=local_source.id,
                item_id="course-101-two",
                title="Course 101 Two",
                item_type="book",
                status="active",
                capabilities_json={"reading": "native"},
                detail_json=_instance_book_detail("course-101-two"),
            ),
        ]
    )
    await db_session.flush()

    await _include_items(db_session, "unrelated", "course-101-one", "course-101-two")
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

    exact_response = await client.get(
        "/api/content/local-source-library",
        params={
            "source_id": "builtin:reading:local",
            "item_id": "course-101-one",
            "items_limit": 1,
            "include_collections": False,
        },
    )

    assert exact_response.status_code == 200
    exact_source = exact_response.json()["sources"][0]
    assert [item["item_id"] for item in exact_source["items"]] == ["course-101-one"]
    assert exact_source["item_count"] == 1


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
                    **_instance_book_detail("mth-01"),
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
                    **_instance_book_detail("mth-02"),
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
                    **_instance_book_detail("standalone"),
                    "library_root_kind": "folder",
                    "library_folder_key": "自建/英语",
                    "library_rel_path": "自建/英语/standalone.epub",
                    "original_parent_dirs": ["自建", "英语"],
                },
            ),
        ]
    )
    await db_session.flush()

    await _include_items(db_session, "mth-01", "mth-02", "standalone")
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
                **_instance_book_detail("local-book"),
                "index_status": "indexing",
                "index_error": "still working",
                "indexed_units": 12,
                "source_format": "azw3",
            },
        )
    )
    await db_session.flush()

    await _include_items(db_session, "local-book")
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
            **_instance_book_detail("local-book"),
            "epub_filename": "local-cache/local-book.epub",
            "index_status": "indexing",
        },
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(LibraryEntry(user_id="default_user", source_item_id=item.id))
    await db_session.flush()

    response = await client.post(
        f"/api/shelf/items/{item.id}/open",
        json={"mode": "reading"},
    )

    assert response.status_code == 400
    error = response.json()
    assert error["error"] == "request.invalid"
    assert error["message"] == "The request could not be completed."
    assert "still being indexed" not in response.text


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
            **_instance_book_detail("drm-book"),
            "epub_filename": "local-cache/drm-book.epub",
            "index_status": "failed",
            "index_error": "ebook-convert failed: DRMError",
        },
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(LibraryEntry(user_id="default_user", source_item_id=item.id))
    await db_session.flush()

    response = await client.post(
        f"/api/shelf/items/{item.id}/open",
        json={"mode": "reading"},
    )

    assert response.status_code == 400
    error = response.json()
    assert error["error"] == "request.invalid"
    assert error["message"] == "The request could not be completed."
    assert "couldn't be indexed" not in response.text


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

    db_session.add(LibraryEntry(user_id="default_user", source_item_id=item.id))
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

    db_session.add(LibraryEntry(user_id="default_user", source_item_id=item.id))
    await db_session.flush()
    response = await client.post(
        f"/api/shelf/items/{item.id}/open",
        json={"mode": "sentence_study"},
    )

    assert response.status_code == 400
    error = response.json()
    assert error["error"] == "request.invalid"
    assert error["message"] == "The request could not be completed."
    assert "too large" not in response.text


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
    db_session.add(LibraryEntry(user_id="default_user", source_item_id=item.id))
    await db_session.flush()

    response = await client.post(
        f"/api/shelf/items/{item.id}/open",
        json={"mode": "reading"},
    )

    assert response.status_code == 404
    error = response.json()
    assert error["error"] == "resource.not_found"
    assert error["message"] == "The requested resource was not found."
    assert "Shelf item not found" not in response.text


@pytest.mark.asyncio
async def test_book_resolvers_require_entries_not_historical_owner_metadata(
    db_session,
    monkeypatch,
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Books",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="shared-book",
        title="Shared Book",
        item_type="book",
        status="active",
        capabilities_json={"reading": "native"},
        detail_json={
            "epub_filename": "local-cache/shared-book.epub",
            "local_book_id": "shared-book",
            "owner_user_id": "owner-user",
            "source_format": "epub",
        },
    )
    db_session.add(item)
    await db_session.flush()

    async def _materialize(_db, materialized_item, **_kwargs):
        assert materialized_item.item_db_id == item.id
        return "local-cache/shared-book.epub"

    monkeypatch.setattr(
        source_subscription_service,
        "materialize_local_book_epub_in_sessions",
        _materialize,
    )

    for user in ("owner-user", "other-user"):
        with pytest.raises(ValueError, match="Shelf item not found"):
            await source_subscription_service.get_source_item_for_user_or_raise(
                db_session, user, item.id
            )
        assert (
            await source_subscription_service.resolve_user_accessible_epub_filename(
                borrowed_session_factory(db_session), user, item.item_id
            )
            is None
        )
    db_session.add_all(
        [
            LibraryEntry(user_id=user, source_item_id=item.id)
            for user in ("owner-user", "other-user")
        ]
    )
    await db_session.flush()

    owner_item = await source_subscription_service.get_source_item_for_user_or_raise(
        db_session, "owner-user", item.id
    )
    other_item = await source_subscription_service.get_source_item_for_user_or_raise(
        db_session, "other-user", item.id
    )
    other_filename = (
        await source_subscription_service.resolve_user_accessible_epub_filename(
            borrowed_session_factory(db_session),
            "other-user",
            item.item_id,
        )
    )
    cover_item = (
        await source_subscription_service.get_accessible_local_book_source_item(
            db_session,
            user_id="other-user",
            local_book_id="shared-book",
        )
    )

    assert owner_item.id == other_item.id == item.id
    assert other_filename == "local-cache/shared-book.epub"
    assert cover_item is not None and cover_item.id == item.id


@pytest.mark.asyncio
async def test_plain_text_shelf_item_remains_owner_private(db_session):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Books",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="private-notes",
        title="Private Notes",
        item_type="book",
        status="active",
        capabilities_json={"reading": "native"},
        detail_json={
            "owner_user_id": "owner-user",
            "source_format": "plain_text",
        },
    )
    db_session.add(item)
    await db_session.flush()

    owner_item = await source_subscription_service.get_source_item_for_user_or_raise(
        db_session, "owner-user", item.id
    )
    assert owner_item.id == item.id
    with pytest.raises(ValueError, match="Shelf item not found"):
        await source_subscription_service.get_source_item_for_user_or_raise(
            db_session, "other-user", item.id
        )
