# ruff: noqa: F811 -- shared parameterized SQL fixture
"""Received HTTP-style intake -> real native preparation -> managed activation.

Real SQLite/PostgreSQL and deterministic local/S3; never reads provider secrets.
Ordinary product reader/CF routes have their separate cutover acceptance gates.
"""

import asyncio
from datetime import timedelta
import gzip
from io import BytesIO
import json
import sys
from types import SimpleNamespace

import pytest
import pytest_asyncio
from pypdf import PdfWriter
from sqlalchemy import func, select

from app.config import Settings
from app.core.datetime_utils import utc_now
from app.core.db import Base
from app.models.content.content_orm import ContentSource, SourceItem, SourceItemUnit
from app.models.content.content_parse_report_orm import ContentParseReport
from app.models.content.content_publication_orm import ContentPublication
from app.models.content.content_upload_orm import ContentUploadAsset, ContentUploadClaim
from app.models.content.library_entry_orm import LibraryEntry
from app.models.core.managed_storage_orm import ManagedObject
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.content_publications import (
    ContentPublicationError,
    resolve_content_resource,
    withdraw_content_entry,
)
from app.services.content.core.resource_paths import ContentResourcePaths
from app.services.content.subscription.source_summary_service import (
    _build_content_source_summary,
)
from app.services.content.upload.module import (
    ContentUploadModule,
    ContentUploadModuleError,
)
from app.services.content.upload.store import FilesystemContentUploadStore
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import (
    FilesystemObjectStore,
    ManagedStorage,
    StorageError,
)
from app.services.core.storage_materialization import (
    DiskBudget,
    StorageMaterializations,
)
from app.services.core.storage_workspace import StorageWorkspaces
from tests.helpers.managed_storage import fake_s3
from tests.helpers.epub_fixtures import (
    EpubDocument,
    EpubFixtureSpec,
    write_epub_fixture,
)
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.test_epub_import_builder import image_book

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(params=["local", "s3"], loop_scope="function")
async def reading_upload(library_database, request, tmp_path, monkeypatch):
    engine, sessions = library_database
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    root = tmp_path / "content"
    store = FilesystemContentUploadStore(ContentResourcePaths.from_root(root))
    s3, provider = fake_s3()
    files = ManagedFiles(
        sessions,
        ManagedStorage(
            FilesystemObjectStore(root / ".objects"), s3=s3, default=request.param
        ),
    )
    scratch = root / ".work"
    scratch.mkdir()
    budget = DiskBudget(scratch, total_bytes=4 * 1024**3, min_free_bytes=0)
    files.materializations = StorageMaterializations(
        scratch / "materializations", budget, files.storage, files.work
    )
    files.workspaces = StorageWorkspaces(
        scratch / "preparation",
        budget,
        files.work,
        materializations=files.materializations,
    )
    config = Settings(
        _env_file=None,
        CONTENT_ROOT=str(root),
        CONTENT_UPLOAD_MAX_BYTES=1024**2,
        CONTENT_UPLOAD_MIN_FREE_BYTES=0,
        CONTENT_UPLOAD_RATE_LIMIT_PER_HOUR=100,
    )

    async def forbid_scan():
        pytest.fail("a received managed upload must never scan/refresh the library")

    module = ContentUploadModule(
        session_factory=sessions,
        store=store,
        config=config,
        managed_files=files,
        index_runner=forbid_scan,
        schedule_background=False,
    )

    original_failure = module._mark_failed

    async def fail_with_diagnostic(*args, **kwargs):
        if isinstance(error := sys.exception(), (AttributeError, TypeError)):
            raise error
        return await original_failure(*args, **kwargs)

    monkeypatch.setattr(module, "_mark_failed", fail_with_diagnostic)

    async def no_cache_effects(*args):
        pass

    monkeypatch.setattr(
        "app.services.content.upload.module.invalidate_content", no_cache_effects
    )
    original_publish = files.storage.publish

    def publish_without_connection(*args, **kwargs):
        assert engine.pool.checkedout() == 0
        return original_publish(*args, **kwargs)

    monkeypatch.setattr(files.storage, "publish", publish_without_connection)
    try:
        yield module, files, sessions, store, provider
    finally:
        await module.shutdown()
        await files.aclose()


def uploaded(name, payload):
    return SimpleNamespace(filename=name, file=BytesIO(payload))


def book_input(tmp_path, kind):
    if kind == "epub":
        source, _ = image_book(
            tmp_path / "private-filename.epub", author="  Élodie Reed  "
        )
        return source.read_bytes()
    writer = PdfWriter()
    writer.add_blank_page(width=120, height=160)
    writer.add_metadata({"/Author": "Leila Shah"})
    with BytesIO() as output:
        writer.write(output)
        return output.getvalue()


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["epub", "pdf"])
async def test_intake_publishes_directly_without_scanned_source_and_reuses_private_entries(
    reading_upload, tmp_path, kind
):
    module, files, sessions, store, provider = reading_upload
    payload = book_input(tmp_path, kind)
    first = await module.accept(
        user_id="alice", upload=uploaded(f"alice-private-name.{kind}", payload)
    )
    assert files.workspaces.budget.used_bytes == len(payload)
    await module._process_asset(first.asset_id)
    ready = await module.get(user_id="alice", upload_id=first.upload_id)
    assert ready.status == "ready", ready.error
    assert ready.item_id and ready.source_item_id
    assert "alice-private-name" not in ready.title
    assert files.workspaces.budget.used_bytes == 0
    assert not list(store.managed_root.rglob("content.*"))
    assert not list(store.incoming_root.iterdir())
    assert not list(files.workspaces.root.iterdir())
    async with sessions() as db:
        asset = await db.get(ContentUploadAsset, ready.asset_id)
        assert asset.storage_rel_path is None
        item = await get_source_item_content(db, ready.source_item_id)
        # Publication rechecks refresh the identity map under autoflush=False;
        # the public metadata extracted by native validation must survive them.
        assert item.title == ready.title
        assert item.detail_json["storage_mode"] == "managed"
        assert "alice-private-name" not in json.dumps(item.detail_json)
        summary = await _build_content_source_summary(
            db, user_id="alice", collection="reading", preview_limit=1
        )
        (preview,) = summary.collections["reading"].previews
        assert preview.subtitle == {"epub": "Élodie Reed", "pdf": "Leila Shah"}[kind]
        units = list(
            await db.scalars(
                select(SourceItemUnit).where(SourceItemUnit.source_item_id == item.id)
            )
        )
        identities = [unit.source_id for unit in units]
        snapshot = await resolve_content_resource(
            db, user_id="alice", item_id=item.id, source_id=identities[0]
        )
        with pytest.raises(ContentPublicationError, match="content.not_found"):
            await resolve_content_resource(
                db, user_id="bob", item_id=item.id, source_id=identities[0]
            )
    if kind == "epub":
        member = snapshot.resource.delivery
        raw = await files.read_range(
            snapshot.resource.object_id,
            start=member.offset,
            end=member.offset + member.length - 1,
        )
        assert isinstance(json.loads(gzip.decompress(raw)), dict)
    else:
        async with files.stream(snapshot.resource.object_id, start=0, end=15) as stream:
            assert await stream.read(16) == payload[:16]
    puts = len(provider.calls)
    second = await module.accept(
        user_id="bob", upload=uploaded(f"bob-name.{kind}", payload)
    )
    assert second.status == "ready" and second.asset_id == first.asset_id
    assert len(provider.calls) == puts
    assert files.workspaces.budget.used_bytes == 0
    async with sessions() as db:
        await withdraw_content_entry(db, item_id=item.id, user_id="alice")
        await db.commit()
    async with sessions() as db:
        assert (
            await resolve_content_resource(
                db, user_id="bob", item_id=item.id, source_id=identities[0]
            )
        ).revision == snapshot.revision
        await withdraw_content_entry(db, item_id=item.id, user_id="bob")
        await db.commit()
    # A new verified intake reattaches still-retained objects, not historical claims.
    again = await module.accept(
        user_id="alice", upload=uploaded(f"renamed.{kind}", payload)
    )
    assert again.status == "ready"
    assert again.title == ready.title
    assert len(provider.calls) == puts
    async with sessions() as db:
        assert (await db.get(SourceItem, ready.source_item_id)).title == ready.title
        assert set(await db.scalars(select(ManagedObject.state))) == {"ready"}
        assert (
            await db.scalar(select(func.count()).select_from(ContentPublication)) == 1
        )
        assert (
            list(
                await db.scalars(
                    select(SourceItemUnit.source_id).where(
                        SourceItemUnit.source_item_id == item.id
                    )
                )
            )
            == identities
        )
        bob = await db.scalar(select(LibraryEntry).where(LibraryEntry.user_id == "bob"))
        assert bob.status == "removed"
    # Transitional legacy scans cannot deactivate or overwrite DB-managed items,
    # even when an old acquisition copy happens to match the same catalog ID.
    from app.services.content.subscription.source_subscription_service import (
        _refresh_source_items_for_source,
    )

    async with sessions() as db:
        source = await db.scalar(
            select(ContentSource).where(ContentSource.id == item.source_db_id)
        )
        assert (
            await _refresh_source_items_for_source(
                db, source, prepared_reading_items=[]
            )
            == 0
        )
        assert (
            await _refresh_source_items_for_source(
                db,
                source,
                prepared_reading_items=[
                    {
                        "item_id": item.item_id,
                        "title": "scanner overwrite",
                        "detail_json": {"source_format": kind},
                    }
                ],
            )
            == 0
        )
        await db.commit()
    async with sessions() as db:
        persisted = await get_source_item_content(db, item.id)
        assert persisted.status == "active" and persisted.title != "scanner overwrite"
        assert persisted.detail_json["storage_mode"] == "managed"


@pytest.mark.asyncio
async def test_removed_bytes_require_fresh_intake_then_preserve_source_and_unit_identity(
    reading_upload, tmp_path
):
    module, files, sessions, _, _ = reading_upload
    payload = book_input(tmp_path, "epub")
    first = await module.accept(
        user_id="alice", upload=uploaded("source.epub", payload)
    )
    await module._process_asset(first.asset_id)
    ready = await module.get(user_id="alice", upload_id=first.upload_id)
    assert ready.status == "ready"
    async with sessions() as db:
        ids = list(await db.scalars(select(SourceItemUnit.source_id)))
        await withdraw_content_entry(db, item_id=ready.source_item_id, user_id="alice")
        await db.commit()
    assert await files.collect(now=utc_now() + timedelta(days=31)) > 0
    again = await module.accept(user_id="alice", upload=uploaded("again.epub", payload))
    assert again.status == "queued" and again.asset_id == first.asset_id
    await module._process_asset(first.asset_id)
    ready_again = await module.get(user_id="alice", upload_id=first.upload_id)
    assert ready_again.status == "ready", ready_again.error
    assert ready_again.source_item_id == ready.source_item_id
    async with sessions() as db:
        assert list(await db.scalars(select(SourceItemUnit.source_id))) == ids
        assert (
            await db.scalar(
                select(func.count())
                .select_from(ContentPublication)
                .where(ContentPublication.state == "active")
            )
            == 1
        )


@pytest.mark.asyncio
async def test_withdrawal_during_preparation_never_regrants_old_intake(
    reading_upload, tmp_path, monkeypatch
):
    module, files, sessions, _, _ = reading_upload
    first = await module.accept(
        user_id="alice", upload=uploaded("source.epub", book_input(tmp_path, "epub"))
    )
    original = module._activate_managed_reading

    async def withdraw_before_activation(
        asset_id, processing_id, target, candidate, title, *, author
    ):
        async with sessions() as db:
            # A historical inclusion can be withdrawn after this intake's item
            # association is resolved, but before its candidate activates.
            db.add(
                LibraryEntry(
                    user_id="alice", source_item_id=target.item_db_id, status="active"
                )
            )
            await db.flush()
            await withdraw_content_entry(db, item_id=target.item_db_id, user_id="alice")
            await db.commit()
        return await original(
            asset_id, processing_id, target, candidate, title, author=author
        )

    monkeypatch.setattr(module, "_activate_managed_reading", withdraw_before_activation)
    await module._process_asset(first.asset_id)
    assert (
        await module.get(user_id="alice", upload_id=first.upload_id)
    ).status == "ready"
    async with sessions() as db:
        assert set(await db.scalars(select(ManagedObject.state))) == {"retired"}
        assert set(await db.scalars(select(LibraryEntry.status))) == {"removed"}
        assert not any(await db.scalars(select(ContentUploadClaim.inclusion_pending)))


@pytest.mark.asyncio
async def test_intake_capacity_rejects_before_receiving_and_never_evicts_active_work(
    reading_upload,
):
    module, files, _, store, _ = reading_upload
    budget = files.workspaces.budget
    budget.total_bytes = 8
    with pytest.raises(ContentUploadModuleError) as raised:
        await module.accept(user_id="alice", upload=uploaded("small.pdf", b"123"))
    assert raised.value.code == "content_upload.insufficient_storage"
    assert budget.used_bytes == 0
    assert not list(store.incoming_root.iterdir())


@pytest.mark.asyncio
async def test_shutdown_retains_received_intent_for_same_generation_recovery(
    reading_upload, tmp_path, monkeypatch
):
    module, files, sessions, store, _ = reading_upload
    first = await module.accept(
        user_id="alice", upload=uploaded("source.epub", book_input(tmp_path, "epub"))
    )
    started = asyncio.Event()

    async def paused_worker(*args, **kwargs):
        started.set()
        await asyncio.Future()

    monkeypatch.setattr(
        "app.services.content.upload.module.run_in_fresh_process", paused_worker
    )
    task = asyncio.create_task(module._process_asset(first.asset_id))
    await started.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert store.staged_path(first.asset_id).is_file()
    assert not list(files.workspaces.root.iterdir())
    scheduled = []
    monkeypatch.setattr(
        module,
        "_schedule",
        lambda asset_id, **kwargs: scheduled.append((asset_id, kwargs)) or True,
    )
    assert await module.resume_pending() == 1
    assert scheduled == [(first.asset_id, {"processing_id": first.asset_id})]
    async with sessions() as db:
        assert (await db.get(ContentUploadAsset, first.asset_id)).status == "queued"


@pytest.mark.asyncio
async def test_partial_publication_is_terminal_and_only_fresh_intake_can_publish_again(
    reading_upload, tmp_path, monkeypatch
):
    module, files, sessions, store, _ = reading_upload
    payload = book_input(tmp_path, "epub")
    original = files.storage.publish
    calls = 0

    def fail_component(*args, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 2:
            raise StorageError("storage.unavailable")
        return original(*args, **kwargs)

    monkeypatch.setattr(files.storage, "publish", fail_component)
    first = await module.accept(
        user_id="alice", upload=uploaded("source.epub", payload)
    )
    await module._process_asset(first.asset_id)
    failed = await module.get(user_id="alice", upload_id=first.upload_id)
    assert (
        failed.status == "failed"
        and failed.error.code == "content_upload.storage_failed"
    )
    assert files.workspaces.budget.used_bytes == 0
    assert not list(store.incoming_root.iterdir())
    assert not list(files.workspaces.root.iterdir())
    assert await module.resume_pending() == 0
    async with sessions() as db:
        assert (
            await db.scalar(select(func.count()).select_from(ContentPublication)) == 0
        )
        assert await db.scalar(select(func.count()).select_from(LibraryEntry)) == 0
        assert not any(await db.scalars(select(ContentUploadClaim.inclusion_pending)))
    monkeypatch.setattr(files.storage, "publish", original)
    retry = await module.accept(
        user_id="alice", upload=uploaded("source.epub", payload)
    )
    assert retry.asset_id == first.asset_id and retry.status == "queued"
    await module._process_asset(first.asset_id)
    assert (
        await module.get(user_id="alice", upload_id=first.upload_id)
    ).status == "ready"


@pytest.mark.asyncio
async def test_request_cancellation_after_claim_commit_preserves_received_generation(
    reading_upload, tmp_path, monkeypatch
):
    module, files, sessions, store, _ = reading_upload
    committed, release = asyncio.Event(), asyncio.Event()
    original = module._claim_received
    outcome = None

    async def claim_then_wait(**kwargs):
        nonlocal outcome
        outcome = await original(**kwargs)
        committed.set()
        await release.wait()
        return outcome

    monkeypatch.setattr(module, "_claim_received", claim_then_wait)
    payload = book_input(tmp_path, "epub")
    request = asyncio.create_task(
        module.accept(user_id="alice", upload=uploaded("source.epub", payload))
    )
    await committed.wait()
    request.cancel()
    await asyncio.sleep(0)
    request.cancel()
    release.set()
    with pytest.raises(asyncio.CancelledError):
        await request
    assert outcome is not None
    assert store.staged_path(outcome.processing_id).read_bytes() == payload
    assert files.workspaces.budget.used_bytes == len(payload)
    async with sessions() as db:
        asset = await db.get(ContentUploadAsset, outcome.asset_id)
        assert asset.status == "queued" and asset.processing_id == outcome.processing_id
    await module._process_asset(outcome.asset_id)
    assert (
        await module.get(user_id="alice", upload_id=outcome.claim_id)
    ).status == "ready"


@pytest.mark.asyncio
async def test_epub_without_readable_units_reports_content_failure(
    reading_upload, tmp_path
):
    module, files, sessions, store, _ = reading_upload
    source = write_epub_fixture(
        tmp_path / "short.epub",
        EpubFixtureSpec(
            documents=[
                EpubDocument(
                    item_id="chapter",
                    href="chapter.xhtml",
                    title="Chapter",
                    body="<p>This is the first sentence. This is the second sentence.</p>",
                )
            ]
        ),
    )
    first = await module.accept(
        user_id="alice", upload=uploaded("short.epub", source.read_bytes())
    )
    await module._process_asset(first.asset_id)
    failed = await module.get(user_id="alice", upload_id=first.upload_id)
    assert failed.status == "failed"
    assert failed.error.code == "content_upload.index_failed"
    assert failed.error.retryable is False
    assert not list(store.incoming_root.iterdir())
    assert files.workspaces.budget.used_bytes == 0
    async with sessions() as db:
        assert (
            await db.scalar(select(func.count()).select_from(ContentPublication)) == 0
        )
        assert await db.scalar(select(func.count()).select_from(LibraryEntry)) == 0
        asset = await db.get(ContentUploadAsset, first.asset_id)
        item = await get_source_item_content(db, asset.source_item_id)
        candidate = item.detail_json["epub_artifact_candidate"]
        assert "parse_report" not in candidate
        report = await db.get(ContentParseReport, candidate["parse_report_id"])
        assert report.source_item_id == item.id
        assert report.operation_key == f"upload:{asset.processing_id}"
        assert report.report_json["metrics"]["useful_unit_count"] == 0


@pytest.mark.asyncio
async def test_validation_failure_never_publishes_and_releases_all_scratch(
    reading_upload,
):
    module, files, sessions, store, provider = reading_upload
    first = await module.accept(
        user_id="alice", upload=uploaded("private.pdf", b"not a PDF")
    )
    await module._process_asset(first.asset_id)
    failed = await module.get(user_id="alice", upload_id=first.upload_id)
    assert failed.status == "failed"
    assert failed.error.code == "content_upload.format_mismatch"
    assert not provider.calls
    assert not list(store.incoming_root.iterdir())
    assert files.workspaces.budget.used_bytes == 0
    async with sessions() as db:
        assert await db.scalar(select(func.count()).select_from(ManagedObject)) == 0
