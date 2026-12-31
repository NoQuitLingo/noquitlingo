# ruff: noqa: F811 -- shared SQLite/PostgreSQL × local/S3 fixture
"""Explicit Comic-domain sessions publish directly into ordinary private readers."""

import asyncio
from datetime import timedelta
from io import BytesIO
from hashlib import sha256
import sys
from urllib.parse import quote
from zipfile import ZIP_BZIP2, ZIP_DEFLATED, ZipFile

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import select

from app.core.datetime_utils import utc_now
from app.models.content.content_orm import ContentIndexState, SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import ContentPublication
from app.models.content.content_upload_orm import ContentUploadAsset
from app.models.content.library_entry_orm import LibraryEntry
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.library_commands import remove_imported_library_entry
from app.services.core.managed_storage import ManagedStorage, StorageError
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.integration.test_managed_audiobook_upload import audio  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app
from tests.test_comic_import import comic_input, image_bytes
from tests.helpers.local_retention import assert_not_retained, assert_retained

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(loop_scope="function")
async def comic(audio, monkeypatch):
    original_failure = audio.module._mark_session_failed

    async def fail_with_diagnostic(*args, **kwargs):
        if isinstance(error := sys.exception(), (TypeError, AttributeError)):
            raise error
        return await original_failure(*args, **kwargs)

    monkeypatch.setattr(audio.module, "_mark_session_failed", fail_with_diagnostic)

    def checked_publish(path, *args, **kwargs):
        assert audio.engine.pool.checkedout() == 0
        assert audio.budget.used_bytes > 0
        assert path.is_relative_to(audio.files.workspaces.root) or path.is_relative_to(
            audio.store.session_root
        )
        audio.published.append(path)
        return ManagedStorage.publish(audio.files.storage, path, *args, **kwargs)

    monkeypatch.setattr(audio.files.storage, "publish", checked_publish)
    monkeypatch.setattr(
        "app.services.content.comic.managed_comic_read.settings.COMIC_PAGE_OPTIMIZATION_ENABLED",
        False,
    )
    app = product_app(audio.module, audio.files, audio.sessions)
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        yield audio, client


async def receive(client, payload, name="private.cbz", user="alice"):
    response = await client.post(
        "/api/content/uploads/sessions",
        headers={"x-user": user},
        json={
            "content_kind": "comic",
            "input_kind": "file",
            "name": "Private picker name",
            "files": [{"relative_path": name, "size_bytes": len(payload)}],
        },
    )
    assert response.status_code == 201, response.text
    session = response.json()
    url = f"/api/content/uploads/sessions/{session['session_id']}"
    response = await client.patch(
        f"{url}/files/{session['files'][0]['file_id']}",
        headers={
            "x-user": user,
            "Upload-Offset": "0",
            "Content-Type": "application/offset+octet-stream",
        },
        content=payload,
    )
    assert response.status_code == 200, response.text
    response = await client.post(f"{url}/complete", headers={"x-user": user})
    assert response.status_code == 202, response.text
    return session["session_id"]


async def finalize(audio, client, session_id, user="alice"):
    await audio.module._finalize_session(session_id)
    response = await client.get(
        f"/api/content/uploads/sessions/{session_id}", headers={"x-user": user}
    )
    assert response.status_code == 200, response.text
    return response.json()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "kind,method",
    [
        ("cbz", ZIP_DEFLATED),
        ("zip", ZIP_BZIP2),
        ("epub", ZIP_DEFLATED),
        ("cbr", ZIP_DEFLATED),
    ],
)
async def test_upload_to_private_comic_readers_without_scanned_source(
    comic, tmp_path, kind, method
):
    audio, client = comic
    source, originals = comic_input(
        tmp_path / "input.upload",
        "rar" if kind == "cbr" else "epub" if kind == "epub" else "zip",
        method,
    )
    payload = source.read_bytes()
    source.unlink()
    session_id = await receive(client, payload, name=f"private.{kind}")
    assert audio.budget.used_bytes == len(payload)
    result = await finalize(audio, client, session_id)
    assert result["status"] == "linked" and result["upload"]["status"] == "ready", (
        result
    )
    ready = result["upload"]
    assert ready["content_kind"] == "comic" and ready["format"] == kind
    assert "Private picker" not in ready["title"]
    assert audio.budget.used_bytes == 0 and not audio.store.session_ids()
    assert not list(audio.files.workspaces.root.iterdir())
    async with audio.sessions() as db:
        asset = await db.get(ContentUploadAsset, ready["asset_id"])
        item = await get_source_item_content(db, ready["source_item_id"])
        unit = await db.scalar(select(SourceItemUnit))
        assert (
            item.item_type == "comic_book"
            and item.detail_json["storage_mode"] == "managed"
        )
        assert asset.storage_rel_path is None
        assert item.checksum == f"sha256:{asset.sha256}"
        assert unit.source_id == f"comic:{item.item_id}:0"
        revision = item.checksum
    query = {"source_id": unit.source_id, "document_revision": revision}
    bundle = await client.get("/api/content/bundle", params=query)
    assert bundle.status_code == 200, bundle.text
    assert bundle.headers["cache-control"] == "private, no-store"
    expected = (
        list(originals.values())
        if kind == "epub"
        else [originals[name] for name in ["2.png", "10.png", "cover.png"]]
    )
    for i, original in enumerate(expected):
        response = await client.get(
            "/api/content/asset", params={**query, "path": f"pages/{i}"}
        )
        assert response.status_code == 200, response.text
        assert response.content == original
        assert_retained(
            response,
            key=f"page-image/{quote(unit.source_id, safe='')}/pages%2F{i}/{revision}",
            revision=sha256(original).hexdigest(),
            etag=f'"{sha256(original).hexdigest()}"',
        )
    # Native OCR uses the same path on ZIP members, prepared RAR or alternate
    # ZIP pages, and image-only EPUB pages without declared image dimensions.
    device = await client.get(
        "/api/content/asset", params={**query, "path": "pages/0", "original": True}
    )
    assert device.status_code == 200, device.text
    assert device.headers["x-content-original-revision"] == revision
    assert device.content == expected[0]
    assert_not_retained(device)
    foreign = await client.get(
        "/api/content/bundle", params=query, headers={"x-user": "bob"}
    )
    assert foreign.status_code == 404
    assert_not_retained(foreign)
    await remove_imported_library_entry(
        audio.sessions, user_id="alice", kind="comic", item_id=ready["item_id"]
    )
    assert (await client.get("/api/content/bundle", params=query)).status_code == 404
    # Completion replay is not a new inclusion after withdrawal.
    await client.post(f"/api/content/uploads/sessions/{session_id}/complete")
    async with audio.sessions() as db:
        assert (await db.scalar(select(LibraryEntry))).status == "removed"


@pytest.mark.asyncio
async def test_comic_fresh_intake_reuses_retained_and_rebuilds_deleted_bytes(
    comic, tmp_path
):
    audio, client = comic
    source, _ = comic_input(tmp_path / "source.cbz")
    payload = source.read_bytes()
    first = (await finalize(audio, client, await receive(client, payload)))["upload"]
    puts = len(audio.published)
    second = (
        await finalize(
            audio, client, await receive(client, payload, user="bob"), user="bob"
        )
    )["upload"]
    assert second["asset_id"] == first["asset_id"] and len(audio.published) == puts
    for user in ("alice", "bob"):
        await remove_imported_library_entry(
            audio.sessions, user_id=user, kind="comic", item_id=first["item_id"]
        )
    restored = (await finalize(audio, client, await receive(client, payload)))["upload"]
    assert restored["status"] == "ready" and len(audio.published) == puts
    await remove_imported_library_entry(
        audio.sessions, user_id="alice", kind="comic", item_id=first["item_id"]
    )
    assert await audio.files.collect(now=utc_now() + timedelta(days=31)) > 0
    rebuilt = (
        await finalize(
            audio, client, await receive(client, payload, user="bob"), user="bob"
        )
    )["upload"]
    assert (
        rebuilt["status"] == "ready"
        and rebuilt["source_item_id"] == first["source_item_id"]
    )
    assert len(audio.published) > puts
    async with audio.sessions() as db:
        assert dict(
            (await db.execute(select(LibraryEntry.user_id, LibraryEntry.status))).all()
        ) == {"alice": "removed", "bob": "active"}
        assert len(list(await db.scalars(select(SourceItemUnit)))) == 1


@pytest.mark.asyncio
async def test_long_comic_metadata_keeps_domain_title_and_bounds_upload_title(comic):
    audio, client = comic
    title = "A" * 500
    output = BytesIO()
    with ZipFile(output, "w") as archive:
        archive.writestr("cover.png", image_bytes())
        archive.writestr(
            "ComicInfo.xml", f"<ComicInfo><Title>{title}</Title></ComicInfo>"
        )
    result = await finalize(audio, client, await receive(client, output.getvalue()))
    assert result["upload"]["status"] == "ready", result
    assert result["upload"]["title"] == title[:200]
    async with audio.sessions() as db:
        assert (await db.scalar(select(SourceItem))).title == title


@pytest.mark.asyncio
async def test_non_comic_archive_fails_without_any_publication(comic):
    audio, client = comic
    output = BytesIO()
    with ZipFile(output, "w") as archive:
        archive.writestr("1.wav", b"not a comic")
    result = await finalize(
        audio, client, await receive(client, output.getvalue(), name="package.zip")
    )
    assert result["status"] == result["upload"]["status"] == "failed"
    assert result["error"]["code"] == "content_upload.invalid_comic_package"
    assert not audio.published and not audio.store.session_ids()
    assert audio.budget.used_bytes == 0
    async with audio.sessions() as db:
        assert not list(await db.scalars(select(ContentPublication)))
        assert not list(await db.scalars(select(LibraryEntry)))


@pytest.mark.asyncio
async def test_partial_comic_publication_is_terminal_and_replay_cannot_retry(
    comic, tmp_path, monkeypatch
):
    audio, client = comic
    source, _ = comic_input(tmp_path / "source.cbz")
    session_id = await receive(client, source.read_bytes())
    publish = audio.files.storage.publish
    count = 0

    def fail_second(*args, **kwargs):
        nonlocal count
        count += 1
        if count == 2:
            raise StorageError("storage.provider_unavailable")
        return publish(*args, **kwargs)

    monkeypatch.setattr(audio.files.storage, "publish", fail_second)
    result = await finalize(audio, client, session_id)
    assert result["status"] == result["upload"]["status"] == "failed"
    assert audio.budget.used_bytes == 0 and not audio.store.session_ids()
    await audio.module._finalize_session(session_id)
    assert await audio.module.resume_pending() == 0
    assert count == 2
    async with audio.sessions() as db:
        assert not list(await db.scalars(select(ContentPublication)))
        assert not list(await db.scalars(select(LibraryEntry)))


@pytest.mark.asyncio
async def test_comic_restart_resumes_same_received_generation(
    comic, tmp_path, monkeypatch
):
    audio, client = comic
    source, _ = comic_input(tmp_path / "source.cbz")
    session_id = await receive(client, source.read_bytes())
    entered = asyncio.Event()

    async def pause(*args):
        entered.set()
        await asyncio.Event().wait()

    monkeypatch.setattr(audio.module, "_activate_managed_session", pause)
    audio.module._schedule_background = True
    audio.module._schedule_session(session_id)
    await asyncio.wait_for(entered.wait(), 30)
    async with audio.sessions() as db:
        original_id = (await db.scalar(select(ContentUploadAsset))).id
    await audio.module.shutdown()
    assert audio.budget.used_bytes == 0
    assert audio.store.session_ids() == {session_id}
    restarted = audio.owner()
    restarted._schedule_background = True
    assert await restarted.resume_pending() == 1
    await asyncio.wait_for(asyncio.gather(*list(restarted._tasks._tasks.values())), 30)
    result = await restarted.get_session(user_id="alice", session_id=session_id)
    assert result.upload.status == "ready", result
    assert result.upload.asset_id == original_id
    assert audio.budget.used_bytes == 0 and not audio.store.session_ids()


@pytest.mark.asyncio
async def test_comic_scanner_cannot_deactivate_or_replace_managed_units(
    comic, tmp_path
):
    from app.services.content.comic.comic_content_indexer import index_comic_content

    audio, client = comic
    source, _ = comic_input(tmp_path / "source.cbz")
    ready = (await finalize(audio, client, await receive(client, source.read_bytes())))[
        "upload"
    ]
    async with audio.sessions() as db:
        db.add(ContentIndexState(scope="visual-reading", generation=1))
        await db.commit()
    for books in ([], [{"id": ready["item_id"], "title": "bad scanner title"}]):
        async with audio.sessions() as db:
            stats = await index_comic_content(db, generation=1, books=books)
            assert stats["indexed_items"] == stats["stale_items"] == 0
            await db.commit()
        async with audio.sessions() as db:
            item = await get_source_item_content(db, ready["source_item_id"])
            assert item.status == "active" and item.title == ready["title"]
            assert item.detail_json["storage_mode"] == "managed"
