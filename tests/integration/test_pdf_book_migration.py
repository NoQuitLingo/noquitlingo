# ruff: noqa: F811 -- shared real SQL/byte fixture owners
"""Exact PDF relocation preserves indexed page/learning identity, not parser policy."""

from datetime import datetime, timezone

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import select, update

from app.models.auth.user_orm import User
from app.models.content.content_orm import SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import ContentPublication
from app.models.content.library_entry_orm import LibraryEntry
from app.models.learning.learning_orm import ContentProgress
from app.services.content.core import book_migration as module
from app.services.content.core.book_migration import (
    BookMigration,
    BookMigrationError,
    BookMigrationManifest,
)
from app.services.content.core.book_migration_journal import BookMigrationJournal
from app.services.content.core.content_payloads import (
    get_source_item_content,
    source_unit_content_options,
)
from app.services.content.core.library_entries import include_verified_item
from app.services.core.managed_storage import fingerprint
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_workspace import StorageWorkspaces
from tests.helpers.content_publications import publications  # noqa: F401
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_epub_relocation import preserved_rows
from tests.integration.test_managed_pdf_routes import product_app
from tests.test_pdf_import import pdf_input

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def pdf_book(publications, tmp_path):
    files, sessions, ids, _ = publications
    files.workspaces = StorageWorkspaces(
        tmp_path / "scratch",
        DiskBudget(tmp_path, total_bytes=4 * 1024**3, min_free_bytes=0),
        files.work,
    )
    source = pdf_input(tmp_path / "retained.pdf")
    identity = fingerprint(source)
    instant = datetime(2019, 2, 3, 4, 5, 6, tzinfo=timezone.utc)
    async with sessions.kw["bind"].begin() as connection:
        for table in (User.__table__, ContentProgress.__table__):
            await connection.run_sync(table.create)
    async with sessions() as db:
        db.add(
            User(id=1, email="pdf-migration@example.test", hashed_password="synthetic")
        )
        item = await db.get(SourceItem, ids[1])
        item.title = "Retained shelf title"
        item.checksum = "sha256:" + identity.sha256
        item.size_bytes = identity.size_bytes
        item.created_at = item.updated_at = instant
        item.detail_json = {
            "source_format": "pdf",
            "local_book_id": "stable-local-book",
            "filename": "retained-alias.pdf",
            "index_status": "indexed",
            "indexed_pdf_item_id": item.item_id,
            "indexed_pdf_revision": item.checksum,
            "page_count": 3,
            "pdf_unit_model_version": 1,
            "source_size_bytes": identity.size_bytes,
            "source_mtime_ns": source.stat().st_mtime_ns,
            "retained_private_control": [1, True],
        }
        source_id = f"pdf:{item.item_id}:0"
        db.add_all(
            [
                SourceItemUnit(
                    source_item_id=item.id,
                    source_id=source_id,
                    source_type="pdf",
                    unit_index=0,
                    title="Retained reader title",
                    progress_unit="page",
                    progress_total=3,
                    detail_json={
                        "document_revision": item.checksum,
                        "page_count": 3,
                        "pdf_unit_model_version": 1,
                    },
                    status="active",
                    created_at=instant,
                    updated_at=instant,
                ),
                SourceItemUnit(
                    source_item_id=item.id,
                    source_id="pdf:old-identity:0",
                    source_type="pdf",
                    unit_index=7,
                    title="Retained old unit",
                    progress_unit="page",
                    progress_total=1,
                    detail_json={
                        "document_revision": "sha256:" + "a" * 64,
                        "page_count": 1,
                    },
                    status="inactive",
                    created_at=instant,
                    updated_at=instant,
                ),
                ContentProgress(
                    user_id="alice",
                    source_type="pdf",
                    source_id=source_id,
                    anchor_kind="page",
                    anchor_index=2,
                    created_at=instant,
                    updated_at=instant,
                    last_activity_at=instant,
                ),
            ]
        )
        await db.flush()
        await include_verified_item(db, user_id="alice", item_id=item.id, now=instant)
        await db.commit()
    manifest = BookMigrationManifest.model_validate(
        {
            "version": 1,
            "owner_id": 1,
            "items": [{"kind": "pdf", "item_id": ids[1], "original": source.name}],
        }
    )
    try:
        yield files, sessions, ids[1], source, source_id, manifest
    finally:
        assert files.workspaces.budget.used_bytes == 0
        assert not files.workspaces._owned
        assert files.read_cache._users == files.read_cache._fills == 0
        assert files.read_cache.used_bytes == files.read_cache._retained


async def review(pdf_book, tmp_path):
    files, sessions, _, _, _, manifest = pdf_book
    owner = BookMigration(files, sessions)
    path = tmp_path / "journal"
    with BookMigrationJournal(path, create=True) as journal:
        report = await owner.inventory(tmp_path, manifest, journal)
    return owner, path, report["fingerprint"]


async def apply(owner, path, expected, *, rollback=False):
    with BookMigrationJournal(path) as journal:
        return await owner.run(
            journal,
            expected_fingerprint=expected,
            acknowledge_offline=True,
            rollback=rollback,
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("inactive", [False, True])
async def test_pdf_bytes_old_versions_rows_and_rollback_stay_exact(
    pdf_book, tmp_path, monkeypatch, inactive
):
    files, sessions, item_id, source, source_id, _ = pdf_book
    if inactive:
        async with sessions() as db:
            await db.execute(
                update(SourceItem)
                .where(SourceItem.id == item_id)
                .values(status="inactive")
            )
            await db.execute(
                update(SourceItemUnit)
                .where(SourceItemUnit.source_item_id == item_id)
                .values(status="inactive")
            )
            await db.commit()
    before = await preserved_rows(sessions, item_id)
    payload = source.read_bytes()
    identity = fingerprint(source)
    owner, journal, expected = await review(pdf_book, tmp_path)
    original = files.storage.publish

    def checked(*args):
        assert sessions.kw["bind"].pool.checkedout() == 0
        return original(*args)

    monkeypatch.setattr(files.storage, "publish", checked)
    assert (await apply(owner, journal, expected))["complete"]
    assert await preserved_rows(sessions, item_id) == before
    assert fingerprint(source) == identity
    with BookMigrationJournal(journal) as state:
        spec = state.read()["items"][0]["spec"]
        assert spec["kind"] == "pdf" and spec["revision"] == "sha256:" + identity.sha256
        assert spec["units"] == [
            {"source_id": source_id, "unit_index": 0, "resource_key": "document"}
        ]
        assert all(resource["role"] != "chapter" for resource in spec["resources"])
    async with sessions() as db:
        publication = await db.scalar(select(ContentPublication))
        assert publication.state == ("prepared" if inactive else "active")
        assert ((await db.get(LibraryEntry, ("1", item_id))) is None) == inactive
    if not inactive:
        moved = source.with_suffix(".original-retained")
        source.rename(moved)
        try:
            app = product_app(None, files, sessions)
            async with AsyncClient(
                transport=ASGITransport(app=app), base_url="http://test"
            ) as client:
                params = {"source_id": source_id, "path": "document"}
                head = await client.head(
                    "/api/content/asset", params=params, headers={"x-user": "1"}
                )
                assert head.status_code == 200 and int(
                    head.headers["content-length"]
                ) == len(payload)
                body = await client.get(
                    "/api/content/asset",
                    params=params,
                    headers={"x-user": "1", "Range": "bytes=2-42"},
                )
                assert body.status_code == 206 and body.content == payload[2:43]
                full = await client.get("/api/content/asset", params=params)
                assert full.status_code == 200 and full.content == payload
                unchanged = await client.get(
                    "/api/content/asset",
                    params=params,
                    headers={"If-None-Match": head.headers["etag"]},
                )
                assert unchanged.status_code == 304
                bundle = await client.get(
                    "/api/content/bundle", params={"source_id": source_id}
                )
                assert bundle.status_code == 200
                assert bundle.json()["title"] == "Retained reader title"
                assert bundle.json()["metadata"]["page_count"] == 3
                assert [
                    page["asset_path"]
                    for page in bundle.json()["metadata"]["page_refs"]
                ] == ["pages/0", "pages/1", "pages/2"]
                denied = await client.get(
                    "/api/content/asset", params=params, headers={"x-user": "foreign"}
                )
                assert denied.status_code == 404
        finally:
            moved.rename(source)
    assert (await apply(owner, journal, expected))["complete"]
    assert (await apply(owner, journal, expected, rollback=True))["rolled_back"] == 1
    assert await preserved_rows(sessions, item_id) == before
    assert fingerprint(source) == identity


@pytest.mark.asyncio
@pytest.mark.parametrize("index_status", [None, "failed", "pending"])
async def test_pdf_unready_index_refuses_dry_run(
    pdf_book, tmp_path, monkeypatch, index_status
):
    files, sessions, item_id, _, _, _ = pdf_book
    async with sessions() as db:
        item = await get_source_item_content(db, item_id)
        item.detail_json = {**item.detail_json, "index_status": index_status}
        await db.commit()
    before = await preserved_rows(sessions, item_id)

    def forbidden(*args, **kwargs):
        raise AssertionError("unready index must not start worker or provider work")

    monkeypatch.setattr(module, "run_in_fresh_process", forbidden)
    monkeypatch.setattr(files.storage, "publish", forbidden)
    with pytest.raises(BookMigrationError, match="unsupported_inventory"):
        await review(pdf_book, tmp_path)
    assert await preserved_rows(sessions, item_id) == before
    assert not (tmp_path / "journal" / "state.json").exists()


@pytest.mark.asyncio
async def test_pdf_page_count_mismatch_refuses_before_any_put(
    pdf_book, tmp_path, monkeypatch
):
    files, sessions, item_id, _, _, _ = pdf_book
    async with sessions() as db:
        item = await get_source_item_content(db, item_id)
        item.detail_json = {**item.detail_json, "page_count": 4}
        unit = await db.scalar(
            select(SourceItemUnit)
            .where(
                SourceItemUnit.source_item_id == item_id, SourceItemUnit.unit_index == 0
            )
            .options(source_unit_content_options())
        )
        unit.progress_total = 4
        unit.detail_json = {**unit.detail_json, "page_count": 4}
        await db.commit()
    owner, journal, expected = await review(pdf_book, tmp_path)

    def forbidden(*args, **kwargs):
        raise AssertionError("mismatched page identity must not publish")

    monkeypatch.setattr(files.storage, "publish", forbidden)
    with pytest.raises(BookMigrationError, match="page_identity_changed"):
        await apply(owner, journal, expected)
    async with sessions() as db:
        assert await db.scalar(select(ContentPublication.id)) is None


@pytest.mark.asyncio
async def test_pdf_resume_does_not_repeat_native_inspection_or_put(
    pdf_book, tmp_path, monkeypatch
):
    owner, journal, expected = await review(pdf_book, tmp_path)
    with BookMigrationJournal(journal) as state:
        original = state.write

        def fail_after_commit(value):
            if value["items"][0]["phase"] == "completed":
                raise OSError("synthetic interrupted progress")
            return original(value)

        monkeypatch.setattr(state, "write", fail_after_commit)
        with pytest.raises(OSError):
            await owner.run(
                state, expected_fingerprint=expected, acknowledge_offline=True
            )

    def forbidden(*args, **kwargs):
        raise AssertionError("completed PDF must resume exact receipts")

    monkeypatch.setattr(owner.files.storage, "publish", forbidden)
    monkeypatch.setattr(module, "run_in_fresh_process", forbidden)
    assert (await apply(owner, journal, expected))["complete"]
