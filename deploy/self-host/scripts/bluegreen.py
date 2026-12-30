#!/usr/bin/env python3
"""Host-side single-Gateway backend cutover. Called under noquitlingo's lifecycle lock."""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from uuid import uuid4


class DeploymentError(RuntimeError):
    pass


class UnmarkedExpansion(DeploymentError):
    pass


def unmarked_revisions(source, target):
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    scripts = ScriptDirectory.from_config(Config("alembic.ini"))
    for name in (source, target):
        revision = scripts.get_revision(name)
        if revision is None or revision.revision != name:
            raise DeploymentError(f"Expected an exact Alembic revision: {name}")
    # Assert ancestry first. Alembic upgrade also visits pending side branches.
    if next(scripts.iterate_revisions(target, source), None) is None:
        raise DeploymentError(f"No upgrade path from {source} to {target}")
    return [
        revision.revision
        for revision in scripts.iterate_revisions(target, source, implicit_base=True)
        if getattr(revision.module, "online_expand", None) is not True
    ]


def read_env(path):
    values = {}
    if path.is_file():
        for line in path.read_text().splitlines():
            line = line.strip().removeprefix("export ")
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            values[key.strip()] = value.strip().strip("\"'")
    return values


def gateway_probe(env):
    https = env.get("USE_HTTPS", "false").lower()
    if https == "false":
        return ["http://gateway/readyz"]
    if https != "true":
        raise DeploymentError("USE_HTTPS must be true or false.")

    # Use the App authority for Host, SNI and certificate verification, but
    # never send a cutover probe through public DNS, a CDN or another host.
    origin = env.get("AUTH_SOCIAL_PUBLIC_ORIGIN") or env.get(
        "AUTH_SOCIAL_NATIVE_PUBLIC_ORIGIN"
    )
    guided = env.get("NOQUITLINGO_GUIDED_MODE") in {"automatic", "certificate"}
    # Unguided installations without a public origin may use a private CA.
    # Never downgrade a failed public certificate check to that mode.
    strict = bool(origin) or guided
    if not origin:
        authority = env.get("NOQUITLINGO_GUIDED_AUTHORITY") if guided else None
        if not authority:
            host = env.get("HTTPS_SERVER_NAME", "")
            authority = f"{host}:{env.get('HTTPS_PORT') or '443'}"
        origin = f"https://{authority}"
    match = re.fullmatch(
        r"https://([A-Za-z0-9][A-Za-z0-9.-]*)(?::([1-9][0-9]{0,4}))?/?", origin
    )
    if not match or int(match[2] or "443") > 65535:
        raise DeploymentError("Invalid HTTPS Gateway probe authority.")
    host, port = match[1], match[2] or "443"
    authority = host if port == "443" else f"{host}:{port}"
    return [
        *([] if strict else ["--insecure"]),
        "--connect-to",
        f"{host}:{port}:gateway:443",
        f"https://{authority}/readyz",
    ]


def matches_image_id(ref, expected, actual):
    # The containerd store reports an OCI manifest ID instead of a config ID.
    _, separator, pin = ref.rpartition("@")
    return bool(actual) and (
        actual == expected
        or (
            separator == "@"
            and actual == pin
            and re.fullmatch(r"sha256:[0-9a-f]{64}", pin)
        )
    )


def atomic(path, text, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    with os.fdopen(fd, "w") as stream:
        stream.write(text)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, path)
    if os.name == "posix":
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)


class BlueGreen:
    def __init__(self, root, runtime, *, timeout=300, ready_timeout=180):
        self.root, self.runtime = Path(root), Path(runtime)
        self.shared = self.root / "shared"
        self.routing = self.shared / "deployment"
        self.pending = self.routing / "pending.json"
        self.expansion = self.routing / "expansion.json"
        self.timeout, self.ready_timeout = timeout, ready_timeout
        self.environment = os.environ | {
            "LUMORA_SHARED_ROOT": str(self.shared),
            "LUMORA_SERVICE_ENV_ROOT": str(self.shared / "service-envs"),
            "LUMORA_MAINTENANCE_ROOT": str(self.shared / "maintenance"),
            "LUMORA_ROUTING_ROOT": str(self.routing),
            "LUMORA_PGBACKREST_ROOT": str(self.shared / "pgbackrest"),
        }

    def run(self, arguments, *, timeout=120, env=None):
        result = subprocess.run(
            arguments,
            env=self.environment if env is None else self.environment | env,
            text=True,
            capture_output=True,
            timeout=timeout,
        )
        if result.returncode:
            # Never render expanded Compose configuration or backend environment.
            raise DeploymentError(
                f"Command failed ({result.returncode}): {' '.join(arguments[:3])}\n{result.stderr[-2000:]}"
            )
        return result.stdout.strip()

    def compose(self, release, *arguments, timeout=120):
        command = ["docker", "compose", "--project-directory", str(self.runtime)]
        user_env = read_env(self.shared / ".env")
        guided = user_env.get("NOQUITLINGO_GUIDED_MODE") in {
            "automatic",
            "certificate",
            "proxy",
        }
        env = None
        if guided:
            # The same saved bindings take precedence over shell values in noquitlingo.
            try:
                command += ["--project-name", user_env["COMPOSE_PROJECT_NAME"]]
                env = {
                    key: user_env[key]
                    for key in (
                        "NOQUITLINGO_GUIDED_PUBLISH",
                        "NOQUITLINGO_GUIDED_AUTHORITY",
                        "HTTPS_PORT",
                        "HTTPS_SERVER_NAME",
                        "TLS_CERTS_PATH",
                        "TLS_CERTIFICATE_FILE",
                        "TLS_PRIVATE_KEY_FILE",
                    )
                }
            except KeyError as exc:
                raise DeploymentError(
                    f"Missing guided configuration: {exc.args[0]}."
                ) from None
        for path in [
            self.shared / ".env",
            Path(release) / "release-bootstrap.env",
            self.shared / "runtime.env",
            self.routing / "slots.env",
        ]:
            if path.is_file():
                command += ["--env-file", str(path)]
        files = [self.runtime / "compose.yml", self.runtime / "compose.rolling.yml"]
        if user_env.get("USE_HTTPS", "false").lower() == "true":
            files += [self.runtime / "compose.https.yml"]
        if guided:
            files += [self.runtime / "compose.guided.yml"]
        if read_env(self.shared / "runtime.env").get("PGBACKREST_ENABLED") == "true":
            files += [self.runtime / "compose.pgbackrest.yml"]
        active = self.routing / "active"
        slot = active.read_text().strip() if active.is_file() else "app"
        if slot not in {"app", "blue", "green"}:
            raise DeploymentError("Invalid active backend slot.")
        if slot != "app":
            files += [self.runtime / f"compose.gateway-{slot}.yml"]
        if (self.shared / "compose.override.yml").is_file():
            files += [self.shared / "compose.override.yml"]
        for path in files:
            command += ["-f", str(path)]
        return self.run(command + list(arguments), timeout=timeout, env=env)

    def observed_revision(self, release):
        return self.compose(
            release,
            "exec",
            "-T",
            "postgres",
            "sh",
            "-c",
            'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" '
            '-Atqc "SELECT version_num FROM alembic_version"',
        )

    def compatible_revision(self, release, revision):
        release = Path(release).resolve()
        identity = read_env(release / "release-bootstrap.env")
        evidence = []
        if self.expansion.is_file():
            evidence.append(json.loads(self.expansion.read_text()))
        if self.pending.is_file():
            pending = json.loads(self.pending.read_text())
            # The live revision can reach the recorded target before the phase advances.
            if expansion := pending.get("expansion"):
                evidence.append(expansion)
        return any(
            record["source"] == str(release)
            and record["source_image"] == identity["APP_IMAGE_ID"]
            and record["to_revision"] == revision
            for record in evidence
        )

    def schema_release(self, revision):
        if self.expansion.is_file():
            expansion = json.loads(self.expansion.read_text())
            if expansion["to_revision"] == revision and expansion.get("target"):
                target = Path(expansion["target"]).resolve()
                if target.parent == (self.root / "releases").resolve() and (
                    read_env(target / "release-bootstrap.env").get("ALEMBIC_REVISION")
                    == revision
                ):
                    return target
        return None

    def container(self, release, slot):
        identity = self.compose(release, "ps", "--all", "--quiet", slot)
        if not re.fullmatch(r"[a-f0-9]{12,64}", identity):
            raise DeploymentError(f"Expected exactly one container for {slot}")
        return identity

    def control(self, container, action="status", instance=""):
        command = [
            "docker",
            "exec",
            container,
            "python",
            "-m",
            "app.services.core.deployment_control",
            action,
        ]
        if instance:
            command += ["--instance-id", instance]
        return json.loads(
            self.run(command, timeout=330 if action == "prepare-overlap" else 45)
        )

    def save(self, state):
        atomic(self.pending, json.dumps(state, indent=2) + "\n")

    def workers(self, gateway):
        # PID plus kernel start ticks avoids mistaking PID reuse for a survivor.
        script = "for p in $(ps -o pid,args | awk '/nginx: worker process/ && !/awk/ {print $1}'); do test ! -r /proc/$p/stat || awk '{print $1 \":\" $22}' /proc/$p/stat; done"
        return self.run(["docker", "exec", gateway, "sh", "-c", script]).splitlines()

    def retired_workers(self, state):
        # Each successful route configuration creates a fresh Unix listener.
        # New workers inherit that socket; old or gracefully exiting workers do
        # not retain it. This also detects old-config replacements spawned after
        # a PID snapshot and survives unrelated Gateway reloads during drainage.
        path = "/etc/nginx/runtime/deployment-" + state["route_id"] + ".sock"
        script = """inode=$(awk -v path="$1" '$8 == path {print $7}' /proc/net/unix | tail -n 1)
[ -n "$inode" ] || exit 1
for p in $(ps -o pid,args | awk '/nginx: worker process/ && !/awk/ {print $1}'); do
  [ -r /proc/$p/stat ] || continue
  if ! ls -l /proc/$p/fd 2>/dev/null | grep -Fq "socket:[$inode]"; then
    awk '{print $1 ":" $22}' /proc/$p/stat
  fi
done"""
        # Nginx workers drop privileges and are not ptrace-readable by root in
        # ordinary Docker capabilities; inspect FDs as their own Unix user.
        return self.run(
            [
                "docker",
                "exec",
                "--user",
                "nginx",
                state["gateway"],
                "sh",
                "-c",
                script,
                "deployment-workers",
                path,
            ]
        ).splitlines()

    def verify_candidate(self, state):
        candidate = self.control(state["new_container"])
        if (
            candidate["instance_id"] != state["new_instance"]
            or candidate["phase"] != "serving"
            or candidate["release"] != state["new_release"]
            or candidate["slot"] != state["new_slot"]
        ):
            raise DeploymentError(
                "Candidate boot/readiness changed; automatic cutover is blocked"
            )
        self.run(
            [
                "docker",
                "exec",
                state["new_container"],
                "curl",
                "-fsS",
                "--max-time",
                "5",
                "http://127.0.0.1:8000/readyz",
            ]
        )

    def verify_route(self, state):
        headers = self.run(
            [
                "docker",
                "exec",
                state["new_container"],
                "curl",
                "--disable",
                "--noproxy",
                "*",
                "-fsS",
                "--max-time",
                "5",
                "-H",
                "Connection: close",
                "-D",
                "-",
                "-o",
                "/dev/null",
                *gateway_probe(read_env(self.shared / ".env")),
            ]
        )
        lines = headers.strip().splitlines()
        if (
            not lines
            or "" in lines
            or not re.fullmatch(r"HTTP/\S+ 200(?: .*)?", lines[0])
        ):
            return False
        return [
            line.partition(":")[2].strip()
            for line in lines[1:]
            if line.lower().startswith("x-noquitlingo-instance:")
        ] == [state["new_instance"]]

    def available_memory_mb(self):
        available = re.search(
            r"^MemAvailable:\s+(\d+) kB$", Path("/proc/meminfo").read_text(), re.M
        )
        return int(available[1]) // 1024 if available else 0

    def shared_mounts(self, container):
        mounts = json.loads(
            self.run(["docker", "inspect", "--format", "{{json .Mounts}}", container])
        )
        return {
            mount["Destination"]: (mount["Type"], mount["Source"], mount["RW"])
            for mount in mounts
            if mount["Destination"].startswith(
                ("/var/lib/lumoralingo", "/app/resources")
            )
        }

    def begin(self, source, target, *, min_available_mb):
        if self.pending.exists():
            raise DeploymentError(
                "An unfinished deployment exists; run noquitlingo drain."
            )
        source, target = Path(source).resolve(), Path(target).resolve()
        for release in (source, target):
            if release.parent != (self.root / "releases").resolve():
                raise DeploymentError(
                    "Release is outside the managed releases directory"
                )
        old, new = (
            read_env(path / "release-bootstrap.env") for path in (source, target)
        )
        for key in ("POSTGRES_MAJOR", "GATEWAY_IMAGE_ID"):
            if old[key] != new[key]:
                raise DeploymentError(
                    f"Blue/green requires unchanged {key}; use the maintenance path."
                )
        actual_revision = self.observed_revision(source)
        if actual_revision != old["ALEMBIC_REVISION"] and not self.compatible_revision(
            source, actual_revision
        ):
            raise DeploymentError(
                f"Source Release is unverified at Alembic revision {actual_revision}"
            )
        target_revision = new["ALEMBIC_REVISION"]
        expansion = None
        if actual_revision != target_revision and not self.compatible_revision(
            target, actual_revision
        ):
            missing = json.loads(
                self.run(
                    [
                        "docker",
                        "run",
                        "--rm",
                        "--pull=never",
                        "--network",
                        "none",
                        "-v",
                        f"{self.runtime / 'scripts/bluegreen.py'}:/runtime/bluegreen.py:ro",
                        "--entrypoint",
                        "python",
                        new["APP_IMAGE_ID"],
                        "/runtime/bluegreen.py",
                        "--check-expansion",
                        actual_revision,
                        target_revision,
                    ]
                )
            )
            if missing:
                raise UnmarkedExpansion(
                    "Blue/green requires online_expand = True on every migration. "
                    f"Unmarked revisions: {', '.join(missing)}."
                )
            expansion = {
                "source": str(source),
                "source_image": old["APP_IMAGE_ID"],
                "target": str(target),
                "from_revision": actual_revision,
                "to_revision": target_revision,
            }
        active = self.routing / "active"
        old_slot = active.read_text().strip() if active.exists() else "app"
        if old_slot not in {"app", "blue", "green"}:
            raise DeploymentError("Invalid active slot")
        new_slot = "green" if old_slot == "blue" else "blue"
        old_container = self.container(source, old_slot)
        status = self.control(old_container)
        if (
            status["protocol"] != 1
            or status["phase"] != "serving"
            or status["release"] != old["RELEASE_VERSION"]
        ):
            raise DeploymentError(
                "Source is not a healthy protocol-1 Release; adopt the baseline with maintenance first."
            )
        candidate_id = self.run(
            ["docker", "image", "inspect", "--format", "{{.Id}}", new["APP_IMAGE_REF"]]
        )
        if not matches_image_id(
            new["APP_IMAGE_REF"], new["APP_IMAGE_ID"], candidate_id
        ):
            raise DeploymentError("Candidate image differs from the target Release")
        protocol = self.run(
            [
                "docker",
                "run",
                "--rm",
                "--network",
                "none",
                "--pull=never",
                "--entrypoint",
                "python",
                candidate_id,
                "-m",
                "app.services.core.deployment_control",
                "protocol",
            ]
        )
        if protocol != "1":
            raise DeploymentError("Candidate does not implement deployment protocol 1")
        if self.available_memory_mb() < min_available_mb:
            raise DeploymentError(
                f"Blue/green requires at least {min_available_mb} MiB MemAvailable; active App remains serving."
            )
        if not matches_image_id(
            old["APP_IMAGE_REF"],
            old["APP_IMAGE_ID"],
            self.run(["docker", "inspect", "--format", "{{.Image}}", old_container]),
        ):
            raise DeploymentError("Running App image differs from the source Release")
        gateway = self.container(source, "gateway")
        if not matches_image_id(
            old["GATEWAY_IMAGE_REF"],
            old["GATEWAY_IMAGE_ID"],
            self.run(["docker", "inspect", "--format", "{{.Image}}", gateway]),
        ):
            raise DeploymentError("Running Gateway image differs from the Release")
        state = {
            "version": 1,
            "phase": "preparing",
            "source": str(source),
            "target": str(target),
            "old_slot": old_slot,
            "new_slot": new_slot,
            "old_container": old_container,
            "old_instance": status["instance_id"],
            "gateway": gateway,
            "new_release": new["RELEASE_VERSION"],
            "new_image": new["APP_IMAGE_ID"],
        }
        if expansion:
            state.update(phase="migrating", expansion=expansion)
        self.save(state)
        return self.continue_deployment()

    def continue_expansion(self, state):
        source, target = state["source"], state["target"]
        expansion = state["expansion"]
        if self.compose(
            source,
            "ps",
            "--all",
            "--status",
            "running",
            "--quiet",
            "migrator",
            "db-admin",
        ):
            raise DeploymentError(
                "A migration or database administration container is still running"
            )
        actual = self.observed_revision(source)
        if actual == expansion["from_revision"]:
            if (self.shared / "maintenance/enabled").exists():
                raise DeploymentError(
                    "Online migration requires ingress outside maintenance"
                )
            old = self.control(state["old_container"])
            if old["instance_id"] != state["old_instance"] or old["phase"] != "serving":
                raise DeploymentError(
                    "Source boot changed; automatic migration is blocked"
                )
            app_ref = self.compose(target, "config", "--images", "migrator")
            candidate = read_env(Path(target) / "release-bootstrap.env")
            if not app_ref or not matches_image_id(
                candidate["APP_IMAGE_REF"],
                state["new_image"],
                self.run(
                    ["docker", "image", "inspect", "--format", "{{.Id}}", app_ref]
                ),
            ):
                raise DeploymentError(
                    "Migrator image differs from the reviewed candidate image"
                )
            print(
                f"Expanding Alembic schema {actual} -> {expansion['to_revision']} with the source App serving.",
                flush=True,
            )
            self.compose(
                target,
                "run",
                "--rm",
                "--no-deps",
                "migrator",
                "alembic",
                "upgrade",
                expansion["to_revision"],
                timeout=1800,
            )
            actual = self.observed_revision(source)
        if actual != expansion["to_revision"]:
            raise DeploymentError(
                f"Unexpected Alembic revision during online migration: {actual}"
            )
        atomic(self.expansion, json.dumps(expansion) + "\n")
        state["phase"] = "preparing"
        self.save(state)

    def select(self, state):
        for name, target in (
            ("previous", state["source"]),
            ("current", state["target"]),
        ):
            temporary = self.root / ("." + name + ".rolling")
            temporary.unlink(missing_ok=True)
            temporary.symlink_to("releases/" + Path(target).name)
            os.replace(temporary, self.root / name)
        atomic(self.routing / "active", state["new_slot"] + "\n")
        if os.name == "posix":
            directory = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)

    def continue_deployment(self):
        if not self.pending.exists():
            print("No backend deployment is pending.")
            return True
        state = json.loads(self.pending.read_text())
        if state["phase"] == "migrating":
            self.continue_expansion(state)
        elif state.get("expansion") and state["phase"] in {"preparing", "switching"}:
            actual = self.observed_revision(state["source"])
            if actual != state["expansion"]["to_revision"]:
                raise DeploymentError(
                    f"Alembic revision changed after online migration: {actual}"
                )
        if state["phase"] == "preparing":
            self.control(
                state["old_container"], "prepare-overlap", state["old_instance"]
            )
            candidate_release = read_env(
                Path(state["target"]) / "release-bootstrap.env"
            )
            slots = read_env(self.routing / "slots.env")
            prefix = "LUMORA_" + state["new_slot"].upper() + "_"
            slots.update(
                {
                    prefix + "IMAGE_REF": candidate_release["APP_IMAGE_REF"],
                    prefix + "RELEASE": candidate_release["RELEASE_VERSION"],
                    prefix + "PREDECESSOR": state["old_instance"],
                }
            )
            atomic(
                self.routing / "slots.env",
                "".join(f"{key}={value}\n" for key, value in sorted(slots.items())),
            )
            existing = self.compose(
                state["target"], "ps", "--all", "--quiet", state["new_slot"]
            )
            if existing:
                running = self.run(
                    ["docker", "inspect", "--format", "{{.State.Running}}", existing]
                )
                if running == "false":
                    # A retired slot can be reused. Removing its stopped container
                    # does not remove volumes or its clean/unclean boot record.
                    self.run(["docker", "rm", existing])
                elif not matches_image_id(
                    candidate_release["APP_IMAGE_REF"],
                    state["new_image"],
                    self.run(["docker", "inspect", "--format", "{{.Image}}", existing]),
                ):
                    raise DeploymentError(
                        "Inactive slot is unexpectedly running a different image; it was retained"
                    )
            self.compose(
                state["target"],
                "up",
                "--no-start",
                "--no-build",
                "--no-deps",
                "--no-recreate",
                state["new_slot"],
            )
            state["new_container"] = self.container(state["target"], state["new_slot"])
            if not matches_image_id(
                candidate_release["APP_IMAGE_REF"],
                state["new_image"],
                self.run(
                    [
                        "docker",
                        "inspect",
                        "--format",
                        "{{.Image}}",
                        state["new_container"],
                    ]
                ),
            ):
                raise DeploymentError(
                    "Inactive slot has an unexpected image; inspect it before retrying"
                )
            shared = self.shared_mounts(state["old_container"])
            if not shared or shared != self.shared_mounts(state["new_container"]):
                raise DeploymentError(
                    "Candidate does not share the source App's exact persistent mounts; it was not started"
                )
            self.run(["docker", "start", state["new_container"]])
            deadline = time.monotonic() + self.ready_timeout
            while True:
                try:
                    candidate = self.control(state["new_container"])
                    ready = self.run(
                        [
                            "docker",
                            "exec",
                            state["new_container"],
                            "curl",
                            "-fsS",
                            "--max-time",
                            "5",
                            "http://127.0.0.1:8000/readyz",
                        ]
                    )
                    if (
                        candidate["phase"] == "serving"
                        and candidate["slot"] == state["new_slot"]
                        and candidate["release"] == state["new_release"]
                        and json.loads(ready)["db_connected"]
                    ):
                        break
                except (DeploymentError, json.JSONDecodeError):
                    pass
                if time.monotonic() >= deadline:
                    raise DeploymentError(
                        "Candidate is not ready; source traffic is unchanged. Inspect logs, then noquitlingo drain."
                    )
                time.sleep(1)
            state["new_instance"] = candidate["instance_id"]
            state["route_id"] = uuid4().hex
            state["previous_upstream"] = (self.routing / "upstream.conf").read_text()
            state["workers"] = self.workers(state["gateway"])
            if not state["workers"]:
                raise DeploymentError("Cannot identify the Gateway worker generation")
            state["phase"] = "switching"
            self.save(state)
        if state["phase"] == "switching":
            self.verify_candidate(state)
            # A malformed probe authority must not change a working route.
            gateway_probe(read_env(self.shared / ".env"))
            slot = state["new_slot"]
            if slot not in {"blue", "green"}:
                raise DeploymentError("Invalid candidate backend slot.")
            atomic(
                self.routing / "upstream.conf",
                (
                    f"upstream lumora_backend {{ zone lumora_{slot} 1m; "
                    "resolver 127.0.0.11 valid=2s ipv6=off; resolver_timeout 2s; "
                    f"server {slot}:8000 resolve; }}\n"
                    f"server {{ listen unix:/etc/nginx/runtime/deployment-{state['route_id']}.sock; return 204; }}\n"
                ),
                mode=0o644,
            )
            self.run(["docker", "exec", state["gateway"], "nginx", "-t"])
            self.run(["docker", "exec", state["gateway"], "nginx", "-s", "reload"])
            deadline = time.monotonic() + 30
            while True:
                try:
                    if self.verify_route(state):
                        break
                except DeploymentError:
                    pass
                if time.monotonic() >= deadline:
                    source = self.control(state["old_container"])
                    if (
                        source["instance_id"] == state["old_instance"]
                        and source["phase"] == "serving"
                    ):
                        atomic(
                            self.routing / "upstream.conf",
                            state["previous_upstream"],
                            mode=0o644,
                        )
                        self.run(["docker", "exec", state["gateway"], "nginx", "-t"])
                        self.run(
                            [
                                "docker",
                                "exec",
                                state["gateway"],
                                "nginx",
                                "-s",
                                "reload",
                            ]
                        )
                    raise DeploymentError(
                        "Gateway destination is unverified; previous route restored when source identity is still serving. Both Apps retained; run noquitlingo drain to retry."
                    )
                time.sleep(0.25)
            self.select(state)
            state["phase"] = "draining"
            self.save(state)
            print(
                f"New traffic now serves {state['new_release']} ({state['new_slot']}); old work is draining.",
                flush=True,
            )
        if state["phase"] in {"draining", "stopping"}:
            # Reconcile link/active writes after a host crash between atomics.
            self.select(state)
        if state["phase"] == "draining":
            # Resume never treats a different boot as acknowledgement from the old one.
            self.control(state["old_container"], "drain", state["old_instance"])
            deadline = time.monotonic() + self.timeout
            while True:
                if not self.verify_route(state):
                    raise DeploymentError(
                        "Gateway no longer serves the verified candidate; old App retained"
                    )
                if not self.retired_workers(state):
                    self.control(state["old_container"], "seal", state["old_instance"])
                    status = self.control(state["old_container"])
                    if status["instance_id"] != state["old_instance"]:
                        raise DeploymentError(
                            "Old instance restarted; automatic drainage is blocked"
                        )
                    if status["can_stop"]:
                        state["phase"] = "stopping"
                        self.save(state)
                        break
                if time.monotonic() >= deadline:
                    print(
                        "Drain timeout: new traffic stays on the new App; old App is retained. Continue with noquitlingo drain.",
                        flush=True,
                    )
                    return False
                time.sleep(0.5)
        if state["phase"] == "stopping":
            self.verify_candidate(state)
            if not self.verify_route(state):
                raise DeploymentError(
                    "Candidate route is no longer verified; old App retained"
                )
            running = self.run(
                [
                    "docker",
                    "inspect",
                    "--format",
                    "{{.State.Running}}",
                    state["old_container"],
                ]
            )
            if running == "true":
                observed = self.control(state["old_container"])
                if (
                    observed["instance_id"] != state["old_instance"]
                    or not observed["can_stop"]
                    or self.retired_workers(state)
                ):
                    raise DeploymentError(
                        "Old boot or drain eligibility changed; automatic stop is blocked"
                    )
                # Infinite Docker grace: never turn an observation timeout into SIGKILL.
                self.run(
                    ["docker", "stop", "--time", "-1", state["old_container"]],
                    timeout=max(120, self.timeout),
                )
            code = "import json,sys; from pathlib import Path; print((Path('/var/lib/lumoralingo/.deployment/instances')/(sys.argv[1]+'.json')).read_text())"
            record = json.loads(
                self.run(
                    [
                        "docker",
                        "exec",
                        state["new_container"],
                        "python",
                        "-c",
                        code,
                        state["old_instance"],
                    ]
                )
            )
            if not record.get("clean_exit"):
                raise DeploymentError(
                    "Old App exited without a clean resource-release acknowledgement"
                )
            state["phase"] = "completed"
            atomic(self.routing / "last.json", json.dumps(state, indent=2) + "\n")
            self.pending.unlink()
            print(
                "Old App drained and stopped; backend deployment completed.", flush=True
            )
            return True
        raise DeploymentError("Unknown deployment phase")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root")
    parser.add_argument("--runtime")
    parser.add_argument("--check-expansion", nargs=2, metavar=("SOURCE", "TARGET"))
    parser.add_argument(
        "--compatible-revision", nargs=2, metavar=("RELEASE", "REVISION")
    )
    parser.add_argument("--schema-release", metavar="REVISION")
    parser.add_argument("--timeout", type=int, default=300)
    parser.add_argument("--ready-timeout", type=int, default=180)
    parser.add_argument("--min-available-mb", type=int, default=1024)
    parser.add_argument("--source")
    parser.add_argument("--target")
    args = parser.parse_args()
    if args.check_expansion:
        from alembic.util.exc import CommandError

        try:
            missing = unmarked_revisions(*args.check_expansion)
        except (CommandError, DeploymentError) as exc:
            print(
                f"Unable to verify the Alembic upgrade interval: {exc}", file=sys.stderr
            )
            return 1
        print(json.dumps(missing))
        return 0
    if not args.root or not args.runtime:
        parser.error("--root and --runtime are required")
    if min(args.timeout, args.ready_timeout, args.min_available_mb) < 1:
        parser.error("timeouts and memory budget must be positive")
    deployment = BlueGreen(
        args.root, args.runtime, timeout=args.timeout, ready_timeout=args.ready_timeout
    )
    try:
        if args.compatible_revision:
            return 0 if deployment.compatible_revision(*args.compatible_revision) else 1
        if args.schema_release:
            release = deployment.schema_release(args.schema_release)
            if release is None:
                return 1
            print(release)
            return 0
        complete = (
            deployment.begin(
                args.source, args.target, min_available_mb=args.min_available_mb
            )
            if args.source and args.target
            else deployment.continue_deployment()
        )
        return 0 if complete else 3
    except UnmarkedExpansion as exc:
        print(exc, file=sys.stderr)
        return 5
    except (
        DeploymentError,
        subprocess.TimeoutExpired,
        OSError,
        ValueError,
        KeyError,
    ) as exc:
        print(f"Blue/green deployment paused: {exc}", file=sys.stderr)
        if deployment.pending.exists():
            print(
                "Inspect noquitlingo status and logs; continue with noquitlingo drain.",
                file=sys.stderr,
            )
        return 1


if __name__ == "__main__":
    sys.exit(main())
