# ruff: noqa: F811 -- shared SQLite/PostgreSQL and local/fake-S3 fixtures
"""Operator fresh intake uses actual native preparation, SQL and product reads."""

import hashlib
import json

from httpx import ASGITransport, AsyncClient
import pytest
from sqlalchemy import func, select

from app.api.deps.auth import get_current_user_id, get_optional_current_user_id
from app.api.routers.content_interfaces import audiobook
from app.models.auth.user_orm import User
from app.services.core.source_id import parse_source_id
from app.models.content.content_orm import SourceItemUnit
from app.models.content.content_upload_orm import ContentUploadAsset
from app.models.content.library_entry_orm import LibraryEntry
from app.services.content.upload.bulk_import import (
    BulkImport,
    BulkImportError,
    BulkManifest,
)
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_managed_reading_upload import reading_upload  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app
from tests.test_epub_import_builder import image_book
from tests.test_comic_import import comic_input
from tests.test_audiobook_upload_session_unit import _pcm_wav_bytes

pytestmark = pytest.mark.integration


async def seed_owner(sessions):
    async with sessions() as db:
        user = User(
            email="bulk-owner@example.test", hashed_password="unused", is_active=True
        )
        db.add(user)
        await db.commit()
        return user.id


def manifest(owner, items):
    return BulkManifest.model_validate(
        {"version": 1, "owner_id": owner, "items": items}
    )


def item(kind, name, *, input_kind="file", files=None):
    return {
        "kind": kind,
        "name": name,
        "input_kind": input_kind,
        "files": files or [{"path": name, "relative_path": name}],
    }


@pytest.mark.asyncio
async def test_review_then_import_all_domains_and_preserve_sources(
    reading_upload, tmp_path
):
    module, files, sessions, store, provider = reading_upload
    owner = await seed_owner(sessions)
    root = tmp_path / "acquisition"
    root.mkdir()
    image_book(root / "book.epub")
    comic_input(root / "pages.cbz")
    (root / "audio.wav").write_bytes(_pcm_wav_bytes())
    before = {
        path.name: hashlib.sha256(path.read_bytes()).hexdigest()
        for path in root.iterdir()
    }
    selected = manifest(
        owner,
        [
            item("reading", "book.epub"),
            item("comic", "pages.cbz"),
            item("audiobook", "audio.wav"),
        ],
    )
    importer = BulkImport(module, files, sessions)
    review = await importer.run(root, selected)
    assert review["items"] == review["files"] == 3 and not review["results"]
    assert not provider.calls
    async with sessions() as db:
        assert (
            await db.scalar(select(func.count()).select_from(ContentUploadAsset)) == 0
        )
    result = await importer.run(
        root, selected, expected_fingerprint=review["fingerprint"]
    )
    assert result["complete"], result
    assert all(value["status"] == "ready" for value in result["results"])
    assert {
        path.name: hashlib.sha256(path.read_bytes()).hexdigest()
        for path in root.iterdir()
    } == before
    assert not list(store.incoming_root.iterdir())
    async with sessions() as db:
        entries = list(await db.scalars(select(LibraryEntry)))
        assert len(entries) == 3 and {value.user_id for value in entries} == {
            str(owner)
        }
        units = list(await db.scalars(select(SourceItemUnit)))
    app = product_app(module, files, sessions)
    app.include_router(audiobook.router)
    app.dependency_overrides[get_optional_current_user_id] = app.dependency_overrides[
        get_current_user_id
    ]
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        for unit in units:
            parsed = parse_source_id(unit.source_id)
            url = (
                f"/api/content/audiobook/{parsed.item_id}"
                if unit.source_type == "audiobook"
                else "/api/content/bundle"
            )
            response = await client.get(
                url,
                params={"source_id": unit.source_id},
                headers={"x-user": str(owner)},
            )
            assert response.status_code == 200, response.text
            foreign = await client.get(
                url,
                params={"source_id": unit.source_id},
                headers={"x-user": "other"},
            )
            assert foreign.status_code == 404
    # Another reviewed intake is explicit, not a background retry or discovery.
    repeated = await importer.run(
        root, selected, expected_fingerprint=review["fingerprint"]
    )
    assert repeated["complete"]
    assert [row["source_item_id"] for row in repeated["results"]] == [
        row["source_item_id"] for row in result["results"]
    ]


@pytest.mark.asyncio
async def test_inventory_or_owner_change_cannot_start_upload(reading_upload, tmp_path):
    module, files, sessions, _, provider = reading_upload
    owner = await seed_owner(sessions)
    image_book(tmp_path / "book.epub")
    selected = manifest(owner, [item("reading", "book.epub")])
    importer = BulkImport(module, files, sessions)
    review = await importer.run(tmp_path, selected)
    with (tmp_path / "book.epub").open("ab") as output:
        output.write(b"changed")
    with pytest.raises(BulkImportError, match="inventory_changed"):
        await importer.run(
            tmp_path, selected, expected_fingerprint=review["fingerprint"]
        )
    async with sessions() as db:
        user = await db.get(User, owner)
        user.is_active = False
        await db.commit()
    with pytest.raises(BulkImportError, match="owner_unavailable"):
        await importer.run(tmp_path, selected)
    assert not provider.calls
    async with sessions() as db:
        assert (
            await db.scalar(select(func.count()).select_from(ContentUploadAsset)) == 0
        )


@pytest.mark.asyncio
async def test_terminal_failure_stops_batch_without_next_intake(
    reading_upload, tmp_path
):
    module, files, sessions, _, _ = reading_upload
    owner = await seed_owner(sessions)
    (tmp_path / "bad.epub").write_bytes(b"not an EPUB")
    image_book(tmp_path / "next.epub")
    selected = manifest(
        owner, [item("reading", "bad.epub"), item("reading", "next.epub")]
    )
    importer = BulkImport(module, files, sessions)
    review = await importer.run(tmp_path, selected)
    result = await importer.run(
        tmp_path, selected, expected_fingerprint=review["fingerprint"]
    )
    assert not result["complete"] and len(result["results"]) == 1
    assert result["results"][0]["status"] == "failed"
    assert "bad.epub" not in json.dumps(result)
    async with sessions() as db:
        assert (
            await db.scalar(select(func.count()).select_from(ContentUploadAsset)) == 1
        )
