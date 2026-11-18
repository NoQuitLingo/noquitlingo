import ast
import asyncio
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from app.services.content.index import content_index_service
from app.services.content.index.content_index_coordinator import (
    CONTENT_INDEX_FAILURE,
    ContentIndexCoordinator,
)
from app.services.content.index.content_index_service import (
    CONTENT_INDEX_SCOPES,
    ContentIndexService,
    _content_index_status_payload,
    expand_content_index_scope,
)


@pytest.fixture
def service(monkeypatch):
    repository = SimpleNamespace(
        allocate_generation=AsyncMock(return_value=1),
        finish_generation=AsyncMock(),
        fail_generation=AsyncMock(),
        request_rerun=AsyncMock(),
        consume_rerun=AsyncMock(return_value=False),
    )
    monkeypatch.setattr(
        content_index_service,
        "ContentIndexDatabaseStateRepository",
        lambda factory: repository,
    )
    rebuilds = SimpleNamespace(
        run=AsyncMock(
            return_value={
                "rebuilt": 3,
                "failed": 1,
                "foreign_item_id": 123,
                "last_error": "provider-private-diagnostic",
            }
        )
    )
    config = SimpleNamespace(
        CONTENT_INDEX_STARTUP_PREWARM_ENABLED=True,
        CONTENT_INDEX_STARTUP_DELAY_SECONDS=0,
        CONTENT_INDEX_SCAN_INTERVAL_SECONDS=0,
    )

    def no_session():
        pytest.fail(
            "refresh must leave session ownership with the managed rebuild owner"
        )

    return ContentIndexService(no_session, rebuilds, config)


def test_service_has_no_filesystem_scanner_or_global_owner():
    tree = ast.parse(Path(content_index_service.__file__).read_text(encoding="utf-8"))
    imports = [
        node.module or "" for node in ast.walk(tree) if isinstance(node, ast.ImportFrom)
    ]
    assert not any(
        token in name
        for name in imports
        for token in ("content_indexer", "resource_paths", "content_providers", "cache")
    )
    assert not any(
        isinstance(value, (ContentIndexService, ContentIndexCoordinator))
        for value in vars(content_index_service).values()
    )
    assert not hasattr(content_index_service, "refresh_reading_shelf_metadata")
    assert not hasattr(content_index_service, "AsyncSessionLocal")
    assert not hasattr(content_index_service, "settings")


@pytest.mark.parametrize(
    ("scope", "expanded"),
    [("all", list(CONTENT_INDEX_SCOPES)), (" PDF ", ["pdf"]), ("reading", ["reading"])],
)
def test_expand_scope_keeps_public_pdf_alias(scope, expanded):
    assert expand_content_index_scope(scope) == expanded


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", [*CONTENT_INDEX_SCOPES, "pdf"])
@pytest.mark.parametrize("reason", ["manual", "startup", "periodic"])
async def test_refresh_delegates_to_managed_owner_without_failed_retry(
    service, scope, reason
):
    result = await service.refresh(scope=scope, wait=True, reason=reason)

    service._rebuilds.run.assert_awaited_once_with(
        scope="reading" if scope == "pdf" else scope
    )
    assert result == {
        "schema_version": "1.0",
        "scope": scope,
        "scopes": [scope],
        "wait": True,
        "results": {scope: {"status": "completed"}},
    }
    await service.aclose()


@pytest.mark.asyncio
async def test_refresh_schedules_all_three_scopes_without_scanning_in_caller(service):
    result = await service.refresh()
    service._rebuilds.run.assert_not_awaited()
    assert result["scopes"] == list(CONTENT_INDEX_SCOPES)
    assert result["results"] == {
        scope: {"status": "scheduled"} for scope in CONTENT_INDEX_SCOPES
    }
    for scope in CONTENT_INDEX_SCOPES:
        await service._coordinator.wait_for_idle(scope)
    assert [call.kwargs for call in service._rebuilds.run.await_args_list] == [
        {"scope": scope} for scope in CONTENT_INDEX_SCOPES
    ]
    await service.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("wait", [False, True])
@pytest.mark.parametrize("scope", ["all", "reading", "pdf"])
async def test_account_refresh_acknowledges_legacy_clients_without_global_work(
    service, wait, scope
):
    for user_id in ("reader-a", "reader-b", "reader-a"):
        result = await service.refresh(scope=scope, wait=wait, user_id=user_id)
        assert result == {
            "schema_version": "1.0",
            "scope": scope,
            "scopes": list(CONTENT_INDEX_SCOPES) if scope == "all" else [scope],
            "wait": wait,
            "results": {
                selected: {"status": "completed"}
                for selected in (CONTENT_INDEX_SCOPES if scope == "all" else [scope])
            },
        }
    service._coordinator._state_repository.allocate_generation.assert_not_awaited()
    service._rebuilds.run.assert_not_awaited()
    assert not any(
        service._coordinator.is_running(scope) for scope in CONTENT_INDEX_SCOPES
    )
    await service.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("scope", ["reading", "pdf", "audiobook", "visual-reading"])
async def test_public_status_only_calls_account_sql_projection(
    service, monkeypatch, scope
):
    db = SimpleNamespace(
        scalar=AsyncMock(side_effect=AssertionError("no global state"))
    )
    open_sessions = 0

    @asynccontextmanager
    async def sessions():
        nonlocal open_sessions
        open_sessions += 1
        try:
            yield db
        finally:
            open_sessions -= 1

    async def status(db_arg, *, user_id, scope):
        assert db_arg is db
        assert open_sessions == 1
        return {"scope": scope, "stats": {"rebuilt": 1 if user_id == "reader-a" else 0}}

    project = AsyncMock(side_effect=status)
    service._session_factory = sessions
    monkeypatch.setattr(content_index_service, "managed_rebuild_status", project)

    assert (await service.status(scope=scope, user_id="reader-a"))["stats"] == {
        "rebuilt": 1
    }
    assert (await service.status(scope=scope, user_id="reader-b"))["stats"] == {
        "rebuilt": 0
    }
    assert [call.kwargs for call in project.await_args_list] == [
        {"scope": scope, "user_id": "reader-a"},
        {"scope": scope, "user_id": "reader-b"},
    ]
    assert open_sessions == 0
    db.scalar.assert_not_awaited()
    await service.aclose()


@pytest.mark.asyncio
async def test_internal_status_uses_pdf_compatibility_and_safe_diagnostics(
    service, monkeypatch
):
    db = SimpleNamespace(
        scalar=AsyncMock(
            return_value=SimpleNamespace(
                status="failed",
                rerun_requested=False,
                generation=9,
                started_at=None,
                completed_at=None,
                last_error="private://provider/location",
                stats_json={"rebuilt": 2, "item_id": 234, "error": "private"},
            )
        )
    )

    @asynccontextmanager
    async def sessions():
        yield db

    service._session_factory = sessions
    project = AsyncMock(side_effect=AssertionError("internal operator status only"))
    monkeypatch.setattr(content_index_service, "managed_rebuild_status", project)

    payload = await service.status(scope="pdf")
    assert payload["scope"] == "pdf"
    assert payload["last_error"] == CONTENT_INDEX_FAILURE
    assert payload["stats"] == {"rebuilt": 2}
    assert db.scalar.call_args.args[0].compile().params == {"scope_1": "reading"}
    project.assert_not_awaited()
    await service.aclose()


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["refresh", "status"])
async def test_invalid_scope_is_safe_and_does_not_start_work(service, method):
    with pytest.raises(ValueError, match="^Unsupported content index scope\\.$"):
        await getattr(service, method)(scope="private://location", user_id="reader")
    service._rebuilds.run.assert_not_awaited()
    await service.aclose()


def test_status_payload_marks_interrupted_run_failed_when_runtime_is_idle():
    state = SimpleNamespace(
        status="running",
        rerun_requested=True,
        generation=12,
        started_at="2026-06-16T12:00:00+00:00",
        completed_at=None,
        last_error="private diagnostic",
        stats_json={"indexed_items": 9},
    )
    payload = _content_index_status_payload("reading", state, runtime_running=False)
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
    payload = _content_index_status_payload("reading", state, runtime_running=True)
    assert payload["status"] == "running"
    assert payload["last_error"] is None


@pytest.mark.parametrize("running", [False, True])
def test_status_without_durable_state(running):
    payload = _content_index_status_payload("reading", None, runtime_running=running)
    assert payload["status"] == ("running" if running else "idle")
    assert payload["generation"] == 0
    assert payload["stats"] == {}
    assert payload["last_error"] is None


@pytest.mark.asyncio
async def test_startup_prewarm_uses_supplied_enable_and_delay(service, monkeypatch):
    service._config.CONTENT_INDEX_STARTUP_DELAY_SECONDS = 7
    wait = AsyncMock(return_value=False)
    trigger = AsyncMock()
    monkeypatch.setattr(service, "_wait_for_stop", wait)
    monkeypatch.setattr(service, "trigger_all", trigger)
    await service.startup_prewarm()
    wait.assert_awaited_once_with(7)
    trigger.assert_awaited_once_with(reason="startup")

    service._config.CONTENT_INDEX_STARTUP_PREWARM_ENABLED = False
    trigger.reset_mock()
    await service.startup_prewarm()
    trigger.assert_not_awaited()
    await service.aclose()


@pytest.mark.asyncio
async def test_periodic_scan_uses_supplied_interval_and_can_be_disabled(
    service, monkeypatch
):
    wait = AsyncMock(side_effect=[False, True])
    trigger = AsyncMock()
    monkeypatch.setattr(service, "_wait_for_stop", wait)
    monkeypatch.setattr(service, "trigger_all", trigger)
    await service.periodic_scan()
    wait.assert_not_awaited()

    service._config.CONTENT_INDEX_SCAN_INTERVAL_SECONDS = 11
    await service.periodic_scan()
    assert [call.args for call in wait.await_args_list] == [(11,), (11,)]
    trigger.assert_awaited_once_with(reason="periodic")
    await service.aclose()


@pytest.mark.asyncio
async def test_close_wakes_startup_and_periodic_waits_and_rejects_new_work(service):
    service._config.CONTENT_INDEX_STARTUP_DELAY_SECONDS = 3600
    service._config.CONTENT_INDEX_SCAN_INTERVAL_SECONDS = 3600
    startup = asyncio.create_task(service.startup_prewarm())
    periodic = asyncio.create_task(service.periodic_scan())
    await asyncio.sleep(0)
    await service.aclose()
    await asyncio.wait_for(asyncio.gather(startup, periodic), timeout=1)
    await service.trigger_all(reason="after-close")
    with pytest.raises(RuntimeError, match="closed"):
        await service.refresh()
    service._rebuilds.run.assert_not_awaited()


@pytest.mark.asyncio
async def test_trigger_all_continues_after_a_scope_failure_without_logging_details(
    service, monkeypatch, caplog
):
    trigger = AsyncMock(
        side_effect=[RuntimeError("private://provider/key"), None, None]
    )
    monkeypatch.setattr(service._coordinator, "trigger", trigger)
    await service.trigger_all(reason="periodic")
    assert trigger.await_count == 3
    assert caplog.records[-1].diagnostic_fields == {
        "scope": "reading",
        "exception_class": "RuntimeError",
    }
    assert caplog.records[-1].exc_info is None
    assert "private://" not in caplog.text
    await service.aclose()
