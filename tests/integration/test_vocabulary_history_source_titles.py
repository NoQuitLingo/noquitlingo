import pytest
from sqlalchemy import update

from app.models.content.library_entry_orm import LibraryEntry
from app.models.orm import ContentSource, SourceItem, SourceItemUnit, VocabLearningLog


pytestmark = pytest.mark.integration


async def _seed_indexed_epub(db_session, *, source_id: str) -> None:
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
        item_id="local-book-running",
        title="What I Talk About When I Talk About Running",
        item_type="book",
        active_epub_artifact_key="a" * 64,
        status="active",
        detail_json={
            "local_book_id": "local-book-running",
            "source_format": "epub",
        },
        capabilities_json={},
        resources_json={},
    )
    db_session.add(item)
    await db_session.flush()
    db_session.add(LibraryEntry(user_id="default_user", source_item_id=item.id))

    db_session.add(
        SourceItemUnit(
            source_item_id=item.id,
            source_id=source_id,
            source_type="epub",
            unit_index=3,
            title="Chapter Three",
            progress_unit="sentence",
            progress_total=12,
            word_count=240,
            status="active",
            capabilities_json={},
            detail_json={},
        )
    )
    await db_session.flush()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "submitted_title",
    [
        "local-cache/what-i-talk-about-when-i-talk-about-running-3fb26c13.epub",
        None,
    ],
)
async def test_vocabulary_history_uses_indexed_epub_book_title(
    client,
    db_session,
    submitted_title,
):
    source_id = "epub:64d50c7705d006b6@u8:3"
    await _seed_indexed_epub(db_session, source_id=source_id)

    payload = {
        "learning_language": "en",
        "item_type": "word",
        "operation_id": "log-title",
        "word": "odometer",
        "content_revision": "a" * 64,
        "source_type": "epub",
        "source_id": source_id,
        "context_sentence": "I checked the odometer.",
        "chapter_title": "Chapter Three",
    }
    if submitted_title is not None:
        payload["source_title"] = submitted_title

    logged = await client.post("/api/vocabulary/log", json=payload)
    assert logged.status_code == 201

    if submitted_title is not None:
        historical_row = await db_session.get(
            VocabLearningLog,
            logged.json()["id"],
        )
        assert historical_row is not None
        historical_row.source_title_snapshot = submitted_title
        await db_session.flush()

    response = await client.get(
        "/api/vocabulary/logs",
        params={
            "learning_language": "en",
            "item_type": "word",
            "source_id": source_id,
            "limit": 20,
        },
    )

    assert response.status_code == 200
    [history_item] = response.json()
    assert history_item["source_title"] == (
        "What I Talk About When I Talk About Running"
    )
    assert history_item["chapter_title"] == "Chapter Three"
    assert history_item["source_label"] == "Chapter Three"

    contexts_response = await client.get(
        "/api/vocabulary/contexts",
        params={"learning_language": "en", "item_type": "word", "word": "odometer"},
    )

    assert contexts_response.status_code == 200
    [context_item] = contexts_response.json()
    assert context_item["source_title"] == (
        "What I Talk About When I Talk About Running"
    )


@pytest.mark.asyncio
async def test_vocabulary_history_keeps_title_snapshot_for_unavailable_epub_unit(
    client,
    db_session,
):
    indexed_source_id = "epub:64d50c7705d006b6@u8:3"
    historical_source_id = "epub:64d50c7705d006b6@u7:3"
    await _seed_indexed_epub(db_session, source_id=historical_source_id)

    logged = await client.post(
        "/api/vocabulary/log",
        json={
            "learning_language": "en",
            "item_type": "word",
            "operation_id": "log-title",
            "word": "odometer",
            "content_revision": "a" * 64,
            "source_type": "epub",
            "source_id": historical_source_id,
            "context_sentence": "I checked the odometer.",
            "source_title": ("What I Talk About When I Talk About Running"),
            "chapter_title": "Chapter Three",
        },
    )
    assert logged.status_code == 201
    await db_session.execute(
        update(SourceItemUnit)
        .where(SourceItemUnit.source_id == historical_source_id)
        .values(source_id=indexed_source_id)
    )

    response = await client.get(
        "/api/vocabulary/logs",
        params={
            "learning_language": "en",
            "item_type": "word",
            "source_id": historical_source_id,
            "limit": 20,
        },
    )

    assert response.status_code == 200
    [history_item] = response.json()
    assert history_item["source_title"] == (
        "What I Talk About When I Talk About Running"
    )
    assert history_item["chapter_title"] == "Chapter Three"


@pytest.mark.asyncio
async def test_vocabulary_history_does_not_invent_missing_chapter_title(
    client,
    db_session,
):
    source_id = "epub:64d50c7705d006b6@u8:3"
    await _seed_indexed_epub(db_session, source_id=source_id)

    logged = await client.post(
        "/api/vocabulary/log",
        json={
            "learning_language": "en",
            "item_type": "word",
            "operation_id": "log-title",
            "word": "odometer",
            "content_revision": "a" * 64,
            "source_type": "epub",
            "source_id": source_id,
            "context_sentence": "I checked the odometer.",
            "source_title": "What I Talk About When I Talk About Running",
        },
    )
    assert logged.status_code == 201

    response = await client.get(
        "/api/vocabulary/logs",
        params={
            "learning_language": "en",
            "item_type": "word",
            "source_id": source_id,
            "limit": 20,
        },
    )

    assert response.status_code == 200
    [history_item] = response.json()
    assert history_item["source_title"] == (
        "What I Talk About When I Talk About Running"
    )
    assert history_item["chapter_title"] is None
    assert history_item["source_label"] == (
        "What I Talk About When I Talk About Running"
    )
