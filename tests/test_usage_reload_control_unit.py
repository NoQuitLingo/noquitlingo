"""Private deployment control: in-process ASGI and synthetic loopback transport."""

from io import BytesIO
import json
import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock
import urllib.request
from urllib.response import addinfourl

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from app.api.routers.core import deployment
from app.core.native_api import NativeApiMiddleware
from app.services.core import deployment_control
from app.services.usage.configuration import ConfigurationError


INSTANCE = "a" * 32
REVISION = "b" * 64
AUTH = {"Authorization": "Bearer synthetic-controller"}
LOOPBACK = "http://127.0.0.1:8000"
LOCAL = ("127.0.0.1", 1234)


@pytest.fixture
def controller(tmp_path, monkeypatch):
    (tmp_path / "control.key").write_text("synthetic-controller", encoding="ascii")
    monkeypatch.setenv("LUMORA_DEPLOYMENT_ROOT", str(tmp_path))
    host = SimpleNamespace(id=INSTANCE, root=tmp_path)
    usage = SimpleNamespace(reload_usage=AsyncMock())
    monkeypatch.setattr(deployment, "current", lambda: host)
    monkeypatch.setattr(deployment, "get_usage_runtime", lambda: usage)
    app = FastAPI()
    app.include_router(deployment.router)
    return app, usage.reload_usage


def run_cli(monkeypatch, *args):
    monkeypatch.setattr(sys, "argv", ["deployment_control", *args])
    deployment_control.main()


@pytest.mark.parametrize(
    "action,active,prepared",
    [
        ("usage-status", None, None),
        ("usage-prepare", None, REVISION),
        ("usage-activate", REVISION, None),
    ],
)
def test_usage_cli_to_router(controller, monkeypatch, capsys, action, active, prepared):
    app, reload_usage = controller
    expected = {
        "instance_id": INSTANCE,
        "active_revision": active,
        "prepared_revision": prepared,
    }
    reload_usage.return_value = {
        "active_revision": active,
        "prepared_revision": prepared,
        "extra": "not-for-output",
    }
    revision = None if action == "usage-status" else REVISION
    args = [action, "--instance-id", INSTANCE]
    if revision:
        args.extend(["--revision", revision])

    def in_process(_, request):
        assert request.host == "127.0.0.1:8000"
        assert request.full_url == f"{LOOPBACK}/_deployment/{action}"
        with TestClient(app, client=LOCAL) as client:
            reply = client.request(
                request.get_method(),
                request.full_url,
                headers=dict(request.header_items()),
                content=request.data,
            )
        assert reply.status_code == 200
        assert reply.headers["cache-control"] == "private, no-store"
        assert reply.json() == expected
        response = addinfourl(BytesIO(reply.content), {}, request.full_url, 200)
        response.msg = "OK"
        return response

    monkeypatch.setattr(urllib.request.HTTPHandler, "http_open", in_process)
    run_cli(monkeypatch, *args)
    reload_usage.assert_awaited_once_with(action, revision)
    assert json.loads(capsys.readouterr().out) == expected


def test_control_requires_authenticated_loopback_and_is_not_public(controller):
    app, reload_usage = controller
    assert not app.openapi()["paths"]
    app.add_middleware(
        NativeApiMiddleware,
        native_origin="https://native.test",
        web_origin="https://web.test",
    )
    path = "/_deployment/usage-status"
    payload = {"instance_id": INSTANCE}
    with TestClient(app, base_url=LOOPBACK, client=LOCAL) as client:
        assert client.post(path, content=b"malformed").status_code == 404
        assert (
            client.post(
                path, headers={"Authorization": "Bearer wrong"}, json=payload
            ).status_code
            == 404
        )
        assert (
            client.post(
                "https://native.test" + path, headers=AUTH, json=payload
            ).status_code
            == 404
        )
    with TestClient(
        app, base_url="https://web.test", client=("192.0.2.1", 1234)
    ) as remote:
        assert remote.post(path, headers=AUTH, json=payload).status_code == 404
    reload_usage.assert_not_awaited()


@pytest.mark.parametrize(
    "action,body,code",
    [
        ("usage-status", {"instance_id": "c" * 32}, 409),
        ("usage-activate", {"instance_id": "c" * 32, "revision": REVISION}, 409),
        ("usage-status", {"instance_id": INSTANCE, "revision": None}, 422),
        ("usage-prepare", {"instance_id": INSTANCE}, 422),
        (
            "usage-activate",
            {"instance_id": INSTANCE, "revision": REVISION.upper()},
            422,
        ),
        (
            "usage-prepare",
            {"instance_id": INSTANCE, "revision": REVISION, "config": "private"},
            422,
        ),
        ("usage-status?config=private", {"instance_id": INSTANCE}, 422),
    ],
)
def test_rejected_commands_never_reach_usage(controller, action, body, code):
    app, reload_usage = controller
    with TestClient(app, client=LOCAL) as client:
        reply = client.post(f"/_deployment/{action}", headers=AUTH, json=body)
    assert reply.status_code == code
    assert "private" not in reply.text and INSTANCE not in reply.text
    reload_usage.assert_not_awaited()


def test_duplicate_instance_is_not_a_valid_command(controller):
    app, reload_usage = controller
    with TestClient(app, client=LOCAL) as client:
        reply = client.post(
            "/_deployment/usage-status",
            headers={**AUTH, "Content-Type": "application/json"},
            content=f'{{"instance_id":"private","instance_id":"{INSTANCE}"}}',
        )
    assert reply.status_code == 422 and "private" not in reply.text
    reload_usage.assert_not_awaited()


@pytest.mark.parametrize(
    "failure,code",
    [(ConfigurationError("private"), 409), (OSError("private"), 503)],
)
def test_control_errors_do_not_disclose_runtime_values(controller, failure, code):
    app, reload_usage = controller
    reload_usage.side_effect = failure
    with TestClient(app, client=LOCAL) as client:
        reply = client.post(
            "/_deployment/usage-prepare",
            headers=AUTH,
            json={"instance_id": INSTANCE, "revision": REVISION},
        )
    assert reply.status_code == code
    assert "private" not in reply.text and REVISION not in reply.text


@pytest.mark.parametrize(
    "args",
    [
        ["usage-status"],
        ["usage-status", "--instance-id", INSTANCE, "--revision", REVISION],
        ["usage-status", "--instance-id", INSTANCE, "--config", "private"],
        ["usage-status", "--instance-id", "private", "--instance-id", INSTANCE],
        ["usage-prepare", "--instance-id", INSTANCE],
        ["usage-prepare", "--instance-id", INSTANCE, "--revision", REVISION + "\n"],
        ["usage-activate", "--instance-id", INSTANCE, "--revision", REVISION.upper()],
        ["usage-activate", "--instance-id", "private", "--revision", REVISION],
    ],
)
def test_invalid_cli_never_sends_or_echoes_input(monkeypatch, capsys, args):
    monkeypatch.delenv("LUMORA_DEPLOYMENT_ROOT", raising=False)
    with pytest.raises(SystemExit) as exc:
        run_cli(monkeypatch, *args)
    assert exc.value.code == 2
    assert "private" not in capsys.readouterr().err


@pytest.mark.parametrize(
    "code,identity,active",
    [(302, INSTANCE, None), (200, "c" * 32, None), (200, INSTANCE, "private")],
)
def test_cli_rejects_redirects_and_invalid_receipts(
    controller, monkeypatch, capsys, code, identity, active
):
    sent = []

    def respond(_, request):
        sent.append(request.full_url)
        body = {
            "instance_id": identity,
            "active_revision": active,
            "prepared_revision": None,
        }
        response = addinfourl(
            BytesIO(json.dumps(body).encode()),
            {"location": "/elsewhere"},
            request.full_url,
            code,
        )
        response.msg = "private"
        return response

    monkeypatch.setattr(urllib.request.HTTPHandler, "http_open", respond)
    with pytest.raises(SystemExit, match="^Deployment control failed$"):
        run_cli(monkeypatch, "usage-status", "--instance-id", INSTANCE)
    assert sent == [LOOPBACK + "/_deployment/usage-status"]
    assert capsys.readouterr().out == ""
