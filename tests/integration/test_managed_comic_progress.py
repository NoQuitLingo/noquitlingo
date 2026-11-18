# ruff: noqa: F811 -- shared parameterized pytest fixture owners
"""Managed Comic progress is exact, private and SQL-only after publication."""

import re
from zipfile import ZipFile

from httpx import ASGITransport, AsyncClient
import pytest
import pytest_asyncio
from sqlalchemy import delete, select

from app.api.routers.content_interfaces import content_progress
from app.models.content.content_orm import SourceItemUnit
from app.models.content.content_publication_orm import (
    ContentPublication,
    ContentPublicationResource,
    ContentPublicationUnit,
)
from app.models.learning.learning_orm import ContentProgress
from app.services.content.comic import comic_revision_service, managed_comic_read
from app.services.content.core.content_payloads import (
    get_source_item_content,
    source_unit_content_options,
)
from app.services.content.core.content_publications import (
    activate_content_publication,
    withdraw_content_entry,
)
from app.services.content_providers.comic import library_repository, revision
from app.services.content_providers.comic.provider import ComicProvider
from app.services.core import managed_storage
from tests.integration.test_comic_managed_read import (
    _publish,
    library_database,  # noqa: F401
)
from tests.helpers.content_publications import publications  # noqa: F401
from tests.helpers.library_runtime import library_database as shared_database  # noqa: F401
from tests.integration.test_managed_pdf_routes import product_app

pytestmark = pytest.mark.integration

PROGRESS = "/api/content/progress"
OTHER_REVISION = "sha256:" + "0" * 64


def _forbid_progress_io(publications, monkeypatch):
    files, _, _, provider = publications

    def forbidden(*args, **kwargs):
        pytest.fail("Managed Comic progress must not scan, read, hash or decode bytes")

    monkeypatch.setattr(comic_revision_service, "ComicProvider", forbidden)
    monkeypatch.setattr(ComicProvider, "get_manifest", forbidden)
    for name in ("get_manifest_for_item", "get_manifest", "list_books"):
        monkeypatch.setattr(library_repository.ComicLibraryRepository, name, forbidden)
    monkeypatch.setattr(library_repository, "build_comic_fingerprint", forbidden)
    monkeypatch.setattr(library_repository, "comic_source_snapshot", forbidden)
    monkeypatch.setattr(revision, "acquire_verified_source_snapshot", forbidden)
    monkeypatch.setattr(managed_storage, "fingerprint", forbidden)
    monkeypatch.setattr(ZipFile, "__init__", forbidden)
    monkeypatch.setattr(files, "materialize", forbidden)
    monkeypatch.setattr(files.work, "run", forbidden)
    monkeypatch.setattr(managed_comic_read, "comic_manifest", forbidden)
    monkeypatch.setattr(managed_comic_read, "comic_bundle", forbidden)
    for name in ("read_range", "open_read", "download", "verify", "publish", "delete"):
        monkeypatch.setattr(files.storage, name, forbidden)
    for name in ("open_read", "local_path", "verify"):
        monkeypatch.setattr(files.storage.local, name, forbidden)
    for name in ("get_object", "head_object", "put_object", "delete_object"):
        monkeypatch.setattr(provider, name, forbidden)


@pytest_asyncio.fixture(loop_scope="function")
async def managed_progress(publications, tmp_path, monkeypatch):
    files, sessions, ids, provider = publications
    manifest, _, _ = await _publish(publications, tmp_path)
    assert not (tmp_path / "input.upload").exists()
    assert not (tmp_path / "candidate").exists()
    async with sessions.kw["bind"].begin() as conn:
        # The shared publication fixture intentionally creates no learning tables.
        await conn.run_sync(ContentProgress.__table__.create)
    async with sessions() as db:
        item = await get_source_item_content(db, ids[1])
        item.detail_json = {**item.detail_json, "storage_mode": "managed"}
        await db.commit()
    identity = {
        "source_type": "comic",
        "source_id": manifest.metadata.source_id,
        "document_revision": manifest.metadata.revision,
    }
    app = product_app(None, files, sessions)
    app.include_router(content_progress.router)
    before = list(provider.calls)
    with monkeypatch.context() as guard:
        _forbid_progress_io(publications, guard)
        async with AsyncClient(
            transport=ASGITransport(app=app), base_url="http://test"
        ) as client:
            yield client, identity
        assert provider.calls == before
        assert not files._readers and files.read_cache._users == 0
        assert sessions.kw["bind"].pool.checkedout() == 0


async def _request(
    client, method, identity, *, version="0" * 64, index=1, user="alice"
):
    headers = {"x-user": user}
    if method == "GET":
        return await client.get(PROGRESS, params=identity, headers=headers)
    payload = {**identity, "anchor": {"kind": "page", "index": index}}
    if method == "PUT":
        return await client.put(PROGRESS, json=payload, headers=headers)
    assert method == "POST"
    return await client.post(
        PROGRESS + "/sync",
        json={**payload, "progress_version": version},
        headers=headers,
    )


async def _saved_progress(sessions):
    async with sessions() as db:
        return [
            dict(row)
            for row in (
                await db.execute(
                    select(ContentProgress.__table__).order_by(ContentProgress.user_id)
                )
            ).mappings()
        ]


@pytest.mark.asyncio
async def test_managed_progress_sync_persists_replays_conflicts_and_legacy_put(
    managed_progress, publications
):
    client, identity = managed_progress
    _, sessions, _, _ = publications
    initial = await client.get(PROGRESS, params=identity)
    assert initial.status_code == 200, initial.text
    assert initial.headers["cache-control"] == "no-store"
    empty = initial.json()
    assert {key: empty[key] for key in identity} == identity
    assert empty["anchor"] is None and empty["updated_at"] is None
    assert empty["is_completed"] is False and empty["completed_at"] is None
    assert re.fullmatch(r"[0-9a-f]{64}", empty["progress_version"])
    assert await _saved_progress(sessions) == []
    # Revision-less GET discovers the current identity; it must not scan either.
    discovered = await client.get(
        PROGRESS,
        params={
            key: value for key, value in identity.items() if key != "document_revision"
        },
    )
    assert discovered.status_code == 200 and discovered.json() == empty

    change = {
        **identity,
        "progress_version": empty["progress_version"],
        "anchor": {"kind": "page", "index": 1},
    }
    saved = await client.post(PROGRESS + "/sync", json=change)
    assert saved.status_code == 200, saved.text
    assert saved.headers["cache-control"] == "no-store"
    confirmed = saved.json()
    assert confirmed["document_revision"] == identity["document_revision"]
    assert confirmed["anchor"] == change["anchor"]
    assert confirmed["progress_version"] != empty["progress_version"]
    assert confirmed["updated_at"] is not None and confirmed["is_completed"] is False
    persisted = await _saved_progress(sessions)
    assert len(persisted) == 1
    assert persisted[0]["document_revision"] == identity["document_revision"]
    assert persisted[0]["anchor_index"] == 1
    assert (await client.get(PROGRESS, params=identity)).json() == confirmed

    replay = await client.post(PROGRESS + "/sync", json=change)
    assert replay.status_code == 200 and replay.json() == confirmed
    assert replay.headers["cache-control"] == "no-store"
    assert (
        await _saved_progress(sessions) == persisted
    )  # Including activity timestamps.
    conflict = await client.post(
        PROGRESS + "/sync", json={**change, "anchor": {"kind": "page", "index": 0}}
    )
    assert conflict.status_code == 409, conflict.text
    assert conflict.json()["error"] == "content.page.progress.conflict"
    assert await _saved_progress(sessions) == persisted

    completed = await client.post(
        PROGRESS + "/sync",
        json={
            **change,
            "progress_version": confirmed["progress_version"],
            "is_completed": True,
        },
    )
    assert completed.status_code == 200, completed.text
    assert completed.json()["is_completed"] is True
    assert completed.json()["completed_at"] is not None
    backward = await _request(client, "PUT", identity, index=0)
    assert backward.status_code == 200, backward.text
    assert backward.json()["anchor"] == {"kind": "page", "index": 0}
    assert backward.json()["document_revision"] == identity["document_revision"]
    assert backward.json()["is_completed"] is True
    assert backward.json()["completed_at"] == completed.json()["completed_at"]
    assert (await client.get(PROGRESS, params=identity)).json() == backward.json()


@pytest.mark.asyncio
async def test_private_inclusions_and_withdrawal_preserve_saved_progress(
    managed_progress, publications
):
    client, identity = managed_progress
    _, sessions, ids, _ = publications
    alice = await _request(client, "PUT", identity)
    assert alice.status_code == 200, alice.text
    for method in ("GET", "PUT", "POST"):
        foreign = await _request(client, method, identity, user="bob")
        assert foreign.status_code == 404, foreign.text
    assert [row["user_id"] for row in await _saved_progress(sessions)] == ["alice"]

    async with sessions() as db:
        publication_id = await db.scalar(
            select(ContentPublication.id).where(
                ContentPublication.source_item_id == ids[1],
                ContentPublication.state == "active",
            )
        )
        await activate_content_publication(
            db, item_id=ids[1], publication_id=publication_id, user_id="bob"
        )
        await db.commit()
    bob = await _request(client, "GET", identity, user="bob")
    assert bob.status_code == 200, bob.text
    assert bob.json()["document_revision"] == identity["document_revision"]
    assert bob.json()["anchor"] is None and bob.json()["is_completed"] is False
    bob_saved = await _request(
        client,
        "POST",
        identity,
        user="bob",
        index=2,
        version=bob.json()["progress_version"],
    )
    assert bob_saved.status_code == 200, bob_saved.text
    assert bob_saved.json()["is_completed"] is True
    assert (await client.get(PROGRESS, params=identity)).json() == alice.json()
    before = await _saved_progress(sessions)
    async with sessions() as db:
        await withdraw_content_entry(db, item_id=ids[1], user_id="alice")
        await db.commit()
    for method in ("GET", "PUT", "POST"):
        removed = await _request(
            client, method, identity, index=0, version=alice.json()["progress_version"]
        )
        assert removed.status_code == 404, removed.text
    readable = await _request(client, "GET", identity, user="bob")
    assert readable.status_code == 200 and readable.json() == bob_saved.json()
    assert await _saved_progress(sessions) == before


@pytest.mark.asyncio
@pytest.mark.parametrize("historical_revision", [None, OTHER_REVISION])
async def test_historical_cursor_is_retained_but_never_restored_for_current_revision(
    managed_progress, publications, historical_revision
):
    client, identity = managed_progress
    _, sessions, _, _ = publications
    async with sessions() as db:
        db.add(
            ContentProgress(
                user_id="alice",
                source_type="comic",
                source_id=identity["source_id"],
                document_revision=historical_revision,
                anchor_kind="page",
                anchor_index=2,
                is_completed=True,
                word_counted_anchor_index=2,
                word_counted_total=37,
            )
        )
        await db.commit()
    before = await _saved_progress(sessions)
    initial = await client.get(PROGRESS, params=identity)
    assert initial.status_code == 200, initial.text
    assert initial.json()["document_revision"] == identity["document_revision"]
    assert initial.json()["anchor"] is None and initial.json()["is_completed"] is False
    assert await _saved_progress(sessions) == before
    saved = await _request(
        client, "POST", identity, version=initial.json()["progress_version"]
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["document_revision"] == identity["document_revision"]
    assert saved.json()["anchor"] == {"kind": "page", "index": 1}
    assert (
        saved.json()["is_completed"] is False and saved.json()["completed_at"] is None
    )
    rows = await _saved_progress(sessions)
    assert len(rows) == 1
    assert rows[0]["document_revision"] == identity["document_revision"]
    assert rows[0]["word_counted_anchor_index"] is None
    assert rows[0]["word_counted_total"] == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "invalid",
    [
        "missing-unit",
        "inactive-unit",
        "unit-revision",
        "missing-unit-map",
        "unit-map-index",
        "missing-publication",
        "retired-publication",
        "publication-revision",
    ],
)
async def test_progress_requires_current_unit_and_active_exact_publication(
    managed_progress, publications, invalid
):
    client, identity = managed_progress
    _, sessions, ids, _ = publications
    saved = await _request(client, "PUT", identity)
    assert saved.status_code == 200, saved.text
    before = await _saved_progress(sessions)
    async with sessions() as db:
        unit = await db.scalar(
            select(SourceItemUnit)
            .where(SourceItemUnit.source_item_id == ids[1])
            .options(source_unit_content_options())
        )
        publication = await db.scalar(
            select(ContentPublication).where(
                ContentPublication.source_item_id == ids[1],
                ContentPublication.state == "active",
            )
        )
        if invalid == "missing-unit":
            await db.delete(unit)
        elif invalid == "inactive-unit":
            unit.status = "inactive"
        elif invalid == "unit-revision":
            unit.detail_json = {**unit.detail_json, "document_revision": OTHER_REVISION}
        elif invalid in {"missing-unit-map", "unit-map-index"}:
            mapped = await db.get(
                ContentPublicationUnit, (publication.id, identity["source_id"])
            )
            if invalid == "missing-unit-map":
                await db.delete(mapped)
            else:
                mapped.unit_index = 1
        elif invalid == "missing-publication":
            for model in (ContentPublicationUnit, ContentPublicationResource):
                await db.execute(
                    delete(model).where(model.publication_id == publication.id)
                )
            await db.delete(publication)
        elif invalid == "retired-publication":
            publication.state = "retired"
        else:
            assert invalid == "publication-revision"
            publication.revision = OTHER_REVISION
        await db.commit()
    for method in ("GET", "PUT", "POST"):
        denied = await _request(
            client, method, identity, index=0, version=saved.json()["progress_version"]
        )
        assert denied.status_code == 404, denied.text
    assert await _saved_progress(sessions) == before


@pytest.mark.asyncio
async def test_stale_revision_and_invalid_write_contracts_do_not_change_progress(
    managed_progress, publications
):
    client, identity = managed_progress
    _, sessions, _, _ = publications
    saved = await _request(client, "PUT", identity)
    assert saved.status_code == 200, saved.text
    before = await _saved_progress(sessions)
    for method in ("GET", "PUT", "POST"):
        stale = await _request(
            client,
            method,
            {**identity, "document_revision": OTHER_REVISION},
            version=saved.json()["progress_version"],
        )
        assert stale.status_code == 409, stale.text
        assert stale.json()["error"] == "content.revision.changed"
    without_revision = {
        key: value for key, value in identity.items() if key != "document_revision"
    }
    for method in ("PUT", "POST"):
        missing = await _request(client, method, without_revision)
        assert missing.status_code == 422, missing.text
        null = await _request(client, method, {**identity, "document_revision": None})
        assert null.status_code == 422, null.text
    for malformed in ("", "not-a-revision", "sha256:" + "a" * 63, "sha256:" + "A" * 64):
        invalid = await _request(
            client, "POST", {**identity, "document_revision": malformed}
        )
        assert invalid.status_code == 422, invalid.text
    for method in ("PUT", "POST"):
        out_of_bounds = await _request(
            client, method, identity, index=3, version=saved.json()["progress_version"]
        )
        assert out_of_bounds.status_code == 400, out_of_bounds.text
    assert await _saved_progress(sessions) == before


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["PUT", "POST"])
@pytest.mark.parametrize("change", ["withdrawal", "revision", "publication", "unit"])
async def test_final_write_lock_rechecks_changes_after_closing_admission_session(
    managed_progress, publications, monkeypatch, method, change
):
    client, identity = managed_progress
    _, sessions, ids, _ = publications
    saved = await _request(client, "PUT", identity)
    assert saved.status_code == 200, saved.text
    before = await _saved_progress(sessions)
    lock = comic_revision_service.lock_indexed_comic_publication
    entered = []

    async def change_before_lock(db, **kwargs):
        # Deterministic read/lock boundary, not a timed concurrent task. The
        # single-connection pool proves the provisional admission released SQL.
        assert not entered
        entered.append(True)
        assert not db.in_transaction()
        assert sessions.kw["bind"].pool.checkedout() == 0
        async with sessions() as writer:
            if change == "withdrawal":
                await withdraw_content_entry(writer, item_id=ids[1], user_id="alice")
            elif change == "revision":
                item = await get_source_item_content(writer, ids[1])
                item.detail_json = {
                    **item.detail_json,
                    "document_revision": OTHER_REVISION,
                }
            elif change == "publication":
                publication = await writer.scalar(
                    select(ContentPublication).where(
                        ContentPublication.source_item_id == ids[1],
                        ContentPublication.state == "active",
                    )
                )
                publication.state = "retired"
            else:
                unit = await writer.scalar(
                    select(SourceItemUnit)
                    .where(SourceItemUnit.source_item_id == ids[1])
                    .options(source_unit_content_options())
                )
                unit.detail_json = {
                    **unit.detail_json,
                    "document_revision": OTHER_REVISION,
                }
            await writer.commit()
        # Retiring a publication/changing its unit leaves filename and item
        # revision valid: only re-admission of managed maps under this lock fails.
        return await lock(db, **kwargs)

    monkeypatch.setattr(
        comic_revision_service, "lock_indexed_comic_publication", change_before_lock
    )
    rejected = await _request(
        client, method, identity, index=0, version=saved.json()["progress_version"]
    )
    assert entered == [True]
    assert rejected.status_code == (409 if change == "revision" else 404), rejected.text
    assert await _saved_progress(sessions) == before
