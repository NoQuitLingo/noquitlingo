from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.core.local_command_orm import LocalCommandReceipt
from app.models.core.preferences_schemas import UserPreferencesUpdate
from app.models.content.content_note_schemas import LocalNoteCommand
from app.models.orm import ContentNote
from app.services.core.preferences_service import preferences_service
from app.services.content.core import content_note_service


@pytest.fixture
async def db(db_session):
    # Service-level rollback (including an exact receipt retry) must only undo
    # that request, not the seeds and earlier commits in the outer test fixture.
    async with AsyncSession(
        bind=await db_session.connection(),
        expire_on_commit=False,
        autoflush=False,
        join_transaction_mode="create_savepoint",
    ) as session:
        yield session


@pytest.mark.asyncio
async def test_preference_retry_has_one_effect_and_returns_its_original_receipt(db):
    command = UserPreferencesUpdate(
        operation_id="preferences:1", changes={"podcastSpeed": 1.5}, base_revision=0
    )
    first = await preferences_service.update(db, "a", command)
    await preferences_service.update(
        db,
        "a",
        UserPreferencesUpdate(
            operation_id="preferences:2", changes={"podcastSpeed": 2}
        ),
    )
    assert await preferences_service.update(db, "a", command) == first
    current = await preferences_service.read(db, "a")
    assert current.preferences["podcastSpeed"] == 2
    assert current.revision == first.revision + 1
    with pytest.raises(HTTPException) as error:
        await preferences_service.update(
            db,
            "a",
            UserPreferencesUpdate(
                operation_id="preferences:1", changes={"podcastSpeed": 1}
            ),
        )
    assert error.value.status_code == 409


@pytest.mark.asyncio
async def test_note_replay_keeps_versions_and_syncs_tombstones(db):
    identifier = str(uuid4())
    db.add(
        ContentNote(
            id=identifier,
            user_id="a",
            source_type="epub",
            source_id="epub:book:0",
            item_id="book",
            body="Original note",
            locator={"version": 1, "kind": "chapter"},
            version=1,
        )
    )
    await db.commit()
    request = LocalNoteCommand(
        operation_id="notes:1",
        command={
            "action": "update",
            "note_id": identifier,
            "value": {"expected_version": 1, "body": "Offline edit"},
        },
    )
    first = await content_note_service.replay_local_note(
        db, user_id="a", request=request
    )
    assert first.note.version == 2
    assert (
        await content_note_service.replay_local_note(db, user_id="a", request=request)
        == first
    )
    delete = LocalNoteCommand(
        operation_id="notes:2",
        command={"action": "delete", "note_id": identifier, "expected_version": 2},
    )
    deleted = await content_note_service.replay_local_note(
        db, user_id="a", request=delete
    )
    assert deleted.tombstone.version == 3
    assert (
        await content_note_service.replay_local_note(db, user_id="a", request=delete)
        == deleted
    )
    sync = await content_note_service.sync_notes(
        db, user_id="a", after_id=None, limit=100
    )
    assert len(sync.items) == 1
    assert sync.items[0].note is None and sync.items[0].deleted_at is not None
    assert not (
        await content_note_service.sync_notes(db, user_id="b", after_id=None, limit=100)
    ).items
    assert await db.scalar(select(func.count()).select_from(LocalCommandReceipt)) == 2


@pytest.mark.asyncio
async def test_note_effect_and_receipt_rollback_together(db, monkeypatch):
    identifier = str(uuid4())
    db.add(
        ContentNote(
            id=identifier,
            user_id="a",
            source_type="epub",
            source_id="epub:book:0",
            item_id="book",
            body="Original note",
            locator={"version": 1, "kind": "chapter"},
            version=1,
        )
    )
    await db.commit()

    async def fail(*args, **kwargs):
        raise RuntimeError("injected persistence failure")

    command = LocalNoteCommand(
        operation_id=str(uuid4()),
        command={
            "action": "update",
            "note_id": identifier,
            "value": {"expected_version": 1, "body": "Must not survive rollback"},
        },
    )
    with monkeypatch.context() as patch:
        patch.setattr(content_note_service, "_record_note_mutation", fail)
        with pytest.raises(RuntimeError):
            await content_note_service.replay_local_note(
                db, user_id="a", request=command
            )
        row = await content_note_service.get_note(db, user_id="a", note_id=identifier)
        assert row.version == 1 and row.body == "Original note"
        assert (
            await db.scalar(select(func.count()).select_from(LocalCommandReceipt)) == 0
        )

    saved = await content_note_service.replay_local_note(
        db, user_id="a", request=command
    )
    assert saved.note.version == 2
    assert (
        await content_note_service.replay_local_note(db, user_id="a", request=command)
        == saved
    )
    row = await content_note_service.get_note(db, user_id="a", note_id=identifier)
    assert row.version == 2 and row.body == "Must not survive rollback"
    assert await db.scalar(select(func.count()).select_from(LocalCommandReceipt)) == 1
