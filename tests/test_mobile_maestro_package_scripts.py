"""Compact wiring/environment checks; UI assertions belong to native journeys."""

import json
import re
from collections import Counter
from pathlib import Path

import yaml

REPO_ROOT = Path(__file__).resolve().parents[1]
MOBILE_ROOT = REPO_ROOT / "apps/mobile"
MAESTRO_ROOT = MOBILE_ROOT / "maestro"
BUNDLES = {
    "anonymous": "test:e2e:anonymous-regression",
    "authenticated": "test:e2e:authenticated-regression",
    "seeded": "test:e2e:seeded-regression",
    "mutation": "test:e2e:mutation-regression",
}


def _scripts(root: Path) -> dict[str, str]:
    return json.loads((root / "package.json").read_text(encoding="utf-8"))["scripts"]


def _flow_paths(command: str) -> list[Path]:
    return [
        MOBILE_ROOT / name for name in re.findall(r"maestro/[^\s&]+\.yaml", command)
    ]


def _commands(path: Path) -> list[dict]:
    documents = list(yaml.safe_load_all(path.read_text(encoding="utf-8")))
    assert len(documents) == 2 and isinstance(documents[1], list), path
    return documents[1]


def _walk(value):
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from _walk(child)
    elif isinstance(value, list):
        for child in value:
            yield from _walk(child)


def test_entrypoints_and_nested_flow_references_exist():
    scripts = _scripts(MOBILE_ROOT)
    for name, command in scripts.items():
        if name == "test:e2e" or name.startswith("test:e2e:"):
            flows = _flow_paths(command)
            if name == "test:e2e:cache":
                assert "scripts/cache-first-paint.e2e.mjs" in command
                assert (MOBILE_ROOT / "scripts/cache-first-paint.e2e.mjs").is_file()
                continue  # Node/Argent owns input and startup, not Maestro.
            assert flows, name
            assert all(path.is_file() for path in flows), name
    for path in MAESTRO_ROOT.rglob("*.yaml"):
        for node in _walk(_commands(path)):
            flow = node.get("runFlow")
            target = (
                flow
                if isinstance(flow, str)
                else flow.get("file")
                if isinstance(flow, dict)
                else None
            )
            if target:
                assert (path.parent / target).is_file(), (path, target)


def test_each_top_level_flow_has_one_environment_owner():
    scripts = _scripts(MOBILE_ROOT)
    ownership = Counter(
        path for name in BUNDLES.values() for path in _flow_paths(scripts[name])
    )
    assert set(ownership) == set(MAESTRO_ROOT.glob("*.yaml"))
    assert all(count == 1 for count in ownership.values()), ownership
    for tier, name in BUNDLES.items():
        command = scripts[name]
        assert ("tcp:8000" in command) == (tier != "anonymous"), tier
        for path in _flow_paths(command):
            text = path.read_text(encoding="utf-8")
            assert ("flows/login-dev-admin.yaml" in text) == (tier != "anonymous"), path
    default = scripts["test:e2e"]
    anonymous = set(_flow_paths(scripts[BUNDLES["anonymous"]]))
    assert set(_flow_paths(default)) <= anonymous
    assert "tcp:8000" not in default
    for path in _flow_paths(default):
        assert not any("clearState" in node for node in _walk(_commands(path))), path


def test_startup_and_credentials_have_single_scoped_owners():
    startup = _commands(MAESTRO_ROOT / "flows/open-dev-client.yaml")
    assert "stopApp" in startup
    assert sum("openLink" in node for node in startup if isinstance(node, dict)) == 1
    assert not any("clearState" in node for node in _walk(startup))
    launches = [
        node["runFlow"]
        for node in startup
        if isinstance(node, dict)
        and isinstance(node.get("runFlow"), dict)
        and "launchApp" in node["runFlow"].get("commands", [])
    ]
    assert launches and all(flow["when"]["platform"] == "Android" for flow in launches)
    for path in MAESTRO_ROOT.glob("*.yaml"):
        commands = _commands(path)
        assert {"runFlow": "flows/open-dev-client.yaml"} in commands, path
        text = path.read_text(encoding="utf-8")
        assert "expo-development-client" not in text
        assert "maestroLogin=dev-admin" not in text
        assert "admin@test.com" not in text
        if path.name.startswith("authenticated"):
            assert "clearState" in commands, path
            assert {"runFlow": "flows/login-dev-admin.yaml"} in commands, path
    live = _commands(MAESTRO_ROOT / "flows/authenticated-live-library-smoke.yaml")
    assert not any("clearState" in node or "inputText" in node for node in _walk(live))
    assert not any("login-dev-admin" in str(node) for node in live)


def test_mutation_lifecycle_is_owned_by_the_isolated_python_wrapper():
    root_scripts = _scripts(REPO_ROOT)
    owner = root_scripts["test:mobile:learning-mutation-e2e"]
    assert "uv run python scripts/run_mobile_learning_mutation_e2e.py" in owner
    assert (REPO_ROOT / "scripts/run_mobile_learning_mutation_e2e.py").is_file()
    mobile_scripts = _scripts(MOBILE_ROOT)
    mutation_flows = _flow_paths(mobile_scripts[BUNDLES["mutation"]])
    assert mutation_flows
    assert set(mutation_flows) == set(
        _flow_paths(mobile_scripts["test:e2e:learning-mutation"])
    )
    for path in mutation_flows:
        assert not any("inputText" in node for node in _walk(_commands(path)))
    for name in [BUNDLES["mutation"], "test:e2e:learning-mutation"]:
        assert "maestro:prepare-device" not in mobile_scripts[name]
        assert "ime set" not in mobile_scripts[name]
    # Direct Mobile aliases are internal execution steps of the wrapper, not
    # acceptance entry points. Lifecycle behavior is tested in the harness suite.
    for name, command in root_scripts.items():
        if "mutation" in name and name.startswith("test:mobile:"):
            assert "run_mobile_learning_mutation_e2e.py" in command
            assert "maestro test" not in command
