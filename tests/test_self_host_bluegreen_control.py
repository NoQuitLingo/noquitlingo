"""Host controller failure boundaries; actual transport is exercised by Docker E2E."""

from importlib.util import module_from_spec, spec_from_file_location
import json
from pathlib import Path
import sys

import pytest


SPEC = spec_from_file_location(
    "bluegreen_control_under_test", Path("deploy/self-host/scripts/bluegreen.py")
)
MODULE = module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


def test_candidate_identity_accepts_only_its_config_or_manifest_pin():
    config, manifest, other = ("sha256:" + char * 64 for char in "abc")
    ref = f"example/app@{manifest}"
    assert MODULE.matches_image_id(ref, config, config)
    assert MODULE.matches_image_id(ref, config, manifest)
    assert not MODULE.matches_image_id(ref, config, other)
    assert not MODULE.matches_image_id(manifest, config, manifest)


def pending(tmp_path, phase):
    controller = MODULE.BlueGreen(tmp_path, tmp_path / "runtime")
    state = {
        "phase": phase,
        "source": str(tmp_path / "releases/v1"),
        "target": str(tmp_path / "releases/v2"),
        "old_container": "old-container",
        "new_container": "new-container",
        "old_instance": "a" * 32,
        "new_instance": "b" * 32,
        "new_release": "v2",
        "new_slot": "blue",
        "route_id": "c" * 32,
        "gateway": "gateway-container",
    }
    controller.save(state)
    return controller, state


def test_switching_resume_checks_candidate_before_rewriting_routing(tmp_path):
    controller, state = pending(tmp_path, "switching")
    route = controller.routing / "upstream.conf"
    route.write_text("original healthy source\n")
    controller.control = lambda *args: {
        "instance_id": "d" * 32,
        "phase": "serving",
        "release": "v2",
    }
    with pytest.raises(
        MODULE.DeploymentError, match="Candidate boot/readiness changed"
    ):
        controller.continue_deployment()
    assert route.read_text() == "original healthy source\n"
    assert json.loads(controller.pending.read_text())["phase"] == "switching"


def test_failed_route_verification_restores_verified_source(tmp_path, monkeypatch):
    controller, state = pending(tmp_path, "switching")
    state["previous_upstream"] = "upstream lumora_backend { server app:8000; }\n"
    controller.save(state)
    controller.verify_candidate = lambda state: None
    controller.verify_route = lambda state: False
    controller.control = lambda *args: {
        "instance_id": state["old_instance"],
        "phase": "serving",
    }
    commands = []
    controller.run = lambda args, **kw: commands.append(args)
    clock = iter([0, 31])
    monkeypatch.setattr(MODULE.time, "monotonic", lambda: next(clock))
    with pytest.raises(MODULE.DeploymentError, match="Both Apps retained"):
        controller.continue_deployment()
    assert (controller.routing / "upstream.conf").read_text() == state[
        "previous_upstream"
    ]
    assert [command[-2:] for command in commands] == [
        ["nginx", "-t"],
        ["-s", "reload"],
    ] * 2
    assert json.loads(controller.pending.read_text())["phase"] == "switching"


@pytest.mark.parametrize("reason", ["restarted", "busy", "old-worker"])
def test_stopping_resume_revalidates_source_before_docker_stop(tmp_path, reason):
    controller, state = pending(tmp_path, "stopping")
    commands = []
    controller.select = lambda state: None
    controller.verify_candidate = lambda state: None
    controller.verify_route = lambda state: True
    controller.retired_workers = lambda state: (
        ["unknown-old-worker"] if reason == "old-worker" else []
    )
    controller.control = lambda *args: {
        "instance_id": "e" * 32 if reason == "restarted" else state["old_instance"],
        "can_stop": reason != "busy",
    }

    def run(arguments, **kw):
        commands.append(arguments)
        assert "stop" not in arguments
        return "true"

    controller.run = run
    with pytest.raises(
        MODULE.DeploymentError, match="Old boot or drain eligibility changed"
    ):
        controller.continue_deployment()
    assert commands == [
        ["docker", "inspect", "--format", "{{.State.Running}}", "old-container"]
    ]
    assert controller.pending.exists()


def test_drain_timeout_retains_old_container_and_new_route(tmp_path):
    controller, state = pending(tmp_path, "draining")
    controller.timeout = 0
    controller.select = lambda state: None
    controller.verify_route = lambda state: True
    controller.retired_workers = lambda state: ["old-config-replacement"]
    actions = []
    controller.control = lambda container, action="status", instance="": actions.append(
        (container, action, instance)
    )
    assert controller.continue_deployment() is False
    assert actions == [("old-container", "drain", state["old_instance"])]
    assert json.loads(controller.pending.read_text())["phase"] == "draining"


def test_running_stop_requires_current_eligibility_and_clean_exit_ack(tmp_path):
    controller, state = pending(tmp_path, "stopping")
    controller.select = lambda state: None
    controller.verify_candidate = lambda state: None
    controller.verify_route = lambda state: True
    controller.retired_workers = lambda state: []
    controller.control = lambda *args: {
        "instance_id": state["old_instance"],
        "can_stop": True,
    }
    commands = []

    def run(arguments, **kw):
        commands.append(arguments)
        if arguments[1] == "inspect":
            return "true"
        if arguments[1] == "stop":
            assert arguments == ["docker", "stop", "--time", "-1", "old-container"]
            return "old-container"
        return json.dumps({"clean_exit": False})

    controller.run = run
    with pytest.raises(
        MODULE.DeploymentError, match="clean resource-release acknowledgement"
    ):
        controller.continue_deployment()
    assert controller.pending.exists()
    assert len(commands) == 3


def test_pending_transaction_blocks_another_release_before_contacting_docker(tmp_path):
    controller, _ = pending(tmp_path, "draining")
    controller.run = lambda *args, **kwargs: pytest.fail("must not contact Docker")
    with pytest.raises(MODULE.DeploymentError, match="unfinished deployment"):
        controller.begin("source", "target", min_available_mb=1024)


def test_online_expansion_requires_all_revisions_after_the_actual_source(
    tmp_path, monkeypatch
):
    versions = tmp_path / "alembic" / "versions"
    versions.mkdir(parents=True)
    (tmp_path / "alembic.ini").write_text("[alembic]\nscript_location = alembic\n")
    for revision, parent, marker in (
        ("r1", None, ""),
        ("r2", "r1", "online_expand = True"),
        ("r3", "r2", "online_expand = 1"),
        ("r4", "r3", "online_expand = True"),
        ("side", "r1", ""),
        ("merged", ("r4", "side"), "online_expand = True"),
    ):
        (versions / f"{revision}.py").write_text(
            f"revision = {revision!r}\ndown_revision = {parent!r}\n{marker}\n"
        )
    monkeypatch.chdir(tmp_path)
    assert MODULE.unmarked_revisions("r1", "r2") == []
    assert MODULE.unmarked_revisions("r1", "r4") == ["r3"]
    assert MODULE.unmarked_revisions("r3", "r4") == []
    assert MODULE.unmarked_revisions("r3", "merged") == ["side"]


def test_online_migration_resume_rejects_unexpected_database_revision(tmp_path):
    controller, state = pending(tmp_path, "migrating")
    state["expansion"] = {"from_revision": "r1", "to_revision": "r3"}
    controller.save(state)
    controller.observed_revision = lambda release: "r2"

    def compose(release, command, *args, **kwargs):
        assert command == "ps"
        return ""

    controller.compose = compose
    with pytest.raises(MODULE.DeploymentError, match="Unexpected Alembic revision.*r2"):
        controller.continue_deployment()
    assert json.loads(controller.pending.read_text()) == state
