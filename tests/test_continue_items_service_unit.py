import pytest
from types import SimpleNamespace

from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastFeed,
    PodcastFeedSubscription,
)
from app.models.orm import ContentProgressCursor
from app.services.content import continue_items_service
from app.services.content.continue_items_service import (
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
async def test_epub_continue_downgrades_unsupported_sentence_study_cursor(
    db_session, monkeypatch
):
    user_id = "epub_continue_unsupported_sentence"
    source_id = "epub:fixed-book:0"

    db_session.add(
        ContentProgressCursor(
            user_id=user_id,
            source_type="epub",
            content_id=source_id,
            position_seconds=12,
            duration_seconds=60,
            is_finished=False,
            last_mode="sentence_study",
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

    async def _fake_get_content(*_args, **_kwargs):
        return SimpleNamespace(
            metadata={"capabilities": {"supports_sentence_study": False}}
        )

    monkeypatch.setattr(
        continue_items_service.content_service,
        "get_content",
        _fake_get_content,
    )

    items = await continue_items_service._build_epub_continue_items(db_session, user_id)

    assert len(items) == 1
    assert items[0]["mode"] == "reading"
    assert items[0]["subtitle"] == "Continue in Reading - Chapter 1"
    assert items[0]["path"] == "/reading?source_id=epub%3Afixed-book%3A0"


@pytest.mark.asyncio
async def test_epub_continue_includes_chapter_title_when_available(
    db_session, monkeypatch
):
    user_id = "epub_continue_chapter_title"
    source_id = "epub:titled-book:1"

    db_session.add(
        ContentProgressCursor(
            user_id=user_id,
            source_type="epub",
            content_id=source_id,
            position_seconds=30,
            duration_seconds=120,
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
                {"title": "Opening Note"},
                {"title": "A Scandal in Bohemia"},
            ]

    monkeypatch.setattr(continue_items_service, "EpubProvider", FakeEpubProvider)

    items = await continue_items_service._build_epub_continue_items(db_session, user_id)

    assert len(items) == 1
    assert items[0]["title"] == "The Titled Book"
    assert items[0]["chapter_title"] == "A Scandal in Bohemia"
    assert items[0]["subtitle"] == (
        "Continue in Reading - Chapter 2: A Scandal in Bohemia"
    )
