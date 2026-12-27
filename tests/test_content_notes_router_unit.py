from contextlib import asynccontextmanager
from datetime import datetime
from typing import AsyncIterator
from uuid import UUID

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.api.routers.content_interfaces import content_notes as router
from app.app_factory import register_exception_handlers
from app.core.db import Base
from app.models.content.content_note_schemas import ContentNoteCreateRequest
from app.models.orm import (
    ContentNote,
    ContentSource,
    DesktopLocalMutation,
    LibraryEntry,
    SourceItem,
    SourceItemUnit,
)
from app.services import desktop_local_mutation_service
from app.services.content.core import content_note_service
from app.services.core.source_id import build_epub_source_id


async def _seed_epub_item(
    db_session,
    *,
    item_id: str = "book-1",
    owner_user_id: str | None = None,
) -> tuple[SourceItem, list[str]]:
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Reading Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item_detail = {
        "indexed_epub_book_id": item_id,
        "index_status": "ready",
        "local_book_id": item_id,
        "source_format": "epub",
    }
    if owner_user_id is not None:
        item_detail["owner_user_id"] = owner_user_id
    item = SourceItem(
        source_db_id=source.id,
        item_id=item_id,
        title="EPUB Book",
        item_type="book",
        status="active",
        capabilities_json={"reading": "native"},
        detail_json=item_detail,
        resources_json={},
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(LibraryEntry(user_id="u1", source_item_id=item.id))

    source_ids = [build_epub_source_id(item_id, index) for index in range(2)]
    db_session.add_all(
        [
            SourceItemUnit(
                source_item_id=item.id,
                source_id=source_id,
                source_type="epub",
                unit_index=index,
                title=f"Chapter {index + 1}",
                progress_unit="sentence",
                progress_total=3,
                content_profile="reflowable",
                capabilities_json={"supports_sentence_study": True},
                detail_json={
                    "document_path": f"Text/chapter-{index + 1}.xhtml",
                    "href": f"Text/chapter-{index + 1}.xhtml",
                    "physical_sentence_start": 10 * (index + 1),
                    "physical_sentence_end": 10 * (index + 1) + 3,
                },
                status="active",
                indexed_generation=1,
            )
            for index, source_id in enumerate(source_ids)
        ]
    )
    await db_session.flush()
    return item, source_ids


async def _seed_plain_text_item(db_session) -> str:
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Reading Library",
        detail_json={"provider": "builtin_local"},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="private-text",
        title="Private Text",
        item_type="book",
        status="active",
        detail_json={
            "owner_user_id": "owner",
            "source_format": "plain_text",
        },
        capabilities_json={"reading": "native"},
        resources_json={},
    )
    db_session.add(item)
    await db_session.flush()
    source_id = "plain_text:private-text:0"
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=source_id,
            source_type="plain_text",
            unit_index=0,
            title="Private Text",
            progress_unit="sentence",
            progress_total=2,
            status="active",
            detail_json={},
        )
    )
    await db_session.flush()
    return source_id


@asynccontextmanager
async def _note_client(
    db_session,
    *,
    user_id: str = "u1",
) -> AsyncIterator[AsyncClient]:
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(router.router)

    async def override_get_db():
        yield db_session

    app.dependency_overrides[router.get_db] = override_get_db

    # These behavior tests share a rollback-owned transaction. The file-backed
    # session-boundary suite separately exercises independently owned sessions.
    @asynccontextmanager
    async def metadata_session():
        yield db_session

    app.dependency_overrides[router.get_async_session_factory] = lambda: (
        metadata_session
    )
    app.dependency_overrides[router.get_current_user_id] = lambda: user_id
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        yield client


def _text_range_payload(
    source_id: str,
    *,
    note_id: str | None = None,
    sentence_index: int = 1,
    body: str = "  Remember the imagery.  ",
) -> dict:
    payload = {
        "source_type": "epub",
        "source_id": source_id,
        "body": body,
        "anchor": {
            "kind": "text_range",
            "sentence_index": sentence_index,
            "sentence_text": "A bright moon rose.",
            "start_offset": 2,
            "end_offset": 8,
            "offset_unit": "unicode_code_point",
            "render_hint": {
                "block_id": "b3",
                "anchor_id": "chapter#b3",
                "source_fragment": "moon",
            },
        },
    }
    if note_id is not None:
        payload["id"] = note_id
    return payload


@pytest.mark.asyncio
async def test_content_notes_crud_scope_ownership_and_tombstone(db_session):
    _, source_ids = await _seed_epub_item(db_session)
    note_id = "11111111-1111-4111-8111-111111111111"

    async with _note_client(db_session) as client:
        create = await client.post(
            "/api/content/notes",
            json=_text_range_payload(source_ids[0], note_id=note_id),
        )
        assert create.status_code == 201
        created = create.json()
        assert created["id"] == note_id
        assert created["source_id"] == source_ids[0]
        assert created["item_id"] == "book-1"
        assert created["body"] == "Remember the imagery."
        assert created["quote"] == "bright"
        assert created["version"] == 1
        assert (
            datetime.fromisoformat(
                created["created_at"].replace("Z", "+00:00")
            ).utcoffset()
            is not None
        )
        assert (
            datetime.fromisoformat(
                created["updated_at"].replace("Z", "+00:00")
            ).utcoffset()
            is not None
        )
        assert created["locator"] == {
            "version": 1,
            "document_path": "Text/chapter-1.xhtml",
            "href": "Text/chapter-1.xhtml",
            "toc_href": None,
            "start_fragment": None,
            "end_fragment": None,
            "physical_sentence_index": 11,
            "render_hint": {
                "block_id": "b3",
                "anchor_id": "chapter#b3",
                "source_fragment": "moon",
            },
            "kind": "text_range",
            "sentence_index": 1,
            "total_sentences": 3,
            "sentence_text": "A bright moon rose.",
            "start_offset": 2,
            "end_offset": 8,
            "offset_unit": "unicode_code_point",
            "exact": "bright",
            "prefix": "A ",
            "suffix": " moon rose.",
        }

        chapter_create = await client.post(
            "/api/content/notes",
            json={
                "source_type": "epub",
                "source_id": source_ids[1],
                "body": "Second chapter note",
                "anchor": {"kind": "chapter"},
            },
        )
        assert chapter_create.status_code == 201
        assert chapter_create.json()["quote"] is None
        assert chapter_create.json()["locator"]["kind"] == "chapter"

        unit_list = await client.get(
            "/api/content/notes",
            params={"source_type": "epub", "source_id": source_ids[0]},
        )
        assert unit_list.status_code == 200
        assert unit_list.json()["scope"] == "unit"
        assert unit_list.json()["total"] == 1
        assert [item["id"] for item in unit_list.json()["items"]] == [note_id]

        item_list = await client.get(
            "/api/content/notes",
            params={
                "source_type": "epub",
                "source_id": source_ids[0],
                "scope": "item",
                "limit": 1,
                "offset": 1,
            },
        )
        assert item_list.status_code == 200
        assert item_list.json()["total"] == 2
        assert item_list.json()["limit"] == 1
        assert item_list.json()["offset"] == 1
        assert len(item_list.json()["items"]) == 1

        get_response = await client.get(f"/api/content/notes/{note_id}")
        assert get_response.status_code == 200

    async with _note_client(db_session, user_id="other") as other_client:
        assert (
            await other_client.get(f"/api/content/notes/{note_id}")
        ).status_code == 404
        other_list = await other_client.get(
            "/api/content/notes",
            params={"source_type": "epub", "source_id": source_ids[0]},
        )
        assert other_list.status_code == 404
        item_id = await db_session.scalar(select(SourceItem.id))
        db_session.add(LibraryEntry(user_id="other", source_item_id=item_id))
        await db_session.flush()
        other_list = await other_client.get(
            "/api/content/notes",
            params={"source_type": "epub", "source_id": source_ids[0]},
        )
        assert other_list.status_code == 200
        assert other_list.json()["items"] == []

    async with _note_client(db_session) as client:
        update_response = await client.patch(
            f"/api/content/notes/{note_id}",
            json={"expected_version": 1, "body": "Updated note"},
        )
        assert update_response.status_code == 200
        assert update_response.json()["body"] == "Updated note"
        assert update_response.json()["version"] == 2

        stale_update = await client.patch(
            f"/api/content/notes/{note_id}",
            json={"expected_version": 1, "body": "Stale update"},
        )
        assert stale_update.status_code == 409
        stale_payload = stale_update.json()
        assert stale_payload["error"] == "content.note.version.conflict"
        assert stale_payload["message"] == (
            "The note changed before this update could be saved."
        )
        assert stale_payload["params"] == {
            "expected_version": 1,
            "current_version": 2,
        }
        assert stale_payload["retryable"] is False
        assert stale_payload["request_id"]

        stale_delete = await client.delete(
            f"/api/content/notes/{note_id}",
            params={"expected_version": 1},
        )
        assert stale_delete.status_code == 409

        delete_response = await client.delete(
            f"/api/content/notes/{note_id}",
            params={"expected_version": 2},
        )
        assert delete_response.status_code == 200
        assert delete_response.json()["id"] == note_id
        assert delete_response.json()["version"] == 3
        assert delete_response.json()["deleted_at"]
        assert (await client.get(f"/api/content/notes/{note_id}")).status_code == 404

    tombstone = await db_session.scalar(
        select(ContentNote).where(ContentNote.id == note_id)
    )
    assert tombstone is not None
    assert tombstone.deleted_at is not None
    assert tombstone.version == 3


@pytest.mark.asyncio
async def test_content_notes_validate_anchor_and_client_uuid(db_session):
    _, source_ids = await _seed_epub_item(db_session)
    note_id = "22222222-2222-4222-8222-222222222222"

    async with _note_client(db_session) as client:
        out_of_range = await client.post(
            "/api/content/notes",
            json=_text_range_payload(
                source_ids[0],
                note_id=note_id,
                sentence_index=9,
            ),
        )
        assert out_of_range.status_code == 400
        assert out_of_range.json()["error"] == "request.invalid"

        bad_offsets = _text_range_payload(source_ids[0])
        bad_offsets["anchor"]["end_offset"] = 999
        invalid_range = await client.post("/api/content/notes", json=bad_offsets)
        assert invalid_range.status_code == 422

        whitespace_selection = _text_range_payload(source_ids[0])
        whitespace_selection["anchor"].update(
            {"sentence_text": "A   moon", "start_offset": 1, "end_offset": 4}
        )
        invalid_selection = await client.post(
            "/api/content/notes",
            json=whitespace_selection,
        )
        assert invalid_selection.status_code == 422

        invalid_source_type = await client.post(
            "/api/content/notes",
            json={
                **_text_range_payload(source_ids[0]),
                "source_type": "pdf",
            },
        )
        assert invalid_source_type.status_code == 422

        created = await client.post(
            "/api/content/notes",
            json=_text_range_payload(source_ids[0], note_id=note_id),
        )
        assert created.status_code == 201
        assert UUID(created.json()["id"]) == UUID(note_id)

        duplicate = await client.post(
            "/api/content/notes",
            json=_text_range_payload(source_ids[0], note_id=note_id),
        )
        assert duplicate.status_code == 409
        duplicate_payload = duplicate.json()
        assert duplicate_payload["error"] == "content.note.id.conflict"
        assert duplicate_payload["params"] == {"id": note_id}

        unicode_range = _text_range_payload(source_ids[0], body="Moon symbol")
        unicode_range["anchor"].update(
            {
                "sentence_text": "A 🌙 glows.",
                "start_offset": 2,
                "end_offset": 3,
            }
        )
        unicode_response = await client.post(
            "/api/content/notes",
            json=unicode_range,
        )
        assert unicode_response.status_code == 201
        assert unicode_response.json()["quote"] == "🌙"


@pytest.mark.asyncio
async def test_content_notes_canonicalize_retained_epub_alias(db_session):
    item, source_ids = await _seed_epub_item(db_session, item_id="aliased-book")
    old_source_id = "epub:aliased-book@u5:0"
    detail = dict(item.detail_json)
    detail["epub_unit_aliases"] = {
        "schema_version": 1,
        "target_unit_model_version": 6,
        "unmapped_source_ids": [],
        "aliases": {
            old_source_id: {
                "progress_unit": "sentence",
                "old_total": 3,
                "default_source_id": source_ids[0],
                "segments": [
                    {
                        "old_start": 0,
                        "old_end": 3,
                        "source_id": source_ids[0],
                        "new_start": 0,
                        "new_total": 3,
                        "document_path": "Text/chapter-1.xhtml",
                        "physical_sentence_start": 10,
                    }
                ],
            }
        },
    }
    item.detail_json = detail
    await db_session.flush()

    async with _note_client(db_session) as client:
        response = await client.post(
            "/api/content/notes",
            json=_text_range_payload(old_source_id, sentence_index=2),
        )

    assert response.status_code == 201
    assert response.json()["source_id"] == source_ids[0]
    assert response.json()["locator"]["sentence_index"] == 2
    assert response.json()["locator"]["physical_sentence_index"] == 12


@pytest.mark.asyncio
async def test_plain_text_notes_require_item_owner(db_session):
    source_id = await _seed_plain_text_item(db_session)
    payload = {
        "source_type": "plain_text",
        "source_id": source_id,
        "body": "Private note",
        "anchor": {
            "kind": "sentence",
            "sentence_index": 0,
            "sentence_text": "Only the owner can read this source.",
        },
    }

    async with _note_client(db_session, user_id="owner") as owner_client:
        created = await owner_client.post("/api/content/notes", json=payload)
        assert created.status_code == 201
        assert created.json()["source_type"] == "plain_text"

    async with _note_client(db_session, user_id="other") as other_client:
        denied = await other_client.post("/api/content/notes", json=payload)
        assert denied.status_code == 404
        assert denied.json()["error"] == "resource.not_found"


@pytest.mark.asyncio
async def test_content_note_create_rolls_back_when_mutation_recording_fails(
    tmp_path,
    monkeypatch,
):
    engine = create_async_engine(
        f"sqlite+aiosqlite:///{(tmp_path / 'notes.sqlite').as_posix()}"
    )
    session_factory = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)
        async with session_factory() as session:
            _, source_ids = await _seed_epub_item(session)
            request = ContentNoteCreateRequest.model_validate(
                _text_range_payload(
                    source_ids[0],
                    note_id="66666666-6666-4666-8666-666666666666",
                )
            )

            async def fail_mutation(*args, **kwargs):
                raise RuntimeError("outbox unavailable")

            monkeypatch.setattr(
                content_note_service,
                "_record_note_mutation",
                fail_mutation,
            )
            with pytest.raises(RuntimeError, match="outbox unavailable"):
                await content_note_service.create_note(
                    session,
                    user_id="u1",
                    req=request,
                )

            assert await session.scalar(select(ContentNote.id)) is None
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_content_note_writes_append_versioned_desktop_outbox(
    db_session,
    monkeypatch,
):
    monkeypatch.setattr(
        desktop_local_mutation_service.settings,
        "NOQUITLINGO_LOCAL_DATABASE_PATH",
        "local-test.sqlite",
    )
    _, source_ids = await _seed_epub_item(db_session)
    note_id = "33333333-3333-4333-8333-333333333333"

    async with _note_client(db_session) as client:
        assert (
            await client.post(
                "/api/content/notes",
                json=_text_range_payload(source_ids[0], note_id=note_id),
            )
        ).status_code == 201
        assert (
            await client.patch(
                f"/api/content/notes/{note_id}",
                json={"expected_version": 1, "body": "Updated locally"},
            )
        ).status_code == 200
        assert (
            await client.delete(
                f"/api/content/notes/{note_id}",
                params={"expected_version": 2},
            )
        ).status_code == 200

    rows = list(
        (
            await db_session.scalars(
                select(DesktopLocalMutation).order_by(DesktopLocalMutation.id)
            )
        ).all()
    )
    assert [row.operation for row in rows] == ["create", "update", "delete"]
    assert [row.entity_type for row in rows] == ["note", "note", "note"]
    assert [row.base_version for row in rows] == [None, "1", "2"]
    assert rows[0].payload_json["body"] == "Remember the imagery."
    assert rows[1].payload_json["body"] == "Updated locally"
    assert rows[2].payload_json["version"] == 3
    assert [row.client_mutation_id for row in rows] == [
        f"content-note:{note_id}:v1:create",
        f"content-note:{note_id}:v2:update",
        f"content-note:{note_id}:v3:delete",
    ]
