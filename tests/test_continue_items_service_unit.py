from datetime import UTC, datetime

import pytest

from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastFeed,
    PodcastFeedSubscription,
)
from app.models.orm import ContentProgress, ContentProgressCursor
from app.services.content import continue_items_service
from app.services.content.continue_items_service import (
    _build_comic_continue_items,
    _build_podcast_continue_item,
    sort_continue_items,
)


def test_sort_continue_items_handles_mixed_offset_and_naive_iso_values():
    items = [
        {"id": "older-aware", "updated_at": "2026-04-13T08:59:00+00:00"},
        {"id": "newer-naive", "updated_at": "2026-04-13T09:00:00"},
    ]

    sorted_items = sort_continue_items(items)

    assert [item["id"] for item in sorted_items] == ["newer-naive", "older-aware"]


@pytest.mark.asyncio
async def test_epub_continue_offloads_catalog_and_article_parsing(
    db_session, monkeypatch
):
    user_id = "epub_continue_threadpool"
    source_id = "epub:threaded-book:0"
    threaded_calls = []

    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="epub",
            source_id=source_id,
            anchor_kind="sentence",
            anchor_index=0,
        )
    )
    await db_session.commit()

    async def fake_run_in_threadpool(func, *args, **kwargs):
        threaded_calls.append(getattr(func, "__name__", repr(func)))
        return func(*args, **kwargs)

    def fake_book_maps():
        return (
            {
                "threaded-book": {
                    "id": "threaded-book",
                    "filename": "threaded-book.epub",
                    "title": "Threaded Book",
                    "thumbnail_url": None,
                }
            },
            {},
        )

    class FakeEpubProvider:
        def get_articles(self, _filename_or_id):
            return [{"title": "Threaded Chapter", "block_sentence_count": 3}]

        def get_block_sentence_count(self, article):
            return int(article.get("block_sentence_count") or 0)

    monkeypatch.setattr(
        continue_items_service, "run_in_threadpool", fake_run_in_threadpool
    )
    monkeypatch.setattr(continue_items_service, "_book_maps", fake_book_maps)
    monkeypatch.setattr(continue_items_service, "EpubProvider", FakeEpubProvider)

    items = await continue_items_service._build_epub_continue_items(db_session, user_id)

    assert len(items) == 1
    assert items[0]["title"] == "Threaded Book"
    assert "fake_book_maps" in threaded_calls
    assert "get_articles" in threaded_calls


@pytest.mark.asyncio
async def test_podcast_continue_skips_finished_progress_without_duration(db_session):
    feed = PodcastFeed(
        rss_url="https://example.com/finished-no-duration.xml",
        title="Finished Feed",
    )
    episode = PodcastEpisode(
        feed=feed,
        guid="finished-no-duration-guid",
        title="Finished Episode",
        audio_url="https://example.com/finished-no-duration.mp3",
        duration_seconds=None,
        transcript_status="none",
    )
    db_session.add(feed)
    db_session.add(episode)
    await db_session.flush()

    db_session.add(PodcastFeedSubscription(user_id="u1", feed_id=feed.id))
    db_session.add(
        PodcastEpisodeProgress(
            user_id="u1",
            episode_id=episode.id,
            position_seconds=42,
            duration_seconds=0,
            is_finished=True,
            last_mode="podcast_normal",
        )
    )
    await db_session.commit()

    item = await _build_podcast_continue_item(db_session, "u1")

    assert item is None


@pytest.mark.asyncio
async def test_epub_continue_uses_reading_mode_for_content_progress(
    db_session, monkeypatch
):
    user_id = "epub_continue_content_progress"
    source_id = "epub:fixed-book:0"

    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="epub",
            source_id=source_id,
            anchor_kind="page",
            anchor_index=0,
        )
    )
    await db_session.commit()

    monkeypatch.setattr(
        continue_items_service,
        "_book_maps",
        lambda: (
            {
                "fixed-book": {
                    "id": "fixed-book",
                    "filename": "fixed-book.epub",
                    "title": "Fixed Book",
                    "thumbnail_url": None,
                }
            },
            {},
        ),
    )

    class FakeEpubProvider:
        def get_articles(self, _filename_or_id):
            return [
                {
                    "title": "Fixed Page",
                    "content_profile": "fixed_layout",
                    "raw_images": [{"path": "1.jpg"}, {"path": "2.jpg"}],
                }
            ]

        def get_block_sentence_count(self, _article):
            return 1

    monkeypatch.setattr(continue_items_service, "EpubProvider", FakeEpubProvider)

    items = await continue_items_service._build_epub_continue_items(db_session, user_id)

    assert len(items) == 1
    assert items[0]["mode"] == "reading"
    assert items[0]["subtitle"] == "Continue in Reading - Chapter 1: Fixed Page"
    assert items[0]["path"] == "/reading?source_id=epub%3Afixed-book%3A0"


@pytest.mark.asyncio
async def test_epub_continue_includes_chapter_title_when_available(
    db_session, monkeypatch
):
    user_id = "epub_continue_chapter_title"
    source_id = "epub:titled-book:1"

    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="epub",
            source_id=source_id,
            anchor_kind="sentence",
            anchor_index=0,
        )
    )
    await db_session.commit()

    monkeypatch.setattr(
        continue_items_service,
        "_book_maps",
        lambda: (
            {
                "titled-book": {
                    "id": "titled-book",
                    "filename": "titled-book.epub",
                    "title": "The Titled Book",
                    "thumbnail_url": None,
                }
            },
            {},
        ),
    )

    class FakeEpubProvider:
        def get_articles(self, _filename_or_id):
            return [
                {"title": "Opening Note", "block_sentence_count": 3},
                {"title": "A Scandal in Bohemia", "block_sentence_count": 4},
            ]

        def get_block_sentence_count(self, article):
            return int(article.get("block_sentence_count") or 0)

    monkeypatch.setattr(continue_items_service, "EpubProvider", FakeEpubProvider)

    items = await continue_items_service._build_epub_continue_items(db_session, user_id)

    assert len(items) == 1
    assert items[0]["title"] == "The Titled Book"
    assert items[0]["chapter_title"] == "A Scandal in Bohemia"
    assert items[0]["subtitle"] == (
        "Continue in Reading - Chapter 2: A Scandal in Bohemia"
    )


@pytest.mark.asyncio
async def test_epub_continue_skips_cursor_finished_by_position(
    db_session, monkeypatch
):
    user_id = "epub_continue_cursor_complete"
    source_id = "epub:complete-book:18"

    db_session.add(
        ContentProgressCursor(
            user_id=user_id,
            source_type="epub",
            content_id=source_id,
            position_seconds=42,
            duration_seconds=42,
            is_finished=False,
            last_mode="reading",
        )
    )
    await db_session.commit()

    monkeypatch.setattr(
        continue_items_service,
        "_book_maps",
        lambda: (
            {
                "complete-book": {
                    "id": "complete-book",
                    "filename": "complete-book.epub",
                    "title": "Complete Book",
                    "thumbnail_url": None,
                }
            },
            {},
        ),
    )

    items = await continue_items_service._build_epub_continue_items(db_session, user_id)

    assert items == []


@pytest.mark.asyncio
async def test_epub_continue_scans_past_filtered_recent_progress(
    db_session, monkeypatch
):
    user_id = "epub_continue_scan_filtered"
    progress_rows = [
        ("epub:missing-a:0", datetime(2026, 4, 30, 12, 3, tzinfo=UTC)),
        ("epub:missing-b:0", datetime(2026, 4, 30, 12, 2, tzinfo=UTC)),
        ("epub:missing-c:0", datetime(2026, 4, 30, 12, 1, tzinfo=UTC)),
        ("epub:valid-book:0", datetime(2026, 4, 30, 12, 0, tzinfo=UTC)),
    ]
    for source_id, updated_at in progress_rows:
        db_session.add(
            ContentProgress(
                user_id=user_id,
                source_type="epub",
                source_id=source_id,
                anchor_kind="sentence",
                anchor_index=0,
                updated_at=updated_at,
            )
        )
    await db_session.commit()

    monkeypatch.setattr(
        continue_items_service,
        "_book_maps",
        lambda: (
            {
                "valid-book": {
                    "id": "valid-book",
                    "filename": "valid-book.epub",
                    "title": "Valid Book",
                    "thumbnail_url": None,
                }
            },
            {},
        ),
    )

    class FakeEpubProvider:
        def get_articles(self, _filename_or_id):
            return [{"title": "Valid Chapter", "block_sentence_count": 3}]

        def get_block_sentence_count(self, article):
            return int(article.get("block_sentence_count") or 0)

    monkeypatch.setattr(continue_items_service, "EpubProvider", FakeEpubProvider)

    items = await continue_items_service._build_epub_continue_items(db_session, user_id)

    assert [item["source_id"] for item in items] == ["epub:valid-book:0"]


@pytest.mark.asyncio
async def test_comic_continue_item_uses_page_progress_and_visual_reading_path(
    db_session, monkeypatch
):
    user_id = "comic_continue_user"
    source_id = "comic:comic-id:0"

    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="comic",
            source_id=source_id,
            anchor_kind="page",
            anchor_index=11,
            updated_at=datetime(2026, 5, 5, 9, 30, tzinfo=UTC),
        )
    )
    await db_session.commit()

    class FakeComicProvider:
        def list_books(self):
            return [
                {
                    "id": "comic-id",
                    "filename": "sample.cbz",
                    "title": "Sample Comic",
                    "format": "cbz",
                    "page_count": 184,
                    "thumbnail_url": "/api/content/asset?source_id=comic:comic-id:0&path=pages/0",
                    "metadata": {},
                }
            ]

    monkeypatch.setattr(continue_items_service, "ComicProvider", FakeComicProvider)

    items = await _build_comic_continue_items(db_session, user_id)

    assert items == [
        {
            "id": "comic:comic-id",
            "source_type": "comic",
            "content_id": "comic-id",
            "source_id": source_id,
            "mode": "visual_reading",
            "title": "Sample Comic",
            "subtitle": "Resume Visual Reading - Page 12/184",
            "chapter_title": None,
            "cover_image_url": "/api/content/asset?source_id=comic:comic-id:0&path=pages/0",
            "progress_percent": 7,
            "native_progress_label": "Page 12/184",
            "updated_at": "2026-05-05T09:30:00",
            "path": "/comic/comic-id",
            "source_collection_id": "visual-reading",
            "source_card_id": "comic:comic-id",
        }
    ]


@pytest.mark.asyncio
async def test_comic_continue_skips_completed_page_progress(db_session, monkeypatch):
    user_id = "comic_continue_completed_user"
    source_id = "comic:completed-comic:0"

    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="comic",
            source_id=source_id,
            anchor_kind="page",
            anchor_index=3,
            updated_at=datetime(2026, 5, 5, 9, 31, tzinfo=UTC),
        )
    )
    await db_session.commit()

    class FakeComicProvider:
        def list_books(self):
            return [
                {
                    "id": "completed-comic",
                    "filename": "bobby_make_believe.zip",
                    "title": "bobby_make_believe",
                    "format": "zip",
                    "page_count": 4,
                    "thumbnail_url": None,
                    "metadata": {},
                }
            ]

    monkeypatch.setattr(continue_items_service, "ComicProvider", FakeComicProvider)

    items = await _build_comic_continue_items(db_session, user_id)

    assert items == []


@pytest.mark.asyncio
async def test_comic_continue_skips_explicitly_completed_progress(
    db_session, monkeypatch
):
    user_id = "comic_continue_explicit_completed_user"
    source_id = "comic:completed-comic:0"

    db_session.add(
        ContentProgress(
            user_id=user_id,
            source_type="comic",
            source_id=source_id,
            anchor_kind="page",
            anchor_index=1,
            is_completed=True,
            completed_at=datetime(2026, 5, 5, 9, 32, tzinfo=UTC),
            updated_at=datetime(2026, 5, 5, 9, 33, tzinfo=UTC),
        )
    )
    await db_session.commit()

    class FakeComicProvider:
        def list_books(self):
            return [
                {
                    "id": "completed-comic",
                    "filename": "bobby_make_believe.zip",
                    "title": "bobby_make_believe",
                    "format": "zip",
                    "page_count": 4,
                    "thumbnail_url": None,
                    "metadata": {},
                }
            ]

    monkeypatch.setattr(continue_items_service, "ComicProvider", FakeComicProvider)

    items = await _build_comic_continue_items(db_session, user_id)

    assert items == []
