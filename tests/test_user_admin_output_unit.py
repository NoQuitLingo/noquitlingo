import io
from types import SimpleNamespace
from unittest.mock import AsyncMock

from click.testing import CliRunner
import pytest
from rich.console import Console

from app.services.core import auth
from scripts import user_admin


@pytest.mark.parametrize("command", ["deactivate-user", "activate-user"])
def test_committed_account_command_succeeds_with_gbk_output(monkeypatch, command):
    output = io.BytesIO()
    stream = io.TextIOWrapper(output, encoding="gbk", errors="strict")
    monkeypatch.setattr(
        user_admin,
        "console",
        Console(file=stream, force_terminal=False, color_system=None, width=120),
    )
    db = AsyncMock()
    db.__aenter__.return_value = db
    monkeypatch.setattr(user_admin, "get_db_session", AsyncMock(return_value=db))
    monkeypatch.setattr(
        auth,
        "get_user_by_id",
        AsyncMock(return_value=SimpleNamespace(email="owned@example.com")),
    )

    result = CliRunner().invoke(user_admin.cli, [command, "--user-id", "9"])

    db.commit.assert_awaited_once()
    assert result.exit_code == 0, repr(result.exception)
    stream.flush()
    assert "OK User owned@example.com has been" in output.getvalue().decode("gbk")
