"""Resolve the real Compose dependency graph through both runtime entrypoints.

These checks need the Compose CLI but do not start containers or need a daemon.
"""

from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path
import shutil
import subprocess

import pytest


RUNTIME = Path("deploy/self-host").resolve()
pytestmark = pytest.mark.skipif(
    os.name == "nt" or shutil.which("docker") is None,
    reason="Run with Linux Bash and Docker Compose (no daemon required).",
)


@pytest.fixture
def runtime_host(tmp_path):
    root = tmp_path / "host"
    shared = root / "shared"
    routing = shared / "deployment"
    routing.mkdir(parents=True)
    release = root / "releases" / "v1.0.0"
    release.mkdir(parents=True)
    values = {
        "COMPOSE_PROJECT_NAME": "gateway-dependency-test",
        "USE_HTTPS": "true",
        "HTTPS_SERVER_NAME": "example.test",
        "DATA_ROOT": str(shared / "data"),
        "CACHE_ROOT": str(shared / "cache"),
        "BACKUP_ROOT": str(shared / "backups"),
        "RESOURCE_DATA_PATH": str(shared / "resources"),
        "DICTIONARY_ARTIFACTS_PATH": str(shared / "dictionary"),
    }
    (shared / ".env").write_text(
        "".join(f"{key}={value}\n" for key, value in values.items())
    )
    (shared / "runtime.env").write_text("POSTGRES_IMAGE=postgres:17-alpine\n")
    (release / "release-bootstrap.env").write_text(
        "APP_IMAGE_REF=example/app:test\n"
        "GATEWAY_IMAGE_REF=example/gateway:test\n"
        "RELEASE_VERSION=v1.0.0\n"
    )
    source = (RUNTIME / "lumora").read_text()
    library = tmp_path / "lumora-library"
    library.write_text(source.rsplit('\nmain "$@"', 1)[0] + "\n")
    return root, release, library


@pytest.mark.parametrize("slot", ["app", "blue", "green"])
@pytest.mark.parametrize("entrypoint", ["cli", "controller"])
def test_gateway_dependency_follows_active_backend(runtime_host, slot, entrypoint):
    root, release, library = runtime_host
    routing = root / "shared" / "deployment"
    (routing / "active").write_text(slot + "\n")
    # User overlays must still apply after the runtime's selected-slot overlay.
    (root / "shared" / "compose.override.yml").write_text(
        "services:\n  gateway:\n    labels:\n      operator-check: preserved\n"
    )
    if entrypoint == "cli":
        result = subprocess.run(
            [
                "bash",
                "-c",
                'source "$1"; compose_for "$2" config --format json',
                "gateway-test",
                str(library),
                str(release),
            ],
            env={
                **os.environ,
                "LUMORA_ROOT": str(root),
                "LUMORA_RUNTIME_ROOT": str(RUNTIME),
            },
            text=True,
            capture_output=True,
            timeout=30,
            check=False,
        )
        assert result.returncode == 0, result.stderr
        output = result.stdout
    else:
        spec = spec_from_file_location(
            "gateway_control", RUNTIME / "scripts/bluegreen.py"
        )
        module = module_from_spec(spec)
        spec.loader.exec_module(module)
        output = module.BlueGreen(root, RUNTIME).compose(
            release, "config", "--format", "json"
        )

    services = json.loads(output)["services"]
    dependencies = services["gateway"]["depends_on"]
    assert set(dependencies) == {slot}
    assert dependencies[slot]["condition"] == "service_healthy"
    assert not services[slot].get("profiles")
    assert services["gateway"]["labels"]["operator-check"] == "preserved"

    # Both entrypoints must mount the operator config and publisher data
    # separately, retaining the release parent across symlink switches.
    expected_mounts = {
        "/etc/nginx/sites-enabled": root / "shared" / "gateway" / "sites-enabled",
        "/usr/share/nginx/landing": root / "shared" / "landing",
    }
    mounts = {mount["target"]: mount for mount in services["gateway"]["volumes"]}
    for target, source in expected_mounts.items():
        assert mounts[target]["type"] == "bind"
        assert Path(mounts[target]["source"]) == source
        assert mounts[target]["read_only"] is True

    reachable = set()

    def visit(service):
        if service in reachable:
            return
        reachable.add(service)
        for dependency in services[service].get("depends_on", {}):
            visit(dependency)

    visit("gateway")
    assert reachable == {"gateway", slot, "postgres", "dictionary-service"}


@pytest.mark.parametrize("bind_address", ["", "127.0.0.1"])
def test_http_binding_accepts_existing_and_generated_configuration(
    runtime_host, bind_address
):
    root, release, library = runtime_host
    user_env = root / "shared" / ".env"
    with user_env.open("a", encoding="utf-8") as file:
        file.write(f"HTTP_BIND_ADDRESS={bind_address}\n")
    result = subprocess.run(
        [
            "bash",
            "-c",
            'source "$1"; compose_for "$2" config --format json',
            "gateway-test",
            str(library),
            str(release),
        ],
        env=os.environ
        | {"LUMORA_ROOT": str(root), "LUMORA_RUNTIME_ROOT": str(RUNTIME)},
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert result.returncode == 0, result.stderr
    ports = json.loads(result.stdout)["services"]["gateway"]["ports"]
    [http] = [port for port in ports if port["target"] == 80]
    assert str(http["published"]) == "80"
    assert http.get("host_ip", "") == bind_address
