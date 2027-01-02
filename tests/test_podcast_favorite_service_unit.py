from dataclasses import fields
from datetime import datetime
from types import SimpleNamespace

import pytest
from sqlalchemy.dialects import sqlite

from app.services.content.podcast.episode_reads import PodcastEpisodeSummary
from app.services.content.podcast.podcast_favorite_service import PodcastFavoriteService


class _ExecResult:
    def __init__(
        self, scalar_one_or_none=None, scalar_one=None, scalars_all=None, all_rows=None
    ):
        self._scalar_one_or_none = scalar_one_or_none
        self._scalar_one = scalar_one
        self._scalars_all = scalars_all or []
        self._all_rows = all_rows or []

    def scalar_one_or_none(self):
        return self._scalar_one_or_none

    def scalar_one(self):
        return self._scalar_one

    def scalars(self):
        return SimpleNamespace(all=lambda: list(self._scalars_all))

    def all(self):
        return list(self._all_rows)

    def mappings(self):
        return [
            {
                **{
                    f"episode__{field.name}": getattr(episode, field.name, None)
                    for field in fields(PodcastEpisodeSummary)
                },
                "PodcastFavoriteEpisode": favorite,
                "PodcastFeed": feed,
                "PodcastEpisodeProgress": progress,
            }
            for favorite, episode, feed, progress in self._all_rows
        ]


class _FakeDB:
    def __init__(self, results, dialect_name: str = "postgresql"):
        self._results = list(results)
        self.commits = 0
        self.deleted = []
        self.statements = []
        self.bind = SimpleNamespace(dialect=SimpleNamespace(name=dialect_name))

    async def execute(self, _stmt):
        self.statements.append(_stmt)
        return self._results.pop(0)

    async def commit(self):
        self.commits += 1

    async def delete(self, obj):
        self.deleted.append(obj)


@pytest.mark.asyncio
async def test_set_episode_favorite_is_idempotent():
    service = PodcastFavoriteService()
    db = _FakeDB(
        [
            _ExecResult(scalar_one_or_none=1),
            _ExecResult(),
            _ExecResult(scalar_one_or_none=1),
            _ExecResult(),
        ]
    )

    first = await service.set_episode_favorite(db=db, user_id="u1", episode_id=9)
    second = await service.set_episode_favorite(db=db, user_id="u1", episode_id=9)

    assert first is True
    assert second is True
    assert db.commits == 2


@pytest.mark.asyncio
async def test_set_episode_favorite_uses_sqlite_conflict_target_for_sqlite_sessions():
    service = PodcastFavoriteService()
    db = _FakeDB(
        [
            _ExecResult(scalar_one_or_none=9),
            _ExecResult(),
        ],
        dialect_name="sqlite",
    )

    result = await service.set_episode_favorite(db=db, user_id="u1", episode_id=9)

    assert result is True
    sql = str(db.statements[1].compile(dialect=sqlite.dialect()))
    assert "ON CONFLICT (user_id, episode_id)" in sql
    assert "ON CONSTRAINT" not in sql


@pytest.mark.asyncio
async def test_get_favorite_episodes_returns_progress_and_feed_metadata():
    service = PodcastFavoriteService()
    favorite = SimpleNamespace(created_at=datetime.utcnow())
    episode = SimpleNamespace(
        id=9,
        guid="guid-9",
        title="Episode 9",
        description="desc",
        audio_url="https://audio.mp3",
        file_size=123,
        duration_seconds=55,
        chapters=[],
        image_url="https://img.jpg",
        published_at=datetime.utcnow(),
        transcript_status="none",
    )
    feed = SimpleNamespace(id=3, title="Feed 3", image_url="https://feed.jpg")
    state = SimpleNamespace(
        position_seconds=12.5,
        duration_seconds=55.0,
        is_finished=False,
        last_synced_at=None,
    )

    db = _FakeDB([_ExecResult(all_rows=[(favorite, episode, feed, state)])])

    items = await service.get_favorite_episodes(
        db=db,
        user_id="u1",
        limit=50,
        offset=0,
    )

    assert len(items) == 1
    assert items[0]["episode"]["id"] == 9
    assert items[0]["feed"]["id"] == 3
    assert "last_position_seconds" not in items[0]
    assert items[0]["episode"]["position_seconds"] == 12.5
    assert items[0]["episode"]["progress_percent"] == pytest.approx(22.7)
