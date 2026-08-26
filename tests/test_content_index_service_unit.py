from types import SimpleNamespace

import pytest

from app.services.content.index import content_index_service
from app.services.content.index.content_index_coordinator import ContentIndexRunContext
from app.services.content.index.content_index_service import (
    _content_index_status_payload,
)


def test_status_payload_marks_interrupted_run_failed_when_runtime_is_idle():
    state = SimpleNamespace(
        status="running",
        rerun_requested=True,
        generation=12,
        started_at="2026-06-16T12:00:00+00:00",
        completed_at=None,
        last_error=None,
        stats_json={"indexed_items": 9},
    )

    payload = _content_index_status_payload(
        "reading",
        state,
        runtime_running=False,
    )

    assert payload["status"] == "failed"
    assert payload["last_error"] == "Content index run was interrupted. Please retry."
    assert payload["rerun_requested"] is True


def test_status_payload_reports_runtime_task_as_running():
    state = SimpleNamespace(
        status="idle",
        rerun_requested=False,
        generation=12,
        started_at="2026-06-16T12:00:00+00:00",
        completed_at="2026-06-16T12:00:03+00:00",
        last_error=None,
        stats_json={"indexed_items": 9},
    )

    payload = _content_index_status_payload(
        "reading",
        state,
        runtime_running=True,
    )

    assert payload["status"] == "running"
    assert payload["last_error"] is None


@pytest.mark.asyncio
async def test_reading_scan_only_forces_terminal_candidate_retry_when_manual(
    monkeypatch,
):
    calls = []

    async def fake_run(scope, generation, *, force_candidate_retry=False):
        calls.append((scope, generation, force_candidate_retry))
        return {"scope": scope}

    monkeypatch.setattr(
        content_index_service,
        "_run_indexer_in_new_session",
        fake_run,
    )

    await content_index_service._scan_scope(
        ContentIndexRunContext(scope="reading", generation=4, reason="periodic")
    )
    await content_index_service._scan_scope(
        ContentIndexRunContext(scope="reading", generation=5, reason="manual")
    )

    assert calls == [
        ("reading", 4, False),
        ("reading", 5, True),
    ]


@pytest.mark.asyncio
async def test_manual_reading_refresh_runs_shallow_scan_before_background_index(
    monkeypatch,
):
    events = []

    async def fake_refresh_reading_shelf_metadata():
        events.append("shallow-refresh")
        return 3

    class FakeCoordinator:
        async def trigger(self, scope, *, reason):
            events.append(("trigger", scope, reason))

    monkeypatch.setattr(
        content_index_service,
        "refresh_reading_shelf_metadata",
        fake_refresh_reading_shelf_metadata,
        raising=False,
    )
    monkeypatch.setattr(
        content_index_service,
        "content_index_coordinator",
        FakeCoordinator(),
    )

    result = await content_index_service.refresh_content_index(
        scope="reading",
        wait=False,
        reason="manual",
    )

    assert events == ["shallow-refresh", ("trigger", "reading", "manual")]
    assert result["results"]["reading"] == {
        "status": "scheduled",
        "refreshed_source_items": 3,
    }


@pytest.mark.asyncio
async def test_manual_pdf_refresh_uses_pdf_scope_with_reading_shelf_refresh(
    monkeypatch,
):
    events = []

    async def fake_refresh_reading_shelf_metadata():
        events.append("shallow-refresh")
        return 2

    class FakeCoordinator:
        async def trigger(self, scope, *, reason):
            events.append(("trigger", scope, reason))

    monkeypatch.setattr(
        content_index_service,
        "refresh_reading_shelf_metadata",
        fake_refresh_reading_shelf_metadata,
        raising=False,
    )
    monkeypatch.setattr(
        content_index_service,
        "content_index_coordinator",
        FakeCoordinator(),
    )

    result = await content_index_service.refresh_content_index(
        scope="pdf",
        wait=False,
        reason="manual",
    )

    assert events == ["shallow-refresh", ("trigger", "reading", "manual")]
    assert result["scopes"] == ["pdf"]
    assert result["results"]["pdf"] == {
        "status": "scheduled",
        "refreshed_source_items": 2,
    }
