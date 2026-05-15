import importlib.util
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


@pytest.mark.asyncio
async def test_rebuild_content_index_run_reports_scope_results(monkeypatch, capsys):
    module = _load_script_module()
    calls = []

    monkeypatch.setattr(module, "expand_content_index_scope", lambda scope: [scope])

    class _Coordinator:
        async def run_now(self, scope, *, reason):
            calls.append((scope, reason))
            return {"status": "completed", "stats": {"items": 1}}

    monkeypatch.setattr(module, "content_index_coordinator", _Coordinator())
    args = module.parse_args(["--scope", "reading"])

    exit_code = await module.run(args)

    assert exit_code == 0
    assert calls == [("reading", "manual-script")]
    assert '"reading"' in capsys.readouterr().out
