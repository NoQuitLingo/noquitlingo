from unittest.mock import AsyncMock

import pytest
from pydantic import ValidationError

from app.models.content.content_schemas import ContentAnchor, PageProgressSyncRequest
from app.services.content.core import content_progress_service as progress
from app.services.content.core.content_progress_projection import (
    project_content_progress,
)
from app.services.content.core.page_progress_sync import sync_page_progress
from app.services.core.observability import ApplicationError

REVISION = "sha256:" + "a" * 64


@pytest.fixture(params=["comic", "pdf"])
def page_source(request, monkeypatch):
    kind = request.param
    source_id = f"{kind}:sync-book:0"
    monkeypatch.setattr(
        progress,
        "resolve_content_unit_progress_metadata",
        AsyncMock(
            return_value=progress.ContentUnitProgressMetadata(
                canonical_source_id=source_id,
                progress_unit="page",
                total=100,
            )
        ),
    )
    return kind, source_id


async def read(db, source, revision=REVISION):
    kind, source_id = source
    row = await progress.get_content_progress(
        db,
        user_id="sync-reader",
        source_type=kind,
        source_id=source_id,
        document_revision=revision,
    )
    if row is not None:
        await db.refresh(row)
    return project_content_progress(
        requested_source_type=kind,
        requested_source_id=source_id,
        document_revision=revision,
        progress=row,
    )


def change(source, version, page, **kwargs):
    return PageProgressSyncRequest(
        source_type=source[0],
        source_id=source[1],
        document_revision=REVISION,
        anchor=ContentAnchor(kind="page", index=page),
        progress_version=version,
        **kwargs,
    )


@pytest.mark.asyncio
async def test_bookmark_sync_read_and_lost_ack_are_idempotent(db_session, page_source):
    initial = await read(db_session, page_source)
    request = change(page_source, initial.progress_version, 29)
    result = await sync_page_progress(
        db_session, user_id="sync-reader", request=request
    )
    assert result.anchor.index == 29
    assert result.progress_version != initial.progress_version
    assert await read(db_session, page_source) == result
    repeated = await sync_page_progress(
        db_session, user_id="sync-reader", request=request
    )
    assert repeated == result  # Also preserves the activity timestamp.


@pytest.mark.asyncio
async def test_different_remote_position_is_not_overwritten(db_session, page_source):
    initial = await read(db_session, page_source)
    request = change(page_source, initial.progress_version, 29)
    await progress.save_content_progress(
        db_session,
        user_id="sync-reader",
        source_type=page_source[0],
        source_id=page_source[1],
        document_revision=REVISION,
        anchor=ContentAnchor(kind="page", index=49),
    )
    with pytest.raises(ApplicationError) as error:
        await sync_page_progress(db_session, user_id="sync-reader", request=request)
    assert error.value.code == "content.page.progress.conflict"
    assert (await read(db_session, page_source)).anchor.index == 49


@pytest.mark.asyncio
async def test_completion_survives_coalesced_backward_navigation(
    db_session, page_source
):
    initial = await read(db_session, page_source)
    first = await sync_page_progress(
        db_session,
        user_id="sync-reader",
        request=change(
            page_source,
            initial.progress_version,
            20,
            is_completed=True,
        ),
    )
    assert first.is_completed
    second = await sync_page_progress(
        db_session,
        user_id="sync-reader",
        request=change(
            page_source,
            first.progress_version,
            10,
        ),
    )
    assert second.anchor.index == 10
    assert second.is_completed
    assert second.completed_at == first.completed_at


def test_document_identity_and_page_kind_are_required():
    with pytest.raises(ValidationError):
        PageProgressSyncRequest(
            source_type="comic",
            source_id="comic:book:0",
            document_revision="mtime:123",
            anchor={"kind": "page", "index": 0},
            progress_version="a" * 64,
        )
    with pytest.raises(ValidationError):
        PageProgressSyncRequest(
            source_type="pdf",
            source_id="pdf:book:0",
            document_revision=REVISION,
            anchor={"kind": "sentence", "index": 0},
            progress_version="a" * 64,
        )


@pytest.mark.asyncio
async def test_sync_route_locks_revision_before_comparing(monkeypatch):
    from fastapi import Response
    from app.api.routers.content_interfaces import content_progress as router

    calls = []

    async def lock(db, **kwargs):
        assert kwargs["lock_for_write"] and kwargs["require_revision"]
        calls.append("lock")

    async def sync(db, **kwargs):
        calls.append("sync")
        return project_content_progress(
            requested_source_type="comic",
            requested_source_id="comic:book:0",
            document_revision=REVISION,
            progress=None,
        )

    monkeypatch.setattr(router, "_resolve_visual_progress_revision", lock)
    monkeypatch.setattr(router, "sync_page_progress", sync)
    response = Response()
    await router.sync_content_page_progress(
        change(("comic", "comic:book:0"), "b" * 64, 0),
        response,
        user_id="sync-reader",
        db=object(),
    )
    assert calls == ["lock", "sync"]
    assert response.headers["Cache-Control"] == "no-store"
