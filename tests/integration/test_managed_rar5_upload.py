# ruff: noqa: F811 -- shared SQLite/PostgreSQL × local/fake-S3 fixtures
"""Stored RAR5 intake qualifies existing RAR/CBR aliases, not a new format."""

import hashlib
from urllib.parse import quote

import pytest
from sqlalchemy import select

from app.models.content.content_orm import SourceItemUnit
from app.models.content.content_publication_orm import ContentPublicationResource
from app.models.content.content_upload_orm import ContentUploadAsset
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.library_commands import remove_imported_library_entry
from app.services.content_providers.comic.archive_tool import (
    ArchiveToolConfig,
    resolve_archive_tool,
)
from tests.helpers.comic_fixtures import write_stored_rar5_fixture
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_audiobook_upload import audio  # noqa: F401
from tests.integration.test_managed_comic_upload import (
    comic,  # noqa: F401
    finalize,
    receive,
)
from tests.test_comic_import import image_bytes
from tests.helpers.local_retention import assert_not_retained, assert_retained

pytestmark = pytest.mark.integration


@pytest.mark.asyncio
@pytest.mark.parametrize("extension", ["rar", "cbr"])
async def test_rar5_upload_prepares_private_pages_without_source_reads(
    comic, tmp_path, monkeypatch, extension
):
    if resolve_archive_tool(ArchiveToolConfig()) is None:
        pytest.skip("Real RAR5 preparation needs the runtime archive tool")
    audio, client = comic
    originals = {
        "漫画/10.png": image_bytes("green"),
        "漫画/2.png": image_bytes("blue"),
        "漫画/cover.png": image_bytes("red"),
    }
    source = write_stored_rar5_fixture(tmp_path / f"input.{extension}", originals)
    payload = source.read_bytes()
    source_sha256 = hashlib.sha256(payload).hexdigest()
    source.unlink()
    session_id = await receive(client, payload, name=f"private.{extension}")
    assert audio.budget.used_bytes == len(payload)
    # The shared helper drains real supervised native preparation, not a parser fake.
    result = await finalize(audio, client, session_id)
    assert result["status"] == "linked" and result["upload"]["status"] == "ready", (
        result
    )
    ready = result["upload"]
    assert ready["content_kind"] == "comic" and ready["format"] == extension
    assert not source.exists()
    assert audio.budget.used_bytes == 0 and not audio.store.session_ids()
    for root in (
        audio.store.incoming_root,
        audio.store.session_root,
        audio.store.work_root,
        audio.store.removed_root,
        audio.files.workspaces.root,
    ):
        assert not list(root.iterdir())
    assert audio.published and all(not path.exists() for path in audio.published)

    paths = [f"pages/{index}" for index in range(3)]
    async with audio.sessions() as db:
        asset = await db.get(ContentUploadAsset, ready["asset_id"])
        item = await get_source_item_content(db, ready["source_item_id"])
        unit = await db.scalar(
            select(SourceItemUnit).where(SourceItemUnit.source_item_id == item.id)
        )
        assert asset.storage_rel_path is None
        assert item.status == "active" and item.item_type == "comic_book"
        assert item.detail_json["storage_mode"] == "managed"
        assert item.checksum == f"sha256:{source_sha256}"
        assert unit.source_id == f"comic:{ready['item_id']}:0"
        source_id = unit.source_id
        resources = {
            resource.resource_key: resource
            for resource in await db.scalars(select(ContentPublicationResource))
        }
        for path in paths:
            assert resources[path].delivery_json == {"kind": "object"}
            assert resources[path].object_id != resources["source"].object_id
        assert len({resources[path].object_id for path in paths}) == 3
        assert resources["cover"].object_id == resources["pages/2"].object_id

    # Retain the source's SQL identity, but forbid archive bytes/materialization on
    # ordinary reads. Both adapters must use the prepared page objects instead.
    opened = []
    open_read = audio.files.storage.open_read

    def checked_open(receipt, **kwargs):
        assert audio.engine.pool.checkedout() == 0
        assert receipt.sha256 != source_sha256
        opened.append(receipt.sha256)
        return open_read(receipt, **kwargs)

    def forbidden(*args, **kwargs):
        raise AssertionError("prepared RAR5 readers must not materialize the source")

    monkeypatch.setattr(audio.files.storage, "open_read", checked_open)
    monkeypatch.setattr(audio.files, "materialize", forbidden)
    query = {"source_id": source_id, "document_revision": f"sha256:{source_sha256}"}
    response = await client.get("/api/content/bundle", params=query)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "private, no-store"
    bundle = response.json()
    assert bundle["id"] == source_id and bundle["source_type"] == "comic"
    metadata = bundle["metadata"]
    assert metadata["document_revision"] == query["document_revision"]
    assert metadata["page_count"] == 3
    assert metadata["cover_asset_path"] == "pages/2"
    refs = metadata["page_refs"]
    assert [page["asset_path"] for page in refs] == paths
    assert [page["index"] for page in refs] == [0, 1, 2]
    assert [page["page_id"] for page in refs] == [
        f"{source_id}#p{index}" for index in range(3)
    ]
    assert all(page["source_id"] == source_id for page in refs)
    assert all("locator" not in page and "entry_name" not in page for page in refs)
    assert all(name not in response.text for name in originals)
    assert f"private.{extension}" not in response.text
    blocks = [block for block in bundle["blocks"] if block["type"] == "image"]
    assert [block["image_path"] for block in blocks] == paths
    assert [block["page_index"] for block in blocks] == [0, 1, 2]
    assert [block["anchor_id"] for block in blocks] == [
        page["page_id"] for page in refs
    ]
    expected = [
        originals[name] for name in ("漫画/2.png", "漫画/10.png", "漫画/cover.png")
    ]
    for page, original in zip(refs, expected, strict=True):
        assert page["byte_size"] == len(original)
        assert page["media_type"] == "image/png"
        response = await client.get(
            "/api/content/asset", params={**query, "path": page["asset_path"]}
        )
        assert response.status_code == 200, response.text
        assert response.content == original
        assert response.headers["content-type"] == "image/png"
        digest = hashlib.sha256(original).hexdigest()
        assert_retained(
            response,
            key=(
                f"page-image/{quote(source_id, safe='')}/"
                f"{quote(page['asset_path'], safe='')}/{query['document_revision']}"
            ),
            revision=digest,
            etag=f'"{digest}"',
        )
    assert {hashlib.sha256(image).hexdigest() for image in expected} <= set(opened)

    before_denial = len(opened)
    for endpoint in ("/api/content/bundle", "/api/content/asset"):
        foreign = await client.get(
            endpoint, params={**query, "path": "pages/0"}, headers={"x-user": "bob"}
        )
        assert foreign.status_code == 404, foreign.text
        assert_not_retained(foreign)
    await remove_imported_library_entry(
        audio.sessions, user_id="alice", kind="comic", item_id=ready["item_id"]
    )
    for endpoint in ("/api/content/bundle", "/api/content/asset"):
        removed = await client.get(endpoint, params={**query, "path": "pages/0"})
        assert removed.status_code == 404, removed.text
        assert_not_retained(removed)
    assert len(opened) == before_denial
    assert not audio.files._readers and audio.files.read_cache._users == 0
