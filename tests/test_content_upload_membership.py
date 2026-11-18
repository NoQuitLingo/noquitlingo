"""Verified intake, not claim history, grants private imported membership."""

import pytest
from sqlalchemy import select

from app.models.orm import ContentProgress, LibraryEntry, SourceItem
from app.models.content.content_upload_orm import ContentUploadAsset, ContentUploadClaim
from app.services.content.core.library_entries import remove_library_entry
from app.services.content.upload.validation import UploadValidationResult
from tests.helpers.content_upload_fixtures import (
    create_content_upload_runtime,
    memory_upload,
)
from tests.test_content_upload_indexing_unit import (
    _create_indexed_item,
    _validated_epub,
)


@pytest.fixture
async def runtime(tmp_path):
    owner = await create_content_upload_runtime(tmp_path)
    try:
        yield owner
    finally:
        await owner.close()


async def entry_states(runtime):
    async with runtime.session_factory() as db:
        return dict(
            (await db.execute(select(LibraryEntry.user_id, LibraryEntry.status))).all()
        )


@pytest.mark.asyncio
async def test_current_intakes_activate_once_and_replay_never_revives_removed_claims(
    runtime,
):
    async def validate(*_):
        return _validated_epub()

    async def index():
        return await _create_indexed_item(runtime)

    owner = runtime.module(
        validation_runner=validate, index_runner=index, schedule_background=False
    )

    async def accept(user):
        return await owner.accept(
            user_id=user, upload=memory_upload(f"{user}.epub", b"private-book")
        )

    alice = await accept("alice")
    bob = await accept("bob")
    assert alice.asset_id == bob.asset_id
    assert await entry_states(runtime) == {}
    await owner._process_asset(alice.asset_id)
    assert await entry_states(runtime) == {"alice": "active", "bob": "active"}
    async with runtime.session_factory() as db:
        assert not any(await db.scalars(select(ContentUploadClaim.inclusion_pending)))
        item_id = await db.scalar(select(SourceItem.id))
        db.add(
            ContentProgress(
                user_id="alice",
                source_type="epub",
                source_id="epub:managed-upload-book:0",
                anchor_kind="sentence",
                anchor_index=7,
            )
        )
        await remove_library_entry(db, user_id="alice", item_id=item_id)
        await db.commit()
    assert await owner._complete_if_indexed(alice.asset_id)
    charlie = await accept("charlie")
    assert charlie.status == "ready" and charlie.asset_id == alice.asset_id
    assert await entry_states(runtime) == {
        "alice": "removed",
        "bob": "active",
        "charlie": "active",
    }
    revived = await accept("alice")
    assert revived.upload_id == alice.upload_id
    assert await entry_states(runtime) == {
        "alice": "active",
        "bob": "active",
        "charlie": "active",
    }
    async with runtime.session_factory() as db:
        assert await db.scalar(select(ContentProgress.anchor_index)) == 7
        assert not any(await db.scalars(select(ContentUploadClaim.inclusion_pending)))


@pytest.mark.asyncio
async def test_intake_resolved_after_withdrawal_cannot_revive_the_old_entry(runtime):
    from datetime import timedelta
    from app.core.datetime_utils import utc_now
    from app.services.content.core.library_commands import remove_imported_library_entry

    async def validate(*_):
        return _validated_epub()

    async def index():
        return await _create_indexed_item(runtime)

    owner = runtime.module(
        validation_runner=validate, index_runner=index, schedule_background=False
    )
    accepted = await owner.accept(
        user_id="alice", upload=memory_upload("book.epub", b"late-map")
    )
    await owner._process_asset(accepted.asset_id)
    async with runtime.session_factory() as db:
        asset = await db.get(ContentUploadAsset, accepted.asset_id)
        claim = await db.get(ContentUploadClaim, accepted.upload_id)
        # A previously accepted intent whose final index association is not yet
        # persisted cannot be located by the removal command's asset join.
        asset.source_item_id = None
        asset.status = "indexing"
        claim.inclusion_pending = True
        claim.updated_at = utc_now() - timedelta(minutes=1)
        await db.commit()
    await remove_imported_library_entry(
        runtime.session_factory,
        user_id="alice",
        kind="reading",
        item_id="managed-upload-book",
    )
    assert await owner._complete_if_indexed(accepted.asset_id)
    assert await entry_states(runtime) == {"alice": "removed"}
    await owner.accept(user_id="alice", upload=memory_upload("again.epub", b"late-map"))
    assert await entry_states(runtime) == {"alice": "active"}


@pytest.mark.asyncio
async def test_failed_intake_does_not_grant_when_another_user_retries(runtime):
    async def reject(*_):
        return UploadValidationResult(
            error_code="content_upload.invalid_epub", retryable=False
        )

    failed_owner = runtime.module(validation_runner=reject, schedule_background=False)
    old = await failed_owner.accept(
        user_id="alice", upload=memory_upload("old.epub", b"same")
    )
    await failed_owner._process_asset(old.asset_id)
    async with runtime.session_factory() as db:
        assert await db.scalar(select(ContentUploadAsset.status)) == "failed"
        assert await db.scalar(select(ContentUploadClaim.inclusion_pending)) is False

    async def validate(*_):
        return _validated_epub()

    async def index():
        return await _create_indexed_item(runtime)

    new_owner = runtime.module(
        validation_runner=validate, index_runner=index, schedule_background=False
    )
    new = await new_owner.accept(
        user_id="bob", upload=memory_upload("new.epub", b"same")
    )
    assert new.asset_id == old.asset_id
    await new_owner._process_asset(new.asset_id)
    assert await entry_states(runtime) == {"bob": "active"}


@pytest.mark.asyncio
async def test_dedup_does_not_merge_audiobook_package_identity_with_reading_hash(
    runtime,
):
    owner = runtime.module(schedule_background=False)
    reading = await owner.accept(
        user_id="alice", upload=memory_upload("book.epub", b"same")
    )
    async with runtime.session_factory() as db:
        fingerprint = await db.scalar(select(ContentUploadAsset.sha256))
        # The package fingerprint and file digest are different identity domains,
        # even if their 256-bit values happen to coincide.
        db.add(
            ContentUploadAsset(
                id="audio",
                sha256=fingerprint,
                content_kind="audiobook",
                format="audiobook",
                media_type="audio/mpeg",
                size_bytes=4,
                status="queued",
            )
        )
        await db.commit()
    again = await owner.accept(
        user_id="bob", upload=memory_upload("book.epub", b"same")
    )
    assert again.asset_id == reading.asset_id
