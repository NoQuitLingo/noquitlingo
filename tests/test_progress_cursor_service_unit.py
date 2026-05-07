from types import SimpleNamespace

import pytest

from app.services.learning.progress_cursor_service import (
    build_sentence_progress_locator,
    upsert_progress_cursor,
)


class _FakeExecuteResult:
    def __init__(self, value):
        self._value = value

    def scalar_one_or_none(self):
        return self._value


class _FakeDb:
    def __init__(self, cursor=None):
        self._cursor = cursor
        self.added = []

    async def execute(self, _stmt):
        return _FakeExecuteResult(self._cursor)

    def add(self, value):
        self.added.append(value)


@pytest.mark.asyncio
async def test_upsert_progress_cursor_does_not_regress_locator_when_preserving_max_position():
    existing_locator = build_sentence_progress_locator("epub:book:0", 20, 30)
    cursor = SimpleNamespace(
        track_index=0,
        position_seconds=21.0,
        duration_seconds=30.0,
        is_finished=False,
        last_mode="reading",
        locator=existing_locator,
    )

    await upsert_progress_cursor(
        _FakeDb(cursor),
        user_id="u1",
        source_type="epub",
        content_id="epub:book:0",
        position_seconds=0.0,
        duration_seconds=30.0,
        last_mode="reading",
        locator=build_sentence_progress_locator("epub:book:0", -1, 30),
        keep_max_position=True,
    )

    assert cursor.position_seconds == 21.0
    assert cursor.locator == existing_locator


@pytest.mark.asyncio
async def test_upsert_progress_cursor_preserves_finished_when_preserving_max_position():
    cursor = SimpleNamespace(
        track_index=0,
        position_seconds=30.0,
        duration_seconds=30.0,
        is_finished=True,
        last_mode="reading",
        locator=build_sentence_progress_locator("epub:book:0", 29, 30),
    )

    await upsert_progress_cursor(
        _FakeDb(cursor),
        user_id="u1",
        source_type="epub",
        content_id="epub:book:0",
        position_seconds=1.0,
        duration_seconds=30.0,
        is_finished=False,
        last_mode="reading",
        locator=build_sentence_progress_locator("epub:book:0", 0, 30),
        keep_max_position=True,
    )

    assert cursor.position_seconds == 30.0
    assert cursor.is_finished is True
