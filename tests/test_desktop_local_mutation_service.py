import pytest

from app.models.core.local_sync_orm import DesktopLocalMutation
from app.services.desktop_local_backup_service import build_desktop_local_backup_payload
from app.services.desktop_local_mutation_service import (
    append_desktop_local_mutation,
    build_desktop_local_mutation_merge_preview,
    list_desktop_local_mutation_classes,
    list_desktop_local_mutations,
)


@pytest.mark.asyncio
async def test_desktop_local_mutation_append_is_idempotent(db_session):
    created = await append_desktop_local_mutation(
        db_session,
        user_id="local-profile-1",
        client_mutation_id="m-1",
        mutation_class="versioned_user_authored_record",
        domain="podcast",
        entity_type="playlist",
        entity_id="playlist-1",
        operation="rename",
        payload={"name": "Focus"},
        base_version="v1",
    )
    duplicate = await append_desktop_local_mutation(
        db_session,
        user_id="local-profile-1",
        client_mutation_id="m-1",
        mutation_class="versioned_user_authored_record",
        domain="podcast",
        entity_type="playlist",
        entity_id="playlist-1",
        operation="rename",
        payload={"name": "Focus"},
        base_version="v1",
    )
    pending = await list_desktop_local_mutations(
        db_session,
        user_id="local-profile-1",
    )

    assert created["duplicate"] is False
    assert duplicate["duplicate"] is True
    assert duplicate["id"] == created["id"]
    assert created["merge_rule"] == "version_or_updated_at_conflict_detection"
    assert pending == [created]


@pytest.mark.asyncio
async def test_desktop_local_mutation_preview_groups_registered_classes(db_session):
    await append_desktop_local_mutation(
        db_session,
        user_id="local-profile-1",
        client_mutation_id="learn-1",
        mutation_class="append_only_event",
        domain="learning",
        entity_type="review_log",
        operation="complete",
        payload={"score": 4},
    )
    await append_desktop_local_mutation(
        db_session,
        user_id="local-profile-1",
        client_mutation_id="book-1",
        mutation_class="metadata_only_resource",
        domain="content",
        entity_type="source_item",
        operation="import",
        payload={"sha256": "abc"},
    )
    await append_desktop_local_mutation(
        db_session,
        user_id="local-profile-1",
        client_mutation_id="ocr-1",
        mutation_class="provider_job",
        domain="ocr",
        entity_type="job",
        operation="complete",
        payload={"provider": "local"},
    )
    conflict = DesktopLocalMutation(
        user_id="local-profile-1",
        client_mutation_id="note-1",
        mutation_class="versioned_user_authored_record",
        domain="reading",
        entity_type="annotation",
        entity_id="a1",
        operation="update",
        payload_json={"text": "note"},
        base_version="v1",
        merge_rule="version_or_updated_at_conflict_detection",
        upload_policy="mergeable",
        sync_state="conflict",
        conflict_json={"reason": "both_changed"},
    )
    db_session.add(conflict)
    await db_session.commit()

    preview = await build_desktop_local_mutation_merge_preview(
        db_session,
        user_id="local-profile-1",
    )
    backup = await build_desktop_local_backup_payload(
        db_session,
        user_id="local-profile-1",
    )

    assert preview["canMerge"]["count"] == 2
    assert preview["metadataOnly"]["count"] == 1
    assert preview["optionalUpload"]["count"] == 1
    assert preview["pendingMutationCount"] == 3
    assert preview["conflictCount"] == 1
    assert backup["mergePreview"]["canMerge"]["count"] == 2
    assert backup["mergePreview"]["pendingMutationCount"] == 3
    assert backup["data"]["user"]["desktop_local_mutations"]


@pytest.mark.asyncio
async def test_desktop_local_mutation_api_uses_authenticated_user(client):
    classes_response = await client.get("/api/desktop-local/mutation-classes")
    create_response = await client.post(
        "/api/desktop-local/mutations",
        json={
            "client_mutation_id": "api-m-1",
            "mutation_class": "current_position_state",
            "domain": "reading",
            "entity_type": "content_progress",
            "entity_id": "epub:book:0",
            "operation": "put",
            "payload": {"anchor_index": 12},
        },
    )
    duplicate_response = await client.post(
        "/api/desktop-local/mutations",
        json={
            "client_mutation_id": "api-m-1",
            "mutation_class": "current_position_state",
            "domain": "reading",
            "entity_type": "content_progress",
            "entity_id": "epub:book:0",
            "operation": "put",
            "payload": {"anchor_index": 12},
        },
    )
    list_response = await client.get("/api/desktop-local/mutations")
    preview_response = await client.get("/api/desktop-local/merge-preview")
    invalid_response = await client.post(
        "/api/desktop-local/mutations",
        json={
            "client_mutation_id": "bad",
            "mutation_class": "unknown",
            "domain": "reading",
            "entity_type": "content_progress",
            "operation": "put",
        },
    )

    assert classes_response.status_code == 200
    class_ids = {item["class_id"] for item in classes_response.json()["items"]}
    assert "metadata_only_resource" in class_ids
    assert create_response.status_code == 200
    assert create_response.json()["user_id"] == "default_user"
    assert create_response.json()["duplicate"] is False
    assert duplicate_response.status_code == 200
    assert duplicate_response.json()["duplicate"] is True
    assert list_response.status_code == 200
    assert len(list_response.json()["items"]) == 1
    assert preview_response.json()["canMerge"]["count"] == 1
    assert invalid_response.status_code == 422


def test_desktop_local_mutation_registry_includes_design_classes():
    class_ids = {item["class_id"] for item in list_desktop_local_mutation_classes()}

    assert class_ids == {
        "append_only_event",
        "current_position_state",
        "versioned_user_authored_record",
        "metadata_only_resource",
        "local_only_artifact",
        "provider_job",
    }
