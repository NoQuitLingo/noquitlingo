import hashlib
from datetime import date, datetime, timezone

import pytest
from sqlalchemy import select

from app.api.security import auth_deps
from app.api.routers.content_interfaces import podcast_feed_routes
from app.main import app
from app.models.content.library_entry_orm import LibraryEntry
from app.models.content.podcast_orm import PodcastEpisode, PodcastFeed
from app.models.core.local_sync_orm import DesktopLocalMutation
from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services import desktop_local_mutation_service


PDF_DOCUMENT_REVISION = "sha256:" + "a" * 64


def _enable_desktop_local_outbox(monkeypatch) -> None:
    monkeypatch.setattr(
        desktop_local_mutation_service.settings,
        "NOQUITLINGO_LOCAL_DATABASE_PATH",
        "local-test.sqlite",
    )
    monkeypatch.setattr(
        auth_deps.settings,
        "NOQUITLINGO_LOCAL_PROFILE_ID",
        "local-profile-1",
    )


async def _mutation_rows(db_session, *, user_id: str = "default_user"):
    result = await db_session.execute(
        select(DesktopLocalMutation)
        .where(DesktopLocalMutation.user_id == user_id)
        .order_by(DesktopLocalMutation.id)
    )
    return list(result.scalars().all())


async def _seed_epub_unit(db_session, *, source_id: str = "epub:outbox-book:0"):
    book_id = source_id.split(":")[1]
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Reading Library",
        status="active",
        detail_json={},
    )
    db_session.add(source)
    await db_session.flush()

    item = SourceItem(
        source_db_id=source.id,
        item_id=book_id,
        title="Outbox Book",
        item_type="book",
        status="active",
        capabilities_json={"reading": "native"},
        detail_json={
            "local_book_id": book_id,
            "indexed_epub_book_id": book_id,
            "source_format": "epub",
        },
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(LibraryEntry(user_id="default_user", source_item_id=item.id))

    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=source_id,
            source_type="epub",
            unit_index=0,
            title="Chapter 1",
            progress_unit="sentence",
            progress_total=8,
            word_count=800,
            status="active",
            detail_json={},
            indexed_generation=1,
        )
    )
    await db_session.flush()


async def _seed_pdf_unit(db_session, *, source_id: str = "pdf:outbox-book:0"):
    source = ContentSource(
        source_id="builtin:reading:local",
        source_type="reading",
        title="Local Reading Library",
        detail_json={},
        status="active",
    )
    db_session.add(source)
    await db_session.flush()
    item_id = source_id.split(":")[1]
    item = SourceItem(
        source_db_id=source.id,
        item_id=item_id,
        title="Outbox PDF",
        item_type="book",
        checksum=PDF_DOCUMENT_REVISION,
        status="active",
        capabilities_json={"reading": "native"},
        detail_json={
            "source_format": "pdf",
            "local_book_id": item_id,
            "filename": f"{item_id}.pdf",
            "page_count": 4,
            "index_status": "indexed",
            "indexed_pdf_item_id": item_id,
            "indexed_pdf_revision": PDF_DOCUMENT_REVISION,
        },
        resources_json={},
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(LibraryEntry(user_id="default_user", source_item_id=item.id))
    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=source_id,
            source_type="pdf",
            unit_index=0,
            title="Outbox PDF",
            progress_unit="page",
            progress_total=4,
            content_profile="fixed_layout",
            capabilities_json={"supports_sentence_study": False},
            detail_json={
                "filename": f"{item_id}.pdf",
                "page_count": 4,
                "document_revision": PDF_DOCUMENT_REVISION,
            },
            status="active",
            indexed_generation=1,
        )
    )
    await db_session.flush()


async def _seed_podcast_episode(db_session) -> PodcastEpisode:
    feed = PodcastFeed(
        rss_url="https://example.com/outbox.xml",
        title="Outbox Feed",
        description=None,
        author=None,
        image_url=None,
        website_url=None,
    )
    db_session.add(feed)
    await db_session.flush()
    episode = PodcastEpisode(
        feed_id=feed.id,
        guid="outbox-guid",
        title="Outbox Episode",
        description=None,
        audio_url="https://example.com/outbox.mp3",
        file_size=None,
        duration_seconds=120,
        image_url=None,
        published_at=datetime.now(timezone.utc),
        transcript_status="none",
    )
    db_session.add(episode)
    await db_session.flush()
    return episode


@pytest.mark.asyncio
async def test_content_progress_and_activity_record_local_mutations(
    client,
    db_session,
    monkeypatch,
):
    _enable_desktop_local_outbox(monkeypatch)
    await _seed_epub_unit(db_session)

    progress_response = await client.put(
        "/api/content/progress",
        json={
            "source_type": "epub",
            "source_id": "epub:outbox-book:0",
            "anchor": {"kind": "sentence", "index": 2},
        },
    )
    activity_response = await client.post(
        "/api/content/activity",
        json={
            "source_type": "epub",
            "source_id": "epub:outbox-book:0",
            "mode": "reading",
            "local_date": date(2026, 7, 3).isoformat(),
            "active_seconds_delta": 30,
            "anchor": {"kind": "sentence", "index": 2},
        },
    )

    assert progress_response.status_code == 200
    assert progress_response.json()["anchor"] == {"kind": "sentence", "index": 2}
    assert activity_response.status_code == 200
    rows = await _mutation_rows(db_session)
    assert [(row.mutation_class, row.entity_type, row.operation) for row in rows] == [
        ("current_position_state", "content_progress", "put"),
        ("append_only_event", "content_activity", "record"),
    ]
    assert rows[0].payload_json["source_id"] == "epub:outbox-book:0"
    assert rows[1].payload_json["active_seconds_delta"] == 30


@pytest.mark.asyncio
async def test_content_annotation_create_and_delete_record_local_mutations(
    client,
    db_session,
    monkeypatch,
):
    _enable_desktop_local_outbox(monkeypatch)
    await _seed_pdf_unit(db_session)

    create_response = await client.post(
        "/api/content/annotations",
        json={
            "source_type": "pdf",
            "source_id": "pdf:outbox-book:0",
            "annotation_type": "highlight",
            "document_revision": PDF_DOCUMENT_REVISION,
            "page_index": 1,
            "text": "selected phrase",
            "rects": [{"left": 0.1, "top": 0.2, "width": 0.3, "height": 0.04}],
            "color": "yellow",
        },
    )
    assert create_response.status_code == 200
    annotation_id = create_response.json()["id"]

    delete_response = await client.delete(
        f"/api/content/annotations/{annotation_id}",
        params={"document_revision": PDF_DOCUMENT_REVISION},
    )

    assert delete_response.status_code == 200
    rows = await _mutation_rows(db_session)
    assert [(row.entity_type, row.operation, row.entity_id) for row in rows] == [
        ("annotation", "create", str(annotation_id)),
        ("annotation", "delete", str(annotation_id)),
    ]
    assert rows[0].mutation_class == "versioned_user_authored_record"
    assert rows[0].payload_json["text"] == "selected phrase"
    assert rows[1].payload_json["document_revision"] == PDF_DOCUMENT_REVISION


@pytest.mark.asyncio
async def test_podcast_playlist_favorite_and_opml_record_local_mutations(
    client,
    db_session,
    monkeypatch,
):
    _enable_desktop_local_outbox(monkeypatch)
    episode = await _seed_podcast_episode(db_session)

    async def fake_import_opml(_db, _user_id, opml_text):
        assert "opml" in opml_text
        return {"total": 1, "imported": 1, "skipped": 0, "errors": []}

    monkeypatch.setattr(
        podcast_feed_routes.podcast_service,
        "import_opml",
        fake_import_opml,
    )

    created = await client.post("/api/podcast/playlists", json={"name": "Focus"})
    playlist_id = created.json()["id"]
    detail = await client.get(f"/api/podcast/playlists/{playlist_id}")
    added = await client.post(
        f"/api/podcast/playlists/{playlist_id}/episodes/{episode.id}"
    )
    favorited = await client.post(f"/api/podcast/episode/{episode.id}/favorite")
    opml = await client.post(
        "/api/podcast/opml/import",
        files={"file": ("podcasts.opml", b"<opml><body /></opml>", "text/xml")},
    )

    assert created.status_code == 201
    assert detail.status_code == 200
    assert added.status_code == 200
    assert favorited.status_code == 200
    assert opml.status_code == 200
    rows = await _mutation_rows(db_session)
    assert [(row.domain, row.entity_type, row.operation) for row in rows] == [
        ("podcast", "playlist", "create"),
        ("podcast", "playlist", "add_episode"),
        ("podcast", "favorite_episode", "set"),
        ("podcast", "opml_subscription_import", "import"),
    ]
    assert rows[1].payload_json["episode_id"] == episode.id
    assert rows[2].payload_json["is_favorite"] is True
    assert rows[3].payload_json["imported"] == 1


@pytest.mark.asyncio
async def test_podcast_session_and_current_list_record_local_mutations(
    client,
    db_session,
    monkeypatch,
):
    _enable_desktop_local_outbox(monkeypatch)
    episode = await _seed_podcast_episode(db_session)

    async def local_user_id():
        return "local:local-profile-1"

    app.dependency_overrides[auth_deps.get_current_user_id] = local_user_id
    headers = {"X-NoQuitLingo-Local-Profile-Id": "local-profile-1"}

    context = await client.post(
        "/api/podcast/current-list/context",
        headers=headers,
        json={
            "source_type": "single",
            "episode_id": episode.id,
        },
    )
    started = await client.post(
        "/api/podcast/session/start-v2",
        headers=headers,
        json={
            "episode_id": episode.id,
            "listening_mode": "intensive",
        },
    )
    start_payload = started.json()
    ingested = await client.post(
        "/api/podcast/session/ingest-v2",
        headers=headers,
        json={
            "session_id": start_payload["session_id"],
            "session_token": start_payload["session_token"],
            "seq": 1,
            "client_ts_ms": 1_725_000_000_000,
            "position_seconds": 12,
            "duration_seconds": 120,
            "playback_rate": 1.25,
            "is_playing": True,
            "is_interacting": True,
            "reason": "manual",
            "is_finished": False,
        },
    )
    ended = await client.post(
        "/api/podcast/session/end-v2",
        headers=headers,
        json={
            "session_id": start_payload["session_id"],
            "session_token": start_payload["session_token"],
            "seq": 2,
            "client_ts_ms": 1_725_000_005_000,
            "position_seconds": 18,
            "duration_seconds": 120,
            "playback_rate": 1.25,
            "is_playing": False,
            "is_interacting": False,
            "reason": "end",
            "is_finished": False,
        },
    )

    assert context.status_code == 200
    assert started.status_code == 200
    assert ingested.status_code == 200
    assert ended.status_code == 200
    rows = await _mutation_rows(db_session, user_id="local:local-profile-1")
    assert [(row.entity_type, row.operation) for row in rows] == [
        ("playback_context", "update"),
        ("listening_session", "start"),
        ("listening_session_snapshot", "ingest"),
        ("listening_session_snapshot", "end"),
    ]
    assert rows[1].payload_json["episode_id"] == episode.id
    assert rows[1].payload_json["tracking_version"] == 2
    assert "session_token" not in str(rows[1].payload_json)
    assert rows[2].payload_json["seq"] == 1
    assert rows[3].payload_json["reason"] == "end"


@pytest.mark.asyncio
async def test_podcast_completion_and_native_catchup_record_local_mutations(
    client,
    db_session,
    monkeypatch,
):
    _enable_desktop_local_outbox(monkeypatch)
    episode = await _seed_podcast_episode(db_session)

    async def local_user_id():
        return "local:local-profile-1"

    app.dependency_overrides[auth_deps.get_current_user_id] = local_user_id
    headers = {"X-NoQuitLingo-Local-Profile-Id": "local-profile-1"}
    occurred_at = datetime.now(timezone.utc).timestamp() * 1000

    completion = await client.post(
        f"/api/podcast/episode/{episode.id}/position/completion-sync",
        headers=headers,
        json={
            "sync_kind": "completion",
            "is_finished": True,
            "position_seconds": 120,
            "duration_seconds": 120,
            "timestamp": occurred_at,
            "device_id": "desktop-device",
            "device_type": "desktop",
            "playback_rate": 1,
        },
    )
    catchup = await client.post(
        f"/api/podcast/episode/{episode.id}/listening/native-catchup",
        headers=headers,
        json={
            "sync_kind": "native_listening_catchup",
            "idempotency_key": "catchup-1",
            "from_position_seconds": 10,
            "to_position_seconds": 40,
            "occurred_at": occurred_at,
            "playback_rate": 1,
            "listening_mode": "normal",
        },
    )

    assert completion.status_code == 200
    assert catchup.status_code == 200
    rows = await _mutation_rows(db_session, user_id="local:local-profile-1")
    assert [(row.mutation_class, row.entity_type, row.operation) for row in rows] == [
        ("current_position_state", "episode_position", "completion_sync"),
        ("append_only_event", "native_listening_catchup", "record"),
    ]
    assert rows[0].payload_json["episode_id"] == episode.id
    assert rows[1].entity_id == "catchup-1"
    assert rows[1].payload_json["to_position_seconds"] == 40


@pytest.mark.asyncio
async def test_regular_sqlite_tests_do_not_record_outbox_when_local_mode_is_off(
    client,
    db_session,
):
    await _seed_epub_unit(db_session, source_id="epub:no-outbox:0")

    response = await client.put(
        "/api/content/progress",
        json={
            "source_type": "epub",
            "source_id": "epub:no-outbox:0",
            "anchor": {"kind": "sentence", "index": 1},
        },
    )

    assert response.status_code == 200
    assert await _mutation_rows(db_session) == []


@pytest.mark.asyncio
async def test_plain_text_import_records_metadata_only_resource_mutation(
    client,
    db_session,
    monkeypatch,
):
    _enable_desktop_local_outbox(monkeypatch)

    response = await client.post(
        "/api/content/plain-text/import",
        json={
            "title": "Private Notes",
            "text": "Private sentence. Second sentence.",
            "fileName": "private-notes.txt",
            "mimeType": "text/plain",
        },
    )

    assert response.status_code == 200, response.text
    payload = response.json()
    rows = await _mutation_rows(db_session)
    assert len(rows) == 1
    row = rows[0]
    assert row.mutation_class == "metadata_only_resource"
    assert row.domain == "content"
    assert row.entity_type == "plain_text_content"
    assert row.operation == "import"
    assert row.entity_id == payload["unit"]["source_id"]
    assert row.payload_json["source_id"] == payload["unit"]["source_id"]
    assert row.payload_json["title"] == "Private Notes"
    assert row.payload_json["filename"] == "private-notes.txt"
    assert (
        row.payload_json["text_hash"]
        == hashlib.sha256(b"Private sentence. Second sentence.").hexdigest()
    )
    assert row.payload_json["body_upload_policy"] == "never_by_default"
    assert "Private sentence" not in str(row.payload_json)
