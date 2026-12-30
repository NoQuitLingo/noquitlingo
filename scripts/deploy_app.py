#!/usr/bin/env python3
"""Build and deploy a manifest-driven single-host Release over SSH."""

from __future__ import annotations

import argparse
from collections.abc import Callable, Iterator
from contextlib import ExitStack, contextmanager, nullcontext
import getpass
import hashlib
import json
import os
import re
import shlex
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import warnings
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

if __name__ == "__main__" and not __package__:
    from deploy_s3_archive import (
        S3_PART_BYTES,
        S3_TRANSFER_WORKERS,
        S3ArchiveDownload,
        S3ArchiveError,
        temporary_s3_archive,
    )
    from self_host_metadata import (
        IMAGE_ID_RE,
        SAFE_REF_RE,
        MetadataError,
        uses_official_images,
        validate_bootstrap,
    )
    from self_host_runtime import (
        INSTALLED_RUNTIME_FILES,
        RUNTIME_SOURCE,
        RUNTIME_VERSION_RE,
        canonical_runtime_bytes,
    )
else:
    from scripts.deploy_s3_archive import (
        S3_PART_BYTES,
        S3_TRANSFER_WORKERS,
        S3ArchiveDownload,
        S3ArchiveError,
        temporary_s3_archive,
    )
    from scripts.self_host_metadata import (
        IMAGE_ID_RE,
        SAFE_REF_RE,
        MetadataError,
        uses_official_images,
        validate_bootstrap,
    )
    from scripts.self_host_runtime import (
        INSTALLED_RUNTIME_FILES,
        RUNTIME_SOURCE,
        RUNTIME_VERSION_RE,
        canonical_runtime_bytes,
    )


NOQUITLINGO_BIN = "/usr/local/bin/noquitlingo"
DEPLOYMENT_PLATFORM = "linux/amd64"
REMOTE_CURRENT_MANIFEST = "/opt/noquitlingo/current/release-manifest.json"
REMOTE_ENV_FILE = "/opt/noquitlingo/shared/.env"
REPO_ROOT = Path(__file__).resolve().parents[1]
S3_ENV_FILE = REPO_ROOT / ".env.apk.s3"
S3_DOWNLOAD_NAME = "deploy_s3_download.py"
OUTPUT_ROOT = REPO_ROOT / "dist" / "self-host"
VERIFIED_RELEASE_RECEIPT = "last-verified-release"
BUILD_SCRIPT = Path("scripts/build-self-host-release.ps1")
METADATA_SCRIPT = REPO_ROOT / "scripts" / "self_host_metadata.py"
MIGRATION_GATE_SCRIPT = REPO_ROOT / "scripts" / "self_host_migration_gate.py"
LOCAL_CLEANUP_SCRIPT = REPO_ROOT / "scripts" / "cleanup_local_self_host_artifacts.py"
LOCAL_BUILD_CACHE_MAX = "20GB"
MAINTENANCE_CONFIRMATION_REQUIRED = 4
PREVIEW_MAINTENANCE_CONFIRMATION_RUNTIME = (2, 5, 11)
ONLINE_UPDATE_TIMEOUT = 3000
SEMVER_RE = re.compile(
    r"^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)"
    r"(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$"
)
SSH_OPTIONS = [
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=10",
    "-o",
    "ServerAliveInterval=5",
    "-o",
    "ServerAliveCountMax=3",
]


try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


class DeployError(RuntimeError):
    """Raised when a deployment invariant is violated."""


@dataclass(frozen=True, repr=False)
class DeploymentTarget:
    name: str
    host: str
    remote_dir: str
    use_sudo: bool = False
    sudo_password: str | None = field(default=None, repr=False, compare=False)
    website_host: str | None = field(default=None, kw_only=True)
    website_domain: str | None = field(default=None, kw_only=True)
    operator_profile: str | None = field(default=None, kw_only=True)
    environment: str | None = field(default=None, kw_only=True)

    @property
    def environment_label(self) -> str:
        return self.environment or "unclassified"

    def stage_path(self, version: str) -> str:
        if SEMVER_RE.fullmatch(version) is None:
            raise DeployError(
                "Refusing staging cleanup for an invalid Release version."
            )
        return f"{self.remote_dir}/{version}"


def _target_ssh_host(value: Any, field_name: str) -> str:
    if (
        not isinstance(value, str)
        or re.fullmatch(
            r"(?:[A-Za-z_][A-Za-z0-9_.-]*@)?[A-Za-z0-9][A-Za-z0-9_.-]*", value
        )
        is None
    ):
        raise DeployError(
            f"Target {field_name} must be an SSH alias or hostname, optionally with a login user."
        )
    return value


def _target_website_domain(value: Any) -> str:
    if (
        not isinstance(value, str)
        or len(value) > 253
        or re.fullmatch(
            r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+"
            r"[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?",
            value,
            flags=re.IGNORECASE | re.ASCII,
        )
        is None
    ):
        raise DeployError(
            "Target website_domain must be a DNS hostname without a scheme, port, or path."
        )
    return value.lower()


DEPLOYMENT_ENVIRONMENTS = ("development", "staging", "production")


def load_deployment_target(
    config_path: Path,
    target_name: str | None = None,
    *,
    confirm_production: bool = False,
) -> DeploymentTarget:
    """Resolve one target and enforce its approval policy before any host access."""
    try:
        config = json.loads(config_path.read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise DeployError(
            "Cannot read deployment configuration; use --config with a valid UTF-8 JSON file."
        ) from exc
    if not isinstance(config, dict) or set(config) - {
        "default_target",
        "targets",
        "aliases",
    }:
        raise DeployError("Deployment configuration has unsupported fields or shape.")
    definitions = config.get("targets")
    aliases = config.get("aliases", {})
    if (
        not isinstance(definitions, dict)
        or not definitions
        or not isinstance(aliases, dict)
    ):
        raise DeployError(
            "Deployment configuration requires targets and an optional aliases object."
        )
    targets = {}
    for name, definition in definitions.items():
        if (
            not name
            or not isinstance(definition, dict)
            or set(definition)
            - {
                "host",
                "remote_dir",
                "use_sudo",
                "website_host",
                "website_domain",
                "operator_profile",
                "environment",
            }
        ):
            raise DeployError(
                "Target definitions accept only host, remote_dir, use_sudo, website_host, "
                "website_domain, operator_profile and environment."
            )
        label = name.casefold()
        implied = label if label in DEPLOYMENT_ENVIRONMENTS else None
        environment = definition.get("environment", implied)
        if "environment" in definition and environment not in DEPLOYMENT_ENVIRONMENTS:
            raise DeployError(
                "Expected environment development, staging or production."
            )
        if implied and environment != implied:
            raise DeployError("Target name conflicts with its environment.")
        profile = definition.get("operator_profile")
        if "operator_profile" in definition and (
            not isinstance(profile, str)
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", profile)
        ):
            raise DeployError("Expected a named operator profile, not a path.")
        host = _target_ssh_host(definition.get("host"), "host")
        website_host = (
            _target_ssh_host(definition["website_host"], "website_host")
            if "website_host" in definition
            else None
        )
        website_domain = (
            _target_website_domain(definition["website_domain"])
            if "website_domain" in definition
            else None
        )
        remote_dir = definition.get("remote_dir")
        use_sudo = definition.get("use_sudo", False)
        if (
            not isinstance(remote_dir, str)
            or re.fullmatch(r"/[A-Za-z0-9_./-]+", remote_dir) is None
            or remote_dir.rstrip("/") == ""
            or any(part in {".", ".."} for part in remote_dir.split("/"))
            or not isinstance(use_sudo, bool)
        ):
            raise DeployError(
                "Target requires an absolute staging directory and a boolean use_sudo."
            )
        targets[name] = DeploymentTarget(
            name,
            host,
            remote_dir.rstrip("/"),
            use_sudo,
            website_host=website_host,
            website_domain=website_domain,
            operator_profile=profile,
            environment=environment,
        )
    for alias, destination in aliases.items():
        if (
            not alias
            or alias in targets
            or not isinstance(destination, str)
            or destination not in targets
        ):
            raise DeployError(
                "Each alias must name one configured target without shadowing another target."
            )
        label = alias.casefold()
        if (
            label in DEPLOYMENT_ENVIRONMENTS
            and targets[destination].environment != label
        ):
            raise DeployError("Alias conflicts with its target environment.")
    selected = target_name if target_name is not None else config.get("default_target")
    if not isinstance(selected, str):
        raise DeployError(
            "Select --target or set default_target in the deployment configuration."
        )
    selected = aliases.get(selected, selected)
    if selected not in targets:
        raise DeployError(
            "Unknown deployment target; check --target and the configuration."
        )
    target = targets[selected]
    # An unclassified legacy target is not evidence of a safe environment.
    if target.environment in (None, "production"):
        if target_name is None or not confirm_production:
            raise DeployError(
                "Production or unclassified targets require explicit --target and "
                "--confirm-production after authorization."
            )
    elif confirm_production:
        raise DeployError(
            "--confirm-production does not match the selected environment."
        )
    return target


@dataclass(frozen=True)
class ReleaseDescriptor:
    root: Path
    manifest_path: Path
    bootstrap_path: Path
    image_archive: Path | None
    version: str
    platform: str
    source_commit: str


class CommandRunner:
    def run(
        self,
        command: list[str],
        *,
        timeout: int | None,
        capture_output: bool = False,
        interactive: bool = False,
        cwd: Path | None = None,
        input_bytes: bytes | None = None,
        env: dict[str, str] | None = None,
        log_command: bool = True,
    ) -> subprocess.CompletedProcess[str]:
        # Transport arguments include the operator login, private paths and host.
        log_command = log_command and command[0] not in {"ssh", "scp"}
        private_label = "<private operator command>"
        print(f"  $ {shlex.join(command) if log_command else private_label}")
        # Binary stdin avoids Windows CRLF conversion of sudo passwords. Never
        # log stdin. Do not let private SSH/SCP output bypass redaction by
        # inheriting the terminal. Attended admin setup needs its own PTY.
        output = (
            None if log_command or interactive or capture_output else subprocess.DEVNULL
        )
        try:
            result = subprocess.run(
                command,
                check=True,
                capture_output=capture_output,
                stdout=output,
                stderr=output,
                input=input_bytes,
                stdin=None
                if interactive or input_bytes is not None
                else subprocess.DEVNULL,
                timeout=timeout,
                cwd=cwd,
                env=env,
                creationflags=subprocess.CREATE_NO_WINDOW
                if os.name == "nt" and not interactive
                else 0,
            )
        except subprocess.CalledProcessError as exc:
            if not log_command:
                # Replacing .cmd alone leaves the private argv in .args and repr().
                raise subprocess.CalledProcessError(
                    exc.returncode, [private_label]
                ) from None
            exc.stdout = self._decode(exc.stdout)
            exc.stderr = self._decode(exc.stderr)
            raise
        except subprocess.TimeoutExpired as exc:
            if not log_command:
                raise subprocess.TimeoutExpired([private_label], exc.timeout) from None
            raise
        return subprocess.CompletedProcess(
            result.args if log_command else [private_label],
            result.returncode,
            self._decode(result.stdout),
            self._decode(result.stderr),
        )

    @staticmethod
    def _decode(output: bytes | None) -> str | None:
        return None if output is None else output.decode("utf-8", errors="replace")


def _compare_semver(left: str, right: str) -> int:
    left_match = SEMVER_RE.fullmatch(left)
    right_match = SEMVER_RE.fullmatch(right)
    if left_match is None or right_match is None:
        raise DeployError(
            f"Unable to compare invalid Release versions: {left!r}, {right!r}."
        )

    left_core = tuple(int(value) for value in left_match.groups()[:3])
    right_core = tuple(int(value) for value in right_match.groups()[:3])
    if left_core != right_core:
        return 1 if left_core > right_core else -1

    left_pre = left_match.group(4)
    right_pre = right_match.group(4)
    if left_pre is None or right_pre is None:
        if left_pre == right_pre:
            return 0
        return 1 if left_pre is None else -1

    left_identifiers = left_pre.split(".")
    right_identifiers = right_pre.split(".")
    for left_identifier, right_identifier in zip(left_identifiers, right_identifiers):
        if left_identifier == right_identifier:
            continue
        left_numeric = left_identifier.isdigit()
        right_numeric = right_identifier.isdigit()
        if left_numeric and right_numeric:
            return 1 if int(left_identifier) > int(right_identifier) else -1
        if left_numeric != right_numeric:
            return -1 if left_numeric else 1
        return 1 if left_identifier > right_identifier else -1
    if len(left_identifiers) == len(right_identifiers):
        return 0
    return 1 if len(left_identifiers) > len(right_identifiers) else -1


def next_release_version(current: str, *, bump: str = "patch") -> str:
    """Return the next Release version after *current*.

    A patch bump finalizes a current pre-release (v0.3.1-rc.1 -> v0.3.1)
    and advances a stable Release (v0.3.1 -> v0.3.2). Major and minor bumps
    always advance their respective core component.
    """
    match = SEMVER_RE.fullmatch(current)
    if match is None:
        raise DeployError(f"Current Release has invalid SemVer: {current!r}.")
    if bump not in {"major", "minor", "patch"}:
        raise DeployError(
            f"Unsupported Release bump {bump!r}; use major, minor, or patch."
        )

    major, minor, patch = (int(value) for value in match.groups()[:3])
    if bump == "major":
        major += 1
        minor = 0
        patch = 0
    elif bump == "minor":
        minor += 1
        patch = 0
    elif match.group(4) is None:
        patch += 1

    return f"v{major}.{minor}.{patch}"


def validate_status(
    status: dict[str, Any],
    *,
    expected_version: str | None,
    require_healthy: bool = True,
) -> None:
    current_release = status.get("current_release")
    if not isinstance(current_release, str) or not current_release:
        raise DeployError("Target status does not identify a current Release.")
    if expected_version is not None and current_release != expected_version:
        raise DeployError(
            f"Current Release is {current_release}, expected {expected_version}."
        )
    if status.get("platform") != DEPLOYMENT_PLATFORM:
        raise DeployError("Target status reports an unexpected platform.")
    if status.get("maintenance") is not False:
        raise DeployError("Target remains in maintenance mode.")

    expected_revision = status.get("expected_alembic_revision")
    observed_revision = status.get("observed_alembic_revision")
    if (
        not expected_revision
        or not observed_revision
        or (
            expected_revision != observed_revision
            and status.get("alembic_compatible") is not True
        )
    ):
        raise DeployError("Alembic revision does not match the selected Release.")

    expected_postgres = status.get("expected_postgres_image_id")
    observed_postgres = status.get("observed_postgres_image_id")
    if expected_postgres is not None or observed_postgres is not None:
        if not expected_postgres or expected_postgres != observed_postgres:
            raise DeployError("PostgreSQL image does not match runtime.env.")

    if require_healthy:
        if status.get("ingress_healthy") is not True:
            raise DeployError("Target ingress is not healthy.")
        for label, expected_key, observed_key in (
            ("App image", "expected_app_image_id", "observed_app_image_id"),
            (
                "Gateway image",
                "expected_gateway_image_id",
                "observed_gateway_image_id",
            ),
        ):
            expected = status.get(expected_key)
            observed = status.get(observed_key)
            if not expected or expected != observed:
                raise DeployError(f"{label} does not match the selected Release.")


def validate_previous_manifest(
    manifest: dict[str, Any],
    status: dict[str, Any],
) -> None:
    runtime = manifest.get("runtime")
    if (
        manifest.get("manifest_version") != 2
        or manifest.get("runtime_contract") != "single-host-v1"
        or not isinstance(runtime, dict)
        or not isinstance(minimum := runtime.get("minimum_noquitlingo_version"), str)
        or not RUNTIME_VERSION_RE.fullmatch(minimum)
    ):
        raise DeployError("Current manifest requires a NoQuitLingo Runtime minimum.")
    release = manifest.get("release")
    database = manifest.get("database")
    if not isinstance(release, dict) or not isinstance(database, dict):
        raise DeployError("Current manifest is incomplete.")
    if release.get("version") != status.get("current_release"):
        raise DeployError("Current manifest does not match noquitlingo status.")
    if release.get("platform") != DEPLOYMENT_PLATFORM:
        raise DeployError("Current manifest reports an unexpected platform.")
    if database.get("alembic_revision") != status["expected_alembic_revision"]:
        raise DeployError(
            "Current manifest does not match the Release's Alembic revision in status."
        )


def _remote_command(arguments: list[str]) -> str:
    return shlex.join(arguments)


def _sudo_command(command: str, password: str | None) -> tuple[str, bytes | None]:
    if password is None:
        return f"sudo -n -- {command}", None
    # Close the child's stdin even if sudo does not consume a supplied password.
    command = _remote_command(
        ["sudo", "-S", "-p", "", "--", "sh", "-c", f"exec {command} </dev/null"]
    )
    return command, (password + "\n").encode("utf-8")


def _ssh(
    runner: CommandRunner,
    command: str,
    *,
    timeout: int,
    capture_output: bool = False,
    target: DeploymentTarget,
    privileged: bool = False,
    log_command: bool = True,
) -> subprocess.CompletedProcess[str]:
    input_options: dict[str, Any] = {}
    if not log_command:
        input_options["log_command"] = False
    if privileged and target.use_sudo:
        command, password_input = _sudo_command(command, target.sudo_password)
        if password_input is not None:
            input_options["input_bytes"] = password_input
    return runner.run(
        ["ssh", *SSH_OPTIONS, target.host, command],
        timeout=timeout,
        capture_output=capture_output,
        **input_options,
    )


def _setup_admin(runner: CommandRunner, target: DeploymentTarget) -> None:
    # Use a fresh PTY for sudo and the App's hidden prompts. Never mix account
    # input with the sudo password pipe used by unattended lifecycle commands.
    command = [NOQUITLINGO_BIN, "setup-admin"]
    if target.use_sudo:
        command = ["sudo", "--", *command]
    try:
        runner.run(
            ["ssh", *SSH_OPTIONS, "-t", target.host, _remote_command(command)],
            timeout=None,
            interactive=True,
        )
    except (OSError, subprocess.CalledProcessError, KeyboardInterrupt) as exc:
        raise DeployError(
            "Deployment succeeded, but admin setup did not finish. "
            "Run 'sudo noquitlingo setup-admin' on the server to retry."
        ) from exc


def _authorize_sudo(
    target: DeploymentTarget,
    probe: Callable[[DeploymentTarget], object],
    *,
    allow_prompt: bool = True,
) -> DeploymentTarget:
    if not target.use_sudo:
        return target
    try:
        probe(target)
    except subprocess.CalledProcessError as exc:
        if exc.returncode == 255:
            raise  # SSH authentication/transport failure, not a sudo prompt.
        if not allow_prompt or not sys.stdin.isatty():
            raise DeployError(
                "The target requires sudo authentication. Run in an interactive "
                "terminal for a hidden password prompt, or arrange approved "
                "non-interactive sudo access. Nothing was built or uploaded."
            ) from exc
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("error", getpass.GetPassWarning)
                password = getpass.getpass("Sudo password for the selected target: ")
        except (EOFError, getpass.GetPassWarning) as prompt_error:
            raise DeployError(
                "A terminal with hidden password input is required."
            ) from prompt_error
        if not password or any(char in password for char in "\r\n\0"):
            raise DeployError("No valid sudo password supplied; deployment stopped.")
        target = replace(target, sudo_password=password)
        try:
            probe(target)
        except subprocess.CalledProcessError as auth_error:
            raise DeployError(
                "Sudo authentication/authorization failed for the target; "
                "nothing was built or uploaded."
            ) from auth_error
    return target


def _prepare_target(
    runner: CommandRunner,
    target: DeploymentTarget,
    *,
    allow_prompt: bool = True,
) -> DeploymentTarget:
    print(f"Deployment environment: {target.environment_label}")
    target = _authorize_sudo(
        target,
        lambda candidate: _ssh(
            runner,
            "true",
            target=candidate,
            privileged=True,
            timeout=30,
            capture_output=True,
        ),
        allow_prompt=allow_prompt,
    )
    platform = _ssh(
        runner,
        "uname -m",
        target=target,
        timeout=30,
        capture_output=True,
    ).stdout.strip()
    if platform not in {"x86_64", "amd64"}:
        raise DeployError(
            f"Could not verify the required {DEPLOYMENT_PLATFORM} architecture."
        )
    return target


def _normalize_origin(value: str) -> str:
    try:
        parsed = urllib.parse.urlsplit(value)
        port = parsed.port
        valid = (
            parsed.scheme in {"http", "https"}
            and re.search(r"[\s\\]", value) is None
            and parsed.hostname is not None
            and re.fullmatch(r"[A-Za-z0-9.:-]+", parsed.hostname) is not None
            and parsed.username is None
            and parsed.password is None
            and parsed.path in {"", "/"}
            and not parsed.query
            and not parsed.fragment
            and (port is None or 1 <= port <= 65535)
        )
    except ValueError:
        valid = False
    if not valid:
        raise DeployError(
            "Origin must be an HTTP(S) base URL without credentials, path, query, or fragment."
        )
    return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, "", "", ""))


def _origin_argument(value: str) -> str:
    try:
        return _normalize_origin(value)
    except DeployError as exc:
        raise argparse.ArgumentTypeError(str(exc)) from exc


def _discover_origin(
    runner: CommandRunner,
    target: DeploymentTarget,
    override: str | None = None,
) -> str:
    if override is not None:
        return _normalize_origin(override)
    # Read only public ingress fields; never transfer/source the full .env.
    result = _ssh(
        runner,
        _remote_command(
            [
                "awk",
                r"/^[[:space:]]*(export[[:space:]]+)?(USE_HTTPS|HTTP_PORT|HTTPS_PORT|HTTPS_SERVER_NAME)[[:space:]]*=/ { print }",
                REMOTE_ENV_FILE,
            ]
        ),
        target=target,
        privileged=True,
        timeout=30,
        capture_output=True,
    )
    values: dict[str, str] = {}
    for raw_line in result.stdout.splitlines():
        line = re.sub(r"^export\s+", "", raw_line.strip())
        if "=" not in line:
            raise DeployError("Unexpected ingress configuration output; use --origin.")
        key, value = line.split("=", 1)
        key = key.strip()
        if key not in {"USE_HTTPS", "HTTP_PORT", "HTTPS_PORT", "HTTPS_SERVER_NAME"}:
            raise DeployError("Unexpected ingress configuration field; use --origin.")
        if key in values:
            raise DeployError(
                f"Ingress configuration repeats {key}; use --origin to override."
            )
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
            value = value[1:-1]
        values[key] = value
    https = values.get("USE_HTTPS", "").lower()
    host = values.get("HTTPS_SERVER_NAME", "")
    if https not in {"true", "false"} or not host:
        raise DeployError(
            "Cannot discover the website address from ingress configuration; use --origin."
        )
    scheme = "https" if https == "true" else "http"
    default_port = "443" if https == "true" else "80"
    port = values.get("HTTPS_PORT" if https == "true" else "HTTP_PORT", default_port)
    if (
        not 1 <= len(port) <= 5
        or not port.isascii()
        or not port.isdecimal()
        or not 1 <= int(port) <= 65535
    ):
        raise DeployError("Ingress port is invalid; use --origin to override.")
    suffix = "" if int(port) == int(default_port) else f":{int(port)}"
    return _normalize_origin(f"{scheme}://{host}{suffix}")


def _remote_status(
    runner: CommandRunner,
    *,
    expected_version: str | None,
    require_healthy: bool = True,
    target: DeploymentTarget,
) -> dict[str, Any]:
    result = _ssh(
        runner,
        _remote_command([NOQUITLINGO_BIN, "status", "--json"]),
        timeout=120,
        capture_output=True,
        target=target,
        privileged=True,
    )
    if result.stderr:
        print(
            "Target status returned diagnostics; inspect them privately.",
            file=sys.stderr,
        )
    try:
        status = json.loads(result.stdout)
    except json.JSONDecodeError as exc:
        raise DeployError("noquitlingo status did not return valid JSON.") from exc
    if not isinstance(status, dict):
        raise DeployError("noquitlingo status must return a JSON object.")
    validate_status(
        status,
        expected_version=expected_version,
        require_healthy=require_healthy,
    )
    print(
        f"  Current Release: {status['current_release']} "
        f"({status['observed_alembic_revision']})"
    )
    if not require_healthy and (
        status.get("ingress_healthy") is not True
        or status.get("expected_app_image_id") != status.get("observed_app_image_id")
        or status.get("expected_gateway_image_id")
        != status.get("observed_gateway_image_id")
    ):
        print("  Target health is degraded; continuing with a recovery deployment.")
    return status


def _remote_current_manifest(
    runner: CommandRunner,
    status: dict[str, Any],
    *,
    target: DeploymentTarget,
) -> dict[str, Any]:
    result = _ssh(
        runner,
        _remote_command(["cat", "--", REMOTE_CURRENT_MANIFEST]),
        timeout=30,
        capture_output=True,
        target=target,
        privileged=True,
    )
    try:
        manifest = json.loads(result.stdout)
    except json.JSONDecodeError as exc:
        raise DeployError("Current Release manifest is not valid JSON.") from exc
    if not isinstance(manifest, dict):
        raise DeployError("Current Release manifest must be a JSON object.")
    validate_previous_manifest(manifest, status)
    return manifest


def _target_postgres_binding(
    status: dict[str, Any], previous_manifest: dict[str, Any]
) -> dict[str, Any]:
    images = previous_manifest.get("images")
    previous_postgres = images.get("postgres") if isinstance(images, dict) else None
    if (
        status.get("postgres_major") != "17"
        or not isinstance(previous_postgres, dict)
        or previous_postgres.get("major") != 17
    ):
        raise DeployError(
            "Normal deployment requires PostgreSQL 17 in both the current Release and running database."
        )
    # runtime.env, not an older Release descriptor's default, pins the database.
    image_id = status.get("observed_postgres_image_id")
    ref = status.get("postgres_image")
    if (
        not isinstance(image_id, str)
        or IMAGE_ID_RE.fullmatch(image_id) is None
        or image_id != status.get("expected_postgres_image_id")
        or not isinstance(ref, str)
        or SAFE_REF_RE.fullmatch(ref) is None
    ):
        raise DeployError(
            "Could not verify the target's running PostgreSQL image against its Runtime pin."
        )
    return {"ref": ref, "image_id": image_id, "major": 17}


def _powershell_executable() -> str:
    executable = shutil.which("pwsh")
    if executable is None:
        raise DeployError("PowerShell 7+ is required to build local images.")
    return executable


def _git_env() -> dict[str, str]:
    # Inherited hook/worktree variables can silently select another checkout or index.
    return {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}


def _head_commit(runner: CommandRunner) -> str:
    result = runner.run(
        ["git", "rev-parse", "--verify", "HEAD^{commit}"],
        timeout=30,
        capture_output=True,
        cwd=REPO_ROOT,
        env=_git_env(),
    )
    commit = result.stdout.strip()
    if re.fullmatch(r"[0-9a-f]{40}", commit) is None:
        raise DeployError("Unable to resolve an exact local Git source commit.")
    return commit


@contextmanager
def _committed_source(runner: CommandRunner, commit: str) -> Iterator[Path]:
    """Export the pinned commit without reading the current index or source files."""
    with tempfile.TemporaryDirectory(prefix="noquitlingo-release-source-") as temp_dir:
        temporary = Path(temp_dir).resolve()
        archive = temporary / "source.tar"
        try:
            runner.run(
                [
                    "git",
                    "--no-replace-objects",
                    "archive",
                    "--format=tar",
                    f"--output={archive}",
                    f"{commit}^{{commit}}",
                ],
                timeout=120,
                capture_output=True,
                cwd=REPO_ROOT,
                env=_git_env(),
            )
        except subprocess.CalledProcessError as exc:
            raise DeployError(
                f"Could not export Release commit {commit}. Ensure that commit is available locally."
            ) from exc
        root = temporary / "source"
        root.mkdir()
        with tarfile.open(archive) as exported:
            if exported.pax_headers.get("comment") != commit:
                raise DeployError(
                    f"Git archive does not identify Release commit {commit}."
                )
            exported.extractall(root, filter="data")
        archive.unlink()
        yield root


def _committed_source_env(root: Path) -> dict[str, str]:
    # Older committed builders use uv project commands. Keep their environment
    # outside the Docker context and away from editable live-checkout packages.
    env = os.environ.copy()
    for name in (
        "ALEMBIC_CONFIG",
        "PYTHONHOME",
        "PYTHONPATH",
        "UV_FROZEN",
        "UV_NO_SYNC",
        "VIRTUAL_ENV",
    ):
        env.pop(name, None)
    env.update(
        UV_NO_ENV_FILE="1",
        UV_PROJECT=str(root),
        UV_WORKING_DIR=str(root),
        UV_PROJECT_ENVIRONMENT=str(root.parent / "venv"),
        UV_LOCKED="1",
        PYTHONDONTWRITEBYTECODE="1",
    )
    return env


def _expected_release_root(version: str) -> Path:
    return OUTPUT_ROOT / f"noquitlingo-self-host-{version}-linux-amd64"


def _plain_directory(info: os.stat_result) -> bool:
    attributes = getattr(info, "st_file_attributes", 0)
    return (
        stat.S_ISDIR(info.st_mode)
        and not attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )


def _release_output_available(root: Path) -> bool:
    # Match the builder's -Force guard. Only an empty skeleton can be retried.
    try:
        info = root.lstat()
    except FileNotFoundError:
        return True
    return _plain_directory(info) and all(
        entry.name == "images"
        and _plain_directory(entry.lstat())
        and not any(entry.iterdir())
        for entry in root.iterdir()
    )


def _select_auto_release_version(current_version: str, *, bump: str) -> str:
    version = next_release_version(current_version, bump=bump)
    while not _release_output_available(_expected_release_root(version)):
        print(
            f"  Local Release {version} already has output; "
            "advancing automatic selection."
        )
        version = next_release_version(version, bump="patch")
    return version


def validate_release_descriptor(
    runner: CommandRunner,
    manifest_path: Path,
    image_archive: Path | None = None,
) -> ReleaseDescriptor:
    manifest_path = manifest_path.resolve()
    if not manifest_path.is_file() or manifest_path.name != "release-manifest.json":
        raise DeployError(f"Release manifest does not exist: {manifest_path}")
    root = manifest_path.parent
    bootstrap_path = root / "release-bootstrap.env"
    if not bootstrap_path.is_file():
        raise DeployError(f"Release bootstrap does not exist: {bootstrap_path}")
    runner.run(
        [
            sys.executable,
            str(METADATA_SCRIPT),
            "validate-release",
            "--manifest",
            str(manifest_path),
            "--bootstrap",
            str(bootstrap_path),
        ],
        timeout=60,
        cwd=REPO_ROOT,
    )
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    release = manifest["release"]
    version = release["version"]
    platform = release["platform"]
    if manifest.get("manifest_version") != 2:
        raise DeployError("New deployments require manifest_version 2.")
    if manifest.get("runtime_contract") != "single-host-v1":
        raise DeployError("New deployments require single-host-v1.")
    if platform != DEPLOYMENT_PLATFORM:
        raise DeployError(
            f"Deployment requires {DEPLOYMENT_PLATFORM}, got {platform!r}."
        )
    if release["source_dirty"]:
        raise DeployError(
            "Deployments require a committed-source Release. "
            "Rebuild this dirty-source bundle from a commit."
        )
    commit = release["source_commit"]
    if re.fullmatch(r"[0-9a-f]{40}", commit) is None:
        raise DeployError("Release manifest must identify an exact Git source commit.")

    if image_archive is None:
        archives = list((root / "images").glob("noquitlingo-images-*.tar.gz"))
        if len(archives) == 1:
            image_archive = archives[0]
    if image_archive is not None:
        image_archive = image_archive.resolve()
        if not image_archive.is_file():
            raise DeployError(f"Image archive does not exist: {image_archive}")

    return ReleaseDescriptor(
        root=root,
        manifest_path=manifest_path,
        bootstrap_path=bootstrap_path,
        image_archive=image_archive,
        version=version,
        platform=platform,
        source_commit=commit,
    )


def _remember_verified_release(descriptor: ReleaseDescriptor) -> None:
    """Remember only full bundles built and verified by this helper."""
    if descriptor.image_archive is None:
        return
    try:
        digest = hashlib.sha256(descriptor.manifest_path.read_bytes()).hexdigest()
        (OUTPUT_ROOT / VERIFIED_RELEASE_RECEIPT).write_text(
            f"{descriptor.version}\n{digest}\n", encoding="utf-8"
        )
    except OSError as exc:
        print(
            f"WARNING: Could not remember the verified local Release: {exc}",
            file=sys.stderr,
        )


def _reusable_verified_release(
    runner: CommandRunner, commit: str, current_version: str
) -> ReleaseDescriptor | None:
    """Find the verified App/Gateway bundle, independent of the target's database."""
    try:
        version, digest = (
            (OUTPUT_ROOT / VERIFIED_RELEASE_RECEIPT).read_text(encoding="utf-8").split()
        )
        if SEMVER_RE.fullmatch(version) is None:
            raise DeployError(
                "The verification receipt has an invalid Release version."
            )
        if _compare_semver(version, current_version) <= 0:
            raise DeployError(
                f"{version} is not newer than the target's {current_version}."
            )
        manifest_path = _expected_release_root(version) / "release-manifest.json"
        data = manifest_path.read_bytes()
        if hashlib.sha256(data).hexdigest() != digest:
            raise DeployError(
                "The retained manifest no longer matches its verification receipt."
            )
        manifest = json.loads(data)
        if not uses_official_images(manifest["images"]):
            raise DeployError(
                "The retained bundle does not use the NoQuitLingo repositories."
            )
        release = manifest["release"]
        if release["version"] != version:
            raise DeployError("The retained manifest has a different Release version.")
        if release["source_commit"] != commit:
            raise DeployError(
                "The retained bundle was built from a different Git commit."
            )
        descriptor = validate_release_descriptor(runner, manifest_path)
        if (
            descriptor.image_archive is None
            or not descriptor.image_archive.stat().st_size
        ):
            raise DeployError("The retained bundle has no usable local image archive.")
        return descriptor
    except FileNotFoundError:
        reason = "No complete verified local bundle was found."
    except DeployError as exc:
        reason = str(exc)
    except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError):
        reason = "The retained bundle failed validation."
    print(f"  Not reusing a local Release: {reason}")
    return None


def _with_target_postgres(
    runner: CommandRunner,
    descriptor: ReleaseDescriptor,
    manifest: dict[str, Any],
    postgres: dict[str, Any],
    root: Path,
) -> ReleaseDescriptor:
    """Bind a copy to the target's database without rebuilding or editing the bundle."""
    try:
        bootstrap = validate_bootstrap(descriptor.bootstrap_path, manifest)
    except MetadataError as exc:
        raise DeployError(
            "The retained bootstrap no longer matches its manifest."
        ) from exc
    manifest["images"]["postgres"] = postgres
    bootstrap["DEFAULT_POSTGRES_IMAGE"] = postgres["ref"]
    bootstrap["DEFAULT_POSTGRES_IMAGE_ID"] = postgres["image_id"]
    path = root / "release-manifest.json"
    path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    (root / "release-bootstrap.env").write_text(
        "".join(f"{key}={value}\n" for key, value in bootstrap.items()),
        encoding="utf-8",
    )
    return validate_release_descriptor(runner, path, descriptor.image_archive)


def _prepare_reused_release(
    runner: CommandRunner,
    descriptor: ReleaseDescriptor,
    status: dict[str, Any],
    target: DeploymentTarget,
    *,
    target_descriptor_root: Path | None = None,
) -> ReleaseDescriptor:
    """Check the target and, only for automatic reuse, prepare a host-specific copy."""
    if _compare_semver(descriptor.version, status["current_release"]) <= 0:
        raise DeployError(
            "The Release must be newer than the selected target's current Release."
        )
    previous = _remote_current_manifest(runner, status, target=target)
    target_postgres = _target_postgres_binding(status, previous)
    candidate = json.loads(descriptor.manifest_path.read_text(encoding="utf-8"))
    postgres = candidate["images"]["postgres"]
    if postgres["major"] != 17:
        raise DeployError("Release reuse requires PostgreSQL 17 metadata.")
    if target_descriptor_root is not None and postgres != target_postgres:
        # Normal full archives produced by the helper contain no PostgreSQL image.
        descriptor = _with_target_postgres(
            runner, descriptor, candidate, target_postgres, target_descriptor_root
        )
        print(
            "  Keeping the target's existing PostgreSQL image in the Release descriptor."
        )
    elif postgres["image_id"] != target_postgres["image_id"]:
        raise DeployError(
            "Release PostgreSQL identity does not match the selected target's running image; "
            "omit --manifest to allow automatic App/Gateway reuse."
        )
    source_revision = status["observed_alembic_revision"]
    target_revision = candidate["database"]["alembic_revision"]
    if source_revision != target_revision:
        command = [
            sys.executable,
            str(MIGRATION_GATE_SCRIPT),
            "--app-image",
            candidate["images"]["app"]["image_id"],
            "--from-revision",
            source_revision,
            "--to-revision",
            target_revision,
        ]
        if descriptor.image_archive is not None:
            command.extend(["--image-archive", str(descriptor.image_archive)])
        runner.run(command, timeout=7200, cwd=REPO_ROOT)
    return descriptor


def build_release_descriptor(
    runner: CommandRunner,
    version: str,
    status: dict[str, Any],
    *,
    target: DeploymentTarget,
    source_commit: str,
    source_root: Path,
    reuse_gateway: bool = False,
) -> ReleaseDescriptor:
    version_match = SEMVER_RE.fullmatch(version)
    if version_match is None:
        raise DeployError(
            f"Invalid Release version {version!r}; expected "
            "vMAJOR.MINOR.PATCH with an optional -PRERELEASE "
            "(for example v0.3.1 or v0.3.1-dev.1)."
        )
    current_version = status["current_release"]
    if _compare_semver(version, current_version) <= 0:
        current_match = SEMVER_RE.fullmatch(current_version)
        prerelease_hint = ""
        if (
            current_match is not None
            and version_match.groups()[:3] == current_match.groups()[:3]
            and version_match.group(4) is not None
            and current_match.group(4) is None
        ):
            prerelease_hint = (
                f" {version} is a pre-release of stable {current_version} and "
                "SemVer ranks it lower; use a higher core version such as "
                "v0.3.1-dev.1 or omit the version."
            )
        else:
            prerelease_hint = " Omit the version to auto-select the next Release."
        raise DeployError(
            f"Target Release {version} must be greater than the current Release "
            f"{current_version}.{prerelease_hint}"
        )
    release_root = _expected_release_root(version)
    manifest_path = release_root / "release-manifest.json"
    if manifest_path.exists():
        raise DeployError(
            f"Release {version} is already built. "
            "Use --manifest for an exact retry or choose a new version."
        )
    if not _release_output_available(release_root):
        raise DeployError(
            f"Refusing to replace existing Release output: {release_root}. "
            "Inspect it and choose a new version."
        )
    force_rebuild = release_root.exists()
    if force_rebuild:
        print(f"  Reusing empty output from an interrupted build: {release_root}")

    previous_manifest = _remote_current_manifest(runner, status, target=target)
    previous_manifest["images"]["postgres"] = _target_postgres_binding(
        status, previous_manifest
    )
    with tempfile.TemporaryDirectory(prefix="noquitlingo-target-release-") as temp_dir:
        previous_manifest_path = Path(temp_dir) / "previous-release-manifest.json"
        previous_manifest_path.write_text(
            json.dumps(previous_manifest, indent=2) + "\n",
            encoding="utf-8",
        )
        build_command = [
            _powershell_executable(),
            "-NoProfile",
            "-File",
            str(source_root / BUILD_SCRIPT),
            "-SourceCommit",
            source_commit,
            "-Version",
            version,
            "-Platform",
            DEPLOYMENT_PLATFORM,
            "-OutputRoot",
            str(OUTPUT_ROOT),
            "-PreviousManifest",
            str(previous_manifest_path),
        ]
        if status.get("alembic_compatible") and (
            status["observed_alembic_revision"] != status["expected_alembic_revision"]
        ):
            build_command.extend(["-FromRevision", status["observed_alembic_revision"]])
        if reuse_gateway:
            build_command.append("-ReuseGateway")
        if force_rebuild:
            build_command.append("-Force")
        runner.run(
            build_command,
            timeout=7200,
            cwd=source_root,
            env=_committed_source_env(source_root),
        )
    descriptor = validate_release_descriptor(runner, manifest_path)
    if descriptor.source_commit != source_commit:
        raise DeployError("Built Release does not identify the exported source commit.")
    return descriptor


def _source_runtime_version(source_root: Path) -> str:
    path = source_root / RUNTIME_SOURCE / "runtime-version"
    version = path.read_text(encoding="utf-8").strip()
    if RUNTIME_VERSION_RE.fullmatch(version) is None:
        raise DeployError("Invalid deploy/self-host/runtime-version in Release source.")
    return version


def _check_target_runtime(
    runner: CommandRunner, source_root: Path, *, target: DeploymentTarget
) -> None:
    """Detect a same-version content conflict without staging or installing anything."""
    source = source_root / RUNTIME_SOURCE
    version = _source_runtime_version(source_root)

    # Match the installer's version selection and CRLF normalization. The
    # installer still checks again under its lifecycle lock after transfer.
    read_installed = r"""
set -euo pipefail
root=${NOQUITLINGO_ROOT:-/opt/noquitlingo}
version=$1
shift
active="$root/active-runtime"
if [[ -L "$active" && -f "$active/runtime-version" ]]; then
    current=$(tr -d '[:space:]' < "$active/runtime-version")
    if [[ "$current" != "$version" ]] &&
       [[ "$(printf '%s\n' "$version" "$current" | sort -V | head -n 1)" == "$version" ]]; then
        echo skip
        exit 0
    fi
fi
installed="$root/runtimes/$version"
if [[ ! -e "$installed" ]]; then
    echo skip
    exit 0
fi
[[ -d "$installed" ]]
for path in "$@"; do
    if [[ -f "$installed/$path" ]]; then
        digest=$(sed 's/\r$//' "$installed/$path" | sha256sum)
        printf '%s\n' "${digest%% *}"
    else
        echo missing
    fi
done
""".strip()
    print(
        f"  Checking Runtime {version} on the target before building or uploading.",
        flush=True,
    )
    result = _ssh(
        runner,
        _remote_command(
            ["bash", "-c", read_installed, "--", version, *INSTALLED_RUNTIME_FILES]
        ),
        target=target,
        privileged=True,
        timeout=30,
        capture_output=True,
    )
    installed = result.stdout.splitlines()
    if installed == ["skip"]:
        return
    if len(installed) != len(INSTALLED_RUNTIME_FILES):
        raise DeployError(
            "Unable to read the target's installed Runtime file checksums."
        )
    for relative, actual in zip(INSTALLED_RUNTIME_FILES, installed, strict=True):
        canonical = canonical_runtime_bytes((source / relative).read_bytes())
        if actual != hashlib.sha256(canonical).hexdigest():
            raise DeployError(
                f"Runtime {version} already exists on the target with different or missing "
                f"content in {relative}. Bump and commit deploy/self-host/runtime-version "
                "before building a new Release; an old manifest will not pick up the bump."
            )


def _copy_runtime_source(source: Path, destination: Path) -> None:
    destination.mkdir()
    (destination / "scripts").mkdir()
    for relative in (*INSTALLED_RUNTIME_FILES, "install-runtime.sh"):
        shutil.copy2(source / relative, destination / relative)


def _download_s3_archive(
    runner: CommandRunner,
    download: S3ArchiveDownload,
    destination: str,
    *,
    target: DeploymentTarget,
) -> None:
    remote_directory = destination.rsplit("/", 1)[0]
    command = _remote_command(
        [
            "python3",
            f"{remote_directory}/{S3_DOWNLOAD_NAME}",
            destination,
        ]
    )
    # The signed URL travels only over stdin, never process arguments or logs.
    download_config = json.dumps(
        {
            "url": download.url,
            "sha256": download.sha256,
            "size": download.size,
            "part_bytes": S3_PART_BYTES,
            "workers": S3_TRANSFER_WORKERS,
        }
    ).encode("utf-8")
    print(
        "  Downloading the S3 image archive with 64 MiB ranges and up to 4 workers.",
        flush=True,
    )
    try:
        runner.run(
            ["ssh", *SSH_OPTIONS, "-T", target.host, command],
            timeout=1830,
            capture_output=True,
            input_bytes=download_config,
        )
    except subprocess.CalledProcessError as exc:
        detail = (
            "SHA-256 mismatch" if exc.returncode == 65 else f"exit {exc.returncode}"
        )
        raise DeployError(
            f"Target could not download or verify the S3 image archive ({detail})."
        ) from None
    except subprocess.TimeoutExpired:
        raise DeployError(
            "Target timed out while downloading the S3 image archive."
        ) from None
    print("  Verified the downloaded image archive's SHA-256.")


def _stage_release(
    runner: CommandRunner,
    descriptor: ReleaseDescriptor,
    *,
    target: DeploymentTarget,
    source_root: Path,
    s3_archive: S3ArchiveDownload | None = None,
) -> tuple[str, str | None, str]:
    remote_stage = target.stage_path(descriptor.version)
    archive = descriptor.image_archive
    remote_archive = f"{remote_stage}/{archive.name}" if archive is not None else None
    if s3_archive is not None and remote_archive is None:
        raise DeployError("An S3 download requires a local image archive.")
    with tempfile.TemporaryDirectory(prefix="noquitlingo-runtime-") as temp_dir:
        runtime_dir = Path(temp_dir) / "runtime"
        _copy_runtime_source(source_root / RUNTIME_SOURCE, runtime_dir)
        _ssh(
            runner,
            f"rm -rf -- {shlex.quote(remote_stage)} && "
            f"install -d -m 0700 -- {shlex.quote(remote_stage)}",
            timeout=30,
            target=target,
        )
        files = [str(descriptor.manifest_path), str(descriptor.bootstrap_path)]
        if archive is not None and s3_archive is None:
            files.append(str(archive))
        if s3_archive is not None:
            files.append(str(source_root / "scripts" / S3_DOWNLOAD_NAME))
        runner.run(
            [
                "scp",
                *SSH_OPTIONS,
                "-r",
                *files,
                str(runtime_dir),
                f"{target.host}:{remote_stage}/",
            ],
            timeout=1800,
        )
    if s3_archive is not None and remote_archive is not None:
        _download_s3_archive(runner, s3_archive, remote_archive, target=target)
    return (
        f"{remote_stage}/release-manifest.json",
        remote_archive,
        f"{remote_stage}/runtime",
    )


def _fetch(url: str) -> tuple[int, bytes, str]:
    request = urllib.request.Request(
        url, headers={"User-Agent": "noquitlingo-deploy/2"}
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        return response.status, response.read(1024 * 1024), response.geturl()


def verify_public_ingress(origin: str) -> None:
    health_url = f"{origin}/health"
    root_url = f"{origin}/"
    last_error: Exception | None = None
    for attempt in range(1, 4):
        try:
            health_status, health_body, health_final_url = _fetch(health_url)
            root_status, root_body, root_final_url = _fetch(root_url)
            if health_final_url != health_url or root_final_url != root_url:
                raise DeployError(
                    "Public ingress redirected away from the configured origin."
                )
            health = json.loads(health_body.decode("utf-8"))
            if (
                health_status != 200
                or not isinstance(health, dict)
                or health.get("db_connected") is not True
            ):
                raise DeployError(
                    "Public health response does not report database readiness."
                )
            if root_status != 200 or b"<html" not in root_body.lower():
                raise DeployError("Public Web root did not return HTML.")
            print("  Public ingress: healthy")
            return
        except (
            DeployError,
            OSError,
            UnicodeDecodeError,
            json.JSONDecodeError,
            urllib.error.URLError,
        ) as exc:
            last_error = exc
            if attempt < 3:
                time.sleep(attempt * 5)
    detail = (
        last_error if isinstance(last_error, DeployError) else type(last_error).__name__
    )
    raise DeployError(f"Public ingress verification failed: {detail}")


@dataclass(frozen=True)
class OperatorUpdate:
    """Optional target-specific work supplied by a trusted local launcher, never by the release."""

    requires_maintenance: bool
    apply: Callable[[], None]
    verify_offline: Callable[[], None]
    verify: Callable[[], None]


def _needs_early_maintenance_prompt(installed: object, supplied: str) -> bool:
    if not isinstance(installed, str) or not RUNTIME_VERSION_RE.fullmatch(installed):
        raise DeployError(
            "The target did not report a valid installed Runtime version."
        )

    # The installer keeps the newer Runtime on a retry. Only old 2.x previews
    # needed approval before strategy selection: public 1.x inherited exit 4
    # from the final 2.5.13 preview, despite the lower version number.
    selected = max(tuple(map(int, v.split("."))) for v in (installed, supplied))
    return (2, 0, 0) <= selected < PREVIEW_MAINTENANCE_CONFIRMATION_RUNTIME


def _confirm_maintenance(prompt: str, non_interactive: bool) -> None:
    if non_interactive:
        raise DeployError(
            "Maintenance requires interactive confirmation. Run without --non-interactive."
        )
    try:
        reply = input(prompt + " [y/N] ")
    except (EOFError, KeyboardInterrupt):
        reply = ""
    if reply.strip().lower() != "y":
        raise DeployError("Maintenance update cancelled.")


def _lifecycle(runner: CommandRunner, target: DeploymentTarget, *args: str) -> None:
    _ssh(
        runner,
        _remote_command([NOQUITLINGO_BIN, *args]),
        timeout=ONLINE_UPDATE_TIMEOUT,
        target=target,
        privileged=True,
    )


def _apply_operator_update(
    runner: CommandRunner, target: DeploymentTarget, step: OperatorUpdate
) -> None:
    step.apply()
    if step.requires_maintenance:
        # Installation is not proof of database access. Keep writers stopped
        # until the independent acceptance check passes on the selected Release.
        step.verify_offline()
        _lifecycle(runner, target, "resume")


def deploy_release(
    runner: CommandRunner,
    descriptor: ReleaseDescriptor,
    initial_status: dict[str, Any],
    *,
    target: DeploymentTarget,
    origin: str,
    source_root: Path,
    blue_green: bool = False,
    drain_timeout: int = 300,
    min_available_mb: int | None = None,
    s3_archive: S3ArchiveDownload | None = None,
    non_interactive: bool = False,
    operator: OperatorUpdate | None = None,
) -> None:
    if operator and operator.requires_maintenance and blue_green:
        raise DeployError("Operator changes require maintenance, not --blue-green.")
    print(
        f"Deploying {descriptor.version} from {descriptor.source_commit[:12]} "
        f"for {descriptor.platform}."
    )

    def verify_source() -> dict[str, Any]:
        current_status = _remote_status(
            runner,
            expected_version=initial_status["current_release"],
            require_healthy=False,
            target=target,
        )
        if current_status.get("deployment"):
            raise DeployError(
                "A backend deployment is unfinished; run the same launcher with --drain."
            )
        if (
            current_status["observed_alembic_revision"]
            != initial_status["observed_alembic_revision"]
        ):
            raise DeployError(
                "Target Alembic revision changed while preparing the Release."
            )
        if any(
            current_status.get(key) != initial_status.get(key)
            for key in ("observed_postgres_image_id", "postgres_image")
        ):
            raise DeployError(
                "The target's PostgreSQL image changed while preparing the Release."
            )
        return current_status

    verify_source()
    remote_manifest, remote_archive, remote_runtime = _stage_release(
        runner,
        descriptor,
        target=target,
        source_root=source_root,
        s3_archive=s3_archive,
    )
    try:
        _ssh(
            runner,
            _remote_command(
                ["bash", f"{remote_runtime}/install-runtime.sh", remote_runtime]
            ),
            timeout=120,
            target=target,
            privileged=True,
        )
    except subprocess.CalledProcessError as exc:
        raise DeployError(
            "Remote Runtime installation failed before the Release update "
            f"(exit {exc.returncode}). Target remains on "
            f"{initial_status['current_release']}; transfer staging was retained. "
            "If the installer reports a substantive Runtime "
            "content conflict, bump deploy/self-host/runtime-version."
        ) from exc
    update_command = [NOQUITLINGO_BIN, "update", remote_manifest]
    if blue_green:
        # Older runtimes ask for confirmation even for a required blue/green update.
        update_command.extend(["--blue-green", "--yes"])
    if drain_timeout != 300:
        update_command.extend(["--drain-timeout", str(drain_timeout)])
    if min_available_mb is not None:
        update_command.extend(["--min-available-mb", str(min_available_mb)])
    archive_option = ["--image-archive", remote_archive] if remote_archive else []

    def run_update(options: list[str]) -> None:
        _ssh(
            runner,
            _remote_command([*update_command, *options]),
            timeout=ONLINE_UPDATE_TIMEOUT + drain_timeout,
            target=target,
            privileged=True,
        )

    def confirm_maintenance(prompt: str) -> None:
        _confirm_maintenance(prompt, non_interactive)
        verify_source()

    try:
        if operator and operator.requires_maintenance:
            confirm_maintenance(
                f"Update the {target.environment_label} target and its operator files with managed writers stopped?"
            )
            # A schema-changing update already backs up the source before migration.
            # Otherwise hold a verified backup of the *old* release before switching.
            candidate = json.loads(descriptor.manifest_path.read_text(encoding="utf-8"))
            if (
                candidate["database"]["alembic_revision"]
                == initial_status["observed_alembic_revision"]
            ):
                _lifecycle(runner, target, "backup", "--defer-start", "--yes")
            run_update(
                [*archive_option, "--keep-maintenance", "--defer-start", "--yes"]
            )
            _apply_operator_update(runner, target, operator)
        elif not blue_green and _needs_early_maintenance_prompt(
            verify_source().get("noquitlingo_version"),
            _source_runtime_version(source_root),
        ):
            confirm_maintenance(
                f"Update the {target.environment_label} target to {descriptor.version}? This Runtime may enter maintenance and interrupt traffic."
            )
            run_update([*archive_option, "--yes"])
        else:
            try:
                run_update(archive_option)
            except subprocess.CalledProcessError as exc:
                if blue_green or exc.returncode != MAINTENANCE_CONFIRMATION_REQUIRED:
                    raise
                confirm_maintenance(
                    f"Update the {target.environment_label} target to {descriptor.version} in maintenance mode and interrupt traffic?"
                )
                run_update(["--yes"])
    except subprocess.CalledProcessError as exc:
        if exc.returncode == 3:
            raise DeployError(
                "New traffic is on the new App; old work is still draining. "
                "Both containers and deployment staging were retained. "
                "Continue using --drain on the same target (or noquitlingo drain on the server)."
            ) from exc
        raise
    _remote_status(runner, expected_version=descriptor.version, target=target)
    if operator and not operator.requires_maintenance:
        _apply_operator_update(runner, target, operator)
    verify_public_ingress(origin)
    if operator:
        operator.verify()
    remote_stage = target.stage_path(descriptor.version)
    _ssh(
        runner,
        _remote_command(["rm", "-rf", "--", remote_stage]),
        timeout=30,
        target=target,
    )
    print("  Removed transferred image archive, manifest, and runtime staging files.")


def cleanup_local_deploy_artifacts(
    runner: CommandRunner,
    *,
    deployed_version: str,
) -> None:
    """Keep the deployed local Release while cleaning other artifacts after verification."""
    print(
        f"Keeping local Release {deployed_version}; cleaning other deployment artifacts."
    )
    try:
        runner.run(
            [
                sys.executable,
                str(LOCAL_CLEANUP_SCRIPT),
                "--apply",
                "--keep-incomplete",
                "--keep-version",
                deployed_version,
                "--build-cache-max",
                LOCAL_BUILD_CACHE_MAX,
            ],
            timeout=1800,
            cwd=REPO_ROOT,
        )
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError) as exc:
        print(
            "WARNING: Deployment succeeded, but local artifact cleanup failed; "
            f"the target is already on {deployed_version}. Preview cleanup with "
            "uv run python scripts/cleanup_local_self_host_artifacts.py "
            f"--keep-version {deployed_version} --keep-incomplete. Details: {exc}",
            file=sys.stderr,
        )


def _build_parser(*, default_config: Path | None = None) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Build or reuse a committed-source Release and deploy it to one host.",
        allow_abbrev=False,
    )
    parser.add_argument(
        "--config",
        type=Path,
        default=default_config,
        required=default_config is None,
        help="Operator-owned deployment target JSON; no server is embedded in this helper",
    )
    parser.add_argument(
        "--target",
        help="Target or alias from the configuration (default: its default_target)",
    )
    parser.add_argument(
        "--confirm-production",
        action="store_true",
        help="Confirm approval for this explicit production or unclassified target",
    )
    parser.add_argument(
        "--origin",
        type=_origin_argument,
        help="Override the website base URL; normally discovered from the selected server",
    )
    parser.add_argument(
        "--non-interactive",
        action="store_true",
        help="Disable prompts for sudo authentication and maintenance updates",
    )
    parser.add_argument(
        "--setup-admin",
        action="store_true",
        help="Offer first-admin setup in an SSH terminal after deployment",
    )
    parser.add_argument(
        "version",
        nargs="?",
        help=(
            "New Release SemVer to build and deploy; omit it to reuse a verified "
            "bundle if compatible or select the next Release version"
        ),
    )
    parser.add_argument(
        "--bump",
        choices=("patch", "minor", "major"),
        help="Build a new Release with this increment instead of automatic reuse (default build: patch)",
    )
    parser.add_argument(
        "--manifest",
        type=Path,
        help="Existing clean-source release-manifest.json to deploy (its commit must be available locally)",
    )
    parser.add_argument(
        "--image-archive",
        type=Path,
        help="Optional local App/Gateway Docker archive",
    )
    parser.add_argument(
        "--s3",
        action="store_true",
        help="Relay the image archive through the private bucket in .env.apk.s3 and delete it when deployment exits",
    )
    parser.add_argument(
        "--health",
        action="store_true",
        help="Only verify noquitlingo status and public ingress",
    )
    parser.add_argument(
        "--blue-green",
        action="store_true",
        help="Require backend blue/green with unchanged Gateway, compatible content formats, and marked schema expansions",
    )
    parser.add_argument(
        "--min-available-mb",
        type=int,
        help="Override host blue/green free-memory admission for this measured deployment",
    )
    parser.add_argument(
        "--drain-timeout",
        type=int,
        default=300,
        help="Seconds to observe natural drainage before retaining both Apps (default: 300)",
    )
    parser.add_argument(
        "--drain",
        action="store_true",
        help="Continue an unfinished backend deployment without building or uploading",
    )
    parser.add_argument(
        "--build-only",
        action="store_true",
        help="Build images and descriptor without uploading",
    )
    return parser


def main(
    argv: list[str] | None = None,
    *,
    default_config: Path | None = None,
    operator_update: Callable[
        [CommandRunner, DeploymentTarget, str, str, Path | None], OperatorUpdate
    ]
    | None = None,
) -> int:
    parser = _build_parser(default_config=default_config)
    if operator_update:
        parser.add_argument(
            "--policy-only",
            action="store_true",
            help="Update only the selected target's operator policy",
        )
    args = parser.parse_args(argv)
    policy_only = getattr(args, "policy_only", False)
    if policy_only and any(
        (
            args.setup_admin,
            args.health,
            args.drain,
            args.build_only,
            args.blue_green,
            args.s3,
            args.manifest,
            args.version is not None,
            args.image_archive,
            args.bump,
            args.min_available_mb is not None,
            args.drain_timeout != 300,
        )
    ):
        parser.error(
            "--policy-only cannot be combined with Release, health or drainage options"
        )
    if args.setup_admin:
        if args.non_interactive or args.health or args.drain or args.build_only:
            parser.error("--setup-admin requires an interactive deployment")
        if not sys.stdin.isatty() or not sys.stdout.isatty():
            parser.error("--setup-admin requires an interactive terminal")
    if args.drain_timeout < 1:
        parser.error("--drain-timeout must be positive")
    if args.min_available_mb is not None and (
        args.min_available_mb < 1 or not args.blue_green
    ):
        parser.error(
            "--min-available-mb requires --blue-green and a positive MiB value"
        )
    if args.health and args.drain:
        parser.error("--health and --drain are mutually exclusive")
    if (args.health or args.drain) and any(
        (
            args.version is not None,
            args.manifest is not None,
            args.image_archive is not None,
            args.bump is not None,
            args.build_only,
            args.blue_green,
        )
    ):
        parser.error("--health/--drain cannot be combined with Release options")
    if args.version is not None and args.manifest is not None:
        parser.error("Use either a version to build or --manifest, not both")
    if args.bump is not None and (
        args.version is not None or args.manifest is not None
    ):
        parser.error("--bump requires an omitted version and no --manifest")
    if args.image_archive is not None and args.manifest is None:
        parser.error("--image-archive requires --manifest")
    if args.build_only and args.manifest is not None:
        parser.error("--build-only cannot be combined with --manifest")
    if args.s3 and (args.health or args.drain or args.build_only):
        parser.error("--s3 requires an image archive deployment")

    try:
        configured_target = load_deployment_target(
            args.config, args.target, confirm_production=args.confirm_production
        )
        if policy_only and not configured_target.operator_profile:
            raise DeployError("The selected target has no operator profile.")
        if (
            configured_target.operator_profile
            and not operator_update
            and not (args.build_only or args.health or args.drain)
        ):
            raise DeployError("This target requires its operator launcher.")
        runner = CommandRunner()
        descriptor = (
            validate_release_descriptor(runner, args.manifest, args.image_archive)
            if args.manifest is not None
            else None
        )
        target = _prepare_target(
            runner,
            configured_target,
            allow_prompt=not args.non_interactive,
        )
        origin = _discover_origin(runner, target, args.origin)
        if args.health:
            _remote_status(runner, expected_version=None, target=target)
            verify_public_ingress(origin)
            return 0

        if args.drain:
            before = _remote_status(
                runner, expected_version=None, require_healthy=False, target=target
            )
            pending = before.get("deployment")
            expected = pending.get("new_release") if pending else None
            if expected is not None and SEMVER_RE.fullmatch(expected) is None:
                raise DeployError("Pending deployment has an invalid Release version.")
            _ssh(
                runner,
                _remote_command(
                    [NOQUITLINGO_BIN, "drain", "--timeout", str(args.drain_timeout)]
                ),
                timeout=(
                    ONLINE_UPDATE_TIMEOUT
                    if pending and pending.get("phase") == "migrating"
                    else 600
                )
                + args.drain_timeout,
                target=target,
                privileged=True,
            )
            status = _remote_status(runner, expected_version=expected, target=target)
            verify_public_ingress(origin)
            if expected is not None:
                _ssh(
                    runner,
                    _remote_command(["rm", "-rf", "--", target.stage_path(expected)]),
                    timeout=30,
                    target=target,
                )
                cleanup_local_deploy_artifacts(
                    runner, deployed_version=status["current_release"]
                )
            print("Backend drainage completed.")
            if target.operator_profile:
                print(
                    "Operator policy is not verified by drainage. Run the operator launcher with --policy-only for this target before considering rollout complete."
                )
            return 0

        target_status = _remote_status(
            runner,
            expected_version=None,
            require_healthy=policy_only,
            target=target,
        )
        if target_status.get("deployment"):
            raise DeployError(
                "A backend deployment is unfinished; run the same launcher with --drain before building another Release."
            )
        if target_status.get("postgres_major") != "17":
            raise DeployError(
                "Normal deployment requires PostgreSQL 17 on the target; "
                "major-version upgrades are not supported."
            )
        current = target_status["current_release"]
        if policy_only and operator_update:
            step = operator_update(runner, target, current, current, None)
            if step.requires_maintenance:
                _confirm_maintenance(
                    f"Update operator files on the {target.environment_label} target with managed writers stopped?",
                    args.non_interactive,
                )
                rechecked = _remote_status(
                    runner, expected_version=current, target=target
                )
                if (
                    rechecked.get("deployment")
                    or rechecked["observed_alembic_revision"]
                    != target_status["observed_alembic_revision"]
                ):
                    raise DeployError("Target changed while confirming maintenance.")
                _lifecycle(runner, target, "backup", "--defer-start", "--yes")
            _apply_operator_update(runner, target, step)
            _remote_status(runner, expected_version=current, target=target)
            verify_public_ingress(origin)
            step.verify()
            print("Operator update verified. Application Release unchanged.")
            return 0
        commit = (
            descriptor.source_commit if descriptor is not None else _head_commit(runner)
        )
        print(
            f"  Using committed source {commit[:12]}; working-tree changes are excluded."
        )
        with (
            _committed_source(runner, commit) as source_root,
            ExitStack() as local_files,
        ):
            _check_target_runtime(runner, source_root, target=target)
            if (
                descriptor is None
                and args.version is None
                and args.bump is None
                and not args.build_only
                and not args.blue_green
            ):
                descriptor = _reusable_verified_release(
                    runner, commit, target_status["current_release"]
                )
            built_full_release = descriptor is None and not args.blue_green
            if descriptor is None:
                version = args.version
                if version is None:
                    bump = args.bump or "patch"
                    version = _select_auto_release_version(
                        target_status["current_release"], bump=bump
                    )
                    print(
                        f"  Auto-selected Release: {version} "
                        f"({bump} bump from {target_status['current_release']})."
                    )
                descriptor = build_release_descriptor(
                    runner,
                    version,
                    target_status,
                    target=target,
                    source_commit=commit,
                    source_root=source_root,
                    reuse_gateway=args.blue_green,
                )
                if args.build_only:
                    print(f"Release descriptor ready: {descriptor.root}")
                    return 0
            else:
                target_descriptor_root = None
                if args.manifest is None:
                    print(
                        f"  Reusing verified Release {descriptor.version}: {descriptor.manifest_path}"
                    )
                    target_descriptor_root = Path(
                        local_files.enter_context(
                            tempfile.TemporaryDirectory(
                                prefix="noquitlingo-target-release-"
                            )
                        )
                    )
                descriptor = _prepare_reused_release(
                    runner,
                    descriptor,
                    target_status,
                    target,
                    target_descriptor_root=target_descriptor_root,
                )
            operator = None
            if target.operator_profile and operator_update:
                operator = operator_update(
                    runner, target, current, descriptor.version, source_root
                )
                if operator.requires_maintenance and args.blue_green:
                    raise DeployError(
                        "Operator changes require maintenance, not --blue-green."
                    )
            s3_transfer = nullcontext()
            if args.s3:
                if descriptor.image_archive is None:
                    raise DeployError("--s3 requires a local image archive.")
                if not (source_root / "scripts" / S3_DOWNLOAD_NAME).is_file():
                    raise DeployError(
                        "The Release source does not contain the S3 downloader."
                    )
                s3_transfer = temporary_s3_archive(
                    descriptor.image_archive, S3_ENV_FILE
                )
            with s3_transfer as s3_archive:
                deploy_release(
                    runner,
                    descriptor,
                    target_status,
                    target=target,
                    origin=origin,
                    source_root=source_root,
                    blue_green=args.blue_green,
                    drain_timeout=args.drain_timeout,
                    min_available_mb=args.min_available_mb,
                    s3_archive=s3_archive,
                    non_interactive=args.non_interactive,
                    operator=operator,
                )
        if built_full_release:
            _remember_verified_release(descriptor)
        cleanup_local_deploy_artifacts(
            runner,
            deployed_version=descriptor.version,
        )
        print(f"Deployment complete: {descriptor.version}")
        if args.setup_admin:
            _setup_admin(runner, target)
        return 0
    except (DeployError, S3ArchiveError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    except subprocess.CalledProcessError as exc:
        if exc.stdout:
            print(exc.stdout, file=sys.stderr, end="")
        if exc.stderr:
            print(exc.stderr, file=sys.stderr, end="")
        print(
            f"ERROR: command failed with exit code {exc.returncode}: "
            f"{shlex.join(str(part) for part in exc.cmd)}",
            file=sys.stderr,
        )
        return 1
    except subprocess.TimeoutExpired as exc:
        print(f"ERROR: command timed out: {exc.cmd}", file=sys.stderr)
        return 1
    except (OSError, json.JSONDecodeError, tarfile.TarError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
