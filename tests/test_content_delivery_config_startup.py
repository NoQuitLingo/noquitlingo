"""Exercise the real first Settings import, not a warm pytest model import."""

from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys

import pytest


@pytest.mark.parametrize("mode", ["server", "edge"])
def test_delivery_settings_cold_import_is_model_and_network_free(tmp_path, mode):
    root = Path(__file__).resolve().parents[1]
    env = {
        key: value
        for key, value in os.environ.items()
        if key.upper() in {"PATH", "SYSTEMROOT", "WINDIR", "COMSPEC", "TEMP", "TMP"}
    }
    env.update(
        USER_HOME=str(tmp_path / "home"),
        CONTENT_ROOT=str(tmp_path / "content"),
        DATABASE_URL="sqlite+aiosqlite:///:memory:",
        SECRET_KEY="cold-settings-test-only-secret-key-32-bytes",
        CONTENT_DELIVERY_BACKEND=mode,
        CONTENT_DELIVERY_CLOUDFLARE_URL="https://Delivery.Example.com:443/",
        CONTENT_DELIVERY_DEPLOYMENT_ID="cold-start-test-deployment",
        PYTHON_DOTENV_DISABLED="1",
    )
    script = r"""
import importlib.abc
import json
import socket
import sys
sys.path.insert(0, sys.argv[1])
class NoApplicationDependencies(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path, target=None):
        if fullname == 'app.core.db' or fullname.startswith(('app.models', 'app.services')):
            raise AssertionError('settings_imported_application_dependency')
        return None
sys.meta_path.insert(0, NoApplicationDependencies())
def refuse_network(*args, **kwargs):
    raise AssertionError('settings_opened_network')
socket.create_connection = refuse_network
socket.socket.connect = refuse_network
from app.config import settings
assert settings.CONTENT_DELIVERY_BACKEND == sys.argv[2]
if sys.argv[2] == 'edge':
    assert settings.CONTENT_DELIVERY_CLOUDFLARE_URL == 'https://delivery.example.com'
print(json.dumps({'mode': settings.CONTENT_DELIVERY_BACKEND, 'cold_import': True}))
"""
    result = subprocess.run(
        [sys.executable, "-I", "-c", script, str(root), mode],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=30,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert json.loads(result.stdout) == {"mode": mode, "cold_import": True}
