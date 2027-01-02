from __future__ import annotations

import asyncio
import io
import json
import wave

import pytest
from sqlalchemy import select

from app.models.content.content_upload_orm import ContentUploadAsset, ContentUploadClaim
from app.models.content.content_upload_schemas import (
    ContentUploadSessionCreate,
    ContentUploadSessionFileCreate,
)
from app.models.orm import ContentSource, SourceItem, SourceItemUnit, LibraryEntry
from app.services.content.audiobook.audiobook_content_indexer import (
    BUILTIN_AUDIOBOOK_SOURCE_ID,
)
from app.services.content.upload.audiobook_validation import validate_audiobook_package
from app.services.content.upload.module import ContentUploadModuleError
from app.services.content.upload import quota
from app.services.policy.contract import Policies, UploadLimits
from tests.helpers.content_upload_fixtures import create_content_upload_runtime


def _pcm_wav_bytes() -> bytes:
    payload = io.BytesIO()
    with wave.open(payload, "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(16_000)
        output.writeframes(b"\x00\x00" * 1600)
    return payload.getvalue()


def _create_request(name: str, size_bytes: int) -> ContentUploadSessionCreate:
    return ContentUploadSessionCreate(
        content_kind="audiobook",
        input_kind="file",
        name=name,
        files=[
            ContentUploadSessionFileCreate(
                relative_path=name,
                size_bytes=size_bytes,
            )
        ],
    )


def _index_runner(runtime):
    async def index():
        async with runtime.session_factory() as db:
            asset = await db.scalar(
                select(ContentUploadAsset).where(
                    ContentUploadAsset.content_kind == "audiobook"
                )
            )
            assert asset is not None
            asset_id, fingerprint = asset.id, asset.sha256
        published = await asyncio.to_thread(
            runtime.store.find_published_audiobook, asset_id=asset_id
        )
        assert published is not None
        manifest = json.loads(
            await asyncio.to_thread(published.file_path.read_text, encoding="utf-8")
        )
        async with runtime.session_factory() as db:
            source = await db.scalar(
                select(ContentSource).where(
                    ContentSource.source_id == BUILTIN_AUDIOBOOK_SOURCE_ID
                )
            )
            if source is None:
                source = ContentSource(
                    source_id=BUILTIN_AUDIOBOOK_SOURCE_ID,
                    source_type="audiobook",
                    title="Audiobook Library",
                    detail_json={"provider": "builtin_local"},
                    status="active",
                )
                db.add(source)
                await db.flush()
            item = await db.scalar(
                select(SourceItem).where(
                    SourceItem.source_db_id == source.id,
                    SourceItem.item_id == f"managed-{asset_id}",
                )
            )
            if item is None:
                item = SourceItem(
                    source_db_id=source.id,
                    item_id=f"managed-{asset_id}",
                    title=manifest["title"],
                    item_type="audiobook_book",
                    checksum=fingerprint,
                    status="processing",
                    capabilities_json={"audiobook_casual": "native"},
                    detail_json={"index_status": "indexed"},
                    resources_json={"native": []},
                )
                db.add(item)
                await db.flush()
                for track in manifest["tracks"]:
                    db.add(
                        SourceItemUnit(
                            source_item_id=item.id,
                            source_id=(
                                f"audiobook:managed-{asset_id}:{track['index']}"
                            ),
                            source_type="audiobook",
                            unit_index=track["index"],
                            title=track["title"],
                            progress_unit="time",
                            progress_total=0,
                            status="processing",
                        )
                    )
            await db.commit()
        return {"status": "completed"}

    return index


@pytest.mark.asyncio
async def test_resumable_audiobook_session_commits_offsets_and_becomes_ready(tmp_path):
    runtime = await create_content_upload_runtime(tmp_path)
    payload = _pcm_wav_bytes()
    module = runtime.module(
        schedule_background=False,
        audiobook_index_runner=_index_runner(runtime),
    )
    try:
        created = await module.create_session(
            user_id="account-1",
            request=_create_request("fixture.wav", len(payload)),
        )
        file_id = created.files[0].file_id

        first = await module.append_session_chunk(
            user_id="account-1",
            session_id=created.session_id,
            file_id=file_id,
            offset=0,
            payload=payload[:100],
        )
        second = await module.append_session_chunk(
            user_id="account-1",
            session_id=created.session_id,
            file_id=file_id,
            offset=first.received_size_bytes,
            payload=payload[100:],
        )
        assert second.session_received_size_bytes == len(payload)

        accepted = await module.complete_session(
            user_id="account-1", session_id=created.session_id
        )
        assert accepted.status == "finalizing"
        await module._finalize_session(created.session_id)
        completed = await module.get_session(
            user_id="account-1", session_id=created.session_id
        )

        assert completed.status == "linked"
        assert completed.upload is not None
        assert completed.upload.status == "ready"
        assert completed.upload.content_kind == "audiobook"
        assert completed.upload.item_id == f"managed-{completed.upload.asset_id}"
        assert runtime.store.session_ids() == set()
        published = runtime.store.find_published_audiobook(
            asset_id=completed.upload.asset_id
        )
        assert published is not None
        manifest = json.loads(published.file_path.read_text(encoding="utf-8"))
        assert manifest["book_id"] == f"managed-{completed.upload.asset_id}"
    finally:
        await module.shutdown()
        await runtime.close()


@pytest.mark.asyncio
async def test_audio_intakes_include_separately_and_replayed_completion_does_not_revive(
    tmp_path,
):
    from app.services.content.core.library_entries import remove_library_entry

    runtime = await create_content_upload_runtime(tmp_path)
    module = runtime.module(
        schedule_background=False, audiobook_index_runner=_index_runner(runtime)
    )
    payload = _pcm_wav_bytes()

    async def upload(user):
        created = await module.create_session(
            user_id=user, request=_create_request("fixture.wav", len(payload))
        )
        await module.append_session_chunk(
            user_id=user,
            session_id=created.session_id,
            file_id=created.files[0].file_id,
            offset=0,
            payload=payload,
        )
        await module.complete_session(user_id=user, session_id=created.session_id)
        await module._finalize_session(created.session_id)
        return await module.get_session(user_id=user, session_id=created.session_id)

    try:
        alice = await upload("alice")
        bob = await upload("bob")
        assert alice.upload.asset_id == bob.upload.asset_id
        async with runtime.session_factory() as db:
            assert set(await db.scalars(select(LibraryEntry.user_id))) == {
                "alice",
                "bob",
            }
            item_id = await db.scalar(select(SourceItem.id))
            await remove_library_entry(db, user_id="alice", item_id=item_id)
            await db.commit()
        repeated = await module.complete_session(
            user_id="alice", session_id=alice.session_id
        )
        assert repeated.status == "linked"
        assert await module._complete_audiobook_if_indexed(
            alice.upload.asset_id, processing_id=alice.session_id
        )
        async with runtime.session_factory() as db:
            assert (
                await db.scalar(
                    select(LibraryEntry.status).where(LibraryEntry.user_id == "alice")
                )
                == "removed"
            )
        revived = await upload("alice")
        assert revived.upload.upload_id == alice.upload.upload_id
        async with runtime.session_factory() as db:
            assert list(await db.scalars(select(LibraryEntry.status))) == [
                "active",
                "active",
            ]
    finally:
        await module.shutdown()
        await runtime.close()


@pytest.mark.asyncio
async def test_recovered_audio_session_keeps_its_admission_month_and_package_limit(
    tmp_path, monkeypatch
):
    from datetime import UTC, datetime
    from zipfile import ZIP_DEFLATED, ZipFile

    runtime = await create_content_upload_runtime(tmp_path)
    payload = _pcm_wav_bytes()
    now = datetime(2025, 12, 31, 23, 59, tzinfo=UTC)
    monkeypatch.setattr(quota, "utc_now", lambda: now)

    class Provider:
        def upload_limits(self, *, actor_id, content_kind):
            return UploadLimits(max_per_month=1, max_bytes=len(payload))

    def worker():
        return runtime.module(
            schedule_background=False,
            policies=Policies(uploads=Provider()),
            audiobook_index_runner=_index_runner(runtime),
        )

    async def received(owner, name, data, kind):
        request = _create_request(name, len(data)).model_copy(
            update={"input_kind": kind}
        )
        created = await owner.create_session(user_id="alice", request=request)
        await owner.append_session_chunk(
            user_id="alice",
            session_id=created.session_id,
            file_id=created.files[0].file_id,
            offset=0,
            payload=data,
        )
        await owner.complete_session(user_id="alice", session_id=created.session_id)
        return created.session_id

    old, restarted = worker(), worker()
    try:
        session = await received(old, "a.wav", payload, "file")
        await old.shutdown()
        now = datetime(2026, 1, 1, tzinfo=UTC)
        await restarted._finalize_session(session)
        assert (
            await restarted.get_session(user_id="alice", session_id=session)
        ).status == "linked"
        async with runtime.session_factory() as db:
            assert (
                await db.scalar(select(ContentUploadClaim.quota_used_month)) == 202512
            )

        compressed = io.BytesIO()
        with ZipFile(compressed, "w", ZIP_DEFLATED) as archive:
            archive.writestr("a.wav", payload)
            archive.writestr("b.wav", payload)
        oversized = await received(restarted, "set.zip", compressed.getvalue(), "zip")
        await restarted._finalize_session(oversized)
        failure = await restarted.get_session(user_id="alice", session_id=oversized)
        assert (
            failure.status == "failed"
            and failure.error.code == "content_upload.too_large"
        )

        # A duplicate finalized in the new month must not consume its slot.
        duplicate = await received(restarted, "a.wav", payload, "file")
        await restarted._finalize_session(duplicate)
        assert (
            await restarted.get_session(user_id="alice", session_id=duplicate)
        ).status == "linked"
        await restarted.create_session(
            user_id="alice", request=_create_request("next.wav", len(payload))
        )
    finally:
        await restarted.shutdown()
        await runtime.close()


@pytest.mark.asyncio
async def test_chunk_offset_mismatch_preserves_committed_bytes(tmp_path):
    runtime = await create_content_upload_runtime(tmp_path)
    payload = _pcm_wav_bytes()
    module = runtime.module(schedule_background=False)
    try:
        created = await module.create_session(
            user_id="account-1",
            request=_create_request("fixture.wav", len(payload)),
        )
        file_id = created.files[0].file_id
        await module.append_session_chunk(
            user_id="account-1",
            session_id=created.session_id,
            file_id=file_id,
            offset=0,
            payload=payload[:10],
        )

        with pytest.raises(ContentUploadModuleError) as mismatch:
            await module.append_session_chunk(
                user_id="account-1",
                session_id=created.session_id,
                file_id=file_id,
                offset=0,
                payload=payload[10:20],
            )

        assert mismatch.value.code == "content_upload.offset_mismatch"
        assert mismatch.value.safe_params == {"expected_offset": 10}
        path = runtime.store.session_file_path(
            session_id=created.session_id, file_id=file_id
        )
        assert path.read_bytes() == payload[:10]
    finally:
        await module.shutdown()
        await runtime.close()


@pytest.mark.asyncio
async def test_cancel_is_owner_scoped_and_removes_staging(tmp_path):
    runtime = await create_content_upload_runtime(tmp_path)
    payload = _pcm_wav_bytes()
    module = runtime.module(schedule_background=False)
    try:
        created = await module.create_session(
            user_id="owner",
            request=_create_request("fixture.wav", len(payload)),
        )
        with pytest.raises(ContentUploadModuleError) as hidden:
            await module.cancel_session(user_id="other", session_id=created.session_id)
        assert hidden.value.code == "content_upload.session_not_found"

        canceled = await module.cancel_session(
            user_id="owner", session_id=created.session_id
        )
        assert canceled.status == "canceled"
        assert runtime.store.session_ids() == set()
    finally:
        await module.shutdown()
        await runtime.close()


@pytest.mark.asyncio
async def test_audiobook_refresh_releases_single_connection_pool(tmp_path, monkeypatch):
    runtime = await create_content_upload_runtime(tmp_path)
    entered, release = asyncio.Event(), asyncio.Event()
    indexing_committed = asyncio.Event()
    index = _index_runner(runtime)

    async def validate(files, input_kind, original_name, work_dir, max_bytes):
        # This test owns the pool boundary, not fresh native-worker startup time.
        # The resumable-session test above still uses the supervised worker.
        assert runtime.engine.pool.checkedout() == 0
        return await asyncio.to_thread(
            validate_audiobook_package,
            files,
            input_kind=input_kind,
            original_name=original_name,
            work_dir=work_dir,
            max_bytes=max_bytes,
        )

    async def paused_index():
        entered.set()
        await release.wait()
        return await index()

    module = runtime.module(
        schedule_background=False,
        audiobook_validation_runner=validate,
        audiobook_index_runner=paused_index,
    )
    begin_indexing = module._begin_audiobook_indexing

    async def observe_indexing_commit(**kwargs):
        committed = await begin_indexing(**kwargs)
        if committed:
            indexing_committed.set()
        return committed

    monkeypatch.setattr(module, "_begin_audiobook_indexing", observe_indexing_commit)
    payload = _pcm_wav_bytes()
    task = phase_task = None
    try:
        created = await module.create_session(
            user_id="alice", request=_create_request("fixture.wav", len(payload))
        )
        await module.append_session_chunk(
            user_id="alice",
            session_id=created.session_id,
            file_id=created.files[0].file_id,
            offset=0,
            payload=payload,
        )
        await module.complete_session(user_id="alice", session_id=created.session_id)
        task = asyncio.create_task(module._finalize_session(created.session_id))
        # Real native validation owns its own deadline; the pool proof starts only
        # after publication and the actual SQL transition to indexing commit.
        phase_task = asyncio.create_task(indexing_committed.wait())
        done, _ = await asyncio.wait(
            (task, phase_task), return_when=asyncio.FIRST_COMPLETED
        )
        if task in done:
            await task
        assert indexing_committed.is_set(), (
            "Finalization ended before indexing was committed"
        )
        await asyncio.wait_for(entered.wait(), 10)
        assert runtime.engine.pool.checkedout() == 0

        async def unrelated_query():
            async with runtime.session_factory() as db:
                return await db.scalar(select(ContentUploadAsset.status))

        assert await asyncio.wait_for(unrelated_query(), 1) == "indexing"
        release.set()
        await asyncio.wait_for(task, 5)
        result = await module.get_session(
            user_id="alice", session_id=created.session_id
        )
        assert result.upload.status == "ready"
    finally:
        release.set()
        if phase_task is not None:
            phase_task.cancel()
            await asyncio.gather(phase_task, return_exceptions=True)
        if task is not None:
            await asyncio.gather(task, return_exceptions=True)
        await module.shutdown()
        await runtime.close()
