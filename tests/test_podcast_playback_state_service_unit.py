from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from app.services.content.podcast.podcast_playback_state_service import (
    PodcastPlaybackStateService,
)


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

    def one(self):
        return self._all_rows[0]


class _FakeDB:
    def __init__(self, results):
        self._results = list(results)
        self.commits = 0
        self.flushed = 0
        self.added = []

    async def execute(self, _stmt):
        return self._results.pop(0)

    def add(self, value):
        self.added.append(value)

    async def commit(self):
        self.commits += 1

    async def flush(self):
        self.flushed += 1


@pytest.mark.asyncio
async def test_update_episode_state_rejects_stale_device_timestamp():
    service = PodcastPlaybackStateService()
    current = SimpleNamespace(last_synced_at=datetime.utcnow())
    db = _FakeDB([_ExecResult(scalar_one_or_none=current)])

    result = await service.update_episode_state(
        db=db,
        user_id="u1",
        episode_id=7,
        position=20.0,
        is_finished=False,
        device_id="desktop",
        timestamp=current.last_synced_at - timedelta(seconds=1),
    )

    assert result is None
    assert db.commits == 0
    assert db.flushed == 0


@pytest.mark.asyncio
async def test_update_episode_state_normalizes_mixed_timezone_timestamps():
    service = PodcastPlaybackStateService()
    current = SimpleNamespace(last_synced_at=datetime.utcnow())
    db = _FakeDB(
        [
            _ExecResult(scalar_one_or_none=current),
            _ExecResult(all_rows=[(False, 20.0)]),
            _ExecResult(scalar_one_or_none=None),
            _ExecResult(scalar_one=SimpleNamespace(current_position_seconds=20.0)),
        ]
    )

    result = await service.update_episode_state(
        db=db,
        user_id="u1",
        episode_id=7,
        position=20.0,
        is_finished=False,
        device_id="desktop",
        timestamp=datetime.now(timezone.utc) + timedelta(seconds=1),
        commit=False,
    )

    assert result is not None
    assert db.commits == 0
    assert db.flushed == 1
