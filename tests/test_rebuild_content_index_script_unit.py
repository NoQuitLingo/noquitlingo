import asyncio
import importlib.util
import json
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest


SCRIPT_PATH = (
    Path(__file__).resolve().parents[1] / "scripts" / "rebuild_content_index.py"
)


def _load_script_module():
    spec = importlib.util.spec_from_file_location("rebuild_content_index", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_rebuild_content_index_parse_args():
    module = _load_script_module()
    defaults = module.parse_args([])
    assert defaults.scope == "all"
    assert defaults.item_id is None
    assert defaults.retry_failed is False
    args = module.parse_args(
        ["--scope", "reading", "--item-id", "12", "--retry-failed"]
    )
    assert args.scope == "reading"
    assert args.item_id == 12
    assert args.retry_failed is True


@pytest.mark.parametrize(
    ("flags", "message"),
    [
        (["--retry-failed"], "requires an explicit --item-id"),
        (["--item-id", "0"], "positive database ID"),
        (["--item-id", "-1"], "positive database ID"),
        (["--wait"], "--wait is retired"),
        (["--prune-orphans"], "filesystem import and orphan pruning are not available"),
        (
            ["--import-filesystem"],
            "filesystem import and orphan pruning are not available",
        ),
    ],
)
def test_rebuild_content_index_rejects_unsafe_or_retired_options(
    flags, message, capsys
):
    module = _load_script_module()
    with pytest.raises(SystemExit) as exc:
        module.parse_args(flags)
    assert exc.value.code == 2
    assert message in capsys.readouterr().err


def test_rebuild_content_index_script_help_runs_from_repo_root():
    completed = subprocess.run(
        [sys.executable, "scripts/rebuild_content_index.py", "--help"],
        check=False,
        cwd=Path(__file__).resolve().parents[1],
        text=True,
        capture_output=True,
    )
    assert completed.returncode == 0, completed.stderr
    assert "Rebuild the persistent content index" in completed.stdout
    assert "--item-id" in completed.stdout
    assert "--retry-failed" in completed.stdout
    assert "--wait" not in completed.stdout


@pytest.mark.asyncio
async def test_create_runtime_uses_explicit_settings_and_database_factory(monkeypatch):
    from app.config import settings
    from app.core.db import AsyncSessionLocal
    from app.services.content.runtime import ContentRuntime

    module = _load_script_module()
    runtime = object()
    create = AsyncMock(return_value=runtime)
    monkeypatch.setattr(ContentRuntime, "create", create)
    assert await module._create_runtime() is runtime
    create.assert_awaited_once_with(settings, AsyncSessionLocal)


@pytest.mark.asyncio
@pytest.mark.parametrize("retry_failed", [False, True])
async def test_run_uses_direct_rebuild_without_startup_recovery(
    monkeypatch, capsys, retry_failed
):
    module = _load_script_module()
    runtime = SimpleNamespace(
        rebuilds=SimpleNamespace(
            run=AsyncMock(
                return_value={
                    "rebuilt": 1,
                    "failed": 0,
                    "item_id": 12,
                    "error": "private://provider",
                }
            )
        ),
        recover=AsyncMock(
            side_effect=AssertionError("must not recover alongside live App")
        ),
        aclose=AsyncMock(),
    )
    create = AsyncMock(return_value=runtime)
    monkeypatch.setattr(module, "_create_runtime", create)
    flags = ["--scope", "reading", "--item-id", "12"]
    if retry_failed:
        flags.append("--retry-failed")

    exit_code = await module.run(module.parse_args(flags))

    assert exit_code == 0
    runtime.rebuilds.run.assert_awaited_once_with(
        scope="reading", item_id=12, retry_failed=retry_failed
    )
    runtime.recover.assert_not_awaited()
    runtime.aclose.assert_awaited_once_with()
    assert json.loads(capsys.readouterr().out) == {
        "schema_version": "1.0",
        "scope": "reading",
        "status": "completed",
        "stats": {"rebuilt": 1, "failed": 0},
    }


@pytest.mark.asyncio
@pytest.mark.parametrize("failure_phase", ["create", "run", "counts", "close"])
async def test_run_reports_safe_failures_and_closes_owner(
    monkeypatch, capsys, failure_phase
):
    module = _load_script_module()
    failure = RuntimeError("private://provider/key-and-secret")
    runtime = SimpleNamespace(
        rebuilds=SimpleNamespace(
            run=AsyncMock(return_value={"rebuilt": 1, "failed": 0})
        ),
        aclose=AsyncMock(),
    )
    create = AsyncMock(return_value=runtime)
    if failure_phase == "create":
        create.side_effect = failure
    elif failure_phase == "run":
        runtime.rebuilds.run.side_effect = failure
    elif failure_phase == "counts":
        runtime.rebuilds.run.return_value = {
            "rebuilt": 1,
            "failed": 2,
            "diagnostic": str(failure),
        }
    else:
        runtime.aclose.side_effect = failure
    monkeypatch.setattr(module, "_create_runtime", create)

    assert await module.run(module.parse_args([])) == 1
    output = capsys.readouterr().out
    assert "private://" not in output
    assert json.loads(output)["status"] == (
        "completed_with_failures" if failure_phase == "counts" else "failed"
    )
    if failure_phase != "create":
        runtime.aclose.assert_awaited_once_with()


@pytest.mark.asyncio
async def test_run_cancellation_still_drains_runtime_close(monkeypatch):
    module = _load_script_module()
    entered = asyncio.Event()
    close_entered = asyncio.Event()
    release_close = asyncio.Event()

    async def rebuild(**kwargs):
        entered.set()
        await asyncio.Future()

    async def close():
        close_entered.set()
        await release_close.wait()

    runtime = SimpleNamespace(rebuilds=SimpleNamespace(run=rebuild), aclose=close)
    monkeypatch.setattr(module, "_create_runtime", AsyncMock(return_value=runtime))
    command = asyncio.create_task(module.run(module.parse_args([])))
    try:
        await asyncio.wait_for(entered.wait(), timeout=1)
        command.cancel()
        await asyncio.wait_for(close_entered.wait(), timeout=1)
        command.cancel()
        await asyncio.sleep(0)
        assert not command.done()
        release_close.set()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(command, timeout=1)
    finally:
        release_close.set()
        await asyncio.gather(command, return_exceptions=True)
