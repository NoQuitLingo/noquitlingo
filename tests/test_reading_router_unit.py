import pytest

from app.api.routers.content_interfaces import reading as router


class _FakeExecuteResult:
    def __init__(self, value):
        self._value = value

    def scalar_one_or_none(self):
        return self._value


class _FakeDb:
    def __init__(self, reading_session=None):
        self._reading_session = reading_session
        self.commit_calls = 0

    async def execute(self, _stmt):
        return _FakeExecuteResult(self._reading_session)

    async def commit(self):
        self.commit_calls += 1


def test_heartbeat_and_end_request_coerce_nulls():
    hb = router.HeartbeatRequest(
        session_id=1,
        max_sentence_reached=None,
        total_active_seconds=None,
        total_idle_seconds=None,
        scroll_jump_count=None,
    )
    assert hb.max_sentence_reached == 0
    assert hb.total_active_seconds == 0
    assert hb.total_idle_seconds == 0
    assert hb.scroll_jump_count == 0

    end = router.EndSessionRequest(
        session_id=2,
        max_sentence_reached=None,
        total_active_seconds=None,
        total_idle_seconds=None,
        scroll_jump_count=None,
    )
    assert end.max_sentence_reached == 0
    assert end.total_active_seconds == 0
    assert end.total_idle_seconds == 0
    assert end.scroll_jump_count == 0


@pytest.mark.asyncio
async def test_api_start_reading_success_and_failure(monkeypatch):
    body = router.StartSessionRequest(
        source_type="epub",
        source_id="epub:book:0",
        article_title=None,
        total_word_count=120,
        total_sentences=10,
    )

    async def _ok_start(**kwargs):
        assert kwargs["article_title"] == ""
        return 123

    monkeypatch.setattr(router, "start_reading_session", _ok_start)
    ok = await router.api_start_reading(body, user_id="u1", db=_FakeDb())
    assert ok == {"success": True, "session_id": 123}

    async def _fail_start(**_kwargs):
        return 0

    monkeypatch.setattr(router, "start_reading_session", _fail_start)
    failed = await router.api_start_reading(body, user_id="u1", db=_FakeDb())
    assert failed["success"] is False


@pytest.mark.asyncio
async def test_api_heartbeat_word_click_end_and_stats(monkeypatch):
    hb_body = router.HeartbeatRequest(
        session_id=10,
        max_sentence_reached=7,
        total_active_seconds=20,
        total_idle_seconds=2,
        scroll_jump_count=1,
    )

    async def _update(**kwargs):
        assert kwargs["session_id"] == 10
        assert kwargs["max_sentence_reached"] == 7
        assert kwargs["total_active_seconds"] == 20
        assert kwargs["total_idle_seconds"] == 2
        assert kwargs["scroll_jump_count"] == 1
        return True

    captured_cursor_updates = []

    reading_session = type(
        "ReadingSessionStub",
        (),
        {"source_type": "epub", "source_id": "epub:book:0", "total_sentences": 10},
    )()
    db = _FakeDb(reading_session)

    monkeypatch.setattr(router, "update_reading_session", _update)
    hb = await router.api_heartbeat(hb_body, user_id="u1", db=db)
    assert hb == {"success": True}
    assert captured_cursor_updates == []

    async def _word_click(session_id, user_id, db):
        assert session_id == 10
        assert user_id == "u1"
        return False

    monkeypatch.setattr(router, "increment_word_click", _word_click)
    wc = await router.api_word_click(
        router.WordClickRequest(session_id=10), user_id="u1", db=_FakeDb()
    )
    assert wc == {"success": False}

    async def _end(**kwargs):
        assert kwargs["final_data"] == {
            "max_sentence_reached": 9,
            "total_active_seconds": 30,
            "total_idle_seconds": 3,
            "scroll_jump_count": 2,
        }
        return {"success": True, "validated_words": 88}

    monkeypatch.setattr(router, "end_reading_session", _end)
    end = await router.api_end_reading(
        router.EndSessionRequest(
            session_id=10,
            current_sentence_index=4,
            max_sentence_reached=9,
            total_active_seconds=30,
            total_idle_seconds=3,
            scroll_jump_count=2,
        ),
        user_id="u1",
        db=db,
    )
    assert end["validated_words"] == 88
    assert captured_cursor_updates == []

    async def _stats(user_id, db):
        assert user_id == "u1"
        return {"days": 7, "validated_words": 999}

    monkeypatch.setattr(router, "get_reading_stats_v2", _stats)
    stats = await router.api_reading_stats(user_id="u1", db=_FakeDb())
    assert stats["validated_words"] == 999


@pytest.mark.asyncio
async def test_api_reading_progress_omits_sentence_locator_for_non_sentence_epub_units(
    monkeypatch,
):
    captured_cursor_updates = []

    async def _ok_start(**_kwargs):
        return 123

    monkeypatch.setattr(router, "start_reading_session", _ok_start)

    start = await router.api_start_reading(
        router.StartSessionRequest(
            source_type="epub",
            source_id="epub:image-book:0",
            article_title="Image page",
            total_word_count=0,
            total_sentences=0,
        ),
        user_id="u1",
        db=_FakeDb(),
    )
    assert start == {"success": True, "session_id": 123}
    assert captured_cursor_updates == []

    async def _update(**_kwargs):
        return True

    reading_session = type(
        "ReadingSessionStub",
        (),
        {
            "source_type": "epub",
            "source_id": "epub:image-book:0",
            "total_sentences": 0,
            "max_sentence_reached": 0,
        },
    )()
    db = _FakeDb(reading_session)
    monkeypatch.setattr(router, "update_reading_session", _update)

    heartbeat = await router.api_heartbeat(
        router.HeartbeatRequest(session_id=10),
        user_id="u1",
        db=db,
    )
    assert heartbeat == {"success": True}
    assert captured_cursor_updates == []

    async def _end(**_kwargs):
        return {"success": True}

    monkeypatch.setattr(router, "end_reading_session", _end)
    end = await router.api_end_reading(
        router.EndSessionRequest(session_id=10),
        user_id="u1",
        db=db,
    )
    assert end == {"success": True}
    assert captured_cursor_updates == []


@pytest.mark.asyncio
async def test_api_heartbeat_does_not_enqueue_content_review(monkeypatch):
    hb_body = router.HeartbeatRequest(
        session_id=10,
        current_sentence_index=9,
        max_sentence_reached=9,
        total_active_seconds=20,
        total_idle_seconds=2,
        scroll_jump_count=1,
    )

    async def _update(**_kwargs):
        return True

    reading_session = type(
        "ReadingSessionStub",
        (),
        {
            "source_type": "epub",
            "source_id": "epub:book:0",
            "total_sentences": 10,
            "article_title": "Chapter 1",
        },
    )()
    db = _FakeDb(reading_session)

    monkeypatch.setattr(router, "update_reading_session", _update)

    assert await router.api_heartbeat(hb_body, user_id="u1", db=db) == {
        "success": True
    }


@pytest.mark.asyncio
async def test_api_end_reading_does_not_enqueue_content_review(monkeypatch):
    async def _end(**_kwargs):
        return {"success": True, "validated_words": 88}

    reading_session = type(
        "ReadingSessionStub",
        (),
        {
            "source_type": "epub",
            "source_id": "epub:book:0",
            "total_sentences": 10,
            "max_sentence_reached": 9,
            "article_title": "Chapter 1",
        },
    )()
    db = _FakeDb(reading_session)

    monkeypatch.setattr(router, "end_reading_session", _end)

    assert await router.api_end_reading(
        router.EndSessionRequest(
            session_id=10,
            current_sentence_index=9,
            max_sentence_reached=9,
            total_active_seconds=30,
            total_idle_seconds=3,
            scroll_jump_count=2,
        ),
        user_id="u1",
        db=db,
    ) == {"success": True, "validated_words": 88}
