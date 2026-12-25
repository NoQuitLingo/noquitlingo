"""SQLite SQL/receipt/outbox regressions; not PostgreSQL or PDF byte qualification.

Indexed source, membership and revision resolution are real. No PDF provider,
filesystem snapshot, HTTP authentication or PostgreSQL race is exercised here.
"""

import hashlib
import json
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.datetime_utils import utc_now
from app.models.content.content_annotation_schemas import (
    ContentAnnotationCreateRequest,
    LocalAnnotationReplayRequest,
)
from app.models.core.local_command_orm import LocalCommandReceipt
from app.models.orm import ContentAnnotation, DesktopLocalMutation, SourceItem
from app.services import desktop_local_mutation_service
from app.services.content.core import content_annotation_service as owner
from app.services.content.core import local_annotation_service as local
from app.services.core.observability import ApplicationError
from tests.test_content_annotation_models import _native_payload
from tests.test_content_annotations_router_unit import (
    PDF_REVISION_A,
    PDF_REVISION_B,
    _annotation_client,
    _seed_pdf_unit,
)


SOURCE_ID = "pdf:book-1:0"


@pytest.fixture
async def db(db_session, monkeypatch):
    # Seed outside the request savepoint: a failed command cannot remove access.
    await _seed_pdf_unit(db_session, owners=("u1", "u2"))
    monkeypatch.setattr(
        desktop_local_mutation_service.settings,
        "NOQUITLINGO_LOCAL_DATABASE_PATH",
        "annotation-regression.sqlite",
    )
    async with AsyncSession(
        bind=await db_session.connection(),
        expire_on_commit=False,
        autoflush=False,
        join_transaction_mode="create_savepoint",
    ) as session:
        yield session


def _create(*, operation_id=None, client_id=None, **changes):
    value = _native_payload()
    value.update(changes)
    return LocalAnnotationReplayRequest.model_validate(
        {
            "version": 1,
            "operation_id": str(operation_id or uuid4()),
            "command": {
                "action": "create",
                "client_id": str(client_id or uuid4()),
                "value": value,
            },
        }
    )


def _delete(*, operation_id=None, **identity):
    return LocalAnnotationReplayRequest.model_validate(
        {
            "version": 1,
            "operation_id": str(operation_id or uuid4()),
            "command": {
                "action": "delete",
                "source_id": SOURCE_ID,
                "document_revision": PDF_REVISION_A,
                **identity,
            },
        }
    )


async def _counts(db):
    return tuple(
        [
            await db.scalar(select(func.count()).select_from(model))
            for model in (ContentAnnotation, LocalCommandReceipt, DesktopLocalMutation)
        ]
    )


async def _receipt(db, user_id, request):
    return await db.get(LocalCommandReceipt, (user_id, str(request.operation_id)))


async def _outbox(db):
    return list(
        (
            await db.scalars(
                select(DesktopLocalMutation).order_by(DesktopLocalMutation.id)
            )
        ).all()
    )


@pytest.mark.asyncio
async def test_exact_create_retry_has_one_effect_receipt_and_outbox(db):
    request = _create()
    first = await local.replay_annotation(db, user_id="u1", req=request)
    receipt = await _receipt(db, "u1", request)
    original_created_at = receipt.created_at
    payload = request.command.model_dump(mode="json")
    payload["version"] = 1
    assert receipt.domain == "pdf-annotations"
    assert (
        receipt.payload_hash
        == hashlib.sha256(
            json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
        ).hexdigest()
    )
    assert receipt.result == first.model_dump(mode="json")

    second = await local.replay_annotation(db, user_id="u1", req=request)
    assert second == first
    assert first.version == 1
    assert first.operation_id == str(request.operation_id)
    assert first.annotation.client_id == request.command.client_id
    assert first.annotation.id > 0
    assert first.annotation.deleted_at is None
    assert await _counts(db) == (1, 1, 1)
    assert (await _receipt(db, "u1", request)).created_at == original_created_at
    stored = owner.to_response(await db.get(ContentAnnotation, first.annotation.id))
    assert stored == first.annotation
    assert stored.page_x == 10 and stored.page_user_unit == 2
    assert stored.pdf_quad_points == request.command.value.pdf_quad_points
    assert stored.selector == request.command.value.selector
    mutation = (await _outbox(db))[0]
    assert mutation.client_mutation_id == f"annotation:{request.operation_id}"
    assert mutation.entity_id == str(first.annotation.id)
    assert mutation.mutation_class == "versioned_user_authored_record"
    assert (mutation.domain, mutation.entity_type, mutation.operation) == (
        "content",
        "annotation",
        "create",
    )
    assert mutation.payload_json == first.annotation.model_dump(mode="json")


@pytest.mark.asyncio
@pytest.mark.parametrize("change", [{"color": "green"}, {"page_index": 1}])
async def test_same_operation_changed_payload_is_rejected_without_new_writes(
    db, change
):
    request = _create()
    first = await local.replay_annotation(db, user_id="u1", req=request)
    changed = _create(
        operation_id=request.operation_id, client_id=request.command.client_id, **change
    )
    with pytest.raises(HTTPException) as error:
        await local.replay_annotation(db, user_id="u1", req=changed)
    assert error.value.status_code == 409
    assert error.value.detail == "local_command_identity_conflict"
    assert await _counts(db) == (1, 1, 1)
    assert (
        owner.to_response(await db.get(ContentAnnotation, first.annotation.id))
        == first.annotation
    )
    assert (await _receipt(db, "u1", request)).result == first.model_dump(mode="json")
    assert await local.replay_annotation(db, user_id="u1", req=request) == first


@pytest.mark.asyncio
async def test_same_operation_and_client_uuid_are_isolated_by_account(db):
    request = _create()
    first = await local.replay_annotation(db, user_id="u1", req=request)
    other = await local.replay_annotation(db, user_id="u2", req=request)
    assert other.annotation.id != first.annotation.id
    assert other.annotation.client_id == first.annotation.client_id
    assert other.annotation.user_id == "u2"
    assert await local.replay_annotation(db, user_id="u1", req=request) == first
    assert await local.replay_annotation(db, user_id="u2", req=request) == other
    assert await _counts(db) == (2, 2, 2)
    assert (await _receipt(db, "u1", request)).result == first.model_dump(mode="json")
    assert (await _receipt(db, "u2", request)).result == other.model_dump(mode="json")
    for user_id, expected in (("u1", first), ("u2", other)):
        page = await local.sync_annotations(
            db, user_id=user_id, source_id=SOURCE_ID, document_revision=PDF_REVISION_A
        )
        assert page.items == [expected.annotation]


@pytest.mark.asyncio
async def test_client_uuid_is_immutable_even_under_another_operation_after_delete(db):
    request = _create()
    first = await local.replay_annotation(db, user_id="u1", req=request)
    duplicate = _create(client_id=request.command.client_id, color="green")
    for tombstoned in (False, True):
        if tombstoned:
            await local.replay_annotation(
                db, user_id="u1", req=_delete(client_id=str(request.command.client_id))
            )
        before = await _counts(db)
        with pytest.raises(HTTPException) as error:
            await local.replay_annotation(db, user_id="u1", req=duplicate)
        assert error.value.status_code == 409
        assert error.value.detail == "annotation_client_id_conflict"
        assert await _counts(db) == before
        assert await _receipt(db, "u1", duplicate) is None
        row = await db.get(ContentAnnotation, first.annotation.id)
        assert row.client_id == str(request.command.client_id)
        assert row.color == "yellow"
        assert (row.deleted_at is not None) == tombstoned
    # Exact create retry returns its stored result, even after a later deletion.
    assert await local.replay_annotation(db, user_id="u1", req=request) == first
    await db.refresh(row)
    assert row.deleted_at is not None


@pytest.mark.asyncio
async def test_pending_create_then_delete_needs_only_client_identity(db):
    create = _create()
    delete = _delete(client_id=str(create.command.client_id))
    # Both commands are prepared offline before any numeric server ID exists.
    created = await local.replay_annotation(db, user_id="u1", req=create)
    deleted = await local.replay_annotation(db, user_id="u1", req=delete)
    assert deleted.annotation.id == created.annotation.id
    assert deleted.annotation.client_id == created.annotation.client_id
    assert deleted.annotation.deleted_at is not None
    assert deleted.annotation.rects == created.annotation.rects
    assert deleted.annotation.pdf_quad_points == created.annotation.pdf_quad_points
    assert deleted.annotation.created_at == created.annotation.created_at
    assert await local.replay_annotation(db, user_id="u1", req=delete) == deleted
    again = _delete(client_id=str(create.command.client_id))
    repeated = await local.replay_annotation(db, user_id="u1", req=again)
    assert repeated.annotation == deleted.annotation
    assert await _counts(db) == (1, 3, 2)
    assert (await _receipt(db, "u1", again)).result == repeated.model_dump(mode="json")
    mutations = await _outbox(db)
    assert [row.operation for row in mutations] == ["create", "delete"]
    assert mutations[1].payload_json == deleted.annotation.model_dump(mode="json")
    assert not await owner.list_annotations(
        db,
        user_id="u1",
        source_type="pdf",
        source_id=SOURCE_ID,
        document_revision=PDF_REVISION_A,
    )
    snapshot = await local.sync_annotations(
        db, user_id="u1", source_id=SOURCE_ID, document_revision=PDF_REVISION_A
    )
    assert snapshot.items == [deleted.annotation]
    assert snapshot.next_id is None


@pytest.mark.asyncio
@pytest.mark.parametrize("page_index", [4, 100])
async def test_page_outside_indexed_count_has_no_effect_receipt_or_outbox(
    db, page_index
):
    request = _create(page_index=page_index)
    with pytest.raises(HTTPException) as error:
        await local.replay_annotation(db, user_id="u1", req=request)
    assert error.value.status_code == 400
    assert await _counts(db) == (0, 0, 0)
    # Rollback must not remove the indexed source/membership seed.
    valid = await local.replay_annotation(db, user_id="u1", req=_create(page_index=3))
    assert valid.annotation.page_index == 3
    assert await _counts(db) == (1, 1, 1)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("user_id", "changes", "status"),
    [
        ("u1", {"document_revision": PDF_REVISION_B}, 409),
        ("foreign", {}, 404),
        ("u1", {"source_id": "pdf:book-1:1"}, 400),
    ],
)
async def test_revision_source_and_foreign_access_fail_without_receipt(
    db, user_id, changes, status
):
    request = _create(**changes)
    with pytest.raises((HTTPException, ApplicationError)) as error:
        await local.replay_annotation(db, user_id=user_id, req=request)
    assert error.value.status_code == status
    assert await _counts(db) == (0, 0, 0)
    assert await _receipt(db, user_id, request) is None
    assert await db.scalar(select(func.count()).select_from(SourceItem)) == 1


@pytest.mark.asyncio
async def test_foreign_numeric_delete_and_wrong_revision_leave_annotation_live(db):
    created = await local.replay_annotation(db, user_id="u1", req=_create())
    numeric = _delete(annotation_id=created.annotation.id)
    wrong_revision = _delete(
        annotation_id=created.annotation.id, document_revision=PDF_REVISION_B
    )
    for user_id, request, status in (
        ("u2", numeric, 404),
        ("foreign", numeric, 404),
        ("u1", wrong_revision, 409),
    ):
        with pytest.raises((HTTPException, ApplicationError)) as error:
            await local.replay_annotation(db, user_id=user_id, req=request)
        assert error.value.status_code == status
        assert await _receipt(db, user_id, request) is None
        assert await _counts(db) == (1, 1, 1)
        assert (
            await db.get(ContentAnnotation, created.annotation.id)
        ).deleted_at is None


@pytest.mark.asyncio
async def test_receipt_uuid_cannot_be_reused_across_domains(db):
    request = _create()
    db.add(
        LocalCommandReceipt(
            user_id="u1",
            operation_id=str(request.operation_id),
            domain="notes",
            payload_hash="0" * 64,
            result={"retained": True},
            created_at=utc_now(),
        )
    )
    await db.commit()
    with pytest.raises(HTTPException) as error:
        await local.replay_annotation(db, user_id="u1", req=request)
    assert error.value.status_code == 409
    assert await _counts(db) == (0, 1, 0)
    assert (await _receipt(db, "u1", request)).result == {"retained": True}


@pytest.mark.asyncio
async def test_legacy_numeric_delete_retains_id_and_returns_tombstone_on_new_command(
    db,
):
    legacy = await owner.create_annotation(
        db,
        user_id="u1",
        req=ContentAnnotationCreateRequest.model_validate(_native_payload()),
    )
    identifier = legacy.id
    original = owner.to_response(legacy)
    assert original.client_id is None
    assert await _counts(db) == (1, 0, 1)
    request = _delete(annotation_id=identifier)
    deleted = await local.replay_annotation(db, user_id="u1", req=request)
    assert deleted.annotation.id == identifier
    assert deleted.annotation.client_id is None
    assert deleted.annotation.deleted_at is not None
    assert deleted.annotation.pdf_quad_points == original.pdf_quad_points
    assert deleted.annotation.created_at == original.created_at
    assert await local.replay_annotation(db, user_id="u1", req=request) == deleted
    again = await local.replay_annotation(
        db, user_id="u1", req=_delete(annotation_id=identifier)
    )
    assert again.annotation == deleted.annotation
    assert await _counts(db) == (1, 2, 2)


@pytest.mark.asyncio
async def test_local_get_keyset_has_100_items_and_new_scan_finds_old_id_tombstone(db):
    rows = [
        ContentAnnotation(
            user_id="u1",
            source_type="pdf",
            source_id=SOURCE_ID,
            annotation_type="highlight",
            document_revision=PDF_REVISION_A,
            page_index=index % 4,
            text=f"retained {index}",
            rects=[{"left": 0.1, "top": 0.2, "width": 0.3, "height": 0.04}],
            color="yellow",
            client_id=None,
        )
        for index in range(101)
    ]
    # These represent pre-protocol server rows, with their original numeric IDs.
    db.add_all(rows)
    await db.commit()
    ids = [row.id for row in rows]
    async for client in _annotation_client(db):
        params = {"source_id": SOURCE_ID, "document_revision": PDF_REVISION_A}
        first = await client.get("/api/content/annotations/local", params=params)
        assert first.status_code == 200
        assert [row["id"] for row in first.json()["items"]] == ids[:100]
        assert first.json()["next_id"] == ids[99]
        last = await client.get(
            "/api/content/annotations/local", params={**params, "after_id": ids[99]}
        )
        assert last.status_code == 200
        assert [row["id"] for row in last.json()["items"]] == ids[100:]
        assert last.json()["next_id"] is None
        await owner.delete_annotation(
            db, user_id="u1", annotation_id=ids[0], document_revision=PDF_REVISION_A
        )
        continuation = await client.get(
            "/api/content/annotations/local", params={**params, "after_id": ids[-1]}
        )
        assert continuation.json() == {"items": [], "next_id": None}
        # Omit after_id to restart at zero; literal HTTP after_id=0 is invalid.
        restarted = await client.get("/api/content/annotations/local", params=params)
        assert restarted.status_code == 200
        assert len(restarted.json()["items"]) == 100
        assert restarted.json()["items"][0]["id"] == ids[0]
        assert restarted.json()["items"][0]["deleted_at"] is not None
        assert restarted.json()["next_id"] == ids[99]
        invalid_zero = await client.get(
            "/api/content/annotations/local", params={**params, "after_id": 0}
        )
        assert invalid_zero.status_code == 422
    assert await _counts(db) == (101, 0, 1)


@pytest.mark.asyncio
@pytest.mark.parametrize("action", ["create", "delete"])
async def test_real_outbox_flush_failure_rolls_back_effect_receipt_and_outbox(
    db, monkeypatch, action
):
    create = _create()
    if action == "delete":
        saved = await local.replay_annotation(db, user_id="u1", req=create)
        identifier = saved.annotation.id
        request = _delete(client_id=str(create.command.client_id))
    else:
        identifier = None
        request = create
    before = await _counts(db)
    real_writer = owner.record_desktop_local_mutation_if_enabled

    async def flush_then_fail(session, **kwargs):
        assert kwargs["commit"] is False
        result = await real_writer(session, **kwargs)
        assert result is not None
        assert await _counts(session) == tuple(
            value + increment
            for value, increment in zip(before, (1 if action == "create" else 0, 1, 1))
        )
        if action == "delete":
            row = await session.get(ContentAnnotation, identifier)
            assert row.deleted_at is not None
        raise RuntimeError("injected failure after real outbox flush")

    with monkeypatch.context() as patch:
        patch.setattr(
            owner, "record_desktop_local_mutation_if_enabled", flush_then_fail
        )
        with pytest.raises(RuntimeError, match="after real outbox flush"):
            await local.replay_annotation(db, user_id="u1", req=request)
    assert await _counts(db) == before
    assert await _receipt(db, "u1", request) is None
    assert await db.scalar(select(func.count()).select_from(SourceItem)) == 1
    if identifier is not None:
        assert (
            owner.to_response(await db.get(ContentAnnotation, identifier))
            == saved.annotation
        )
    retried = await local.replay_annotation(db, user_id="u1", req=request)
    assert await local.replay_annotation(db, user_id="u1", req=request) == retried
    assert await _counts(db) == ((1, 1, 1) if action == "create" else (1, 2, 2))
    assert (await _receipt(db, "u1", request)).result == retried.model_dump(mode="json")
    assert (
        sum(
            row.client_mutation_id == f"annotation:{request.operation_id}"
            for row in await _outbox(db)
        )
        == 1
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("action", ["create", "delete"])
async def test_legacy_owner_effect_and_real_outbox_are_atomic(db, monkeypatch, action):
    value = ContentAnnotationCreateRequest.model_validate(_native_payload())
    if action == "delete":
        existing = await owner.create_annotation(db, user_id="u1", req=value)
        original = owner.to_response(existing)
        identifier = existing.id
    before = await _counts(db)
    real_writer = owner.record_desktop_local_mutation_if_enabled

    async def flush_then_fail(session, **kwargs):
        result = await real_writer(session, **kwargs)
        assert result is not None and kwargs["commit"] is False
        assert (await _counts(session))[2] == before[2] + 1
        raise RuntimeError("legacy outbox flush failed")

    with monkeypatch.context() as patch:
        patch.setattr(
            owner, "record_desktop_local_mutation_if_enabled", flush_then_fail
        )
        with pytest.raises(RuntimeError, match="legacy outbox flush failed"):
            if action == "create":
                await owner.create_annotation(db, user_id="u1", req=value)
            else:
                await owner.delete_annotation(
                    db,
                    user_id="u1",
                    annotation_id=identifier,
                    document_revision=PDF_REVISION_A,
                )
    assert await _counts(db) == before
    if action == "create":
        await owner.create_annotation(db, user_id="u1", req=value)
        assert await _counts(db) == (1, 0, 1)
    else:
        assert (
            owner.to_response(await db.get(ContentAnnotation, identifier)) == original
        )
        deleted = await owner.delete_annotation(
            db, user_id="u1", annotation_id=identifier, document_revision=PDF_REVISION_A
        )
        assert deleted.deleted_at is not None
        assert await _counts(db) == (1, 0, 2)


@pytest.mark.asyncio
@pytest.mark.parametrize("protocol", ["legacy", "local"])
async def test_http_routes_write_each_owner_effect_and_outbox_once(db, protocol):
    async for client in _annotation_client(db):
        if protocol == "legacy":
            response = await client.post(
                "/api/content/annotations", json=_native_payload()
            )
            assert response.status_code == 200
            identifier = response.json()["id"]
            assert await _counts(db) == (1, 0, 1)
            deleted = await client.delete(
                f"/api/content/annotations/{identifier}",
                params={"document_revision": PDF_REVISION_A},
            )
            assert deleted.status_code == 200
            assert deleted.json() == {"status": "ok"}
            assert await _counts(db) == (1, 0, 2)
        else:
            request = _create()
            body = request.model_dump(mode="json")
            response = await client.post(
                "/api/content/annotations/local/replay", json=body
            )
            assert response.status_code == 200
            identifier = response.json()["annotation"]["id"]
            retry = await client.post(
                "/api/content/annotations/local/replay", json=body
            )
            assert retry.status_code == 200 and retry.json() == response.json()
            assert await _counts(db) == (1, 1, 1)
            delete = _delete(client_id=str(request.command.client_id))
            deleted = await client.post(
                "/api/content/annotations/local/replay",
                json=delete.model_dump(mode="json"),
            )
            assert deleted.status_code == 200
            assert deleted.json()["annotation"]["deleted_at"] is not None
            assert await _counts(db) == (1, 2, 2)
        mutations = await _outbox(db)
        assert [(row.entity_id, row.operation) for row in mutations] == [
            (str(identifier), "create"),
            (str(identifier), "delete"),
        ]
        assert (await db.get(ContentAnnotation, identifier)).deleted_at is not None
