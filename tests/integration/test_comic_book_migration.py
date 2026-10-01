# ruff: noqa: F811 -- real SQL/byte fixture owners
"""Reviewed Comic order survives relocation, including prepared native pages."""

from contextlib import contextmanager
from datetime import datetime, timezone
import json
from zipfile import ZIP_BZIP2

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import select, update

from app.models.auth.user_orm import User
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import ContentPublication
from app.models.content.library_entry_orm import LibraryEntry
from app.models.learning.learning_orm import ContentProgress
from app.services.content.comic import comic_import
from app.services.content.comic.comic_import import ComicImportError
from app.services.content.core import book_migration as module
from app.services.content.core.book_migration import (
    BookMigration,
    BookMigrationError,
    BookMigrationManifest,
)
from app.services.content.core.book_migration_journal import BookMigrationJournal
from app.services.content.core.library_entries import include_verified_item
from app.services.core.managed_storage import StorageError, fingerprint
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_workspace import StorageWorkspaces
from tests.integration.test_content_publications import publications  # noqa: F401
from tests.integration.test_library_entries import library_database  # noqa: F401
from tests.integration.test_epub_relocation import preserved_rows
from tests.integration.test_managed_pdf_routes import product_app
from tests.test_comic_import import comic_input
from tests.test_comic_relocation import retained_map

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def comic_book(publications, tmp_path, request):
    files, sessions, ids, _ = publications
    kind = getattr(request, "param", "zip")
    files.workspaces = StorageWorkspaces(
        tmp_path / "scratch",
        DiskBudget(tmp_path, total_bytes=4 * 1024**3, min_free_bytes=0),
        files.work,
    )
    options = {"method": ZIP_BZIP2} if kind == "prepared" else {"kind": kind}
    source, images = comic_input(tmp_path / "retained.archive", **options)
    identity = fingerprint(source)
    revision = "sha256:" + identity.sha256
    prefix = "EPUB/images/" if kind == "epub" else ""
    names = [prefix + n for n in ("cover.png", "10.png", "2.png")]
    instant = datetime(2019, 2, 3, 4, 5, 6, tzinfo=timezone.utc)
    async with sessions.kw["bind"].begin() as connection:
        for table in (User.__table__, ContentProgress.__table__):
            await connection.run_sync(table.create)
    async with sessions() as db:
        db.add(
            User(
                id=1, email="comic-relocation@example.test", hashed_password="synthetic"
            )
        )
        content_source = ContentSource(
            source_id="builtin:visual-reading:local",
            source_type="visual-reading",
            title="Comics",
            status="active",
        )
        db.add(content_source)
        await db.flush()
        item = await db.get(SourceItem, ids[1])
        item.source_db_id = content_source.id
        item.item_type = "comic_book"
        item.title = "Retained shelf title"
        # Legacy Comic index records its revision in details, not checksum.
        item.checksum = None
        item.size_bytes = None
        item.created_at = item.updated_at = instant
        format_name = {"rar": "cbr", "epub": "epub"}.get(kind, "cbz")
        item.detail_json = {
            "format": format_name,
            "filename": "retained-alias." + format_name,
            "index_status": "indexed",
            "document_revision": revision,
            "page_count": 3,
            "cover_asset_path": "pages/0",
            "metadata": {"series": "Retained series", "reading_direction": "rtl"},
            "retained_private_control": [1, True],
        }
        source_id = f"comic:{item.item_id}:0"
        stable_item_id = item.item_id
        db.add_all(
            [
                SourceItemUnit(
                    source_item_id=item.id,
                    source_id=source_id,
                    source_type="comic",
                    unit_index=0,
                    title="Retained reader title",
                    progress_unit="page",
                    progress_total=3,
                    detail_json={
                        "document_revision": revision,
                        "page_count": 3,
                        "old_policy_version": 1,
                    },
                    status="active",
                    created_at=instant,
                    updated_at=instant,
                ),
                SourceItemUnit(
                    source_item_id=item.id,
                    source_id="comic:old-identity:0",
                    source_type="comic",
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
                    source_type="comic",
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
    pages = retained_map(tmp_path / "pages.json", source, names, item_id=stable_item_id)
    manifest = BookMigrationManifest.model_validate(
        {
            "version": 1,
            "owner_id": 1,
            "items": [
                {
                    "kind": "comic",
                    "item_id": ids[1],
                    "original": source.name,
                    "page_map": pages.name,
                }
            ],
        }
    )
    try:
        yield (
            files,
            sessions,
            ids[1],
            source,
            pages,
            source_id,
            manifest,
            [images[n] for n in names],
        )
    finally:
        assert files.workspaces.budget.used_bytes == 0
        assert not files.workspaces._owned
        assert files.read_cache._users == files.read_cache._fills == 0
        assert files.read_cache.used_bytes == files.read_cache._retained


async def review(comic_book, tmp_path):
    files, sessions, _, _, _, _, manifest, _ = comic_book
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
@pytest.mark.parametrize(
    "comic_book", ["zip", "prepared", "rar", "epub"], indirect=True
)
async def test_reviewed_page_order_and_history_survive_http_relocation_and_rollback(
    comic_book, tmp_path, monkeypatch
):
    files, sessions, item_id, source, pages, source_id, _, images = comic_book
    before = await preserved_rows(sessions, item_id)
    source_identity, map_identity = fingerprint(source), fingerprint(pages)
    owner, journal, expected = await review(comic_book, tmp_path)
    publish = files.storage.publish
    reserve = files.read_cache.reserve
    prepare = comic_import._prepare_page
    close = comic_import._PreparedPage.close
    live = []

    @contextmanager
    def charged(amount):
        with reserve(amount) as owned:
            live.append(amount)
            try:
                yield owned
            finally:
                live.remove(amount)

    def checked_prepare(*args):
        assert 2 * args[-1].byte_size in live
        return prepare(*args)

    def checked_close(prepared):
        assert 2 * prepared.image.size_bytes in live
        return close(prepared)

    monkeypatch.setattr(files.read_cache, "reserve", charged)
    monkeypatch.setattr(comic_import, "_prepare_page", checked_prepare)
    monkeypatch.setattr(comic_import._PreparedPage, "close", checked_close)

    def checked(*args):
        assert sessions.kw["bind"].pool.checkedout() == 0
        return publish(*args)

    monkeypatch.setattr(files.storage, "publish", checked)
    assert (await apply(owner, journal, expected))["complete"]
    assert await preserved_rows(sessions, item_id) == before
    assert fingerprint(source) == source_identity and fingerprint(pages) == map_identity
    monkeypatch.setattr(
        "app.services.content.comic.managed_comic_read.settings.COMIC_PAGE_OPTIMIZATION_ENABLED",
        False,
    )
    moved = source.with_suffix(".retained")
    source.rename(moved)
    try:
        async with AsyncClient(
            transport=ASGITransport(app=product_app(None, files, sessions)),
            base_url="http://test",
        ) as client:
            query = {"source_id": source_id}
            response = await client.get(
                "/api/content/bundle", params=query, headers={"x-user": "1"}
            )
            assert response.status_code == 200, response.text
            bundle = response.json()
            assert bundle["title"] == "Retained reader title"
            metadata = bundle["metadata"]
            assert metadata["reading_direction"] == "rtl"
            assert metadata["comic_metadata"]["series"] == "Retained series"
            assert metadata["cover_asset_path"] == "pages/0"
            assert [p["asset_path"] for p in metadata["page_refs"]] == [
                "pages/0",
                "pages/1",
                "pages/2",
            ]
            assert all("locator" not in p for p in metadata["page_refs"])
            for n, image in enumerate(images):
                args = {**query, "path": f"pages/{n}"}
                body = await client.get("/api/content/asset", params=args)
                assert body.status_code == 200, body.text
                assert body.content == image
                head = await client.head("/api/content/asset", params=args)
                assert head.status_code == 200 and int(
                    head.headers["content-length"]
                ) == len(image)
            denied = await client.get(
                "/api/content/asset",
                params={**query, "path": "pages/0"},
                headers={"x-user": "foreign"},
            )
            assert denied.status_code == 404
            stale = await client.get(
                "/api/content/bundle",
                params={**query, "document_revision": "sha256:" + "a" * 64},
            )
            assert stale.status_code == 409
    finally:
        moved.rename(source)
    assert (await apply(owner, journal, expected))["complete"]
    assert (await apply(owner, journal, expected, rollback=True))["rolled_back"] == 1
    assert await preserved_rows(sessions, item_id) == before
    assert fingerprint(source) == source_identity and fingerprint(pages) == map_identity


@pytest.mark.asyncio
async def test_inactive_comic_remains_private_and_exact(comic_book, tmp_path):
    _, sessions, item_id, _, _, _, _, _ = comic_book
    async with sessions() as db:
        await db.execute(
            update(SourceItem).where(SourceItem.id == item_id).values(status="inactive")
        )
        await db.execute(
            update(SourceItemUnit)
            .where(SourceItemUnit.source_item_id == item_id)
            .values(status="inactive")
        )
        await db.commit()
    before = await preserved_rows(sessions, item_id)
    owner, journal, expected = await review(comic_book, tmp_path)
    assert (await apply(owner, journal, expected))["retained_inactive"] == 1
    async with sessions() as db:
        assert await db.get(LibraryEntry, ("1", item_id)) is None
        assert await db.scalar(select(ContentPublication.state)) == "prepared"
    assert await preserved_rows(sessions, item_id) == before
    assert (await apply(owner, journal, expected, rollback=True))["rolled_back"] == 1


@pytest.mark.asyncio
async def test_reviewed_unknown_page_refuses_before_put(
    comic_book, tmp_path, monkeypatch
):
    files, sessions, _, _, pages, _, _, _ = comic_book
    raw = json.loads(pages.read_text())
    raw["pages"][1] = "not-in-original.png"
    pages.write_text(json.dumps(raw))
    owner, journal, expected = await review(comic_book, tmp_path)

    def forbidden(*args, **kwargs):
        raise AssertionError("unmatched reviewed pages must not publish")

    monkeypatch.setattr(files.storage, "publish", forbidden)
    with pytest.raises(ComicImportError, match="page_identity_changed"):
        await apply(owner, journal, expected)
    async with sessions() as db:
        assert await db.scalar(select(ContentPublication.id)) is None


@pytest.mark.asyncio
@pytest.mark.parametrize("comic_book", ["rar"], indirect=True)
async def test_fallback_page_pressure_refuses_before_allocation(
    comic_book, tmp_path, monkeypatch
):
    files, sessions, _, source, _, _, _, images = comic_book
    owner, journal, expected = await review(comic_book, tmp_path)
    identity = fingerprint(source)
    reserve = files.read_cache.reserve
    charges = {2 * len(image) for image in images}

    def refuse(amount):
        if amount in charges:
            raise StorageError("storage.busy", retryable=True)
        return reserve(amount)

    def forbidden(*args, **kwargs):
        raise AssertionError("unadmitted page cannot allocate or start native work")

    monkeypatch.setattr(files.read_cache, "reserve", refuse)
    monkeypatch.setattr(comic_import, "_prepare_page", forbidden)
    with pytest.raises(StorageError, match="storage.busy"):
        await apply(owner, journal, expected)
    assert fingerprint(source) == identity
    async with sessions() as db:
        assert await db.scalar(select(ContentPublication.id)) is None
    with BookMigrationJournal(journal) as state:
        assert state.read()["items"][0]["phase"] == "failed"


@pytest.mark.asyncio
async def test_changed_page_map_refuses_before_native_work(
    comic_book, tmp_path, monkeypatch
):
    owner, journal, expected = await review(comic_book, tmp_path)
    pages = comic_book[4]
    with pages.open("ab") as stream:
        stream.write(b" ")

    def forbidden(*args, **kwargs):
        raise AssertionError("changed approved map must fail before native work")

    monkeypatch.setattr(module, "run_in_fresh_process", forbidden)
    with pytest.raises(BookMigrationError, match="source_changed"):
        await apply(owner, journal, expected)


@pytest.mark.asyncio
async def test_committed_comic_resumes_without_repreparation(
    comic_book, tmp_path, monkeypatch
):
    owner, journal, expected = await review(comic_book, tmp_path)
    with BookMigrationJournal(journal) as state:
        write = state.write

        def interrupted(value):
            if value["items"][0]["phase"] == "completed":
                raise OSError("synthetic progress interruption")
            return write(value)

        monkeypatch.setattr(state, "write", interrupted)
        with pytest.raises(OSError):
            await owner.run(
                state, expected_fingerprint=expected, acknowledge_offline=True
            )

    def forbidden(*args, **kwargs):
        raise AssertionError("committed publication must reuse its receipts")

    monkeypatch.setattr(module, "run_in_fresh_process", forbidden)
    monkeypatch.setattr(owner.files.storage, "publish", forbidden)
    assert (await apply(owner, journal, expected))["complete"]
