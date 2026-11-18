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
async def test_start_update_end_voice_session(monkeypatch):
    db = _FakeDB()
    invalidations = []

    async def invalidate(user_id):
        invalidations.append((user_id, db.commits))

    monkeypatch.setattr(router, "invalidate_statistics", invalidate)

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
    assert invalidations == []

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
    assert invalidations == [("u1", 2)]

    ended = await router.end_voice_session(
        router.EndSessionRequest(session_id=1, total_active_seconds=45),
        user_id="u1",
        db=db,
    )
    assert ended["status"] == "ok"
    assert db.executed == 2
    assert invalidations == [("u1", 2), ("u1", 3)]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("fields", "should_invalidate"),
    [
        ({}, False),
        ({"word_lookup_count": 2}, False),
        ({"total_active_seconds": 0}, True),
    ],
)
async def test_heartbeat_invalidates_only_committed_time(
    monkeypatch, fields, should_invalidate
):
    db = _FakeDB()
    invalidations = []

    async def invalidate(user_id):
        assert db.commits == 1
        invalidations.append(user_id)

    monkeypatch.setattr(router, "invalidate_statistics", invalidate)
    await router.update_voice_session(
        router.UpdateSessionRequest(session_id=1, **fields), user_id="u2", db=db
    )
    assert invalidations == (["u2"] if should_invalidate else [])


@pytest.mark.asyncio
@pytest.mark.parametrize("ending", [False, True])
async def test_failed_voice_commit_does_not_invalidate(monkeypatch, ending):
    db = _FakeDB()

    async def fail_commit():
        raise RuntimeError("commit failed")

    async def unexpected_invalidation(_user_id):
        pytest.fail("must not invalidate an uncommitted duration")

    monkeypatch.setattr(db, "commit", fail_commit)
    monkeypatch.setattr(router, "invalidate_statistics", unexpected_invalidation)
    with pytest.raises(RuntimeError, match="commit failed"):
        if ending:
            await router.end_voice_session(
                router.EndSessionRequest(session_id=1, total_active_seconds=45),
                user_id="u1",
                db=db,
            )
        else:
            await router.update_voice_session(
                router.UpdateSessionRequest(session_id=1, total_active_seconds=30),
                user_id="u1",
                db=db,
            )
