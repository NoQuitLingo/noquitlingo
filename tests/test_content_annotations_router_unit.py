from datetime import datetime, timezone
from typing import AsyncGenerator
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routers.content_interfaces import content_annotations as router
from app.app_factory import register_exception_handlers
from app.models.content.content_annotation_schemas import (
    ContentAnnotationCreateRequest,
    ContentAnnotationResponse,
    LocalAnnotationReplayRequest,
    LocalAnnotationReplayResponse,
    LocalAnnotationSyncResponse,
)
from app.models.orm import (
    ContentAnnotation,
    ContentSource,
    LibraryEntry,
    SourceItem,
    SourceItemUnit,
)
from app.services.content.core.content_payloads import (
    source_item_content_options,
    source_unit_content_options,
)
from tests.test_content_annotation_models import _native_payload


PDF_REVISION_A = "sha256:" + "a" * 64
PDF_REVISION_B = "sha256:" + "b" * 64


@pytest.fixture
async def db_session(db_session):
    # Owner services roll back failed writes; retain the fixture's outer seeds.
    async with AsyncSession(
        bind=await db_session.connection(),
        expire_on_commit=False,
        autoflush=False,
        join_transaction_mode="create_savepoint",
    ) as session:
        yield session


async def _seed_pdf_unit(
    db_session,
    *,
    source_id: str = "pdf:book-1:0",
    document_revision: str = PDF_REVISION_A,
    owners: tuple[str, ...] = ("u1",),
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Reading Library",
        detail_json={},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item = SourceItem(
        source_db_id=source.id,
        item_id="book-1",
        title="PDF Book",
        item_type="book",
        checksum=document_revision,
        status="active",
        capabilities_json={"reading": "native"},
        detail_json={
            "source_format": "pdf",
            "local_book_id": "book-1",
            "filename": "book-1.pdf",
            "page_count": 4,
            "index_status": "indexed",
            "indexed_pdf_item_id": "book-1",
            "indexed_pdf_revision": document_revision,
        },
        resources_json={},
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add_all(
        [LibraryEntry(user_id=user, source_item_id=item.id) for user in owners]
    )
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=source_id,
            source_type="pdf",
            unit_index=0,
            title="PDF Book",
            progress_unit="page",
            progress_total=4,
            content_profile="fixed_layout",
            capabilities_json={"supports_sentence_study": False},
            detail_json={
                "filename": "book-1.pdf",
                "page_count": 4,
                "document_revision": document_revision,
            },
            status="active",
            indexed_generation=1,
        )
    )
    await db_session.commit()


async def _annotation_client(
    db_session, *, user_id: str = "u1"
) -> AsyncGenerator[AsyncClient, None]:
    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(router.router)

    async def override_get_db():
        yield db_session

    app.dependency_overrides[router.get_db] = override_get_db
    app.dependency_overrides[router.get_current_user_id] = lambda: user_id

    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
    ) as client:
        yield client


@pytest.mark.asyncio
async def test_pdf_highlight_annotations_create_list_and_delete(db_session):
    await _seed_pdf_unit(db_session)

    async for client in _annotation_client(db_session):
        create_response = await client.post(
            "/api/content/annotations",
            json={
                "source_type": "pdf",
                "source_id": "pdf:book-1:0",
                "annotation_type": "highlight",
                "document_revision": PDF_REVISION_A,
                "page_index": 1,
                "text": "selected phrase",
                "rects": [{"left": 0.1, "top": 0.2, "width": 0.3, "height": 0.04}],
                "color": "green",
                "coordinate_space": "pdf_user_space_v1",
                "page_box": "cropBox",
                "page_x": 0,
                "page_y": 0,
                "page_width": 612,
                "page_height": 792,
                "page_user_unit": 1,
                "page_rotation": 0,
                "pdf_quad_points": [
                    {
                        "x1": 10,
                        "y1": 20,
                        "x2": 30,
                        "y2": 20,
                        "x3": 10,
                        "y3": 40,
                        "x4": 30,
                        "y4": 40,
                    }
                ],
                "selector": {
                    "kind": "pdf-text-range",
                    "exact": "selected phrase",
                    "prefix": "before",
                    "suffix": "after",
                    "start_offset": 12,
                    "end_offset": 27,
                },
            },
        )

        assert create_response.status_code == 200
        created = create_response.json()
        assert created["id"] > 0
        assert created["client_id"] is None
        assert created["deleted_at"] is None
        assert created["user_id"] == "u1"
        assert created["source_type"] == "pdf"
        assert created["source_id"] == "pdf:book-1:0"
        assert created["document_revision"] == PDF_REVISION_A
        assert created["page_index"] == 1
        assert created["text"] == "selected phrase"
        assert created["color"] == "green"
        assert created["rects"] == [
            {"left": 0.1, "top": 0.2, "width": 0.3, "height": 0.04}
        ]
        assert created["coordinate_space"] == "pdf_user_space_v1"
        assert created["page_box"] == "cropBox"
        assert created["page_x"] == 0
        assert created["page_y"] == 0
        assert created["page_width"] == 612
        assert created["page_height"] == 792
        assert created["page_user_unit"] == 1
        assert created["page_rotation"] == 0
        assert created["pdf_quad_points"] == [
            {
                "x1": 10.0,
                "y1": 20.0,
                "x2": 30.0,
                "y2": 20.0,
                "x3": 10.0,
                "y3": 40.0,
                "x4": 30.0,
                "y4": 40.0,
            }
        ]
        assert created["selector"] == {
            "kind": "pdf-text-range",
            "exact": "selected phrase",
            "prefix": "before",
            "suffix": "after",
            "page_text_hash": None,
            "start_offset": 12,
            "end_offset": 27,
        }

        list_response = await client.get(
            "/api/content/annotations",
            params={
                "source_type": "pdf",
                "source_id": "pdf:book-1:0",
                "document_revision": PDF_REVISION_A,
            },
        )
        assert list_response.status_code == 200
        assert [item["id"] for item in list_response.json()["items"]] == [created["id"]]
        assert (
            list_response.json()["items"][0]["selector"]["exact"] == "selected phrase"
        )

        missing_revision_delete = await client.delete(
            f"/api/content/annotations/{created['id']}"
        )
        assert missing_revision_delete.status_code == 422
        assert missing_revision_delete.json()["error"] == "pdf.revision.required"

        delete_response = await client.delete(
            f"/api/content/annotations/{created['id']}",
            params={"document_revision": PDF_REVISION_A},
        )
        assert delete_response.status_code == 200
        assert delete_response.json() == {"status": "ok"}
        retained = await db_session.get(ContentAnnotation, created["id"])
        assert retained is not None
        assert retained.deleted_at is not None
        assert retained.text == "selected phrase"
        assert retained.client_id is None

        after_delete = await client.get(
            "/api/content/annotations",
            params={"source_type": "pdf", "source_id": "pdf:book-1:0"},
        )
        assert after_delete.json() == {"items": []}


@pytest.mark.asyncio
async def test_pdf_highlight_annotations_are_owned_by_user(db_session):
    await _seed_pdf_unit(db_session, owners=("owner", "other"))

    async for owner_client in _annotation_client(db_session, user_id="owner"):
        created = (
            await owner_client.post(
                "/api/content/annotations",
                json={
                    "source_type": "pdf",
                    "source_id": "pdf:book-1:0",
                    "annotation_type": "highlight",
                    "document_revision": PDF_REVISION_A,
                    "page_index": 0,
                    "text": "owned text",
                    "rects": [{"left": 0.1, "top": 0.2, "width": 0.3, "height": 0.04}],
                    "color": "yellow",
                },
            )
        ).json()

    async for other_client in _annotation_client(db_session, user_id="other"):
        list_response = await other_client.get(
            "/api/content/annotations",
            params={"source_type": "pdf", "source_id": "pdf:book-1:0"},
        )
        assert list_response.json() == {"items": []}

        delete_response = await other_client.delete(
            f"/api/content/annotations/{created['id']}",
            params={"document_revision": PDF_REVISION_A},
        )
        assert delete_response.status_code == 404


@pytest.mark.asyncio
async def test_pdf_highlight_create_requires_expected_revision(db_session):
    await _seed_pdf_unit(db_session)

    async for client in _annotation_client(db_session):
        response = await client.post(
            "/api/content/annotations",
            json={
                "source_type": "pdf",
                "source_id": "pdf:book-1:0",
                "annotation_type": "highlight",
                "page_index": 0,
                "text": "unversioned selection",
                "rects": [{"left": 0.1, "top": 0.2, "width": 0.3, "height": 0.04}],
                "color": "yellow",
            },
        )

    assert response.status_code == 422
    assert response.json()["error"] == "pdf.revision.required"


@pytest.mark.asyncio
async def test_pdf_highlights_fail_closed_after_document_replacement(db_session):
    await _seed_pdf_unit(db_session)

    async for client in _annotation_client(db_session):
        create_response = await client.post(
            "/api/content/annotations",
            json={
                "source_type": "pdf",
                "source_id": "pdf:book-1:0",
                "document_revision": PDF_REVISION_A,
                "annotation_type": "highlight",
                "page_index": 0,
                "text": "old revision text",
                "rects": [{"left": 0.1, "top": 0.2, "width": 0.3, "height": 0.04}],
                "color": "yellow",
            },
        )
        assert create_response.status_code == 200

        item = (
            await db_session.execute(
                select(SourceItem)
                .where(SourceItem.item_id == "book-1")
                .options(source_item_content_options())
            )
        ).scalar_one()
        unit = (
            await db_session.execute(
                select(SourceItemUnit)
                .where(SourceItemUnit.source_id == "pdf:book-1:0")
                .options(source_unit_content_options())
            )
        ).scalar_one()
        item.checksum = PDF_REVISION_B
        item_detail = dict(item.detail_json or {})
        item_detail["indexed_pdf_revision"] = PDF_REVISION_B
        item.detail_json = item_detail
        unit_detail = dict(unit.detail_json or {})
        unit_detail["document_revision"] = PDF_REVISION_B
        unit.detail_json = unit_detail
        # Failed owner writes roll back only their request, not this replacement.
        await db_session.commit()

        stale_list = await client.get(
            "/api/content/annotations",
            params={
                "source_type": "pdf",
                "source_id": "pdf:book-1:0",
                "document_revision": PDF_REVISION_A,
            },
        )
        assert stale_list.status_code == 409
        assert stale_list.json()["error"] == "pdf.revision.changed"
        assert (
            stale_list.json()["params"]["current_document_revision"] == PDF_REVISION_B
        )

        current_list = await client.get(
            "/api/content/annotations",
            params={"source_type": "pdf", "source_id": "pdf:book-1:0"},
        )
        assert current_list.status_code == 200
        assert current_list.json() == {"items": []}

        stale_create = await client.post(
            "/api/content/annotations",
            json={
                "source_type": "pdf",
                "source_id": "pdf:book-1:0",
                "document_revision": PDF_REVISION_A,
                "annotation_type": "highlight",
                "page_index": 0,
                "text": "stale selection",
                "rects": [{"left": 0.1, "top": 0.2, "width": 0.3, "height": 0.04}],
                "color": "yellow",
            },
        )
        assert stale_create.status_code == 409
        assert stale_create.json()["error"] == "pdf.revision.changed"

        stale_delete = await client.delete(
            f"/api/content/annotations/{create_response.json()['id']}",
            params={"document_revision": PDF_REVISION_A},
        )
        assert stale_delete.status_code == 409
        assert stale_delete.json()["error"] == "pdf.revision.changed"


@pytest.mark.asyncio
async def test_pdf_highlight_annotations_validate_pdf_contract(db_session):
    await _seed_pdf_unit(db_session)

    async for client in _annotation_client(db_session):
        invalid_source = await client.post(
            "/api/content/annotations",
            json={
                "source_type": "epub",
                "source_id": "epub:book:0",
                "annotation_type": "highlight",
                "page_index": 0,
                "text": "selected phrase",
                "rects": [{"left": 0.1, "top": 0.2, "width": 0.3, "height": 0.04}],
                "color": "yellow",
            },
        )
        assert invalid_source.status_code == 400
        assert invalid_source.json()["error"] == "request.invalid"

        invalid_page = await client.post(
            "/api/content/annotations",
            json={
                "source_type": "pdf",
                "source_id": "pdf:book-1:0",
                "annotation_type": "highlight",
                "document_revision": PDF_REVISION_A,
                "page_index": 9,
                "text": "selected phrase",
                "rects": [{"left": 0.1, "top": 0.2, "width": 0.3, "height": 0.04}],
                "color": "yellow",
            },
        )
        assert invalid_page.status_code == 400
        assert invalid_page.json()["error"] == "request.invalid"

        invalid_color = await client.post(
            "/api/content/annotations",
            json={
                "source_type": "pdf",
                "source_id": "pdf:book-1:0",
                "annotation_type": "highlight",
                "page_index": 0,
                "text": "selected phrase",
                "rects": [{"left": 0.1, "top": 0.2, "width": 0.3, "height": 0.04}],
                "color": "orange",
            },
        )
        assert invalid_color.status_code == 422

        invalid_rect = await client.post(
            "/api/content/annotations",
            json={
                "source_type": "pdf",
                "source_id": "pdf:book-1:0",
                "annotation_type": "highlight",
                "page_index": 0,
                "text": "selected phrase",
                "rects": [{"left": -0.1, "top": 0.2, "width": 0.3, "height": 0.04}],
                "color": "yellow",
            },
        )
        assert invalid_rect.status_code == 422

        missing_native_geometry = await client.post(
            "/api/content/annotations",
            json={
                "source_type": "pdf",
                "source_id": "pdf:book-1:0",
                "annotation_type": "highlight",
                "page_index": 0,
                "text": "selected phrase",
                "rects": [{"left": 0.1, "top": 0.2, "width": 0.3, "height": 0.04}],
                "color": "yellow",
                "coordinate_space": "pdf_user_space_v1",
                "page_box": "cropBox",
                "page_width": 612,
                "page_height": 792,
                "page_rotation": 0,
            },
        )
        assert missing_native_geometry.status_code == 422

        incoherent_quad_space = await client.post(
            "/api/content/annotations",
            json={
                "source_type": "pdf",
                "source_id": "pdf:book-1:0",
                "annotation_type": "highlight",
                "page_index": 0,
                "text": "selected phrase",
                "rects": [{"left": 0.1, "top": 0.2, "width": 0.3, "height": 0.04}],
                "color": "yellow",
                "coordinate_space": "page_normalized_top_left_v1",
                "pdf_quad_points": [
                    {
                        "x1": 10,
                        "y1": 20,
                        "x2": 30,
                        "y2": 20,
                        "x3": 10,
                        "y3": 40,
                        "x4": 30,
                        "y4": 40,
                    }
                ],
            },
        )
        assert incoherent_quad_space.status_code == 422


@pytest.mark.asyncio
async def test_legacy_annotation_routes_forward_values_to_owner(monkeypatch):
    # Thin-router forwarding only: SQL and atomic outbox behavior live in the
    # real owner/service regressions, rather than a router-owned writer mock.
    db = object()
    req = ContentAnnotationCreateRequest.model_validate(_native_payload())
    instant = datetime(2026, 8, 1, tzinfo=timezone.utc)
    row = ContentAnnotationResponse.model_validate(
        {
            **req.model_dump(),
            "id": 42,
            "user_id": "u1",
            "created_at": instant,
            "updated_at": instant,
        }
    )
    create = AsyncMock(return_value=row)
    list_rows = AsyncMock(return_value=[row])
    delete = AsyncMock(return_value=row)
    monkeypatch.setattr(router.content_annotation_service, "create_annotation", create)
    monkeypatch.setattr(
        router.content_annotation_service, "list_annotations", list_rows
    )
    monkeypatch.setattr(router.content_annotation_service, "delete_annotation", delete)

    assert await router.post_content_annotation(req=req, user_id="u1", db=db) == row
    create.assert_awaited_once_with(db, user_id="u1", req=req)
    listed = await router.get_content_annotations(
        source_type="pdf",
        source_id="pdf:book-1:0",
        document_revision=PDF_REVISION_A,
        user_id="u1",
        db=db,
    )
    assert listed.items == [row]
    list_rows.assert_awaited_once_with(
        db,
        user_id="u1",
        source_type="pdf",
        source_id="pdf:book-1:0",
        document_revision=PDF_REVISION_A,
    )
    assert await router.delete_content_annotation(
        annotation_id=42, document_revision=PDF_REVISION_A, user_id="u1", db=db
    ) == {"status": "ok"}
    delete.assert_awaited_once_with(
        db, user_id="u1", annotation_id=42, document_revision=PDF_REVISION_A
    )


@pytest.mark.asyncio
async def test_local_annotation_routes_forward_account_revision_cursor_and_command(
    monkeypatch,
):
    db = object()
    request = LocalAnnotationReplayRequest.model_validate(
        {
            "version": 1,
            "operation_id": str(uuid4()),
            "command": {
                "action": "create",
                "client_id": str(uuid4()),
                "value": _native_payload(),
            },
        }
    )
    instant = datetime(2026, 8, 1, tzinfo=timezone.utc)
    response = LocalAnnotationReplayResponse.model_validate(
        {
            "version": 1,
            "operation_id": str(request.operation_id),
            "annotation": {
                **request.command.value.model_dump(),
                "id": 42,
                "user_id": "u1",
                "client_id": request.command.client_id,
                "created_at": instant,
                "updated_at": instant,
            },
        }
    )
    replay = AsyncMock(return_value=response)
    sync_response = LocalAnnotationSyncResponse(items=[response.annotation], next_id=42)
    sync = AsyncMock(return_value=sync_response)
    monkeypatch.setattr(router.local_annotation_service, "replay_annotation", replay)
    monkeypatch.setattr(router.local_annotation_service, "sync_annotations", sync)
    assert (
        await router.replay_local_content_annotation(req=request, user_id="u1", db=db)
        == response
    )
    replay.assert_awaited_once_with(db, user_id="u1", req=request)
    assert (
        await router.get_local_content_annotations(
            source_id="pdf:book-1:0",
            document_revision=PDF_REVISION_A,
            after_id=17,
            user_id="u1",
            db=db,
        )
        == sync_response
    )
    sync.assert_awaited_once_with(
        db,
        user_id="u1",
        source_id="pdf:book-1:0",
        document_revision=PDF_REVISION_A,
        after_id=17,
    )
