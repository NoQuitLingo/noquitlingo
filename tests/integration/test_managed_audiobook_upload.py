# ruff: noqa: F811 -- shared parameterized SQL fixture
"""Received sessions -> bounded real validation -> private managed publication."""

import asyncio
from datetime import timedelta
import json
from pathlib import Path
import shutil
from types import SimpleNamespace

import pytest
import pytest_asyncio
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.config import Settings
from app.core.datetime_utils import utc_now
from app.db.pragmas import install_sqlite_pragmas
from app.models.content.audiobook_orm import AudiobookPreparedTranscript
from app.models.content.audiobook_transcript_orm import (
    AudiobookTranscriptDocument,
    AudiobookTranscriptSelection,
    AudiobookTranscriptStagingPart,
)
from app.models.content.content_orm import (
    ContentIndexState,
    ContentSource,
    SourceItem,
    SourceItemUnit,
)
from app.models.content.content_publication_orm import (
    ContentPublication,
    ContentPublicationResource,
    ContentPublicationUnit,
)
from app.models.content.content_upload_orm import (
    ContentUploadAsset,
    ContentUploadClaim,
    ContentUploadSession,
    ContentUploadSessionFile,
)
from app.models.content.content_upload_schemas import ContentUploadSessionCreate
from app.models.content.library_entry_orm import LibraryEntry
from app.models.core.managed_storage_orm import (
    ManagedObject,
    ManagedObjectPublication,
    ManagedObjectReference,
)
from app.models.core.preferences_orm import UserPreference
from app.services.content.core.content_payloads import (
    get_source_item_content,
    source_unit_content_options,
)
from app.services.content.core.content_publications import (
    ContentPublicationError,
    resolve_content_resource,
)
from app.services.content.core.library_commands import remove_imported_library_entry
from app.services.content.core.resource_paths import ContentResourcePaths
from app.services.content.upload import module as upload_module
from app.services.content.upload.module import ContentUploadModule
from app.services.content.upload.store import FilesystemContentUploadStore
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import (
    FilesystemObjectStore,
    ManagedStorage,
    StorageError,
)
from app.services.core.storage_materialization import DiskBudget
from app.services.core.storage_workspace import StorageWorkspaces
from tests.helpers.managed_storage import fake_s3
from tests.helpers.library_runtime import library_database  # noqa: F401
from tests.test_audiobook_import import audiobook_input
from tests.test_audiobook_upload_session_unit import _pcm_wav_bytes

pytestmark = pytest.mark.integration


@pytest_asyncio.fixture(params=["local", "s3"], loop_scope="function")
async def audio(library_database, request, tmp_path, monkeypatch):
    schema_engine, _ = library_database
    kwargs = {}
    if schema_engine.dialect.name == "postgresql":
        async with schema_engine.connect() as connection:
            schema = await connection.scalar(text("SELECT current_schema()"))
        kwargs["connect_args"] = {"server_settings": {"search_path": schema}}
    engine = create_async_engine(
        schema_engine.url, pool_size=1, max_overflow=0, **kwargs
    )
    if engine.dialect.name == "sqlite":
        install_sqlite_pragmas(engine, database_url=str(engine.url))
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    async with engine.begin() as connection:
        for model in (
            ContentSource,
            SourceItem,
            SourceItemUnit,
            ContentIndexState,
            LibraryEntry,
            UserPreference,
            ContentUploadAsset,
            ContentUploadClaim,
            ContentUploadSession,
            ContentUploadSessionFile,
            ManagedObject,
            ManagedObjectPublication,
            ManagedObjectReference,
            ContentPublication,
            ContentPublicationResource,
            ContentPublicationUnit,
            AudiobookTranscriptDocument,
            AudiobookPreparedTranscript,
            AudiobookTranscriptSelection,
            AudiobookTranscriptStagingPart,
        ):
            await connection.run_sync(model.__table__.create)
    root = tmp_path / "content"
    store = FilesystemContentUploadStore(ContentResourcePaths.from_root(root))
    s3, provider = fake_s3()
    files = ManagedFiles(
        sessions,
        ManagedStorage(
            FilesystemObjectStore(root / ".objects"),
            s3=s3,
            default=request.param,
        ),
    )
    scratch = root / ".work"
    scratch.mkdir()
    # Tiny books must not require an unconditional 4 GiB reservation.
    budget = DiskBudget(scratch, total_bytes=192 * 1024**2, min_free_bytes=0)
    files.workspaces = StorageWorkspaces(scratch / "preparation", budget, files.work)
    config = Settings(
        _env_file=None,
        CONTENT_ROOT=str(root),
        CONTENT_UPLOAD_MIN_FREE_BYTES=0,
        CONTENT_UPLOAD_MAX_ACTIVE_PER_USER=8,
        CONTENT_UPLOAD_MAX_ACTIVE_GLOBAL=8,
        CONTENT_UPLOAD_RATE_LIMIT_PER_HOUR=100,
    )

    def forbidden(*args, **kwargs):
        raise AssertionError("managed intake used legacy scanner publication")

    async def no_cache(*args):
        pass

    monkeypatch.setattr(
        "app.services.content.upload.module.invalidate_content", no_cache
    )
    monkeypatch.setattr(
        "app.services.content.core.library_commands.invalidate_content", no_cache
    )
    for name in (
        "finalize_audiobook_manifest",
        "publish_audiobook",
        "find_published_audiobook",
        "create_audiobook_work_dir",
        "delete_audiobook_work_dir",
        "quarantine_removed_audiobook",
    ):
        monkeypatch.setattr(store, name, forbidden)
    owners = []

    def owner(**kwargs):
        module = ContentUploadModule(
            session_factory=sessions,
            store=store,
            config=config,
            managed_files=files,
            schedule_background=False,
            audiobook_index_runner=forbidden,
            **kwargs,
        )
        owners.append(module)
        return module

    module = owner()
    publish = files.storage.publish
    published = []

    def checked_publish(path, *args, **kwargs):
        assert engine.pool.checkedout() == 0
        assert budget.used_bytes > 0
        assert Path(path).is_relative_to(files.workspaces.root)
        published.append(Path(path))
        return publish(path, *args, **kwargs)

    monkeypatch.setattr(files.storage, "publish", checked_publish)

    async def receive(user="alice", *, kind="file", inputs=None):
        inputs = inputs or {"1.wav": _pcm_wav_bytes()}
        created = await module.create_session(
            user_id=user,
            request=ContentUploadSessionCreate(
                content_kind="audiobook",
                input_kind=kind,
                name="private-picker-name",
                files=[
                    {"relative_path": name, "size_bytes": len(data)}
                    for name, data in inputs.items()
                ],
            ),
        )
        for item in created.files:
            data = inputs[item.relative_path]
            for offset, chunk in ((0, data[:100]), (100, data[100:])):
                if chunk:
                    await module.append_session_chunk(
                        user_id=user,
                        session_id=created.session_id,
                        file_id=item.file_id,
                        offset=offset,
                        payload=chunk,
                    )
        await module.complete_session(user_id=user, session_id=created.session_id)
        return created.session_id

    async def ready(session_id, user="alice", *, active_owner=None):
        active_owner = active_owner or module
        await active_owner._finalize_session(session_id)
        result = await active_owner.get_session(user_id=user, session_id=session_id)
        assert result.status == "linked", result.error
        assert result.upload.status == "ready", result.upload.error
        return result.upload

    async def remove(item_id, user="alice"):
        return await remove_imported_library_entry(
            sessions,
            user_id=user,
            kind="audiobook",
            item_id=item_id,
        )

    try:
        yield SimpleNamespace(
            module=module,
            files=files,
            store=store,
            engine=engine,
            sessions=sessions,
            owner=owner,
            receive=receive,
            ready=ready,
            remove=remove,
            published=published,
            budget=budget,
            provider=provider,
        )
    finally:
        for module in owners:
            await module.shutdown()
        await files.aclose()
        await engine.dispose()


async def entries(audio):
    async with audio.sessions() as db:
        return dict(
            (await db.execute(select(LibraryEntry.user_id, LibraryEntry.status))).all()
        )


@pytest.mark.asyncio
async def test_explicit_reimport_rebuilds_an_older_managed_import_contract(audio):
    from app.services.content.audiobook.audiobook_import import (
        audiobook_import_build_fingerprint,
    )

    first = await audio.ready(await audio.receive())
    async with audio.sessions() as db:
        asset = await db.get(ContentUploadAsset, first.asset_id)
        assert not await audio.module._managed_audiobook_rebuild_needed(db, asset)
        active = await db.scalar(
            select(ContentPublication).where(ContentPublication.state == "active")
        )
        active.build_fingerprint = (
            "f" * 64
        )  # Previous import contract, not a missing object.
        unit_ids = list(await db.scalars(select(SourceItemUnit.id)))
        await db.flush()
        assert await audio.module._managed_audiobook_rebuild_needed(db, asset)
        await db.commit()
    second = await audio.ready(await audio.receive("bob"), "bob")
    assert (second.asset_id, second.source_item_id, second.item_id) == (
        first.asset_id,
        first.source_item_id,
        first.item_id,
    )
    async with audio.sessions() as db:
        asset = await db.get(ContentUploadAsset, first.asset_id)
        assert not await audio.module._managed_audiobook_rebuild_needed(db, asset)
        active = await db.scalar(
            select(ContentPublication).where(ContentPublication.state == "active")
        )
        assert active.build_fingerprint == audiobook_import_build_fingerprint(
            asset.sha256
        )
        assert list(await db.scalars(select(SourceItemUnit.id))) == unit_ids
    assert await entries(audio) == {"alice": "active", "bob": "active"}


@pytest.mark.asyncio
@pytest.mark.parametrize("kind", ["file", "zip"])
async def test_received_components_survive_all_input_removal_and_completed_replay(
    audio, tmp_path, kind, monkeypatch
):
    inputs, expected = audiobook_input(tmp_path, kind)
    received = {
        item.relative_path: Path(item.physical_path).read_bytes() for item in inputs
    }
    session_id = await audio.receive(kind=kind, inputs=received)
    shutil.rmtree(tmp_path / "inputs")
    (tmp_path / "package.zip").unlink(missing_ok=True)
    ready = await audio.ready(session_id)
    assert ready.item_id == f"managed-{ready.asset_id}"
    assert ready.title == ("Audiobook" if kind == "file" else "Shared package")
    assert audio.budget.used_bytes == 0
    assert not audio.store.session_ids()
    assert not list(audio.files.workspaces.root.iterdir())
    assert not list(audio.store.work_root.iterdir())
    async with audio.sessions() as db:
        asset = await db.get(ContentUploadAsset, ready.asset_id)
        item = await get_source_item_content(db, ready.source_item_id)
        assert asset.processing_id == session_id and asset.storage_rel_path is None
        assert item.checksum == asset.sha256 and not item.checksum.startswith("sha256:")
        assert item.detail_json["storage_mode"] == "managed"
        assert item.detail_json["upload_asset_sha256"] == asset.sha256
        assert "private-picker-name" not in json.dumps(item.detail_json)
        publication = await db.scalar(select(ContentPublication))
        assert publication.operation_key == f"upload:{session_id}"
        resources = {
            r.resource_key: r.object_id
            for r in await db.scalars(select(ContentPublicationResource))
        }
        units = list(
            await db.scalars(
                select(SourceItemUnit)
                .options(source_unit_content_options())
                .order_by(SourceItemUnit.unit_index)
            )
        )
        assert [u.title for u in units] == (["1"] if kind == "file" else ["1", "2"])
        for unit in units:
            assert unit.detail_json["package_fingerprint"] == asset.sha256
            assert unit.detail_json["normalized_transcript_version"] == 1
        imported_id = units[0].detail_json["imported_transcript_publication_id"]
        if kind == "zip":
            transcript = await db.get(AudiobookPreparedTranscript, imported_id)
            assert transcript.source_revision == asset.sha256
            document = await db.get(AudiobookTranscriptDocument, transcript.document_id)
            assert "An imported sentence." in document.content_json
            assert units[1].detail_json["imported_transcript_publication_id"] is None
        else:
            assert imported_id is None
        assert (
            await db.scalar(
                select(func.count()).select_from(AudiobookTranscriptStagingPart)
            )
            == 0
        )
        with pytest.raises(ContentPublicationError):
            await resolve_content_resource(
                db, user_id="bob", item_id=item.id, source_id=units[0].source_id
            )
    paths = {"media/000001.wav": "1.wav"}
    if kind == "zip":
        paths.update(
            {
                "media/000002.wav": "2.wav",
                "source-subtitles/000001.srt": "1.srt",
                "cover/cover.png": "cover.png",
                "source-metadata/metadata.json": "metadata.json",
            }
        )
    for key, source in paths.items():
        async with audio.sessions() as db:
            resource = await resolve_content_resource(
                db, user_id="alice", item_id=item.id, resource_key=key
            )
        async with audio.files.stream(resource.resource.object_id) as stream:
            body = bytearray()
            while chunk := await stream.read():
                body.extend(chunk)
        assert body == expected[source]
        assert (
            await audio.files.read_range(resource.resource.object_id, start=1, end=15)
            == expected[source][1:16]
        )
        if key.startswith("media/"):
            assert resources["source/" + key] == resources[key]
    assert len(set(resources.values())) == len(paths) + 1
    async with audio.files.stream(resources["resources"]) as stream:
        directory = json.loads(await stream.read())
    assert directory["book_id"] == ready.item_id
    assert "private-picker-name" not in json.dumps(directory)

    def unexpected(*args, **kwargs):
        raise AssertionError("completed session revalidated")

    monkeypatch.setattr(audio.module, "_prepare_managed_audiobook", unexpected)
    await audio.module._finalize_session(session_id)
    assert (
        await audio.module.complete_session(user_id="alice", session_id=session_id)
    ).upload.status == "ready"
    await audio.remove(ready.item_id)
    await audio.module._finalize_session(session_id)
    await audio.module.complete_session(user_id="alice", session_id=session_id)
    assert await entries(audio) == {"alice": "removed"}
    assert await audio.module.resume_pending() == 0


@pytest.mark.asyncio
async def test_fresh_intake_reattaches_retained_bytes_and_rebuilds_deleted_bytes_without_old_claims(
    audio,
):
    first = await audio.ready(await audio.receive())
    async with audio.sessions() as db:
        unit_ids = list(
            (
                await db.execute(select(SourceItemUnit.id, SourceItemUnit.source_id))
            ).all()
        )
    puts = len(audio.published)
    bob = await audio.ready(await audio.receive("bob"), "bob")
    assert bob.asset_id == first.asset_id and len(audio.published) == puts
    await audio.remove(first.item_id)
    await audio.remove(first.item_id, "bob")
    again = await audio.ready(await audio.receive())
    assert again.source_item_id == first.source_item_id and len(audio.published) == puts
    assert await entries(audio) == {"alice": "active", "bob": "removed"}
    async with audio.sessions() as db:
        assert set(await db.scalars(select(ManagedObject.state))) == {"ready"}
        assert (
            await db.scalar(select(func.count()).select_from(ContentPublication)) == 1
        )
    await audio.remove(first.item_id)
    assert await audio.files.collect(now=utc_now() + timedelta(days=31)) > 0
    fresh_id = await audio.receive("bob")
    rebuilt = await audio.ready(fresh_id, "bob")
    assert (
        rebuilt.source_item_id == first.source_item_id
        and rebuilt.asset_id == first.asset_id
    )
    assert len(audio.published) > puts
    assert await entries(audio) == {"alice": "removed", "bob": "active"}
    async with audio.sessions() as db:
        assert (
            list(
                (
                    await db.execute(
                        select(SourceItemUnit.id, SourceItemUnit.source_id)
                    )
                ).all()
            )
            == unit_ids
        )
        assert (
            await db.get(ContentUploadAsset, first.asset_id)
        ).processing_id == fresh_id
        assert (
            await db.scalar(
                select(func.count())
                .select_from(ContentPublication)
                .where(ContentPublication.state == "active")
            )
            == 1
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("withdraw_all", [False, True])
async def test_pending_joiners_withdrawal_and_duplicate_finalizer_share_one_publication(
    audio, monkeypatch, withdraw_all
):
    alice_id, bob_id = await audio.receive(), await audio.receive("bob")
    entered, release = asyncio.Event(), asyncio.Event()
    activate = audio.module._activate_managed_audiobook

    async def pause(asset_id, session_id, target, candidate):
        entered.set()
        await release.wait()
        return await activate(asset_id, session_id, target, candidate)

    monkeypatch.setattr(audio.module, "_activate_managed_audiobook", pause)
    task = asyncio.create_task(audio.module._finalize_session(alice_id))
    replay = None
    try:
        await asyncio.wait_for(entered.wait(), 30)
        assert audio.engine.pool.checkedout() == 0
        async with audio.sessions() as db:
            item = await db.scalar(select(SourceItem))
            # Historical membership may be removed while the accepted work waits.
            db.add(
                LibraryEntry(user_id="alice", source_item_id=item.id, status="active")
            )
            if withdraw_all:
                db.add(
                    LibraryEntry(user_id="bob", source_item_id=item.id, status="active")
                )
            await db.commit()
        puts = len(audio.published)
        replay = asyncio.create_task(audio.module._finalize_session(alice_id))
        await audio.module._finalize_session(bob_id)
        assert len(audio.published) == puts
        async with audio.sessions() as db:
            assert list(
                await db.scalars(select(ContentUploadClaim.inclusion_pending))
            ) == [True, True]
            assert (
                await db.scalar(select(ContentUploadAsset))
            ).processing_id == alice_id
        await audio.remove(item.item_id)
        if withdraw_all:
            await audio.remove(item.item_id, "bob")
        release.set()
        await asyncio.wait_for(asyncio.gather(task, replay), 30)
        assert await entries(audio) == {
            "alice": "removed",
            "bob": "removed" if withdraw_all else "active",
        }
        assert len(audio.published) == puts
        async with audio.sessions() as db:
            assert not any(
                await db.scalars(select(ContentUploadClaim.inclusion_pending))
            )
            assert (await db.scalar(select(ContentUploadAsset))).status == "ready"
            assert set(await db.scalars(select(ManagedObject.state))) == (
                {"retired"} if withdraw_all else {"ready"}
            )
            assert (
                await db.scalar(select(func.count()).select_from(ContentPublication))
                == 1
            )
        assert not audio.module._audiobook_work_locks
    finally:
        release.set()
        await asyncio.gather(
            task, *([replay] if replay else []), return_exceptions=True
        )


@pytest.mark.asyncio
@pytest.mark.parametrize("failure", ["provider", "activation"])
async def test_terminal_failure_requires_fresh_received_session_and_fences_old_callbacks(
    audio, monkeypatch, failure
):
    old_id = await audio.receive()
    publish = audio.files.storage.publish
    activate = upload_module.activate_content_publication
    attempts = 0

    def fail_component(*args, **kwargs):
        nonlocal attempts
        attempts += 1
        if attempts == 2:
            raise StorageError("storage.provider_unavailable")
        return publish(*args, **kwargs)

    async def fail_activation(*args, **kwargs):
        await activate(*args, **kwargs)
        raise RuntimeError("injected atomic activation failure")

    if failure == "provider":
        monkeypatch.setattr(audio.files.storage, "publish", fail_component)
    else:
        monkeypatch.setattr(
            upload_module, "activate_content_publication", fail_activation
        )
    await audio.module._finalize_session(old_id)
    failed = await audio.module.get_session(user_id="alice", session_id=old_id)
    assert failed.status == failed.upload.status == "failed"
    async with audio.sessions() as db:
        asset = await db.get(ContentUploadAsset, failed.upload.asset_id)
        item_id = asset.source_item_id
        assert not any(await db.scalars(select(ContentUploadClaim.inclusion_pending)))
        assert not list(await db.scalars(select(ContentPublication)))
        assert not list(await db.scalars(select(SourceItemUnit)))
        assert not list(await db.scalars(select(LibraryEntry)))
        assert "ready" not in set(await db.scalars(select(ManagedObject.state)))
    assert audio.budget.used_bytes == 0 and not audio.store.session_ids()
    assert await audio.module.resume_pending() == 0
    await audio.module._finalize_session(old_id)
    await audio.module.complete_session(user_id="alice", session_id=old_id)
    monkeypatch.setattr(audio.files.storage, "publish", publish)
    monkeypatch.setattr(upload_module, "activate_content_publication", activate)
    fresh_id = await audio.receive("bob")
    rebuilt = await audio.ready(fresh_id, "bob")
    assert rebuilt.asset_id == asset.id and rebuilt.source_item_id == item_id
    await audio.module._mark_session_failed(
        old_id, "content_upload.storage_failed", retryable=True
    )
    await audio.module._discard_failed_audiobook_publication(
        asset.id, None, processing_id=old_id
    )
    assert not await audio.module._complete_audiobook_if_indexed(
        asset.id, processing_id=old_id
    )
    assert await entries(audio) == {"bob": "active"}
    async with audio.sessions() as db:
        asset = await db.get(ContentUploadAsset, asset.id)
        assert (asset.status, asset.processing_id) == ("ready", fresh_id)
        assert (await db.get(ContentUploadSession, old_id)).status == "failed"


@pytest.mark.asyncio
@pytest.mark.parametrize("stop_at", ["target", "activation"])
async def test_same_token_restart_rebuilds_only_original_finalizing_intake(
    audio, monkeypatch, stop_at
):
    session_id = await audio.receive()
    entered = asyncio.Event()
    method = (
        "_managed_audiobook_target"
        if stop_at == "target"
        else "_activate_managed_audiobook"
    )
    original = getattr(audio.module, method)

    async def stop(*args):
        result = await original(*args) if stop_at == "target" else None
        entered.set()
        await asyncio.Event().wait()
        return result

    monkeypatch.setattr(audio.module, method, stop)
    audio.module._schedule_background = True
    audio.module._schedule_session(session_id)
    await asyncio.wait_for(entered.wait(), 30)
    async with audio.sessions() as db:
        asset = await db.scalar(select(ContentUploadAsset))
        claim = await db.scalar(select(ContentUploadClaim))
        ids = asset.id, asset.source_item_id, claim.id
    await audio.module.shutdown()
    assert audio.budget.used_bytes == 0
    assert audio.store.session_ids() == {session_id}
    restarted = audio.owner()
    restarted._schedule_background = True
    assert await restarted.resume_pending() == 1
    await asyncio.wait_for(asyncio.gather(*list(restarted._tasks._tasks.values())), 30)
    ready = await restarted.get_session(user_id="alice", session_id=session_id)
    assert ready.upload.status == "ready", ready.upload.error
    assert (
        ready.upload.asset_id,
        ready.upload.source_item_id,
        ready.upload.upload_id,
    ) == ids
    async with audio.sessions() as db:
        assert (await db.get(ContentUploadAsset, asset.id)).processing_id == session_id
        assert (await db.get(ContentUploadSession, session_id)).status == "linked"
    assert await entries(audio) == {"alice": "active"}
    assert audio.budget.used_bytes == 0 and not audio.store.session_ids()
    assert await restarted.resume_pending() == 0


@pytest.mark.asyncio
async def test_stale_activation_cannot_publish_over_fresh_generation(
    audio, monkeypatch
):
    old_id = await audio.receive()
    entered, release, claimed = asyncio.Event(), asyncio.Event(), asyncio.Event()
    activate = audio.module._activate_managed_audiobook
    claim = audio.module._claim_audiobook_package
    stale = []

    async def pause(*args):
        if args[1] == old_id:
            stale.extend(args)
            entered.set()
            await release.wait()
        return await activate(*args)

    async def announce(**kwargs):
        result = await claim(**kwargs)
        if kwargs["session_id"] != old_id:
            claimed.set()
        return result

    monkeypatch.setattr(audio.module, "_activate_managed_audiobook", pause)
    monkeypatch.setattr(audio.module, "_claim_audiobook_package", announce)
    old_task = asyncio.create_task(audio.module._finalize_session(old_id))
    fresh_task = None
    try:
        await asyncio.wait_for(entered.wait(), 30)
        await audio.module._mark_session_failed(
            old_id, "content_upload.storage_failed", retryable=True
        )
        fresh_id = await audio.receive("bob")
        fresh_task = asyncio.create_task(audio.module._finalize_session(fresh_id))
        await asyncio.wait_for(claimed.wait(), 30)
        assert audio.engine.pool.checkedout() == 0
        assert not await activate(*stale)
        async with audio.sessions() as db:
            assert not list(await db.scalars(select(ContentPublication)))
            asset = await db.scalar(select(ContentUploadAsset))
            assert (asset.status, asset.processing_id) == ("publishing", fresh_id)
        release.set()
        await asyncio.wait_for(asyncio.gather(old_task, fresh_task), 30)
        assert await entries(audio) == {"bob": "active"}
        async with audio.sessions() as db:
            assert (await db.scalar(select(ContentUploadAsset))).status == "ready"
            assert (
                await db.scalar(select(ContentPublication))
            ).operation_key == f"upload:{fresh_id}"
        assert audio.budget.used_bytes == 0
    finally:
        release.set()
        await asyncio.gather(
            old_task, *([fresh_task] if fresh_task else []), return_exceptions=True
        )


@pytest.mark.asyncio
async def test_scanners_cannot_overwrite_or_deactivate_managed_audiobook_units(
    audio, monkeypatch
):
    from app.services.content.audiobook.audiobook_content_indexer import (
        AudiobookIndexScan,
        index_audiobook_content,
    )
    from app.services.content.subscription.source_subscription_service import (
        _refresh_source_items_for_source,
    )
    from app.services.content import source_item_refresh
    from app.services.content_providers.audiobook_provider import AudiobookProvider

    ready = await audio.ready(await audio.receive())
    async with audio.sessions() as db:
        db.add(ContentIndexState(scope="audiobook", generation=1))
        await db.commit()
    provider = AudiobookProvider()
    monkeypatch.setattr(
        source_item_refresh.content_service, "get_provider", lambda _: provider
    )
    for books in (
        [],
        [{"id": ready.item_id, "title": "scanner overwrite", "track_count": 1}],
    ):
        monkeypatch.setattr(provider, "list_audiobooks", lambda: books)
        async with audio.sessions() as db:
            item = await db.get(SourceItem, ready.source_item_id)
            source = await db.get(ContentSource, item.source_db_id)
            stats = await index_audiobook_content(
                db,
                generation=1,
                scan=AudiobookIndexScan(
                    [
                        (book, [{"index": 0, "title": "wrong recording"}])
                        for book in books
                    ],
                    len(books),
                    0,
                    {},
                ),
            )
            assert (
                stats["indexed_items"]
                == stats["indexed_units"]
                == stats["stale_items"]
                == 0
            )
            assert await _refresh_source_items_for_source(db, source) == 0
            await db.commit()
        async with audio.sessions() as db:
            item = await get_source_item_content(db, ready.source_item_id)
            unit = await db.scalar(
                select(SourceItemUnit).options(source_unit_content_options())
            )
            assert item.status == unit.status == "active"
            assert item.title == "Audiobook" and unit.title == "1"
            assert item.detail_json["storage_mode"] == "managed"
            assert unit.detail_json["package_fingerprint"] == item.checksum
