"""Hiding a Continue card is not a progress write."""

import asyncio
from datetime import timedelta
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.api.deps.auth import get_current_user_id
from app.api.routers.content_interfaces import content_continue
from app.core.datetime_utils import utc_now
from app.main import app
from app.models.content.continue_schemas import ContinueVisibilityCommand
from app.models.content.podcast_orm import (
    PodcastEpisode,
    PodcastEpisodeProgress,
    PodcastFeed,
    PodcastFeedSubscription,
)
from app.models.core.local_command_orm import LocalCommandReceipt
from app.models.orm import (
    ContentProgress,
    ContentProgressCursor,
    ContentSource,
    LibraryEntry,
    SourceItem,
    SourceItemUnit,
)
from app.services.content.core.continue_visibility import (
    apply_continue_visibility,
    read_continue_visibility,
)
from app.services.content.core.library_entries import include_verified_item
from app.services.core.swr_cache import SwrCache
from tests.helpers.library_runtime import library_database, seed_runtime  # noqa: F401

pytestmark = [pytest.mark.integration, pytest.mark.asyncio]

CONTINUE = "/api/content/continue"
COMMAND = f"{CONTINUE}/visibility"


@pytest.fixture
async def home(db_only_client, monkeypatch):
    monkeypatch.setitem(app.dependency_overrides, get_current_user_id, lambda: "reader")
    monkeypatch.setattr(content_continue, "swr_cache", SwrCache(time_fn=lambda: 0.0))
    return db_only_client


async def _books(db, *names):
    source = ContentSource(
        source_id="builtin:reading:local", source_type="reading", title="Books"
    )
    db.add(source)
    await db.flush()
    for name in names:
        item = SourceItem(
            source_db_id=source.id,
            item_id=f"{name}.epub",
            item_type="book",
            title=name,
        )
        db.add(item)
        await db.flush()
        db.add(LibraryEntry(user_id="reader", source_item_id=item.id))
        db.add_all(
            SourceItemUnit(
                source_item_id=item.id,
                source_id=f"epub:{name}@u8:{index}",
                source_type="epub",
                unit_index=index,
                title=f"Part {index}",
                progress_unit="sentence",
                progress_total=10,
            )
            for index in range(3)
        )


def _cursor(source_id, age, *, finished=False, mode="reading"):
    return ContentProgressCursor(
        user_id="reader",
        source_type="epub",
        content_id=source_id,
        last_mode=mode,
        position_seconds=10 if finished else 2,
        duration_seconds=10,
        is_finished=finished,
        last_activity_at=utc_now() - timedelta(days=age),
    )


def _command(source_id, hide_id=None):
    return {
        "operation_id": str(uuid4()),
        "source_id": source_id,
        "action": "reopen" if hide_id else "hide",
        "hide_id": hide_id,
    }


async def _apply(home, command):
    response = await home.post(COMMAND, json=command)
    assert response.status_code == 200, response.text
    return response.json()


async def test_hide_filters_all_chapters_before_cap_and_replays_exact_receipts(
    home, db_session
):
    await _books(db_session, "one", "two", "three", "four")
    db_session.add_all(
        [
            _cursor("epub:one@u8:0", 1),
            _cursor("epub:one@u8:1", 2, mode="sentence_study"),
            _cursor("epub:one@u8:2", 3),
            _cursor("epub:two@u8:0", 4),
            _cursor("epub:three@u8:0", 5),
            _cursor("epub:four@u8:0", 6),
        ]
    )
    await db_session.commit()
    initial = await home.get(CONTINUE)
    assert initial.headers["cache-control"] == "private, no-store"
    assert [item["title"] for item in initial.json()["items"]] == ["one"] * 3

    hide = _command("epub:one@u8:1")
    receipt = await _apply(home, hide)
    assert receipt == {
        "operation_id": hide["operation_id"],
        "book_id": "epub:one",
        "revision": 1,
        "hidden_by": hide["operation_id"],
        "reopened_at": None,
    }
    other_hide = await _apply(home, _command("epub:one@u8:2"))
    stale = await _apply(home, _command("epub:one@u8:0", receipt["hidden_by"]))
    assert stale["hidden_by"] == other_hide["hidden_by"]
    assert stale["revision"] == 2 and stale["reopened_at"] is None
    assert await _apply(home, hide) == receipt
    conflict = await home.post(COMMAND, json={**hide, "source_id": "epub:two@u8:0"})
    assert conflict.status_code == 409

    # A delayed position upload is neither an explicit reopen nor a new card.
    db_session.add(
        ContentProgress(
            user_id="reader",
            source_type="epub",
            source_id="epub:one@u8:1",
            anchor_kind="sentence",
            anchor_index=4,
        )
    )
    await db_session.commit()
    refreshed = (await home.get(CONTINUE)).json()
    assert refreshed["visibility"] == {
        "revision": 2,
        "hidden": {"epub:one": other_hide["hidden_by"]},
    }
    assert [item["title"] for item in refreshed["items"]] == ["two", "three", "four"]


async def test_reopen_promotes_saved_anchor_without_changing_history_and_removal_clears_it(
    home, db_session
):
    await _books(db_session, "old", "a", "b", "c")
    original = utc_now() - timedelta(days=10)
    db_session.add(
        ContentProgress(
            user_id="reader",
            source_type="epub",
            source_id="epub:old@u8:0",
            anchor_kind="sentence",
            anchor_index=3,
            last_activity_at=original,
        )
    )
    db_session.add(_cursor("epub:old@u8:1", 15))
    db_session.add_all(
        [_cursor(f"epub:{name}@u8:0", age) for age, name in enumerate("abc", 1)]
    )
    await db_session.commit()
    token = (await _apply(home, _command("epub:old@u8:0")))["hidden_by"]
    assert (await home.get(CONTINUE)).json()["items"][0]["title"] == "a"
    reopen = _command("epub:old@u8:2", token)
    result = await _apply(home, reopen)
    assert result["hidden_by"] is None and result["reopened_at"]
    assert await _apply(home, reopen) == result
    cards = (await home.get(CONTINUE)).json()["items"]
    assert [card["title"] for card in cards] == ["old", "a", "b"]
    card = cards[0]
    assert card["source_id"] == "epub:old@u8:0"
    assert card["progress_percent"] == 40
    assert card["updated_at"] == result["reopened_at"]
    assert (
        await db_session.execute(
            select(ContentProgress.anchor_index, ContentProgress.last_activity_at)
        )
    ).one() == (3, original)

    await _apply(home, _command("epub:b@u8:1"))
    for name in ("old", "b"):
        response = await home.delete(
            f"/api/content/library-entries/reading/{name}.epub"
        )
        assert response.status_code == 200, response.text
        item_id = await db_session.scalar(
            select(SourceItem.id).where(SourceItem.title == name)
        )
        await include_verified_item(db_session, user_id="reader", item_id=item_id)
        await db_session.commit()
    restored = (await home.get(CONTINUE)).json()
    assert restored["visibility"] == {"revision": 5, "hidden": {}}
    assert [item["title"] for item in restored["items"]] == ["a", "b", "c"]


async def test_next_chapter_skips_hidden_book_and_reopen_can_restore_handoff(
    home, db_session
):
    await _books(db_session, "new", "old")
    db_session.add_all(
        [
            _cursor("epub:new@u8:0", 1, finished=True),
            _cursor("epub:old@u8:0", 2, finished=True),
        ]
    )
    await db_session.commit()
    token = (await _apply(home, _command("epub:new@u8:1")))["hidden_by"]
    (card,) = (await home.get(CONTINUE)).json()["items"]
    assert card["source_id"] == "epub:old@u8:1"
    opened = await _apply(home, _command("epub:new@u8:2", token))
    (card,) = (await home.get(CONTINUE)).json()["items"]
    assert card["source_id"] == "epub:new@u8:1"
    assert card["updated_at"] == opened["reopened_at"]


async def test_hide_targets_the_episode_not_its_feed_or_subsequent_playback(
    home, db_session, monkeypatch
):
    feed = PodcastFeed(id=7, rss_url="https://example.org/feed", title="Channel")
    episode = PodcastEpisode(
        id=42,
        feed=feed,
        guid="episode",
        title="Episode",
        audio_url="https://example.org/audio",
    )
    db_session.add(episode)
    await db_session.flush()
    activity = utc_now() - timedelta(days=1)
    progress = PodcastEpisodeProgress(
        user_id="reader",
        episode_id=episode.id,
        last_synced_at=activity,
        position_seconds=30,
        duration_seconds=90,
        last_mode="podcast_normal",
    )
    db_session.add_all(
        [progress, PodcastFeedSubscription(user_id="reader", feed_id=feed.id)]
    )
    await db_session.commit()
    (card,) = (await home.get(CONTINUE)).json()["items"]
    assert card["source_id"] == "podcast:7" and card["id"] == "podcast:42"
    command = {**_command(card["id"]), "activity_at": card["updated_at"]}
    receipt = await _apply(home, command)
    assert await _apply(home, command) == receipt
    assert (await home.get(CONTINUE)).json() == {
        "items": [],
        "visibility": {"revision": 1, "hidden": {}},
    }
    await db_session.refresh(progress)
    assert (progress.position_seconds, progress.last_synced_at) == (30, activity)

    # A second device delivers an old offline hide after playback has resumed.
    progress.last_synced_at = utc_now()
    await db_session.commit()
    await _apply(home, {**command, "operation_id": str(uuid4())})
    assert (await home.get(CONTINUE)).json()["items"][0]["id"] == "podcast:42"
    monkeypatch.setitem(app.dependency_overrides, get_current_user_id, lambda: "other")
    assert (await home.post(COMMAND, json=command)).status_code == 404


async def test_visibility_requires_admitted_exact_epub_chapter_and_hide_reference(
    home, db_session, monkeypatch
):
    await _books(db_session, "private")
    await db_session.commit()
    request = _command("epub:private@u8:1")
    for invalid in (
        {**request, "action": "reopen"},
        {**request, "source_id": "comic:private:1"},
        {**request, "source_id": "epub:private@u8:1:extra"},
    ):
        assert (await home.post(COMMAND, json=invalid)).status_code == 422
    absent = await home.post(COMMAND, json=_command("epub:private@u8:9"))
    assert absent.status_code == 404
    await _apply(home, request)
    monkeypatch.setitem(app.dependency_overrides, get_current_user_id, lambda: "other")
    assert (await home.post(COMMAND, json=request)).status_code == 404
    assert (await home.get(CONTINUE)).json()["visibility"] == {
        "revision": 0,
        "hidden": {},
    }


async def test_concurrent_first_hides_keep_both_books(library_database):  # noqa: F811
    engine, sessions = library_database
    first, second, _ = await seed_runtime(engine, sessions)
    async with engine.begin() as conn:
        await conn.run_sync(LocalCommandReceipt.__table__.create)
    async with sessions() as db:
        for item_id in (first, second):
            await include_verified_item(db, user_id="reader", item_id=item_id)
        db.add(
            SourceItemUnit(
                source_item_id=second,
                source_id="epub:other@u8:0",
                source_type="epub",
                unit_index=0,
                title="Other",
                progress_unit="sentence",
            )
        )
        await db.commit()

    async def hide(name):
        command = ContinueVisibilityCommand(**_command(f"epub:{name}@u8:0"))
        async with sessions() as db:
            return await apply_continue_visibility(db, "reader", command)

    a, b = await asyncio.gather(hide("stable"), hide("other"))
    async with sessions() as db:
        state = await read_continue_visibility(db, "reader")
        assert state.revision == 2
        assert state.public().hidden == {
            "epub:stable": a.operation_id,
            "epub:other": b.operation_id,
        }
