from types import SimpleNamespace

import pytest
from sqlalchemy import select

from app.models.core.local_sync_orm import DesktopLocalMutation
from app.models.orm import ContentSource, DownloadRecord, SourceItem
from app.services import desktop_local_mutation_service
from app.services.content.core.resource_paths import ContentResourcePaths
from app.services.content.subscription import source_subscription_downloads as download_ops
from app.services.content.subscription import source_subscription_service


async def _add_remote_reading_item(db_session, *, completed_download: bool = False):
    source = ContentSource(
        source_id="remote-reading:download-test",
        source_type="reading",
        title="Remote Reading",
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="remote-book.epub",
        title="Remote Book",
        item_type="book",
        status="active",
        capabilities_json={"reading": "native", "sentence_study": "native"},
        resources_json={
            "native": [
                {
                    "resource_id": "main",
                    "kind": "document",
                    "mime": "application/epub+zip",
                    "download_url": "https://example.com/remote-book.epub",
                    "size_bytes": 10,
                }
            ]
        },
    )
    db_session.add(item)
    await db_session.flush()
    if completed_download:
        db_session.add(
            DownloadRecord(
                user_id="default_user",
                source_db_id=source.id,
                item_db_id=item.id,
                mode="reading",
                storage_backend="server_fs",
                status="completed",
                progress_bytes=10,
                total_bytes=10,
            )
        )
    await db_session.commit()
    return item


@pytest.mark.asyncio
async def test_download_remote_reading_item_without_existing_download(
    client, db_session, monkeypatch, tmp_path
):
    paths = ContentResourcePaths.from_root(tmp_path / "content")
    monkeypatch.setattr(download_ops, "content_paths", paths)
    monkeypatch.setattr(
        source_subscription_service,
        "content_paths",
        SimpleNamespace(downloaded_reading=paths.downloaded_reading),
    )

    item = await _add_remote_reading_item(db_session)

    async def fake_download_native_resource(url, target_path):
        assert url == "https://example.com/remote-book.epub"
        target_path.parent.mkdir(parents=True, exist_ok=True)
        target_path.write_bytes(b"epub-bytes")
        return len(b"epub-bytes"), len(b"epub-bytes"), "etag-test"

    monkeypatch.setattr(
        source_subscription_service,
        "_download_native_resource",
        fake_download_native_resource,
    )

    response = await client.post(f"/api/shelf/items/{item.id}/download")

    assert response.status_code == 200
    payload = response.json()["download"]
    assert payload["item_db_id"] == item.id
    assert payload["mode"] == "reading"
    assert payload["status"] == "completed"
    assert payload["local_path"].replace("\\", "/").endswith("remote-book.epub")


@pytest.mark.asyncio
async def test_download_remote_reading_item_records_metadata_and_local_artifact_outbox(
    client, db_session, monkeypatch, tmp_path
):
    monkeypatch.setattr(
        desktop_local_mutation_service.settings,
        "LUMORALINGO_LOCAL_DATABASE_PATH",
        "local-test.sqlite",
    )
    paths = ContentResourcePaths.from_root(tmp_path / "content")
    monkeypatch.setattr(download_ops, "content_paths", paths)
    monkeypatch.setattr(
        source_subscription_service,
        "content_paths",
        SimpleNamespace(downloaded_reading=paths.downloaded_reading),
    )

    item = await _add_remote_reading_item(db_session)

    async def fake_download_native_resource(url, target_path):
        assert url == "https://example.com/remote-book.epub"
        target_path.parent.mkdir(parents=True, exist_ok=True)
        target_path.write_bytes(b"epub-bytes")
        return len(b"epub-bytes"), len(b"epub-bytes"), "etag-test"

    monkeypatch.setattr(
        source_subscription_service,
        "_download_native_resource",
        fake_download_native_resource,
    )

    response = await client.post(f"/api/shelf/items/{item.id}/download")

    assert response.status_code == 200
    download = response.json()["download"]
    result = await db_session.execute(
        select(DesktopLocalMutation).order_by(DesktopLocalMutation.id)
    )
    rows = result.scalars().all()
    assert [(row.mutation_class, row.entity_type, row.operation) for row in rows] == [
        ("metadata_only_resource", "native_download", "record"),
        ("local_only_artifact", "native_download_file", "cache_complete"),
    ]
    assert rows[0].payload_json["download_id"] == download["download_id"]
    assert rows[0].payload_json["body_upload_policy"] == "never_by_default"
    assert rows[1].payload_json["download_id"] == download["download_id"]
    assert rows[1].payload_json["bytes"] == len(b"epub-bytes")
    assert rows[1].payload_json["has_local_path"] is True
    assert "local_path" not in rows[1].payload_json


@pytest.mark.asyncio
async def test_retained_shelf_item_modes_open_and_prepare_routes(client, db_session):
    item = await _add_remote_reading_item(db_session, completed_download=True)

    modes_response = await client.get(f"/api/shelf/items/{item.id}/modes")
    assert modes_response.status_code == 200
    assert modes_response.json()["mode_capabilities"]["reading"] == "native"

    open_response = await client.post(
        f"/api/shelf/items/{item.id}/open",
        json={"mode": "reading"},
    )
    assert open_response.status_code == 200
    assert open_response.json()["path"] == "/reading"
    assert open_response.json()["query"] == {"book_id": "remote-book.epub"}

    prepare_response = await client.post(
        f"/api/shelf/items/{item.id}/prepare-mode",
        json={"mode": "podcast_intensive"},
    )
    assert prepare_response.status_code == 400


@pytest.mark.asyncio
async def test_download_management_routes_verify_and_delete(
    client, db_session, tmp_path
):
    item = await _add_remote_reading_item(db_session)
    local_path = tmp_path / "remote-book.epub"
    local_path.write_bytes(b"epub-bytes")
    record = DownloadRecord(
        user_id="default_user",
        source_db_id=item.source_db_id,
        item_db_id=item.id,
        mode="reading",
        storage_backend="server_fs",
        local_path=str(local_path),
        status="completed",
        progress_bytes=len(b"epub-bytes"),
        total_bytes=len(b"epub-bytes"),
    )
    db_session.add(record)
    await db_session.commit()
    await db_session.refresh(record)

    list_response = await client.get("/api/downloads")
    assert list_response.status_code == 200
    assert [item["download_id"] for item in list_response.json()["items"]] == [
        record.id
    ]

    get_response = await client.get(f"/api/downloads/{record.id}")
    assert get_response.status_code == 200
    assert get_response.json()["download"]["item_db_id"] == item.id

    verify_response = await client.post(f"/api/downloads/{record.id}/verify")
    assert verify_response.status_code == 200
    assert verify_response.json()["status"] == "completed"

    local_path.unlink()
    missing_response = await client.post(f"/api/downloads/{record.id}/verify")
    assert missing_response.status_code == 200
    assert missing_response.json()["status"] == "missing"

    delete_response = await client.delete(f"/api/downloads/{record.id}")
    assert delete_response.status_code == 200
    assert delete_response.json() == {"success": True}
