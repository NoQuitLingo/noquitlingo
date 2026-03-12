import pytest

from app.api.routers.content_interfaces import reading as router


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
    ok = await router.api_start_reading(body, user_id="u1", db=object())
    assert ok == {"success": True, "session_id": 123}

    async def _fail_start(**_kwargs):
        return 0

    monkeypatch.setattr(router, "start_reading_session", _fail_start)
    failed = await router.api_start_reading(body, user_id="u1", db=object())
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

    monkeypatch.setattr(router, "update_reading_session", _update)
    hb = await router.api_heartbeat(hb_body, user_id="u1", db=object())
    assert hb == {"success": True}

    async def _word_click(session_id, user_id, db):
        assert session_id == 10
        assert user_id == "u1"
        return False

    monkeypatch.setattr(router, "increment_word_click", _word_click)
    wc = await router.api_word_click(
        router.WordClickRequest(session_id=10), user_id="u1", db=object()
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
            max_sentence_reached=9,
            total_active_seconds=30,
            total_idle_seconds=3,
            scroll_jump_count=2,
        ),
        user_id="u1",
        db=object(),
    )
    assert end["validated_words"] == 88

    async def _stats(user_id, db):
        assert user_id == "u1"
        return {"days": 7, "validated_words": 999}

    monkeypatch.setattr(router, "get_reading_stats_v2", _stats)
    stats = await router.api_reading_stats(user_id="u1", db=object())
    assert stats["validated_words"] == 999
