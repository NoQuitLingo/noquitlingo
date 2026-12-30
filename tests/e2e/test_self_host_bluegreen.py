"""Opt-in local Docker regression: real App lifespans, PostgreSQL and Nginx.

Run with NOQUITLINGO_BLUEGREEN_TEST_APP_IMAGE pointing at a locally built App image.
The test layers current Python sources on it and never contacts a deployed host.
"""

from __future__ import annotations

import asyncio
from importlib.util import module_from_spec, spec_from_file_location
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import time
from uuid import uuid4

from alembic.config import Config
from alembic.script import ScriptDirectory
import httpx
import pytest
import websockets

REPO = Path(__file__).resolve().parents[2]
pytestmark = pytest.mark.manual

# Routes exist only in the disposable test image. All production middleware,
# lifespan recovery, content owners, storage and deployment control stay real.
TEST_APP = """
import asyncio
from pathlib import Path
import time
from fastapi import APIRouter, WebSocket
from fastapi.responses import StreamingResponse
from app.main import app
from app.services.core.deployment_runtime import current

router = APIRouter()
root = Path('/var/lib/lumoralingo/deployment-test')
root.mkdir(parents=True, exist_ok=True)

@router.get('/api/deployment-test/info')
async def info():
    return {'instance': current().id, 'release': current().release}

@router.get('/api/deployment-test/stream')
async def stream():
    identity = current().id
    async def body():
        yield f'data: {identity}\\n\\n'.encode()
        while not (root / 'stream-finish').exists():
            yield b': keepalive\\n\\n'
            await asyncio.sleep(0.1)
        yield b'data: finished\\n\\n'
    return StreamingResponse(body(), media_type='text/event-stream', headers={'X-Accel-Buffering': 'no'})

@router.get('/api/content/audiobook/deployment-test/audio')
async def download():
    async def body():
        yield b'A' * 65536
        while not (root / 'download-finish').exists():
            await asyncio.sleep(0.1)
        yield b'B' * 65536
    return StreamingResponse(body(), media_type='application/octet-stream')

@router.websocket('/api/deployment-test/socket')
async def socket(ws: WebSocket):
    identity = current().id
    await ws.accept()
    await ws.send_text(identity)
    while True:
        message = await ws.receive_text()
        if message == 'finish':
            await ws.close(code=1000)
            return
        await ws.send_text(identity + ':' + message)

@router.post('/api/deployment-test/job')
async def job():
    identity = current().id
    def native_work():
        (root / 'job-started').write_text(identity)
        while not (root / 'job-finish').exists():
            time.sleep(0.05)
        (root / 'job-completed').write_text(identity)
    async def owned():
        await asyncio.to_thread(native_work)
    asyncio.create_task(owned())
    return {'owner': identity}

app.router.routes[:0] = router.routes
"""


def load_controller():
    path = REPO / "deploy/self-host/scripts/bluegreen.py"
    spec = spec_from_file_location("bluegreen_e2e", path)
    module = module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def docker(*args, timeout=120):
    result = subprocess.run(
        ["docker", *args], capture_output=True, text=True, timeout=timeout
    )
    assert result.returncode == 0, result.stderr[-6000:]
    return result.stdout.strip()


async def wait_ready(deployment, release, slot):
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline:
        try:
            container = await asyncio.to_thread(deployment.container, release, slot)
            status = await asyncio.to_thread(deployment.control, container)
            if status["phase"] == "serving":
                return container, status
        except (deployment_error(), AssertionError):
            pass
        await asyncio.sleep(0.5)
    pytest.fail("App did not reach genuine serving readiness")


def deployment_error():
    return sys.modules["bluegreen_e2e"].DeploymentError


@pytest.mark.asyncio
async def test_gateway_cutover_keeps_streams_sockets_native_work_and_reuses_slots(
    tmp_path,
    monkeypatch,
):
    base = os.environ.get("NOQUITLINGO_BLUEGREEN_TEST_APP_IMAGE")
    if not base:
        pytest.skip("Set NOQUITLINGO_BLUEGREEN_TEST_APP_IMAGE to a local App image")
    endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}")
    for address in (endpoint, os.environ.get("DOCKER_HOST", endpoint)):
        assert address.startswith(("unix://", "npipe://")), (
            "This regression only runs against a local Docker daemon"
        )
    docker("image", "inspect", base)
    module = load_controller()
    project = "noquitlingo-bg-test-" + uuid4().hex[:10]
    app_image, gateway_image = project + "-app:local", project + "-gateway:local"
    root = tmp_path / "host"
    shared, build = root / "shared", tmp_path / "build"
    for path in (shared / "deployment", shared / "service-envs", build):
        path.mkdir(parents=True)
    source_root = REPO / "deploy/self-host"
    shutil.copytree(
        REPO / "app",
        build / "app",
        ignore=shutil.ignore_patterns("__pycache__", "*.pyc"),
    )
    shutil.copytree(
        REPO / "alembic",
        build / "alembic",
        ignore=shutil.ignore_patterns("__pycache__"),
    )
    config = Config(str(REPO / "alembic.ini"))
    config.set_main_option("script_location", str(REPO / "alembic"))
    base_revision = ScriptDirectory.from_config(config).get_current_head()
    expanded_revision = "deployment_expand_test"
    (build / "alembic/versions/deployment_expand_test.py").write_text(f"""\
from alembic import op

revision = {expanded_revision!r}
down_revision = {base_revision!r}
online_expand = True


def upgrade():
    op.execute("CREATE TABLE deployment_expansion_probe (value text NOT NULL)")


def downgrade():
    op.execute("DROP TABLE deployment_expansion_probe")
""")
    shutil.copy2(REPO / "alembic.ini", build / "alembic.ini")
    (build / "deployment_test_app.py").write_text(TEST_APP)
    # A locally retained App base may predate this pure-Python pinned dependency.
    # Keep test sources/dependencies current without rebuilding GPU/native layers.
    import pypinyin

    shutil.copytree(
        Path(pypinyin.__file__).parent,
        build / "pypinyin",
        ignore=shutil.ignore_patterns("__pycache__"),
    )
    shutil.copytree(source_root / "gateway", build / "gateway")
    (build / "Dockerfile.app").write_text(
        f"FROM {base}\nCOPY app /app/app\nCOPY alembic /app/alembic\nCOPY alembic.ini deployment_test_app.py /app/\nCOPY pypinyin /app/pypinyin\n"
    )
    (build / "Dockerfile.gateway").write_text("""FROM nginx:alpine
COPY gateway/nginx.conf /etc/nginx/nginx.conf
COPY gateway/podcast-download.conf /etc/nginx/conf.d/podcast-download.conf
COPY gateway/acme-challenge.conf /etc/nginx/includes/acme-challenge.conf
COPY gateway/server-locations.conf /etc/nginx/includes/server-locations.conf
COPY gateway/servers-http.conf /etc/nginx/templates/servers-http.conf
COPY gateway/servers-https.conf.template /etc/nginx/templates/servers-https.conf.template
COPY --chmod=755 gateway/entrypoint.sh /usr/local/bin/noquitlingo-gateway
RUN mkdir -p /usr/share/nginx/html && printf '<html>test</html>' > /usr/share/nginx/html/index.html
ENTRYPOINT ["/usr/local/bin/noquitlingo-gateway"]
""")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    (shared / ".env").write_text(
        "\n".join(
            [
                f"COMPOSE_PROJECT_NAME={project}",
                f"HTTP_PORT={port}",
                "USE_HTTPS=false",
                f"DATA_ROOT={shared.as_posix()}/data",
                f"CACHE_ROOT={shared.as_posix()}/cache",
                f"BACKUP_ROOT={shared.as_posix()}/backups",
                f"RESOURCE_DATA_PATH={shared.as_posix()}/resources",
                f"DICTIONARY_ARTIFACTS_PATH={shared.as_posix()}/dictionaries",
                "DB_USER=tester",
                "DB_PASSWORD=test-only",
                "DB_NAME=deployment",
            ]
        )
        + "\n"
    )
    (shared / "runtime.env").write_text("POSTGRES_IMAGE=postgres:17-alpine\n")
    backend_env = (
        "\n".join(
            [
                "DATABASE_URL=postgresql+asyncpg://tester:test-only@postgres:5432/deployment",
                "SECRET_KEY=deployment-test-only-secret-do-not-use",
                "DEBUG=false",
                "PODCAST_AUTO_REFRESH_ENABLED=false",
                "AUDIOBOOK_RSS_AUTO_REFRESH_ENABLED=false",
                "CONTENT_INDEX_STARTUP_PREWARM_ENABLED=false",
                "CONTENT_INDEX_SCAN_INTERVAL_SECONDS=0",
                "COMIC_PAGE_CACHE_STARTUP_CLEANUP_ENABLED=false",
                "COMIC_PAGE_CACHE_CLEANUP_INTERVAL_SECONDS=0",
                "PODCAST_ARTWORK_CACHE_STARTUP_CLEANUP_ENABLED=false",
                "PODCAST_ARTWORK_CACHE_CLEANUP_INTERVAL_SECONDS=0",
                "EXPLAIN_CACHE_AUTO_CLEANUP_ENABLED=false",
                "USAGE_ENFORCEMENT=self_hosted",
            ]
        )
        + "\n"
    )
    for name in ("app", "migrator"):
        (shared / "service-envs" / (name + ".env")).write_text(backend_env)
    # Named App/Postgres volumes exercise Linux filesystem locks even when the
    # test driver is Windows; Gateway routing is an ordinary shared bind mount.
    override = f"""x-test-app: &test-app
  volumes: !override
    - app-data:/var/lib/lumoralingo
    - resources:/app/resources:ro
  command: [uvicorn, deployment_test_app:app, --host, 0.0.0.0, --port, '8000', --no-access-log]
services:
  app: *test-app
  blue: *test-app
  green: *test-app
  postgres:
    volumes: !override
      - postgres-data:/var/lib/postgresql/data
  gateway:
    ports: !override ['127.0.0.1:{port}:80']
volumes:
  app-data:
  resources:
  postgres-data:
"""
    (shared / "compose.override.yml").write_text(override)
    module.atomic(
        shared / "deployment/upstream.conf",
        "upstream lumora_backend { server app:8000; }\n",
        mode=0o644,
    )
    deployment = module.BlueGreen(root, source_root, timeout=1, ready_timeout=120)
    deployment.environment["COMPOSE_PROJECT_NAME"] = project
    # Read Docker's actual Linux memory budget, independent of the driver OS.
    deployment.available_memory_mb = lambda: int(
        docker(
            "exec",
            postgres,
            "sh",
            "-c",
            "awk '/MemAvailable:/ {print int($2/1024)}' /proc/meminfo",
        )
    )
    if os.name == "nt":
        # Root link durability is covered by Linux host tests. Windows drivers
        # may lack the privilege to create a symlink; route selection stays real.
        deployment.select = lambda state: module.atomic(
            deployment.routing / "active", state["new_slot"] + "\n"
        )
    releases = []
    probe_task = None
    stop_probe = asyncio.Event()
    errors, seen = [], set()
    try:
        await asyncio.to_thread(
            docker,
            "build",
            "-q",
            "-f",
            str(build / "Dockerfile.app"),
            "-t",
            app_image,
            str(build),
            timeout=180,
        )
        await asyncio.to_thread(
            docker,
            "build",
            "-q",
            "-f",
            str(build / "Dockerfile.gateway"),
            "-t",
            gateway_image,
            str(build),
            timeout=120,
        )
        app_id = docker("image", "inspect", app_image, "--format", "{{.Id}}")
        gateway_id = docker("image", "inspect", gateway_image, "--format", "{{.Id}}")
        for version in ("v1.0.0", "v1.0.1", "v1.0.2", "v1.0.3"):
            release = root / "releases" / version
            release.mkdir(parents=True)
            revision = (
                base_revision if version in {"v1.0.0", "v1.0.1"} else expanded_revision
            )
            (release / "release-bootstrap.env").write_text(
                f"APP_IMAGE_REF={app_image}\nAPP_IMAGE_ID={app_id}\nGATEWAY_IMAGE_REF={gateway_image}\nGATEWAY_IMAGE_ID={gateway_id}\nRELEASE_VERSION={version}\nALEMBIC_REVISION={revision}\nPOSTGRES_MAJOR=17\n"
            )
            releases.append(release)
        await asyncio.to_thread(
            deployment.compose,
            releases[0],
            "up",
            "-d",
            "postgres",
            "dictionary-service",
        )
        await asyncio.to_thread(
            deployment.compose,
            releases[0],
            "run",
            "--rm",
            "--no-deps",
            "--entrypoint",
            "alembic",
            "migrator",
            "upgrade",
            base_revision,
        )
        await asyncio.to_thread(
            deployment.compose, releases[0], "up", "-d", "app", "gateway"
        )
        old_container, old = await wait_ready(deployment, releases[0], "app")
        gateway = deployment.container(releases[0], "gateway")
        postgres = deployment.container(releases[0], "postgres")
        master = docker(
            "exec", gateway, "sh", "-c", "awk '{print $1 \":\" $22}' /proc/1/stat"
        )
        async with httpx.AsyncClient(
            base_url=f"http://127.0.0.1:{port}", timeout=20, trust_env=False
        ) as client:

            async def probe():
                while not stop_probe.is_set():
                    try:
                        # Measure new connection availability across worker reloads.
                        # The held streams and socket below verify admitted connections.
                        response = await client.get(
                            "/api/deployment-test/info", headers={"Connection": "close"}
                        )
                        if response.status_code != 200:
                            errors.append(str(response.status_code))
                        else:
                            seen.add(response.json()["release"])
                    except Exception as exc:
                        errors.append(repr(exc))
                    await asyncio.sleep(0.15)

            probe_task = asyncio.create_task(probe())
            assert (await client.get("/_deployment/status")).status_code == 404
            assert (await client.post("/api/deployment-test/job")).json()[
                "owner"
            ] == old["instance_id"]
            async with (
                client.stream("GET", "/api/deployment-test/stream") as stream,
                client.stream(
                    "GET",
                    "/api/content/audiobook/deployment-test/audio",
                    headers={"Accept-Encoding": "identity"},
                ) as download,
            ):
                lines = stream.aiter_lines()
                assert await anext(lines) == "data: " + old["instance_id"]
                chunks = download.aiter_bytes()
                first = await anext(chunks)
                async with websockets.connect(
                    f"ws://127.0.0.1:{port}/api/deployment-test/socket",
                    ping_interval=None,
                    proxy=None,
                ) as ws:
                    assert await ws.recv() == old["instance_id"]
                    complete = await asyncio.to_thread(
                        deployment.begin, releases[0], releases[1], min_available_mb=64
                    )
                    assert complete is False
                    assert deployment.pending.is_file()
                    new = (await client.get("/api/deployment-test/info")).json()
                    assert (
                        new["release"] == "v1.0.1"
                        and new["instance"] != old["instance_id"]
                    )
                    await ws.send("still-open")
                    assert await ws.recv() == old["instance_id"] + ":still-open"
                    assert (
                        docker(
                            "inspect", "--format", "{{.State.Running}}", old_container
                        )
                        == "true"
                    )
                    await ws.send("finish")
                    await ws.wait_closed()
                    assert ws.close_code == 1000
                docker(
                    "exec",
                    old_container,
                    "touch",
                    "/var/lib/lumoralingo/deployment-test/stream-finish",
                    "/var/lib/lumoralingo/deployment-test/download-finish",
                )
                assert "data: finished" in [line async for line in lines]
                data = first + b"".join([chunk async for chunk in chunks])
                assert data == b"A" * 65536 + b"B" * 65536
            assert await asyncio.to_thread(deployment.continue_deployment) is False
            drained = deployment.control(old_container)
            assert drained["http_active"] == drained["websocket_active"] == 0
            assert drained["background_jobs"] > 0 and drained["resource_work"] > 0
            assert drained["ingress_retired"] and not drained["can_stop"]
            docker(
                "exec",
                old_container,
                "touch",
                "/var/lib/lumoralingo/deployment-test/job-finish",
            )
            deployment.timeout = 20
            assert await asyncio.to_thread(deployment.continue_deployment) is True
            assert (
                docker("inspect", "--format", "{{.State.Running}}", old_container)
                == "false"
            )
            compose = deployment.compose

            def lose_migration_response(release, *args, **kwargs):
                result = compose(release, *args, **kwargs)
                if args[-4:] == ("migrator", "alembic", "upgrade", expanded_revision):
                    raise module.DeploymentError(
                        "injected interruption after migration commit"
                    )
                return result

            with monkeypatch.context() as faults:
                faults.setattr(deployment, "compose", lose_migration_response)
                with pytest.raises(
                    module.DeploymentError, match="after migration commit"
                ):
                    await asyncio.to_thread(
                        deployment.begin, releases[1], releases[2], min_available_mb=64
                    )
            state = json.loads(deployment.pending.read_text())
            assert state["phase"] == "migrating"
            assert state["expansion"]["from_revision"] == base_revision
            assert state["expansion"]["to_revision"] == expanded_revision
            assert not list((shared / "backups").glob("*.sql.gz"))
            assert deployment.observed_revision(releases[1]) == expanded_revision
            assert deployment.compatible_revision(releases[1], expanded_revision)
            assert (await client.get("/api/deployment-test/info")).json()[
                "release"
            ] == "v1.0.1"

            run = deployment.run

            def fail_candidate_start(arguments, **kwargs):
                if arguments[:2] == ["docker", "start"]:
                    raise module.DeploymentError("injected startup failure")
                return run(arguments, **kwargs)

            with monkeypatch.context() as faults:
                faults.setattr(deployment, "run", fail_candidate_start)
                with pytest.raises(module.DeploymentError, match="startup failure"):
                    await asyncio.to_thread(deployment.continue_deployment)
            assert (await client.get("/api/deployment-test/info")).json()[
                "release"
            ] == "v1.0.1"
            assert await asyncio.to_thread(deployment.continue_deployment) is True
            seen.add((await client.get("/api/deployment-test/info")).json()["release"])

            def sql(statement):
                return docker(
                    "exec",
                    postgres,
                    "psql",
                    "-U",
                    "tester",
                    "-d",
                    "deployment",
                    "-Atqc",
                    statement,
                )

            sql("INSERT INTO deployment_expansion_probe VALUES ('candidate write')")
            assert await asyncio.to_thread(
                deployment.begin, releases[2], releases[1], min_available_mb=64
            )
            assert (await client.get("/api/deployment-test/info")).json()[
                "release"
            ] == "v1.0.1"
            assert deployment.compatible_revision(releases[1], expanded_revision)
            assert deployment.schema_release(expanded_revision) == releases[2].resolve()
            assert sql("SELECT version_num FROM alembic_version") == expanded_revision
            assert (
                sql("SELECT value FROM deployment_expansion_probe") == "candidate write"
            )
            assert await asyncio.to_thread(
                deployment.begin, releases[1], releases[3], min_available_mb=64
            )
            seen.add((await client.get("/api/deployment-test/info")).json()["release"])

            final_slot = (deployment.routing / "active").read_text().strip()
            final_container = deployment.container(releases[-1], final_slot)
            completed_owner = docker(
                "exec",
                final_container,
                "cat",
                "/var/lib/lumoralingo/deployment-test/job-completed",
            )
            assert completed_owner == old["instance_id"]
            stop_probe.set()
            await probe_task
            assert errors == [], errors
            assert {"v1.0.0", "v1.0.1", "v1.0.2", "v1.0.3"} <= seen
            assert deployment.container(releases[-1], "gateway") == gateway
            assert deployment.container(releases[-1], "postgres") == postgres
            assert (
                docker(
                    "exec",
                    gateway,
                    "sh",
                    "-c",
                    "awk '{print $1 \":\" $22}' /proc/1/stat",
                )
                == master
            )
            before_restart = deployment.control(final_container)["instance_id"]
            docker("restart", final_container)
            _, restarted = await wait_ready(deployment, releases[-1], final_slot)
            assert restarted["instance_id"] != before_restart

            # Allocate the replacement before stopping the original so Docker
            # cannot recycle its IP. The slot name and Gateway workers stay put.
            workers = set(deployment.workers(gateway))
            replacement = docker(
                "run",
                "-d",
                "--network",
                f"{project}_default",
                "--network-alias",
                final_slot,
                "--entrypoint",
                "sh",
                app_image,
                "-c",
                "mkdir /tmp/probe && cd /tmp/probe && printf moved > readyz && "
                "exec python -m http.server 8000",
            )
            try:
                docker("stop", "--time", "-1", final_container)
                deadline = time.monotonic() + 15
                while time.monotonic() < deadline:
                    try:
                        response = await client.get("/health", timeout=2)
                        if response.status_code == 200 and response.text == "moved":
                            break
                    except httpx.TimeoutException:
                        pass  # A request already trying the old IP can time out.
                    await asyncio.sleep(0.25)
                else:
                    pytest.fail("Gateway kept the retired container address")
                assert workers and set(deployment.workers(gateway)) == workers
            finally:
                docker("rm", "-f", replacement)
    finally:
        stop_probe.set()
        if probe_task:
            await probe_task
        if releases:
            if sys.exc_info()[0] is not None:
                try:
                    print(
                        await asyncio.to_thread(
                            deployment.compose,
                            releases[0],
                            "logs",
                            "--tail",
                            "100",
                            "app",
                            "blue",
                            "green",
                            "gateway",
                        )
                    )
                except Exception:
                    pass
            try:
                await asyncio.to_thread(
                    deployment.compose,
                    releases[0],
                    "--profile",
                    "*",
                    "down",
                    "--volumes",
                    "--remove-orphans",
                )
            except Exception:
                pass
        for image in (app_image, gateway_image):
            subprocess.run(
                ["docker", "image", "rm", image], capture_output=True, timeout=30
            )
