from __future__ import annotations

import builtins
import multiprocessing
import os
from pathlib import Path
import runpy
import sys
from types import ModuleType

import pytest


ROOT = Path(__file__).resolve().parents[1]
ENTRYPOINTS = ("desktop_sidecar_backend", "desktop_sidecar_dictionary")


@pytest.mark.parametrize("entrypoint", ENTRYPOINTS)
def test_frozen_worker_dispatches_before_server_imports(monkeypatch, entrypoint):
    original_import = builtins.__import__
    calls = []

    def freeze_support():
        calls.append("worker-dispatch")
        raise SystemExit(73)

    def guarded_import(name, *args, **kwargs):
        if name == "uvicorn" or name.startswith(
            ("uvicorn.", "app.", "dictionary_service")
        ):
            pytest.fail(f"Worker imported server module before dispatch: {name}")
        return original_import(name, *args, **kwargs)

    monkeypatch.setattr(multiprocessing, "freeze_support", freeze_support)
    monkeypatch.setattr(builtins, "__import__", guarded_import)
    monkeypatch.setattr(sys, "argv", [entrypoint, "--multiprocessing-fork"])
    with pytest.raises(SystemExit) as stopped:
        runpy.run_path(str(ROOT / "scripts" / f"{entrypoint}.py"), run_name="__main__")
    assert stopped.value.code == 73
    assert calls == ["worker-dispatch"]


@pytest.mark.parametrize("entrypoint", ENTRYPOINTS)
def test_parent_still_starts_one_server_after_worker_dispatch(monkeypatch, entrypoint):
    calls = []
    # Register restoration even when the marker did not exist before this test.
    monkeypatch.setenv("NOQUITLINGO_EMBEDDED_BACKEND", "false")
    original_import = builtins.__import__

    def guarded_import(name, *args, **kwargs):
        if entrypoint == "desktop_sidecar_backend" and name == "app.main":
            assert os.environ["NOQUITLINGO_EMBEDDED_BACKEND"] == "true"
        return original_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", guarded_import)
    monkeypatch.setattr(
        multiprocessing, "freeze_support", lambda: calls.append("dispatch")
    )
    server = ModuleType("uvicorn")
    server.run = lambda app, **kwargs: calls.append(("server", app, kwargs))
    config = ModuleType("uvicorn.config")
    config.LOGGING_CONFIG = {"formatters": {"default": {}, "access": {}}}
    application = ModuleType("application")
    application.app = object()
    monkeypatch.setitem(sys.modules, "uvicorn", server)
    monkeypatch.setitem(sys.modules, "uvicorn.config", config)
    monkeypatch.setitem(sys.modules, "app.main", application)
    monkeypatch.setitem(sys.modules, "dictionary_service.main", application)
    monkeypatch.setattr(sys, "argv", [entrypoint])
    monkeypatch.setattr(sys, "path", list(sys.path))
    runpy.run_path(str(ROOT / "scripts" / f"{entrypoint}.py"), run_name="__main__")
    assert calls[0] == "dispatch"
    assert len(calls) == 2
    assert calls[1][0:2] == ("server", application.app)
    assert calls[1][2]["reload"] is False
    if entrypoint == "desktop_sidecar_dictionary":
        assert calls[1][2].get("access_log", True) is False
