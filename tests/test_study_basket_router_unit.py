from datetime import UTC, datetime
from types import SimpleNamespace

import pytest

from app.api.routers.learning import study_basket as router
from app.models.learning.study_basket_schemas import StudyBasketPayload


class _ExecResult:
    def __init__(self, value):
        self._value = value

    def scalar_one_or_none(self):
        return self._value


class _FakeDB:
    def __init__(self, values):
        self.values = list(values)
        self.added = []
        self.commits = 0
        self.refreshed = 0

    async def execute(self, _stmt):
        return _ExecResult(self.values.pop(0))

    def add(self, obj):
        self.added.append(obj)

    async def commit(self):
        self.commits += 1

    async def refresh(self, obj):
        self.refreshed += 1
        if getattr(obj, "updated_at", None) is None:
            obj.updated_at = datetime(2025, 1, 1, tzinfo=UTC)


@pytest.mark.asyncio
async def test_get_study_basket_empty_and_existing():
    user = SimpleNamespace(user_id_str="u1")

    db_empty = _FakeDB([None])
    empty = await router.get_study_basket(
        "podcast",
        "ep1",
        db=db_empty,
        current_user=user,
    )
    assert empty.lookup_items == []
    assert empty.bookmarked_sentences == []
    assert empty.unclear_marks == []

    state = SimpleNamespace(
        lookup_items=[
            {
                "key": "w1",
                "kind": "word",
                "text": "pivot",
                "sentence": "We pivot.",
                "sentence_index": 1,
                "source_id": "pod:1",
                "count": 1,
            }
        ],
        bookmarked_sentences=[
            {
                "key": "s1",
                "sentence": "We pivot.",
                "sentence_index": 1,
                "source_id": "pod:1",
            }
        ],
        unclear_marks=[
            {
                "key": "segment:1",
                "sentence": "We pivot.",
                "sentence_index": 1,
                "source_id": "pod:1",
                "start_time": 4.0,
                "end_time": 6.0,
                "mark_count": 2,
                "jump_count": 5,
                "last_marked_at": "2025-01-01T00:00:00Z",
                "auto_replay_count_used": 2,
            }
        ],
        updated_at=datetime(2025, 1, 1, tzinfo=UTC),
    )
    db_existing = _FakeDB([state])
    existing = await router.get_study_basket(
        "audiobook",
        "b1",
        db=db_existing,
        current_user=user,
    )
    assert existing.lookup_items[0].key == "w1"
    assert existing.unclear_marks[0].key == "segment:1"
    assert existing.unclear_marks[0].jump_count == 5


@pytest.mark.asyncio
async def test_save_study_basket_create_and_update():
    user = SimpleNamespace(user_id_str="u1")
    payload = StudyBasketPayload(
        lookup_items=[
            {
                "key": "w1",
                "kind": "word",
                "text": "pivot",
                "sentence": "We pivot.",
                "sentence_index": 1,
                "source_id": "pod:1",
                "count": 2,
            }
        ],
        bookmarked_sentences=[
            {
                "key": "s1",
                "sentence": "We pivot.",
                "sentence_index": 1,
                "source_id": "pod:1",
            }
        ],
        unclear_marks=[
            {
                "key": "segment:12",
                "sentence": "A hard sentence.",
                "sentence_index": 12,
                "source_id": "pod:1",
                "start_time": 45.5,
                "end_time": 49.1,
                "mark_count": 1,
                "jump_count": 4,
                "last_marked_at": "2025-01-03T10:00:00Z",
                "auto_replay_count_used": 2,
            }
        ],
    )

    db_create = _FakeDB([None])
    created = await router.save_study_basket(
        "podcast",
        "ep1",
        payload,
        db=db_create,
        current_user=user,
    )
    assert len(db_create.added) == 1
    assert db_create.commits == 1
    assert created.lookup_items[0].text == "pivot"
    assert created.unclear_marks[0].sentence_index == 12
    assert created.unclear_marks[0].jump_count == 4
    persisted_create = db_create.added[0].unclear_marks[0]["last_marked_at"]
    assert isinstance(persisted_create, str)
    assert persisted_create.endswith("Z")
    assert db_create.added[0].unclear_marks[0]["jump_count"] == 4

    existing_state = SimpleNamespace(
        lookup_items=[],
        bookmarked_sentences=[],
        unclear_marks=[],
        updated_at=datetime(2025, 1, 2, tzinfo=UTC),
    )
    db_update = _FakeDB([existing_state])
    updated = await router.save_study_basket(
        "audiobook",
        "book1",
        payload,
        db=db_update,
        current_user=user,
    )
    assert db_update.added == []
    assert updated.lookup_items[0].key == "w1"
    assert updated.unclear_marks[0].key == "segment:12"
    assert updated.unclear_marks[0].jump_count == 4
    assert isinstance(existing_state.unclear_marks[0]["last_marked_at"], str)
    assert existing_state.unclear_marks[0]["jump_count"] == 4
