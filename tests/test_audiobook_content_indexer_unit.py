import pytest
from app.services.content.core.content_payloads import (
    source_item_content_options,
    source_unit_content_options,
)
from sqlalchemy import func, select

from app.models.orm import ContentSource, SourceItem, SourceItemUnit
from app.services.content.audiobook import audiobook_content_indexer
from app.services.content.audiobook.audiobook_content_indexer import (
    index_audiobook_content,
    scan_audiobook_content,
)


class FakeAudiobookProvider:
    def __init__(self, books, tracks_by_book):
        self._books = books
        self._tracks_by_book = tracks_by_book

    def list_audiobooks(self):
        return list(self._books)

    def get_tracks(self, book_id):
        return list(self._tracks_by_book[book_id])


def _patch_provider(monkeypatch, books, tracks_by_book):
    monkeypatch.setattr(
        audiobook_content_indexer,
        "AudiobookProvider",
        lambda: FakeAudiobookProvider(books, tracks_by_book),
    )


@pytest.mark.asyncio
async def test_index_audiobook_content_creates_units_per_track(db_session, monkeypatch):
    _patch_provider(
        monkeypatch,
        [
            {
                "id": "audio-book",
                "title": "Audio Book",
                "author": "Author",
                "description": "Description",
                "canonical_id": "urn:uuid:mirror-audio-book",
                "track_count": 2,
                "transcript_status": "has_original",
                "cover_image_url": "/cover.jpg",
            }
        ],
        {
            "audio-book": [
                {
                    "index": 0,
                    "title": "Track 1",
                    "has_subtitles": True,
                    "start_time": 0,
                    "end_time": 60,
                },
                {
                    "index": 1,
                    "title": "Track 2",
                    "has_subtitles": False,
                    "start_time": 60,
                    "end_time": 130,
                },
            ]
        },
    )

    stats = await index_audiobook_content(
        db_session, generation=1, scan=await scan_audiobook_content()
    )

    source = await db_session.scalar(
        select(ContentSource).where(
            ContentSource.source_id == "builtin:audiobook:local"
        )
    )
    item = await db_session.scalar(
        select(SourceItem).options(source_item_content_options())
    )
    units = (
        (
            await db_session.execute(
                select(SourceItemUnit).options(source_unit_content_options())
            )
        )
        .scalars()
        .all()
    )
    assert stats["indexed_items"] == 1
    assert stats["indexed_units"] == 2
    assert source is not None
    assert source.source_type == "audiobook"
    assert item.item_id == "audio-book"
    assert item.detail_json["canonical_id"] == "urn:uuid:mirror-audio-book"
    assert item.detail_json["track_count"] == 2
    assert item.detail_json["index_status"] == "indexed"
    assert [unit.source_id for unit in units] == [
        "audiobook:audio-book:0",
        "audiobook:audio-book:1",
    ]
    assert units[0].progress_unit == "time"
    assert units[0].progress_total == 60
    assert units[1].detail_json["has_subtitles"] is False
    assert units[1].detail_json["start_time"] == 60


@pytest.mark.asyncio
async def test_index_audiobook_content_rerun_is_idempotent(db_session, monkeypatch):
    books = [{"id": "audio-book", "title": "Audio Book", "track_count": 1}]
    tracks_by_book = {
        "audio-book": [
            {
                "index": 0,
                "title": "Track 1",
                "has_subtitles": True,
                "start_time": 0,
                "end_time": 60,
            }
        ]
    }
    _patch_provider(monkeypatch, books, tracks_by_book)

    await index_audiobook_content(
        db_session, generation=1, scan=await scan_audiobook_content()
    )
    books[0]["title"] = "Audio Book Updated"
    tracks_by_book["audio-book"][0]["end_time"] = 90
    await index_audiobook_content(
        db_session, generation=2, scan=await scan_audiobook_content()
    )

    item_count = await db_session.scalar(select(func.count(SourceItem.id)))
    unit_count = await db_session.scalar(select(func.count(SourceItemUnit.id)))
    item = await db_session.scalar(
        select(SourceItem).options(source_item_content_options())
    )
    unit = await db_session.scalar(
        select(SourceItemUnit).options(source_unit_content_options())
    )
    assert item_count == 1
    assert unit_count == 1
    assert item.title == "Audio Book Updated"
    assert unit.progress_total == 90
    assert unit.indexed_generation == 2


@pytest.mark.asyncio
async def test_managed_audiobook_stays_processing_until_upload_activation(
    db_session, monkeypatch
):
    fingerprint = "b" * 64
    book_id = "managed-12345678-1234-4567-89ab-123456789abc"
    _patch_provider(
        monkeypatch,
        [
            {
                "id": book_id,
                "title": "Managed Book",
                "canonical_id": "must-not-be-used",
                "managed": True,
                "_managed_fingerprint": fingerprint,
                "track_count": 1,
            }
        ],
        {
            book_id: [
                {
                    "index": 0,
                    "title": "Track 1",
                    "has_subtitles": False,
                    "start_time": 0,
                    "end_time": None,
                }
            ]
        },
    )

    await index_audiobook_content(
        db_session, generation=1, scan=await scan_audiobook_content()
    )

    item = (
        await db_session.scalars(
            select(SourceItem).options(source_item_content_options())
        )
    ).one()
    unit = (
        await db_session.scalars(
            select(SourceItemUnit).options(source_unit_content_options())
        )
    ).one()
    assert item.status == "processing"
    assert unit.status == "processing"
    assert item.checksum == fingerprint
    assert item.detail_json["canonical_id"] is None
    assert item.detail_json["ingest_origin"] == "user_upload"
    assert item.detail_json["manifest_version"] == 1


@pytest.mark.asyncio
async def test_audiobook_scan_preserves_invalid_item_counts(db_session, monkeypatch):
    _patch_provider(
        monkeypatch,
        [None, {}, {"id": " "}, {"id": " audio-book ", "title": "Valid"}],
        {"audio-book": []},
    )
    stats = await index_audiobook_content(
        db_session, generation=1, scan=await scan_audiobook_content()
    )
    assert stats == {
        "items": 4,
        "indexed_items": 1,
        "indexed_units": 0,
        "skipped": 2,
        "stale_items": 0,
    }
    item = (
        await db_session.scalars(
            select(SourceItem).options(source_item_content_options())
        )
    ).one()
    assert item.item_id == "audio-book"
    assert item.detail_json["index_status"] == "no_tracks"
