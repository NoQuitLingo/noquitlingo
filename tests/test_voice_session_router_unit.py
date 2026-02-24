import pytest

from app.api.routers.voice_interfaces import voice_session as router


class _FakeDB:
    def __init__(self):
        self.added = []
        self.commits = 0
        self.refreshes = 0
        self.executed = 0

    def add(self, obj):
        obj.id = 99
        self.added.append(obj)

    async def commit(self):
        self.commits += 1

    async def refresh(self, _obj):
        self.refreshes += 1

    async def execute(self, _stmt):
        self.executed += 1


@pytest.mark.asyncio
async def test_start_update_end_voice_session():
    db = _FakeDB()

    started = await router.start_voice_session(
        router.StartSessionRequest(source_type="podcast", source_id="p:1"),
        user_id="u1",
        db=db,
    )
    assert started["session_id"] == 99
    assert db.commits == 1 and db.refreshes == 1

    # Empty update payload should skip DB writes.
    no_update = await router.update_voice_session(
        router.UpdateSessionRequest(session_id=1), user_id="u1", db=db
    )
    assert no_update["status"] == "ok"
    assert db.executed == 0

    # Update payload with fields should execute statement + commit.
    updated = await router.update_voice_session(
        router.UpdateSessionRequest(
            session_id=1,
            total_active_seconds=30,
            word_lookup_count=2,
            words_looked_up=["pivot"],
            got_it_count=1,
            example_navigation_count=3,
            audio_play_count=4,
        ),
        user_id="u1",
        db=db,
    )
    assert updated["status"] == "ok"
    assert db.executed == 1

    ended = await router.end_voice_session(
        router.EndSessionRequest(session_id=1, total_active_seconds=45),
        user_id="u1",
        db=db,
    )
    assert ended["status"] == "ok"
    assert db.executed == 2
