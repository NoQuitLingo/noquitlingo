import importlib.util
import subprocess
import sys
from pathlib import Path

import pytest


SCRIPT_PATH = Path(__file__).resolve().parents[1] / "scripts" / "rebuild_content_index.py"


def _load_script_module():
    spec = importlib.util.spec_from_file_location("rebuild_content_index", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_rebuild_content_index_parse_args():
    module = _load_script_module()

    args = module.parse_args(["--scope", "reading", "--wait"])

    assert args.scope == "reading"
    assert args.wait is True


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


@pytest.mark.asyncio
async def test_rebuild_content_index_run_uses_refresh_service(monkeypatch, capsys):
    module = _load_script_module()
    calls = []

    async def fake_refresh_content_index(*, scope, wait, reason):
        calls.append((scope, wait, reason))
        return {
            "schema_version": "1.0",
            "scope": scope,
            "scopes": [scope],
            "wait": wait,
            "results": {scope: {"status": "completed", "stats": {"items": 1}}},
        }

    monkeypatch.setattr(module, "refresh_content_index", fake_refresh_content_index)
    args = module.parse_args(["--scope", "reading"])

    exit_code = await module.run(args)

    assert exit_code == 0
    assert calls == [("reading", True, "manual-script")]
    assert '"reading"' in capsys.readouterr().out
