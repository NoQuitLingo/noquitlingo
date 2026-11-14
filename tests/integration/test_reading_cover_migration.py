# ruff: noqa: F811 -- shared parameterized SQL/storage fixture owners.
"""Selected sidecar covers survive real relocation and receipt-only rebuilds."""

from httpx import ASGITransport, AsyncClient
from PIL import Image
import pytest
from sqlalchemy import select

from app.config import settings
from app.models.content.content_publication_orm import ContentPublication
from app.services.content.core.book_migration import BookMigration
from app.services.content.core.book_migration_journal import BookMigrationJournal
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.index.managed_build_candidates import ManagedBuildCandidate
from app.services.content.index.managed_build_policy import current_managed_build_policy
from app.services.content.index.managed_rebuild_repository import (
    claim_managed_rebuild,
    load_rebuild_input,
)
from app.services.content.index.managed_rebuild_preparation import (
    prepare_managed_rebuild,
)
from app.services.core.managed_storage import fingerprint
from tests.integration.test_book_migration import prepared as epub_book  # noqa: F401
from tests.helpers.content_publications import (
    publications,  # noqa: F401
    publications as base_publications,  # noqa: F401
)
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_pdf_book_migration import pdf_book  # noqa: F401
from tests.integration.test_epub_relocation import preserved_rows
from tests.integration.test_managed_pdf_routes import product_app

pytestmark = pytest.mark.integration


async def _read(files, object_id):
    async with files.lease(object_id) as receipt:
        return await files.work.run(
            files.storage.read_range, receipt, start=0, end=receipt.size_bytes - 1
        )


async def _exercise(files, sessions, item_id, manifest, tmp_path, monkeypatch):
    cover = tmp_path / "selected-cover.jpg"
    with Image.new("RGB", (91, 137), "#19a275") as image:
        image.save(cover, format="JPEG")
    expected_cover = cover.read_bytes()
    expected_identity = fingerprint(cover)
    selected = manifest.items[0].model_copy(update={"cover": cover.name})
    manifest = manifest.model_copy(update={"items": [selected]})
    before = await preserved_rows(sessions, item_id)
    original_publish = files.storage.publish
    original_open = files.storage.open_read

    def checked_publish(*args, **kwargs):
        assert sessions.kw["bind"].pool.checkedout() == 0
        return original_publish(*args, **kwargs)

    def checked_open(*args, **kwargs):
        assert sessions.kw["bind"].pool.checkedout() == 0
        return original_open(*args, **kwargs)

    monkeypatch.setattr(files.storage, "publish", checked_publish)
    monkeypatch.setattr(files.storage, "open_read", checked_open)
    owner = BookMigration(files, sessions)
    with BookMigrationJournal(tmp_path / "cover-journal", create=True) as journal:
        reviewed = await owner.inventory(tmp_path, manifest, journal)
        assert (
            journal.read()["items"][0]["inputs"]["cover"]["sha256"]
            == expected_identity.sha256
        )
        applied = await owner.run(
            journal,
            expected_fingerprint=reviewed["fingerprint"],
            acknowledge_offline=True,
        )
        assert applied["complete"]
        assert await preserved_rows(sessions, item_id) == before
        spec = journal.read()["items"][0]["spec"]
        cover_resources = {
            r["key"]: r for r in spec["resources"] if r["role"] == "cover"
        }
        assert set(cover_resources) == {
            "cover-source",
            "cover",
            "cover-thumb",
            "cover-large",
        }
        assert (
            cover_resources["cover-source"]["object_id"]
            == cover_resources["cover"]["object_id"]
        )
        assert (
            await _read(files, cover_resources["cover"]["object_id"]) == expected_cover
        )
        async with sessions() as db:
            item = await get_source_item_content(db, item_id)
            public_item_key = item.item_id
            publication = await db.scalar(
                select(ContentPublication).where(
                    ContentPublication.source_item_id == item_id,
                    ContentPublication.state == "active",
                )
            )
            # Exercise the real SQL-only input selector, not a test-made resource
            # list. Roll back the synthetic stale-policy/claim before byte work.
            item.detail_json = {**item.detail_json, "managed_build_policy": "0" * 64}
            await db.flush()
            target = current_managed_build_policy(
                selected.kind, source_format=item.detail_json.get("source_format")
            ).fingerprint
            candidate = ManagedBuildCandidate(
                item_id,
                publication.id,
                publication.revision,
                selected.kind,
                "0" * 64,
                target,
            )
            claim = await claim_managed_rebuild(
                db, candidate=candidate, operation_key="rebuild:" + "a" * 32
            )
            assert claim is not None
            source = await load_rebuild_input(db, claim)
            assert "cover-source" in {r.resource.key for r in source.resources}
            assert not {"cover", "cover-thumb", "cover-large"} & {
                r.resource.key for r in source.resources
            }
            await db.rollback()
        moved = []
        paths = {
            getattr(selected, role)
            for role in ("original", "render", "canonical", "cover")
        } - {None}
        hidden = tmp_path / "hidden"
        hidden.mkdir()
        try:
            for index, relative in enumerate(sorted(paths)):
                path = tmp_path / relative
                destination = hidden / str(index)
                path.rename(destination)
                moved.append((path, destination))
            app = product_app(None, files, sessions)
            async with AsyncClient(
                transport=ASGITransport(app=app), base_url="http://test"
            ) as client:
                for key in ("cover", "cover-thumb", "cover-large"):
                    query = {
                        "source_id": f"local-book:{public_item_key}:0",
                        "path": key,
                    }
                    response = await client.get(
                        "/api/content/asset", params=query, headers={"x-user": "1"}
                    )
                    assert response.status_code == 200
                    assert "private" in response.headers["cache-control"]
                    assert response.content == await _read(
                        files, cover_resources[key]["object_id"]
                    )
                    denied = await client.get(
                        "/api/content/asset", params=query, headers={"x-user": "bob"}
                    )
                    assert denied.status_code == 404
            # A rebuild has no local source or sidecar discovery available.
            async with prepare_managed_rebuild(
                files,
                sessions,
                operation_key="retained-source-cover",
                source=source,
                config=settings,
            ) as rebuilt:
                resources = {
                    r.key: r for r in rebuilt.spec.resources if r.role == "cover"
                }
                assert set(resources) == set(cover_resources)
                assert (
                    await _read(files, resources["cover-source"].object_id)
                    == expected_cover
                )
                assert (
                    resources["cover"].object_id == resources["cover-source"].object_id
                )
                assert await preserved_rows(sessions, item_id) == before
        finally:
            for path, destination in moved:
                destination.rename(path)
        assert fingerprint(cover) == expected_identity
        rolled = await owner.run(
            journal,
            expected_fingerprint=reviewed["fingerprint"],
            acknowledge_offline=True,
            rollback=True,
        )
        assert rolled["rolled_back"] == 1
        assert await preserved_rows(sessions, item_id) == before


@pytest.mark.asyncio
async def test_epub_selected_cover_survives_migration_and_rebuild(
    epub_book, tmp_path, monkeypatch
):
    publications, manifest, _ = epub_book
    files, sessions, ids, _ = publications
    await _exercise(files, sessions, ids[1], manifest, tmp_path, monkeypatch)


@pytest.mark.asyncio
async def test_pdf_selected_cover_survives_migration_and_rebuild(
    pdf_book, tmp_path, monkeypatch
):
    files, sessions, item_id, _, _, manifest = pdf_book
    await _exercise(files, sessions, item_id, manifest, tmp_path, monkeypatch)
