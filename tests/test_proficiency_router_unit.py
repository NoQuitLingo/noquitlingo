import pytest
from typing import Any, cast
from types import SimpleNamespace
from fastapi import HTTPException

from app.api.routers.learning import proficiency as router


class _ExecResult:
    def __init__(self, scalars_all=None):
        self._scalars_all = scalars_all or []

    def scalars(self):
        class _Scalars:
            def __init__(self, rows):
                self._rows = rows

            def all(self):
                return list(self._rows)

        return _Scalars(self._scalars_all)


class _FakeDB:
    def __init__(self, results=None):
        self._results = list(results or [])
        self.deleted = []
        self.commits = 0

    async def execute(self, _stmt):
        if self._results:
            return self._results.pop(0)
        return _ExecResult()

    async def delete(self, obj):
        self.deleted.append(obj)

    async def commit(self):
        self.commits += 1


@pytest.mark.asyncio
async def test_update_word_and_sweep_paths(monkeypatch):
    async def fake_master_word(word, user_id, source):
        return type("Record", (), {"word": word, "status": "mastered"})()

    async def fake_process_sweep(user_id, swept_words, inspected_words):
        return {"processed": len(swept_words), "inspected": len(inspected_words)}

    monkeypatch.setattr(router.proficiency_service, "master_word", fake_master_word)
    monkeypatch.setattr(
        router.proficiency_service,
        "set_word_status",
        fake_master_word,
    )
    monkeypatch.setattr(router.proficiency_service, "process_sweep", fake_process_sweep)

    db = _FakeDB([_ExecResult(scalars_all=[])])
    updated = await router.update_word_proficiency(
        router.WordUpdatePayload(word="pivot", status="mastered"),
        user_id="u1",
        db=cast(Any, db),
    )
    assert updated["status"] == "success"

    sweep = await router.sweep_words(
        router.SweepPayload(swept_words=["a", "b"], inspected_words=["c"]),
        user_id="u1",
    )
    assert sweep["processed"] == 2

    async def boom_master(**kwargs):
        raise RuntimeError("boom")

    async def boom_sweep(**kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(router.proficiency_service, "master_word", boom_master)
    monkeypatch.setattr(router.proficiency_service, "process_sweep", boom_sweep)
    with pytest.raises(HTTPException):
        await router.update_word_proficiency(
            router.WordUpdatePayload(word="x"),
            user_id="u1",
            db=cast(Any, _FakeDB([])),
        )
    with pytest.raises(HTTPException):
        await router.sweep_words(
            router.SweepPayload(swept_words=[], inspected_words=[]), user_id="u1"
        )


@pytest.mark.asyncio
async def test_update_word_removes_from_review_queue(monkeypatch):
    async def fake_master_word(word, user_id, source):
        return type("Record", (), {"word": word, "status": "mastered"})()

    monkeypatch.setattr(router.proficiency_service, "master_word", fake_master_word)
    monkeypatch.setattr(
        router.proficiency_service,
        "set_word_status",
        fake_master_word,
    )

    review_a = SimpleNamespace(highlighted_items=["pivot", "other"])
    review_b = SimpleNamespace(highlighted_items=["pivot"])
    review_c = SimpleNamespace(highlighted_items=["other"])
    db = _FakeDB([_ExecResult(scalars_all=[review_a, review_b, review_c])])

    out = await router.update_word_proficiency(
        router.WordUpdatePayload(word="pivot", status="mastered"),
        user_id="u1",
        db=cast(Any, db),
    )

    assert out["review_items_updated"] == 1
    assert out["review_items_removed"] == 1
    assert review_a.highlighted_items == ["other"]
    assert review_b in db.deleted
    assert review_c not in db.deleted
    assert db.commits == 1


@pytest.mark.asyncio
async def test_update_word_learning_does_not_run_master_cleanup(monkeypatch):
    calls = {"set_status": 0, "master": 0}

    async def fake_master_word(word, user_id, source):
        calls["master"] += 1
        return type("Record", (), {"word": word, "status": "mastered"})()

    async def fake_set_word_status(word, status, user_id, source):
        calls["set_status"] += 1
        return type("Record", (), {"word": word, "status": status})()

    monkeypatch.setattr(router.proficiency_service, "master_word", fake_master_word)
    monkeypatch.setattr(
        router.proficiency_service,
        "set_word_status",
        fake_set_word_status,
    )

    db = _FakeDB(
        [_ExecResult(scalars_all=[SimpleNamespace(highlighted_items=["pivot"])])]
    )

    out = await router.update_word_proficiency(
        router.WordUpdatePayload(word="pivot", status="learning"),
        user_id="u1",
        db=cast(Any, db),
    )

    assert out["new_status"] == "learning"
    assert out["review_items_updated"] == 0
    assert out["review_items_removed"] == 0
    assert calls["set_status"] == 1
    assert calls["master"] == 0


@pytest.mark.asyncio
async def test_calibration_and_level_paths(monkeypatch):
    async def fake_analyze_calibration(user_id, session_data):
        return {"score": len(session_data)}

    async def fake_generate_session(level, count):
        return [f"s{level}"] * count

    async def fake_save_level(level, user_id):
        return {"saved": True, "level": level}

    async def fake_get_level(user_id):
        return {"level": 3}

    monkeypatch.setattr(
        router.proficiency_service,
        "analyze_calibration",
        fake_analyze_calibration,
    )
    monkeypatch.setattr(
        router.proficiency_service,
        "generate_calibration_session",
        fake_generate_session,
    )
    monkeypatch.setattr(
        router.proficiency_service,
        "save_calibration_level",
        fake_save_level,
    )
    monkeypatch.setattr(
        router.proficiency_service,
        "get_calibration_level",
        fake_get_level,
    )

    calibration = await router.calibrate_proficiency(
        router.CalibrationPayload(
            session_data=[
                router.CalibrationItem(
                    sentence_text="a",
                    status="clear",
                    confused_words=[],
                )
            ]
        ),
        user_id="u1",
    )
    assert calibration["score"] == 1

    session = await router.get_calibration_session(level=2, count=2)
    assert session["sentences"] == ["s2", "s2"]

    saved = await router.save_calibration_level(
        router.CalibrationLevelPayload(level=4), user_id="u1"
    )
    assert saved["saved"] is True

    level = await router.get_calibration_level(user_id="u1")
    assert level["level"] == 3

    async def no_level(user_id):
        return None

    monkeypatch.setattr(router.proficiency_service, "get_calibration_level", no_level)
    none_level = await router.get_calibration_level(user_id="u1")
    assert none_level["level"] is None

    async def boom(*args, **kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(router.proficiency_service, "analyze_calibration", boom)
    monkeypatch.setattr(
        router.proficiency_service, "generate_calibration_session", boom
    )
    monkeypatch.setattr(router.proficiency_service, "save_calibration_level", boom)
    monkeypatch.setattr(router.proficiency_service, "get_calibration_level", boom)

    with pytest.raises(HTTPException):
        await router.calibrate_proficiency(
            router.CalibrationPayload(session_data=[]), user_id="u1"
        )
    with pytest.raises(HTTPException):
        await router.get_calibration_session(level=0, count=1)
    with pytest.raises(HTTPException):
        await router.save_calibration_level(
            router.CalibrationLevelPayload(level=1), user_id="u1"
        )
    with pytest.raises(HTTPException):
        await router.get_calibration_level(user_id="u1")
