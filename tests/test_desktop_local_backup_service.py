import json

import pytest

from app.api.routers.core import desktop_local as desktop_local_router
from app.models.content.content_orm import (
    ContentNote,
    ContentSource,
    DownloadRecord,
    SourceItem,
    SourceItemUnit,
)
from app.models.core.local_sync_orm import DesktopLocalMutation
from app.models.learning.learning_orm import ContentProgress, VocabLearningLog
from app.services.desktop_local_backup_service import (
    BACKUP_FORMAT,
    build_desktop_local_backup_payload,
)


def _dump(payload) -> str:
    return json.dumps(payload, ensure_ascii=False, sort_keys=True, default=str)


@pytest.mark.asyncio
async def test_desktop_local_backup_exports_user_metadata_without_local_paths(
    db_session,
):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local EPUB Library",
        detail_json={"provider": "builtin_local"},
    )
    db_session.add(source)
    await db_session.flush()

    item = SourceItem(
        source_db_id=source.id,
        item_id="book-1",
        title="Local Book",
        item_type="book",
        detail_json={
            "local_book_id": "book-1",
            "source_path": "C:/Users/example/private/book.epub",
            "library_rel_path": "books/book.epub",
            "full_text": "Private imported body text",
            "blocks": [{"type": "paragraph", "text": "Private block text"}],
        },
        resources_json={"native": []},
    )
    db_session.add(item)
    await db_session.flush()

    private_item = SourceItem(
        source_db_id=source.id,
        item_id="other-private-book",
        title="Other User Private Book",
        item_type="book",
        detail_json={
            "owner_user_id": "other-user",
            "full_text": "Other user's imported body text",
        },
        resources_json={},
    )
    db_session.add(private_item)
    await db_session.flush()

    db_session.add(
        SourceItemUnit(
            source_item_id=private_item.id,
            source_id="plain_text:other-private-book:0",
            source_type="plain_text",
            unit_index=0,
            title="Other User Private Unit",
            progress_unit="sentence",
            detail_json={"full_text": "Other user's unit body"},
            status="active",
        )
    )
    await db_session.flush()

    db_session.add_all(
        [
            ContentProgress(
                user_id="local-profile-1",
                source_type="epub",
                source_id="epub:book-1:0",
                anchor_kind="sentence",
                anchor_index=4,
            ),
            VocabLearningLog(
                user_id="local-profile-1",
                word="opaque",
                lookup_key="backup-opaque",
                source_type="epub",
                source_id="epub:book-1:0",
                context_sentence="The rule was opaque.",
            ),
            DownloadRecord(
                user_id="local-profile-1",
                source_db_id=source.id,
                item_db_id=item.id,
                mode="reading",
                storage_backend="local",
                local_path="C:/Users/example/private/book.epub",
                status="completed",
                progress_bytes=512,
                total_bytes=1024,
            ),
            ContentProgress(
                user_id="other-user",
                source_type="epub",
                source_id="epub:other:0",
                anchor_kind="sentence",
                anchor_index=1,
            ),
        ]
    )
    await db_session.flush()

    payload = await build_desktop_local_backup_payload(
        db_session,
        user_id="local-profile-1",
    )

    assert payload["format"] == BACKUP_FORMAT
    assert payload["includesMediaBodies"] is False
    assert payload["localProfile"]["localProfileId"] == "local-profile-1"
    assert payload["counts"]["content_progress"] == 1
    assert payload["counts"]["vocab_learning_logs"] == 1
    assert payload["excludedMedia"]["resourceCount"] == 1
    assert payload["excludedMedia"]["bytes"] == 1024
    assert payload["mergePreview"]["canMerge"]["count"] >= 2

    serialized = _dump(payload)
    assert "other-user" not in serialized
    assert "C:/Users/example/private" not in serialized
    assert "source_path" not in serialized
    assert "local_path" not in serialized
    assert "Private imported body text" not in serialized
    assert "Private block text" not in serialized
    assert "Other User Private Book" not in serialized
    assert "Other User Private Unit" not in serialized
    assert "books/book.epub" in serialized


@pytest.mark.asyncio
async def test_desktop_local_backup_preserves_user_authored_note_bodies(db_session):
    note_id = "55555555-5555-4555-8555-555555555555"
    db_session.add(
        ContentNote(
            id=note_id,
            user_id="local-profile-1",
            source_type="epub",
            source_id="epub:book@u6:0",
            item_id="book",
            body="My private interpretation",
            quote="A short licensed quote",
            locator={
                "kind": "sentence",
                "version": 1,
                "sentence_index": 2,
                "total_sentences": 10,
                "sentence_text": "A short licensed quote",
            },
            version=1,
        )
    )
    db_session.add(
        DesktopLocalMutation(
            user_id="local-profile-1",
            client_mutation_id=f"content-note:{note_id}:v1:create",
            mutation_class="versioned_user_authored_record",
            domain="content",
            entity_type="note",
            entity_id=note_id,
            operation="create",
            payload_json={
                "id": note_id,
                "body": "My pending note body",
                "locator": {"sentence_text": "A short licensed quote"},
            },
            base_version=None,
            merge_rule="version_or_updated_at_conflict_detection",
            upload_policy="mergeable",
            sync_state="pending",
        )
    )
    await db_session.flush()

    payload = await build_desktop_local_backup_payload(
        db_session,
        user_id="local-profile-1",
    )

    note_rows = payload["data"]["user"]["content_notes"]
    mutation_rows = payload["data"]["user"]["desktop_local_mutations"]
    assert note_rows[0]["body"] == "My private interpretation"
    assert note_rows[0]["quote"] == "A short licensed quote"
    assert note_rows[0]["locator"]["sentence_text"] == "A short licensed quote"
    assert mutation_rows[0]["payload_json"]["body"] == "My pending note body"


@pytest.mark.asyncio
async def test_desktop_local_backup_endpoint_uses_authenticated_user(
    client,
    db_session,
    monkeypatch,
):
    monkeypatch.setattr(
        desktop_local_router.settings,
        "DATABASE_URL",
        "sqlite+aiosqlite:///local.db",
    )
    monkeypatch.setattr(
        desktop_local_router.settings,
        "LUMORALINGO_LOCAL_DATABASE_PATH",
        "local.db",
    )
    db_session.add(
        ContentProgress(
            user_id="default_user",
            source_type="epub",
            source_id="epub:book:0",
            anchor_kind="sentence",
            anchor_index=2,
        )
    )
    await db_session.flush()

    response = await client.get("/api/desktop-local/backup")

    assert response.status_code == 200
    payload = response.json()
    assert payload["format"] == BACKUP_FORMAT
    assert payload["localProfile"]["localProfileId"] == "default_user"
    assert payload["counts"]["content_progress"] == 1


@pytest.mark.asyncio
async def test_desktop_local_backup_endpoint_unavailable_outside_local_sqlite(
    client,
    monkeypatch,
):
    monkeypatch.setattr(
        desktop_local_router.settings,
        "DATABASE_URL",
        "postgresql+asyncpg://user:pass@example.test/lumoralingo",
    )
    monkeypatch.setattr(
        desktop_local_router.settings,
        "LUMORALINGO_LOCAL_DATABASE_PATH",
        "",
    )

    response = await client.get("/api/desktop-local/backup")

    assert response.status_code == 404


@pytest.mark.asyncio
async def test_desktop_local_runtime_endpoint_reports_effective_content_root(
    client,
    monkeypatch,
    tmp_path,
):
    content_root = tmp_path / "configured-content"
    monkeypatch.setattr(
        desktop_local_router.settings,
        "DATABASE_URL",
        "sqlite+aiosqlite:///local.db",
    )
    monkeypatch.setattr(
        desktop_local_router.settings,
        "LUMORALINGO_LOCAL_DATABASE_PATH",
        "local.db",
    )
    monkeypatch.setattr(
        desktop_local_router.settings, "CONTENT_ROOT", str(content_root)
    )

    response = await client.get("/api/desktop-local/runtime")

    assert response.status_code == 200
    assert response.json()["content_root"] == str(content_root)
