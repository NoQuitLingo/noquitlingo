from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI, HTTPException
from httpx import ASGITransport, AsyncClient
from sqlalchemy import event, func, select
from app.core.datetime_utils import ensure_utc_datetime

from app.api.routers.content_interfaces import content_progress as router
from app.models.content.content_schemas import ContentAnchor
from app.models.orm import (
    ContentProgress,
    ContentProgressCursor,
    ContentSource,
    LibraryEntry,
    SourceItem,
    SourceItemUnit,
)
from app.services.content.core import content_progress_service as progress_service
from app.services.content.core.content_progress_resolution_service import (
    resolve_reading_progress,
    resolve_reading_progress_state,
)
from app.services.content.reading.epub_unit_migration import (
    build_epub_unit_alias_payload,
)
from app.services.core.observability import ApplicationError
from app.models.content.content_schemas import ReadingProgressReplayRequest
from app.services.content.core.content_progress_replay_service import (
    replay_reading_progress,
)

OLD_ID = "epub:book@u2:4"
FIRST_ID = "epub:book@u8:8"
SECOND_ID = "epub:book@u8:9"
ARTIFACT = "a" * 64
NOW = datetime(2026, 9, 8, 12, tzinfo=UTC)


def replay_request(resolution, *, index=70, source_id=OLD_ID):
    return ReadingProgressReplayRequest(
        source_type=resolution.source_type,
        source_id=source_id,
        anchor=ContentAnchor(kind="sentence", index=index),
        content_version=resolution.content_version,
        progress_version=resolution.progress_version,
    )


async def seed(db, *, plain=False):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Library",
        status="active",
    )
    db.add(source)
    await db.flush()
    old = {
        "source_id": OLD_ID,
        "source_type": "epub",
        "unit_index": 4,
        "title": "Old chapter",
        "progress_unit": "sentence",
        "progress_total": 100,
        "detail_json": {
            "document_path": "Text/a.xhtml",
            "href": "Text/a.xhtml",
            "physical_sentence_start": 0,
            "physical_sentence_end": 100,
        },
    }
    parts = [
        {
            **old,
            "source_id": FIRST_ID,
            "unit_index": 8,
            "progress_total": 40,
            "detail_json": {
                **old["detail_json"],
                "physical_sentence_end": 40,
                "artifact_key": ARTIFACT,
            },
        },
        {
            **old,
            "source_id": SECOND_ID,
            "unit_index": 9,
            "progress_total": 60,
            "detail_json": {
                **old["detail_json"],
                "physical_sentence_start": 40,
                "artifact_key": ARTIFACT,
            },
        },
    ]
    detail = {
        "source_format": "epub",
        "local_book_id": "book",
        "indexed_epub_book_id": "book",
        "epub_unit_aliases": build_epub_unit_alias_payload([old], parts),
    }
    if plain:
        detail = {"source_format": "plain_text", "owner_user_id": "owner"}
        parts = [
            {
                **old,
                "source_id": "plain_text:book:0",
                "source_type": "plain_text",
                "unit_index": 0,
            }
        ]
    item = SourceItem(
        source_db_id=source.id,
        item_id="book",
        title="Book",
        item_type="book",
        status="active",
        detail_json=detail,
        active_epub_artifact_key=None if plain else ARTIFACT,
        checksum="b" * 64,
        updated_at=NOW,
    )
    db.add(item)
    await db.flush()
    if not plain:
        db.add(LibraryEntry(user_id="owner", source_item_id=item.id))
    units = [
        SourceItemUnit(
            source_item_id=item.id,
            status="active",
            indexed_generation=3,
            indexed_at=NOW,
            updated_at=NOW,
            **part,
        )
        for part in parts
    ]
    db.add_all(units)
    await db.flush()
    return item, units


async def resolve(
    db,
    *,
    source_id=OLD_ID,
    index=70,
    kind="sentence",
    user_id="owner",
    source_type="epub",
):
    return await resolve_reading_progress(
        db,
        user_id=user_id,
        source_type=source_type,
        source_id=source_id,
        anchor=ContentAnchor(kind=kind, index=index),
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("revisioned", [False, True])
async def test_backward_resume_keeps_home_cursor_and_sync_in_agreement(
    db_session, revisioned
):
    from app.services.content.core.continue_items_service import (
        _build_epub_continue_items,
    )

    await seed(db_session)
    for index in (10, 2):
        observed = await resolve(db_session, source_id=FIRST_ID, index=index)
        request = replay_request(observed, source_id=FIRST_ID, index=index)
        if revisioned:
            request = request.model_copy(update={"document_revision": ARTIFACT})
        await replay_reading_progress(db_session, user_id="owner", request=request)
    remote = await resolve(db_session, source_id=FIRST_ID, index=0)
    cursor = await db_session.scalar(
        select(ContentProgressCursor).where(
            ContentProgressCursor.content_id == FIRST_ID
        )
    )
    assert remote.progress.anchor.index == cursor.locator["sentence_index"] == 2
    home = await _build_epub_continue_items(db_session, "owner")
    assert home[0]["source_id"] == FIRST_ID
    assert home[0]["progress_percent"] == round(3 / 40 * 100)


@pytest.mark.asyncio
@pytest.mark.parametrize("plain", [False, True])
async def test_local_reading_replay_retains_completion_and_returns_current_version(
    db_session, plain
):
    await seed(db_session, plain=plain)
    source_type = "plain_text" if plain else "epub"
    source_id = "plain_text:book:0" if plain else FIRST_ID
    revision = "b" * 64 if plain else ARTIFACT
    last_index = 99 if plain else 39
    initial = await resolve(
        db_session, source_type=source_type, source_id=source_id, index=last_index
    )
    assert initial.document_revision == revision
    request = replay_request(initial, source_id=source_id, index=last_index).model_copy(
        update={"document_revision": revision, "is_completed": True}
    )
    response = await replay_reading_progress(
        db_session, user_id="owner", request=request
    )
    observed = await resolve(
        db_session, source_type=source_type, source_id=source_id, index=3
    )
    assert response.progress_version == observed.progress_version
    assert response.is_completed
    backward = replay_request(observed, source_id=source_id, index=3).model_copy(
        update={"document_revision": revision}
    )
    moved = await replay_reading_progress(db_session, user_id="owner", request=backward)
    assert moved.anchor.index == 3
    assert moved.is_completed
    cursor = await db_session.scalar(
        select(ContentProgressCursor).where(
            ContentProgressCursor.content_id == source_id
        )
    )
    assert cursor.position_seconds == 4
    assert cursor.locator["sentence_index"] == 3
    assert cursor.is_finished
    # Lost ACK of a backward move returns the same token, not another write.
    replayed = await replay_reading_progress(
        db_session, user_id="owner", request=backward
    )
    assert replayed.progress_version == moved.progress_version


@pytest.mark.asyncio
@pytest.mark.parametrize("plain", [False, True])
async def test_local_reading_replay_rejects_a_foreign_document_even_with_fresh_versions(
    db_session, plain
):
    await seed(db_session, plain=plain)
    source_id = "plain_text:book:0" if plain else FIRST_ID
    observed = await resolve(
        db_session,
        source_type="plain_text" if plain else "epub",
        source_id=source_id,
        index=3,
    )
    request = replay_request(observed, source_id=source_id, index=3).model_copy(
        update={"document_revision": "f" * 64}
    )
    with pytest.raises(ApplicationError) as error:
        await replay_reading_progress(db_session, user_id="owner", request=request)
    assert error.value.status_code == 409
    assert (
        await db_session.scalar(select(func.count()).select_from(ContentProgress)) == 0
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("plain", [False, True])
async def test_bookmark_activity_counts_words_without_moving_resume_or_rotating_its_token(
    db_session, plain
):
    _, units = await seed(db_session, plain=plain)
    units[0].word_count = 1000
    await db_session.flush()
    source_type = "plain_text" if plain else "epub"
    source_id = "plain_text:book:0" if plain else FIRST_ID
    initial = await resolve(
        db_session, source_type=source_type, source_id=source_id, index=3
    )
    request = replay_request(initial, source_id=source_id, index=3).model_copy(
        update={"document_revision": initial.document_revision}
    )
    written = await replay_reading_progress(
        db_session, user_id="owner", request=request
    )
    prepared = await resolve_reading_progress_state(
        db_session,
        user_id="owner",
        source_type=source_type,
        source_id=source_id,
        anchor=ContentAnchor(kind="sentence", index=30),
        lock_for_replay=True,
    )
    activity = await progress_service.record_content_activity(
        db_session,
        user_id="owner",
        source_type=source_type,
        source_id=source_id,
        mode="reading",
        local_date=NOW.date(),
        active_seconds_delta=30,
        anchor=ContentAnchor(kind="sentence", index=30),
        update_resume=False,
        prepared_reading_metadata=prepared.metadata,
    )
    assert activity.active_seconds == 30
    assert activity.word_count_delta > 0
    observed = await resolve(
        db_session, source_type=source_type, source_id=source_id, index=3
    )
    assert observed.progress.anchor.index == 3
    assert observed.progress_version == written.progress_version


@pytest.mark.asyncio
async def test_bookmark_activity_does_not_create_a_default_resume_before_sync(
    db_session,
):
    await seed(db_session, plain=True)
    activity = await progress_service.record_content_activity(
        db_session,
        user_id="owner",
        source_type="plain_text",
        source_id="plain_text:book:0",
        mode="reading",
        local_date=NOW.date(),
        active_seconds_delta=30,
        anchor=ContentAnchor(kind="sentence", index=3),
        update_resume=False,
    )
    assert activity.active_seconds == 30
    assert (
        await db_session.scalar(select(func.count()).select_from(ContentProgress)) == 0
    )


@pytest.mark.asyncio
async def test_replay_maps_original_anchor_and_lost_ack_is_noop(db_session):
    await seed(db_session)
    request = replay_request(await resolve(db_session))
    response = await replay_reading_progress(
        db_session, user_id="owner", request=request
    )
    assert response.source_id == SECOND_ID
    assert response.anchor.index == 30
    assert (
        await db_session.scalar(select(func.count()).select_from(ContentProgress)) == 1
    )
    cursor = await db_session.scalar(select(ContentProgressCursor))
    assert cursor is not None
    assert cursor.position_seconds == 31
    again = await replay_reading_progress(db_session, user_id="owner", request=request)
    assert again == response
    assert (
        await db_session.scalar(select(func.count()).select_from(ContentProgressCursor))
        == 1
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["progress", "artifact", "user"])
async def test_replay_does_not_overwrite_changed_basis(db_session, change):
    item, units = await seed(db_session)
    request = replay_request(await resolve(db_session))
    if change == "progress":
        await progress_service.save_content_progress(
            db_session,
            user_id="owner",
            source_type="epub",
            source_id=SECOND_ID,
            anchor=ContentAnchor(kind="sentence", index=50),
        )
    elif change == "artifact":
        item.active_epub_artifact_key = "c" * 64
        for unit in units:
            unit.detail_json = {**unit.detail_json, "artifact_key": "c" * 64}
        await db_session.flush()
    elif change == "user":
        db_session.add(LibraryEntry(user_id="different", source_item_id=item.id))
        await db_session.flush()
    with pytest.raises(ApplicationError) as error:
        await replay_reading_progress(
            db_session,
            user_id="different" if change == "user" else "owner",
            request=request,
        )
    assert error.value.status_code == 409
    progress = await db_session.scalar(select(ContentProgress))
    assert progress.anchor_index == 50 if change == "progress" else progress is None


@pytest.mark.asyncio
async def test_replay_existing_progress_preserves_completion_and_counts(db_session):
    await seed(db_session)
    existing = ContentProgress(
        user_id="owner",
        source_type="epub",
        source_id=SECOND_ID,
        anchor_kind="sentence",
        anchor_index=5,
        is_completed=True,
        completed_at=NOW,
        word_counted_total=42,
        word_counted_anchor_index=10,
        created_at=NOW,
        updated_at=NOW,
        last_activity_at=NOW,
    )
    db_session.add(existing)
    await db_session.flush()
    request = replay_request(await resolve(db_session))
    response = await replay_reading_progress(
        db_session, user_id="owner", request=request
    )
    await db_session.refresh(existing)
    assert response.anchor.index == 30
    assert response.is_completed
    assert existing.word_counted_total == 42
    assert existing.word_counted_anchor_index == 10


@pytest.mark.asyncio
async def test_replay_projection_failure_rolls_back_position(db_session, monkeypatch):
    await seed(db_session)
    request = replay_request(await resolve(db_session))
    monkeypatch.setattr(
        progress_service,
        "_sync_sentence_progress_cursor",
        AsyncMock(side_effect=RuntimeError("projection failed")),
    )
    with pytest.raises(RuntimeError, match="projection failed"):
        async with db_session.begin_nested():
            await replay_reading_progress(db_session, user_id="owner", request=request)
    assert (
        await db_session.scalar(select(func.count()).select_from(ContentProgress)) == 0
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("index", "canonical", "mapped", "total"),
    [(10, FIRST_ID, 10, 40), (70, SECOND_ID, 30, 60)],
)
async def test_resolution_uses_old_anchor_to_choose_split_unit_without_writing(
    db_session, index, canonical, mapped, total
):
    await seed(db_session)
    default = await progress_service.resolve_content_unit_progress_metadata(
        db_session,
        user_id="owner",
        source_type="epub",
        source_id=OLD_ID,
        indexed_only=True,
    )
    assert default.canonical_source_id == SECOND_ID
    result = await resolve(db_session, index=index)
    assert result.requested_source_id == OLD_ID
    assert result.source_id == canonical
    assert result.anchor == ContentAnchor(kind="sentence", index=mapped)
    assert result.total == total
    assert result.progress.source_id == canonical
    assert result.progress.anchor is None
    assert len(result.content_version) == len(result.progress_version) == 64
    assert (
        await db_session.scalar(select(func.count()).select_from(ContentProgress)) == 0
    )
    assert (
        await db_session.scalar(select(func.count()).select_from(ContentProgressCursor))
        == 0
    )
    assert result == await resolve(db_session, index=index)


@pytest.mark.asyncio
async def test_resolution_projects_canonical_metadata_and_explicit_alias_content(
    db_session, db_engine
):
    await seed(db_session)
    selected_columns = set()

    def observe_columns(_conn, cursor, _statement, _parameters, _context, _many):
        selected_columns.update(column[0] for column in cursor.description or ())

    event.listen(db_engine.sync_engine, "after_cursor_execute", observe_columns)
    try:
        mapped = await resolve(db_session)
        canonical = await resolve(db_session, source_id=SECOND_ID, index=30)
    finally:
        event.remove(db_engine.sync_engine, "after_cursor_execute", observe_columns)
    assert mapped.source_id == canonical.source_id == SECOND_ID
    assert mapped.anchor == canonical.anchor == ContentAnchor(kind="sentence", index=30)
    assert {"detail_json", "detail_json_1", "resources_json"}.isdisjoint(
        selected_columns
    )


@pytest.mark.asyncio
async def test_mapping_and_user_progress_have_independent_versions(db_session):
    item, units = await seed(db_session)
    first = await resolve(db_session)
    row = ContentProgress(
        user_id="owner",
        source_type="epub",
        source_id=SECOND_ID,
        anchor_kind="sentence",
        anchor_index=5,
        created_at=NOW,
        updated_at=NOW,
        last_activity_at=NOW,
    )
    db_session.add(row)
    await db_session.flush()
    second = await resolve(db_session)
    assert second.content_version == first.content_version
    assert second.progress_version != first.progress_version
    assert second.anchor.index == 30
    assert second.progress.anchor.index == 5
    assert ensure_utc_datetime(row.updated_at) == NOW
    row.anchor_index = 6
    row.updated_at = row.last_activity_at = NOW + timedelta(microseconds=1)
    await db_session.flush()
    third = await resolve(db_session)
    assert third.progress_version != second.progress_version
    assert third.content_version == second.content_version
    item.active_epub_artifact_key = "c" * 64
    for unit in units:
        unit.detail_json = {**unit.detail_json, "artifact_key": "c" * 64}
    await db_session.flush()
    fourth = await resolve(db_session)
    assert fourth.content_version != third.content_version
    assert fourth.progress_version == third.progress_version
    assert row.anchor_index == 6  # Resolution did not apply the pending index 30.


@pytest.mark.asyncio
async def test_progress_versions_and_rows_are_bound_to_the_authenticated_user(
    db_session,
):
    await seed(db_session)
    db_session.add(
        ContentProgress(
            user_id="owner",
            source_type="epub",
            source_id=SECOND_ID,
            anchor_kind="sentence",
            anchor_index=20,
        )
    )
    await db_session.flush()
    owner = await resolve(db_session)
    with pytest.raises(HTTPException) as denied:
        await resolve(db_session, user_id="other")
    assert denied.value.status_code == 404
    item_id = await db_session.scalar(select(SourceItem.id))
    db_session.add(LibraryEntry(user_id="other", source_item_id=item_id))
    await db_session.flush()
    other = await resolve(db_session, user_id="other")
    assert owner.progress.anchor.index == 20
    assert other.progress.anchor is None
    assert owner.progress_version != other.progress_version


@pytest.mark.asyncio
async def test_unmapped_anchor_does_not_trigger_an_index_refresh_or_provider_fallback(
    db_session, monkeypatch
):
    await seed(db_session)
    refresh = AsyncMock(
        side_effect=AssertionError("read-only resolution must not refresh")
    )
    fallback = AsyncMock(
        side_effect=AssertionError("read-only resolution must not scan files")
    )
    from app.services.content.index import content_index_service

    monkeypatch.setattr(content_index_service.ContentIndexService, "refresh", refresh)
    monkeypatch.setattr(
        progress_service,
        "_resolve_too_large_local_epub_provider_unit_metadata",
        fallback,
    )
    for source_id, index in [
        (OLD_ID, 100),
        ("epub:missing@u8:0", 0),
        ("epub:book@u8:99", 0),
    ]:
        with pytest.raises(HTTPException) as failure:
            await resolve(db_session, source_id=source_id, index=index)
        assert failure.value.status_code == 404
    refresh.assert_not_called()
    fallback.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "mutation", ["missing-artifact", "mixed-artifact", "inactive-source"]
)
async def test_resolution_rejects_unavailable_or_mixed_indexed_content(
    db_session, mutation
):
    item, units = await seed(db_session)
    if mutation == "missing-artifact":
        item.active_epub_artifact_key = None
    elif mutation == "mixed-artifact":
        units[1].detail_json = {**units[1].detail_json, "artifact_key": "d" * 64}
    else:
        item.status = "deleted"
    await db_session.flush()
    with pytest.raises((ApplicationError, HTTPException)) as failure:
        await resolve(db_session)
    assert failure.value.status_code in {404, 409}


@pytest.mark.asyncio
async def test_rechecks_exact_unit_after_mapping(db_session, monkeypatch):
    _, units = await seed(db_session)
    original = progress_service.resolve_content_unit_progress_metadata

    async def changed(*args, **kwargs):
        metadata = await original(*args, **kwargs)
        units[1].progress_total = 25
        await db_session.flush()
        return metadata

    monkeypatch.setattr(
        progress_service, "resolve_content_unit_progress_metadata", changed
    )
    with pytest.raises(ApplicationError) as failure:
        await resolve(db_session)
    assert failure.value.status_code == 409


@pytest.mark.asyncio
async def test_plain_text_resolution_keeps_owner_and_kind_boundaries(db_session):
    await seed(db_session, plain=True)
    result = await resolve(
        db_session, source_id="plain_text:book:0", source_type="plain_text", index=3
    )
    assert result.source_id == "plain_text:book:0"
    assert result.anchor.index == 3
    with pytest.raises(HTTPException) as denied:
        await resolve(
            db_session,
            source_id="plain_text:book:0",
            source_type="plain_text",
            index=3,
            user_id="other",
        )
    assert denied.value.status_code == 404
    with pytest.raises(HTTPException) as wrong_kind:
        await resolve(
            db_session,
            source_id="plain_text:book:0",
            source_type="plain_text",
            index=3,
            kind="page",
        )
    assert wrong_kind.value.status_code == 400


@pytest.mark.asyncio
async def test_actual_resolution_route_is_no_store_and_rejects_invalid_inputs(
    db_session,
):
    await seed(db_session)
    app = FastAPI()
    app.include_router(router.router)

    async def database():
        yield db_session

    app.dependency_overrides[router.get_db] = database
    app.dependency_overrides[router.get_current_user_id] = lambda: "owner"
    params = {
        "source_type": "epub",
        "source_id": OLD_ID,
        "anchor_kind": "sentence",
        "anchor_index": 70,
    }
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.get("/api/content/progress/resolve", params=params)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        assert response.json()["anchor"] == {"kind": "sentence", "index": 30}
        for bad in [
            {"anchor_index": -1},
            {"source_type": "pdf"},
            {"anchor_kind": "section"},
        ]:
            assert (
                await client.get(
                    "/api/content/progress/resolve", params={**params, **bad}
                )
            ).status_code == 422
    assert (
        await db_session.scalar(select(func.count()).select_from(ContentProgress)) == 0
    )


@pytest.mark.asyncio
async def test_actual_replay_route_uses_frozen_basis_and_rejects_incomplete_request(
    db_session,
):
    await seed(db_session)
    request = replay_request(await resolve(db_session)).model_dump(mode="json")
    app = FastAPI()
    app.include_router(router.router)
    app.dependency_overrides[router.get_current_user_id] = lambda: "owner"

    async def database():
        yield db_session

    app.dependency_overrides[router.get_db] = database
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post("/api/content/progress/replay", json=request)
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        assert response.json()["source_id"] == SECOND_ID
        assert response.json()["anchor"]["index"] == 30
        for bad in [
            {"progress_version": ""},
            {"source_type": "pdf"},
            {"content_version": None},
        ]:
            assert (
                await client.post(
                    "/api/content/progress/replay", json={**request, **bad}
                )
            ).status_code == 422
