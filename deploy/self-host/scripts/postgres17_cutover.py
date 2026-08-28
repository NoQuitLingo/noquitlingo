#!/usr/bin/env python3
"""One-time, data-preserving PostgreSQL 16 to 17 Self-host cutover."""

from __future__ import annotations

import argparse
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime, timezone
import gzip
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from typing import Any


STATE_VERSION = 1
SOURCE_POSTGRES_MAJOR = 16
TARGET_POSTGRES_MAJOR = 17
TARGET_POSTGRES_VERSION = "17.11"
MINIMUM_FREE_BYTES = 5 * 1024**3
STATE_RELATIVE_PATH = Path("shared/postgres17-cutover/state.json")
SNAPSHOT_SQL = r"""
\pset tuples_only on
\pset format unaligned
\pset fieldsep '\t'
SELECT 'META', 'alembic_revision', version_num
FROM alembic_version
LIMIT 1;
SELECT 'META', 'server_version', current_setting('server_version');
SELECT 'META', 'data_checksums', current_setting('data_checksums');
SELECT 'META', 'encoding', pg_encoding_to_char(encoding)
FROM pg_database
WHERE datname = current_database();
SELECT 'META', 'lc_collate', datcollate
FROM pg_database
WHERE datname = current_database();
SELECT 'META', 'lc_ctype', datctype
FROM pg_database
WHERE datname = current_database();
SELECT 'META', 'locale_provider', datlocprovider
FROM pg_database
WHERE datname = current_database();
SELECT 'META', 'table_count', count(*)::text
FROM pg_tables
WHERE schemaname = 'public';
SELECT 'META', 'index_count', count(*)::text
FROM pg_indexes
WHERE schemaname = 'public';
SELECT 'META', 'constraint_count', count(*)::text
FROM pg_constraint AS constraint_row
JOIN pg_namespace AS namespace_row
  ON namespace_row.oid = constraint_row.connamespace
WHERE namespace_row.nspname = 'public';
SELECT 'META', 'invalid_index_count', count(*)::text
FROM pg_index AS index_row
JOIN pg_class AS class_row
  ON class_row.oid = index_row.indexrelid
JOIN pg_namespace AS namespace_row
  ON namespace_row.oid = class_row.relnamespace
WHERE namespace_row.nspname = 'public'
  AND NOT index_row.indisvalid;
SELECT 'EXT', extname, extversion
FROM pg_extension
ORDER BY extname;
SELECT format(
  'SELECT %L, %L, count(*)::text, md5(COALESCE(string_agg(row_hash, '''' ORDER BY row_hash), '''')) FROM (SELECT md5(row_to_json(row_value)::text) AS row_hash FROM %I.%I AS row_value) AS row_hashes;',
  'TABLE',
  format('%I.%I', schemaname, tablename),
  schemaname,
  tablename
)
FROM pg_tables
WHERE schemaname = 'public'
ORDER BY schemaname, tablename
\gexec
SELECT format(
  'SELECT %L, %L, last_value::text, is_called::text, %L, %L, %L, %L, %L, %L FROM %I.%I;',
  'SEQUENCE',
  format('%I.%I', schemaname, sequencename),
  increment_by::text,
  min_value::text,
  max_value::text,
  start_value::text,
  cache_size::text,
  cycle::text,
  schemaname,
  sequencename
)
FROM pg_sequences
WHERE schemaname = 'public'
ORDER BY schemaname, sequencename
\gexec
"""


class CutoverError(RuntimeError):
    """Raised when a cutover invariant fails."""


@dataclass(frozen=True)
class ReleaseInfo:
    path: Path
    version: str
    platform: str
    alembic_revision: str
    postgres_ref: str
    postgres_image_id: str
    postgres_major: int
    app_image_id: str
    gateway_image_id: str

    @classmethod
    def load(cls, path: Path) -> ReleaseInfo:
        path = path.resolve(strict=True)
        values = read_env_file(path / "release-bootstrap.env")
        required = (
            "RELEASE_VERSION",
            "RELEASE_PLATFORM",
            "ALEMBIC_REVISION",
            "DEFAULT_POSTGRES_IMAGE",
            "DEFAULT_POSTGRES_IMAGE_ID",
            "POSTGRES_MAJOR",
            "APP_IMAGE_ID",
            "GATEWAY_IMAGE_ID",
        )
        missing = [key for key in required if not values.get(key)]
        if missing:
            raise CutoverError(
                f"Release {path} is missing bootstrap values: {', '.join(missing)}"
            )
        try:
            postgres_major = int(values["POSTGRES_MAJOR"])
        except ValueError as exc:
            raise CutoverError("Release PostgreSQL major is not an integer.") from exc
        for key in (
            "DEFAULT_POSTGRES_IMAGE_ID",
            "APP_IMAGE_ID",
            "GATEWAY_IMAGE_ID",
        ):
            require_image_id(values[key], key)
        return cls(
            path=path,
            version=values["RELEASE_VERSION"],
            platform=values["RELEASE_PLATFORM"],
            alembic_revision=values["ALEMBIC_REVISION"],
            postgres_ref=values["DEFAULT_POSTGRES_IMAGE"],
            postgres_image_id=values["DEFAULT_POSTGRES_IMAGE_ID"],
            postgres_major=postgres_major,
            app_image_id=values["APP_IMAGE_ID"],
            gateway_image_id=values["GATEWAY_IMAGE_ID"],
        )

    def state_value(self) -> dict[str, Any]:
        return {
            "release_path": str(self.path),
            "release_version": self.version,
            "postgres_ref": self.postgres_ref,
            "postgres_image_id": self.postgres_image_id,
            "postgres_major": self.postgres_major,
        }


@dataclass(frozen=True)
class CutoverPaths:
    root: Path
    shared_root: Path
    data_root: Path
    backup_root: Path
    canonical_data: Path
    staging_data: Path
    retained_source_data: Path
    state_path: Path
    import_dump: Path
    source_snapshot: Path
    target_snapshot: Path

    @classmethod
    def create(
        cls,
        root: Path,
        user_env: Mapping[str, str],
        *,
        retained_source_data: str | None = None,
    ) -> CutoverPaths:
        shared_root = root / "shared"
        data_root = absolute_config_path(user_env, "DATA_ROOT")
        backup_root = absolute_config_path(user_env, "BACKUP_ROOT")
        canonical_data = data_root / "postgres"
        staging_data = data_root / "postgres-17-staging"
        if retained_source_data is None:
            suffix = utc_now().strftime("%Y%m%dT%H%M%SZ")
            retained = data_root / f"postgres-16-pre-cutover-{suffix}"
        else:
            retained = Path(retained_source_data)
        state_path = root / STATE_RELATIVE_PATH
        state_root = state_path.parent
        return cls(
            root=root,
            shared_root=shared_root,
            data_root=data_root,
            backup_root=backup_root,
            canonical_data=canonical_data,
            staging_data=staging_data,
            retained_source_data=retained,
            state_path=state_path,
            import_dump=state_root / "postgres17-import.sql",
            source_snapshot=state_root / "source-invariants.json",
            target_snapshot=state_root / "target-invariants.json",
        )

    def validate(self, *, require_canonical: bool = True) -> None:
        if self.data_root.is_symlink():
            raise CutoverError(f"DATA_ROOT must not be a symlink: {self.data_root}")
        resolved_root = self.data_root.resolve(strict=True)
        for path, expected_name in (
            (self.canonical_data, "postgres"),
            (self.staging_data, "postgres-17-staging"),
        ):
            if (
                path.name != expected_name
                or path.parent.resolve(strict=True) != resolved_root
            ):
                raise CutoverError(f"Unsafe PostgreSQL cutover path: {path}")
            if path.is_symlink():
                raise CutoverError(
                    f"PostgreSQL cutover paths must not be symlinks: {path}"
                )
        retained = self.retained_source_data
        if (
            retained.parent.resolve(strict=True) != resolved_root
            or not retained.name.startswith("postgres-16-pre-cutover-")
            or retained.is_symlink()
        ):
            raise CutoverError(f"Unsafe retained PostgreSQL 16 path: {retained}")
        if require_canonical and not self.canonical_data.is_dir():
            raise CutoverError(
                f"Canonical PostgreSQL directory is missing: {self.canonical_data}"
            )
        if self.backup_root.is_symlink() or not self.backup_root.is_dir():
            raise CutoverError(
                f"BACKUP_ROOT is missing or a symlink: {self.backup_root}"
            )
        if self.canonical_data.exists() and (
            os.stat(self.canonical_data).st_dev != os.stat(self.data_root).st_dev
        ):
            raise CutoverError(
                "Canonical PostgreSQL data is not on DATA_ROOT filesystem."
            )

    def state_value(self) -> dict[str, str]:
        return {
            "canonical_data": str(self.canonical_data),
            "staging_data": str(self.staging_data),
            "retained_source_data": str(self.retained_source_data),
            "import_dump": str(self.import_dump),
            "source_snapshot": str(self.source_snapshot),
            "target_snapshot": str(self.target_snapshot),
        }


class Runner:
    def run(
        self,
        command: Sequence[str],
        *,
        input_text: str | None = None,
        capture_output: bool = True,
        env: Mapping[str, str] | None = None,
        timeout: int = 300,
    ) -> subprocess.CompletedProcess[str]:
        printable = " ".join(shlex_quote(part) for part in command)
        print(f"+ {printable}", flush=True)
        result = subprocess.run(
            list(command),
            input=input_text,
            capture_output=capture_output,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=None if env is None else dict(env),
            timeout=timeout,
            check=False,
        )
        if result.returncode != 0:
            stderr = result.stderr.strip() if result.stderr else ""
            raise CutoverError(
                f"Command failed ({result.returncode}): {printable}"
                + (f"\n{stderr}" if stderr else "")
            )
        return result

    def run_to_file(
        self,
        command: Sequence[str],
        output: Path,
        *,
        env: Mapping[str, str] | None = None,
        timeout: int = 1800,
    ) -> None:
        printable = " ".join(shlex_quote(part) for part in command)
        print(f"+ {printable} > {output}", flush=True)
        temporary = output.with_name(f".{output.name}.tmp.{os.getpid()}")
        temporary.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        try:
            with temporary.open("wb") as stream:
                os.chmod(temporary, 0o600)
                result = subprocess.run(
                    list(command),
                    stdout=stream,
                    stderr=subprocess.PIPE,
                    env=None if env is None else dict(env),
                    timeout=timeout,
                    check=False,
                )
                stream.flush()
                os.fsync(stream.fileno())
            if result.returncode != 0:
                stderr = result.stderr.decode("utf-8", errors="replace").strip()
                raise CutoverError(
                    f"Command failed ({result.returncode}): {printable}"
                    + (f"\n{stderr}" if stderr else "")
                )
            os.replace(temporary, output)
            fsync_directory(output.parent)
        finally:
            temporary.unlink(missing_ok=True)

    def run_from_file(
        self,
        command: Sequence[str],
        input_path: Path,
        *,
        env: Mapping[str, str] | None = None,
        timeout: int = 1800,
    ) -> None:
        printable = " ".join(shlex_quote(part) for part in command)
        print(f"+ {printable} < {input_path}", flush=True)
        with input_path.open("rb") as stream:
            result = subprocess.run(
                list(command),
                stdin=stream,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                env=None if env is None else dict(env),
                timeout=timeout,
                check=False,
            )
        if result.returncode != 0:
            stderr = result.stderr.decode("utf-8", errors="replace").strip()
            raise CutoverError(
                f"Command failed ({result.returncode}): {printable}"
                + (f"\n{stderr}" if stderr else "")
            )


class Compose:
    def __init__(
        self,
        *,
        runtime_root: Path,
        root: Path,
        release: ReleaseInfo,
        user_env: Mapping[str, str],
        target_release: ReleaseInfo,
        paths: CutoverPaths,
        locale_arguments: str = "--locale-provider=libc --locale=en_US.utf8",
        runner: Runner,
    ) -> None:
        self.runtime_root = runtime_root
        self.root = root
        self.release = release
        self.user_env = user_env
        self.target_release = target_release
        self.paths = paths
        self.locale_arguments = locale_arguments
        self.runner = runner

    def command(self, arguments: Sequence[str], *, cutover: bool = False) -> list[str]:
        files = [self.runtime_root / "compose.yml"]
        use_https = self.user_env.get("USE_HTTPS", "").lower()
        if use_https == "true":
            files.append(self.runtime_root / "compose.https.yml")
        elif use_https != "false":
            raise CutoverError("USE_HTTPS must be true or false.")
        override = self.root / "shared/compose.override.yml"
        if override.is_file():
            files.append(override)
        if cutover:
            files.append(self.runtime_root / "compose.postgres17-cutover.yml")
        command = [
            "docker",
            "compose",
            "--project-directory",
            str(self.runtime_root),
            "--env-file",
            str(self.root / "shared/.env"),
            "--env-file",
            str(self.release.path / "release-bootstrap.env"),
            "--env-file",
            str(self.root / "shared/runtime.env"),
        ]
        for compose_file in files:
            command.extend(("-f", str(compose_file)))
        command.extend(arguments)
        return command

    def environment(self) -> dict[str, str]:
        environment = os.environ.copy()
        environment.update(
            {
                "LUMORA_USER_ENV_PATH": str(self.root / "shared/.env"),
                "LUMORA_MAINTENANCE_ROOT": str(self.root / "shared/maintenance"),
                "CUTOVER_POSTGRES_IMAGE": self.target_release.postgres_ref,
                "CUTOVER_STAGING_DATA_PATH": str(self.paths.staging_data),
                "CUTOVER_POSTGRES_INITDB_ARGS": self.locale_arguments,
            }
        )
        return environment

    def run(
        self,
        arguments: Sequence[str],
        *,
        cutover: bool = False,
        input_text: str | None = None,
        capture_output: bool = True,
        timeout: int = 300,
    ) -> subprocess.CompletedProcess[str]:
        return self.runner.run(
            self.command(arguments, cutover=cutover),
            input_text=input_text,
            capture_output=capture_output,
            env=self.environment(),
            timeout=timeout,
        )

    def client_command(self, host: str, arguments: Sequence[str]) -> list[str]:
        return self.command(
            [
                "run",
                "--rm",
                "-T",
                "--no-deps",
                "-e",
                f"PGHOST={host}",
                "postgres17-client",
                *arguments,
            ],
            cutover=True,
        )


class Postgres17Cutover:
    def __init__(
        self,
        *,
        root: Path,
        runtime_root: Path,
        target_release_path: Path | None,
        runner: Runner | None = None,
        minimum_free_bytes: int = MINIMUM_FREE_BYTES,
    ) -> None:
        self.root = root.resolve(strict=True)
        self.runtime_root = runtime_root.resolve(strict=True)
        self.target_release_path = (
            None
            if target_release_path is None
            else target_release_path.resolve(strict=True)
        )
        self.runner = runner or Runner()
        self.minimum_free_bytes = minimum_free_bytes
        self.user_env = read_env_file(self.root / "shared/.env")
        self.runtime_env_path = self.root / "shared/runtime.env"
        self.maintenance_file = self.root / "shared/maintenance/enabled"
        self.current_link = self.root / "current"
        self.previous_link = self.root / "previous"
        self.state_path = self.root / STATE_RELATIVE_PATH

    def apply(self) -> None:
        if self.target_release_path is None:
            raise CutoverError("apply requires a target Release.")
        target = ReleaseInfo.load(self.target_release_path)
        state = self.load_state()
        if state is None:
            source = ReleaseInfo.load(resolve_release_link(self.current_link))
            paths = CutoverPaths.create(self.root, self.user_env)
            self.preflight_new(source, target, paths)
            state = self.initial_state(source, target, paths)
            self.write_state(state)
        else:
            self.validate_state(state)
            source = ReleaseInfo.load(Path(state["source"]["release_path"]))
            recorded_target = ReleaseInfo.load(Path(state["target"]["release_path"]))
            if (
                recorded_target.path != target.path
                or recorded_target.version != target.version
            ):
                raise CutoverError(
                    "The supplied target Release does not match the recorded cutover."
                )
            target = recorded_target
            paths = CutoverPaths.create(
                self.root,
                self.user_env,
                retained_source_data=state["paths"]["retained_source_data"],
            )
            paths.validate(require_canonical=False)

        phase = state["phase"]
        if phase == "rolled_back":
            raise CutoverError(
                "This cutover was rolled back after target traffic. Preserve the recorded "
                "PostgreSQL 17 data and start a new reviewed cutover instead of resuming."
            )
        if phase == "not_started":
            self.prepare(source, target, paths, state)
            state = self.require_state()
            phase = state["phase"]
        if phase == "prepared":
            self.swap(source, target, paths, state)
            state = self.require_state()
            phase = state["phase"]
        if phase == "swapped":
            self.activate(source, target, paths, state)
            state = self.require_state()
            phase = state["phase"]
        if phase == "healthy":
            self.verify_healthy_resume(target, paths, state)
            print(
                f"PostgreSQL 17 cutover is healthy on {target.version}; "
                "PostgreSQL 16 rollback data is retained until finalize."
            )
            return
        raise CutoverError(f"Unsupported cutover phase: {phase}")

    def rollback(self, *, accept_data_loss: bool) -> None:
        state = self.require_state()
        self.validate_state(state)
        phase = state["phase"]
        if phase == "finalized":
            raise CutoverError("The PostgreSQL 16 rollback data was already finalized.")
        if phase == "rolled_back":
            print("PostgreSQL 17 cutover is already rolled back.")
            return
        traffic_enabled = bool(state.get("target_traffic_enabled"))
        if traffic_enabled and not accept_data_loss:
            raise CutoverError(
                "PostgreSQL 17 traffic was enabled. Re-run rollback with "
                "--accept-data-loss to acknowledge that PostgreSQL 17 writes will "
                "not be present after rollback."
            )
        source = ReleaseInfo.load(Path(state["source"]["release_path"]))
        target = ReleaseInfo.load(Path(state["target"]["release_path"]))
        paths = CutoverPaths.create(
            self.root,
            self.user_env,
            retained_source_data=state["paths"]["retained_source_data"],
        )
        paths.validate(require_canonical=False)
        self.enable_maintenance()
        target_compose = self.compose(target, target, paths)
        self.stop_application_services(target_compose)
        self.stop_and_remove_postgres(target_compose)
        staging_compose = self.compose(source, target, paths)
        staging_compose.run(
            ["rm", "-sf", "postgres17-staging"],
            cutover=True,
            capture_output=False,
        )

        canonical_major = read_pg_major(paths.canonical_data)
        retained_major = read_pg_major(paths.retained_source_data)
        preserved_target: Path | None = None
        if (
            canonical_major == TARGET_POSTGRES_MAJOR
            and retained_major == SOURCE_POSTGRES_MAJOR
        ):
            if traffic_enabled:
                suffix = utc_now().strftime("%Y%m%dT%H%M%SZ")
                preserved_target = paths.data_root / f"postgres-17-rolled-back-{suffix}"
                ensure_exact_child(
                    preserved_target, paths.data_root, "postgres-17-rolled-back-"
                )
                if preserved_target.exists():
                    raise CutoverError(
                        f"Rolled-back PostgreSQL 17 path already exists: {preserved_target}"
                    )
                os.rename(paths.canonical_data, preserved_target)
            else:
                remove_exact_tree(
                    paths.staging_data, paths.data_root, "postgres-17-staging"
                )
                os.rename(paths.canonical_data, paths.staging_data)
            os.rename(paths.retained_source_data, paths.canonical_data)
            fsync_directory(paths.data_root)
        elif canonical_major != SOURCE_POSTGRES_MAJOR:
            raise CutoverError(
                "Rollback data layout is ambiguous; no directories were removed."
            )

        self.write_runtime_image(source.postgres_ref, source.postgres_image_id)
        self.set_release_link(self.current_link, source.path)
        self.set_release_link(self.previous_link, target.path)
        source_compose = self.compose(source, target, paths)
        source_compose.run(["up", "-d", "--no-build", "postgres"], capture_output=False)
        self.wait_for_service(source_compose, "postgres", 180)
        self.start_application_services(source_compose)
        self.validate_active_release(source_compose, source, expected_major=16)
        self.disable_maintenance()
        if not self.ingress_healthy(source_compose):
            self.enable_maintenance()
            raise CutoverError("Ingress failed after PostgreSQL 16 rollback.")

        if traffic_enabled:
            state["phase"] = "rolled_back"
            state["rolled_back_target_data_path"] = str(preserved_target)
            state["timestamps"]["rolled_back_at"] = iso_now()
            self.write_state(state)
            print(
                "Rolled back to PostgreSQL 16. PostgreSQL 17 writes were excluded; "
                f"the target data was retained at {preserved_target}."
            )
        else:
            remove_exact_tree(
                paths.staging_data, paths.data_root, "postgres-17-staging"
            )
            self.remove_transition_artifacts(paths, keep_state=False)
            print("Rolled back to PostgreSQL 16 without target traffic or data loss.")

    def finalize(self) -> None:
        state = self.require_state()
        self.validate_state(state)
        if state["phase"] != "healthy" or not state.get("target_traffic_enabled"):
            raise CutoverError(
                "Only a healthy, traffic-enabled PG17 cutover can finalize."
            )
        target = ReleaseInfo.load(Path(state["target"]["release_path"]))
        source = ReleaseInfo.load(Path(state["source"]["release_path"]))
        paths = CutoverPaths.create(
            self.root,
            self.user_env,
            retained_source_data=state["paths"]["retained_source_data"],
        )
        paths.validate()
        if self.maintenance_file.exists():
            raise CutoverError("Refusing to finalize while maintenance is enabled.")
        self.verify_healthy_resume(target, paths, state)
        target_backup = state.get("artifacts", {}).get("target_backup", {})
        self.verify_backup(
            Path(target_backup.get("path", "")),
            expected_major=TARGET_POSTGRES_MAJOR,
            expected_revision=target.alembic_revision,
            expected_release=target.version,
        )
        scheduled = self.find_verified_scheduled_backup(
            paths.backup_root,
            after=state["timestamps"]["healthy_at"],
            target=target,
        )
        if scheduled is None:
            raise CutoverError(
                "No verified scheduled PostgreSQL 17 backup exists after the cutover."
            )
        if read_pg_major(paths.retained_source_data) != SOURCE_POSTGRES_MAJOR:
            raise CutoverError("Retained PostgreSQL 16 data is missing or invalid.")
        remove_exact_tree(
            paths.retained_source_data,
            paths.data_root,
            "postgres-16-pre-cutover-",
        )
        self.remove_source_postgres_image(source)
        if self.previous_link.is_symlink() and (
            self.previous_link.resolve(strict=True) == source.path
        ):
            self.previous_link.unlink()
        state["phase"] = "finalized"
        state["timestamps"]["finalized_at"] = iso_now()
        state["artifacts"]["scheduled_target_backup"] = scheduled
        self.write_state(state)
        self.remove_transition_artifacts(paths, keep_state=False)
        print(
            "Finalized PostgreSQL 17. The PostgreSQL 16 data directory and image "
            "were removed; operator-retained SQL backups were not removed."
        )

    def preflight_new(
        self,
        source: ReleaseInfo,
        target: ReleaseInfo,
        paths: CutoverPaths,
    ) -> None:
        if self.maintenance_file.exists():
            raise CutoverError("Production is already in maintenance mode.")
        paths.validate()
        validate_release_pair(source, target)
        if resolve_release_link(self.current_link) != source.path:
            raise CutoverError("Current Release changed during cutover preflight.")
        runtime_values = read_env_file(self.runtime_env_path)
        if runtime_values.get("POSTGRES_IMAGE") != source.postgres_ref or (
            runtime_values.get("POSTGRES_IMAGE_ID") != source.postgres_image_id
        ):
            raise CutoverError("runtime.env does not match the PostgreSQL 16 Release.")
        require_host_platform(source.platform)
        if target.platform != source.platform:
            raise CutoverError("Source and target Release platforms differ.")
        self.verify_image_identity(target.postgres_ref, target.postgres_image_id)
        free_bytes = shutil.disk_usage(paths.data_root).free
        if free_bytes < self.minimum_free_bytes:
            raise CutoverError(
                f"PostgreSQL 17 cutover requires at least {self.minimum_free_bytes} "
                f"free bytes; observed {free_bytes}."
            )
        source_compose = self.compose(source, target, paths)
        observed_version = self.observed_postgres_version(source_compose, "postgres")
        if postgres_major(observed_version) != SOURCE_POSTGRES_MAJOR:
            raise CutoverError(
                f"Expected active PostgreSQL 16, observed {observed_version}."
            )
        observed_revision = self.observed_revision(source_compose, "postgres")
        if observed_revision != source.alembic_revision:
            raise CutoverError(
                f"Active Alembic revision {observed_revision} does not match "
                f"{source.alembic_revision}."
            )
        if read_pg_major(paths.canonical_data) != SOURCE_POSTGRES_MAJOR:
            raise CutoverError("Canonical data directory is not PostgreSQL 16.")
        if paths.staging_data.exists() or paths.retained_source_data.exists():
            raise CutoverError("A PostgreSQL cutover data path already exists.")

    def initial_state(
        self,
        source: ReleaseInfo,
        target: ReleaseInfo,
        paths: CutoverPaths,
    ) -> dict[str, Any]:
        return {
            "state_version": STATE_VERSION,
            "phase": "not_started",
            "source": source.state_value(),
            "target": target.state_value(),
            "paths": paths.state_value(),
            "alembic_revision": source.alembic_revision,
            "artifacts": {},
            "target_traffic_enabled": False,
            "timestamps": {"created_at": iso_now()},
        }

    def prepare(
        self,
        source: ReleaseInfo,
        target: ReleaseInfo,
        paths: CutoverPaths,
        state: dict[str, Any],
    ) -> None:
        print("Preparing PostgreSQL 17 while PostgreSQL 16 remains authoritative.")
        self.enable_maintenance()
        source_compose = self.compose(source, target, paths)
        self.stop_application_services(source_compose)
        self.wait_for_service(source_compose, "postgres", 60)

        source_snapshot = self.capture_snapshot(source_compose, host="postgres")
        require_snapshot_source(source_snapshot, source)
        atomic_write_json(paths.source_snapshot, source_snapshot)
        state["artifacts"]["source_snapshot"] = artifact_for_file(paths.source_snapshot)
        state["artifacts"]["source_invariant_digest"] = invariant_digest(
            source_snapshot
        )
        self.write_state(state)

        source_backup = self.create_backup(
            source_compose,
            label="pre-postgres17-cutover",
            release=source,
        )
        state["artifacts"]["source_backup"] = source_backup
        self.write_state(state)

        locale_arguments = locale_initdb_arguments(source_snapshot)
        cutover_compose = self.compose(
            source,
            target,
            paths,
            locale_arguments=locale_arguments,
        )
        client_version = cutover_compose.run(
            [
                "run",
                "--rm",
                "-T",
                "--no-deps",
                "postgres17-client",
                "pg_dump",
                "--version",
            ],
            cutover=True,
        ).stdout.strip()
        if TARGET_POSTGRES_VERSION not in client_version:
            raise CutoverError(
                f"Import must use PostgreSQL {TARGET_POSTGRES_VERSION} client; "
                f"observed {client_version}."
            )
        cutover_compose.runner.run_to_file(
            cutover_compose.client_command(
                "postgres", ["pg_dump", "--no-owner", "--no-privileges"]
            ),
            paths.import_dump,
            env=cutover_compose.environment(),
        )
        state["artifacts"]["import_dump"] = artifact_for_file(paths.import_dump)
        state["artifacts"]["import_dump"]["client_version"] = client_version
        state["artifacts"]["import_dump"]["source_server_version"] = source_snapshot[
            "metadata"
        ]["server_version"]
        self.write_state(state)

        cutover_compose.run(
            ["rm", "-sf", "postgres17-staging"],
            cutover=True,
            capture_output=False,
        )
        remove_exact_tree(paths.staging_data, paths.data_root, "postgres-17-staging")
        paths.staging_data.mkdir(mode=0o700)
        cutover_compose.run(
            ["up", "-d", "--no-build", "postgres17-staging"],
            cutover=True,
            capture_output=False,
        )
        self.wait_for_service(cutover_compose, "postgres17-staging", 180, cutover=True)
        target_version = self.observed_postgres_version(
            cutover_compose, "postgres17-staging", cutover=True
        )
        if target_version != TARGET_POSTGRES_VERSION:
            raise CutoverError(
                f"Expected PostgreSQL {TARGET_POSTGRES_VERSION}, observed "
                f"{target_version}."
            )
        cutover_compose.runner.run_from_file(
            cutover_compose.client_command(
                "postgres17-staging",
                ["psql", "-X", "-v", "ON_ERROR_STOP=1"],
            ),
            paths.import_dump,
            env=cutover_compose.environment(),
        )
        cutover_compose.run(
            [
                "run",
                "--rm",
                "-T",
                "--no-deps",
                "-e",
                "PGHOST=postgres17-staging",
                "postgres17-client",
                "psql",
                "-X",
                "-v",
                "ON_ERROR_STOP=1",
                "-c",
                "CREATE EXTENSION IF NOT EXISTS pg_stat_statements",
            ],
            cutover=True,
            capture_output=False,
        )
        cutover_compose.run(
            [
                "run",
                "--rm",
                "-T",
                "--no-deps",
                "-e",
                "PGHOST=postgres17-staging",
                "postgres17-client",
                "vacuumdb",
                "--analyze-in-stages",
            ],
            cutover=True,
            capture_output=False,
            timeout=1800,
        )
        target_snapshot = self.capture_snapshot(
            cutover_compose, host="postgres17-staging"
        )
        compare_snapshots(source_snapshot, target_snapshot)
        atomic_write_json(paths.target_snapshot, target_snapshot)
        state["artifacts"]["target_snapshot"] = artifact_for_file(paths.target_snapshot)
        state["artifacts"]["target_invariant_digest"] = invariant_digest(
            target_snapshot
        )
        cutover_compose.run(
            ["stop", "postgres17-staging"],
            cutover=True,
            capture_output=False,
        )
        cutover_compose.run(
            ["rm", "-f", "postgres17-staging"],
            cutover=True,
            capture_output=False,
        )
        state["phase"] = "prepared"
        state["timestamps"]["prepared_at"] = iso_now()
        self.write_state(state)
        print("PostgreSQL 17 restore and all data invariants are prepared.")

    def swap(
        self,
        source: ReleaseInfo,
        target: ReleaseInfo,
        paths: CutoverPaths,
        state: dict[str, Any],
    ) -> None:
        print("Atomically selecting the prepared PostgreSQL 17 cluster.")
        self.enable_maintenance()
        source_compose = self.compose(source, target, paths)
        self.stop_application_services(source_compose)
        self.stop_and_remove_postgres(source_compose)

        canonical_major = read_pg_major(paths.canonical_data)
        staging_major = read_pg_major(paths.staging_data)
        retained_major = read_pg_major(paths.retained_source_data)
        if (
            canonical_major == SOURCE_POSTGRES_MAJOR
            and staging_major == TARGET_POSTGRES_MAJOR
            and retained_major is None
        ):
            os.rename(paths.canonical_data, paths.retained_source_data)
            try:
                os.rename(paths.staging_data, paths.canonical_data)
            except Exception:
                os.rename(paths.retained_source_data, paths.canonical_data)
                fsync_directory(paths.data_root)
                raise
            fsync_directory(paths.data_root)
        elif (
            canonical_major is None
            and staging_major == TARGET_POSTGRES_MAJOR
            and retained_major == SOURCE_POSTGRES_MAJOR
        ):
            os.rename(paths.staging_data, paths.canonical_data)
            fsync_directory(paths.data_root)
        elif not (
            canonical_major == TARGET_POSTGRES_MAJOR
            and staging_major is None
            and retained_major == SOURCE_POSTGRES_MAJOR
        ):
            raise CutoverError(
                "PostgreSQL data directories do not match a resumable swap state."
            )

        self.write_runtime_image(target.postgres_ref, target.postgres_image_id)
        self.set_release_link(self.previous_link, source.path)
        self.set_release_link(self.current_link, target.path)
        state["phase"] = "swapped"
        state["timestamps"]["swapped_at"] = iso_now()
        self.write_state(state)
        print("PostgreSQL 17 is selected under maintenance; traffic is still closed.")

    def activate(
        self,
        source: ReleaseInfo,
        target: ReleaseInfo,
        paths: CutoverPaths,
        state: dict[str, Any],
    ) -> None:
        del source
        print("Starting and verifying PostgreSQL 17 before opening traffic.")
        self.enable_maintenance()
        target_compose = self.compose(target, target, paths)
        target_compose.run(["up", "-d", "--no-build", "postgres"], capture_output=False)
        self.wait_for_service(target_compose, "postgres", 180)
        target_compose.run(
            [
                "exec",
                "-T",
                "postgres",
                "sh",
                "-c",
                'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" '
                '-c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements"',
            ],
            capture_output=False,
        )
        # Compare exact user data before an application process can create
        # legitimate operational rows during startup.
        source_snapshot = read_snapshot(paths.source_snapshot)
        target_snapshot = self.capture_snapshot(target_compose, host="postgres")
        compare_snapshots(source_snapshot, target_snapshot)
        atomic_write_json(paths.target_snapshot, target_snapshot)
        state["artifacts"]["target_snapshot"] = artifact_for_file(paths.target_snapshot)
        state["artifacts"]["target_invariant_digest"] = invariant_digest(
            target_snapshot
        )
        self.write_state(state)
        self.start_application_services(target_compose)
        self.validate_active_release(
            target_compose, target, expected_major=TARGET_POSTGRES_MAJOR
        )
        target_backup = self.create_backup(
            target_compose,
            label="post-postgres17-cutover",
            release=target,
        )
        state["artifacts"]["target_backup"] = target_backup
        state["phase"] = "healthy"
        state["target_traffic_enabled"] = True
        state["timestamps"]["healthy_at"] = iso_now()
        self.write_state(state)
        self.disable_maintenance()
        if not self.ingress_healthy(target_compose):
            self.enable_maintenance()
            raise CutoverError(
                "Ingress failed after selecting PostgreSQL 17; maintenance was restored."
            )
        print("PostgreSQL 17 is healthy and production traffic is open.")

    def verify_healthy_resume(
        self,
        target: ReleaseInfo,
        paths: CutoverPaths,
        state: dict[str, Any],
    ) -> None:
        target_compose = self.compose(target, target, paths)
        self.validate_active_release(
            target_compose, target, expected_major=TARGET_POSTGRES_MAJOR
        )
        source_snapshot = read_snapshot(paths.source_snapshot)
        prepared_target = read_snapshot(paths.target_snapshot)
        compare_snapshots(source_snapshot, prepared_target)
        target_artifact = state.get("artifacts", {}).get("target_snapshot", {})
        if target_artifact.get("sha256") != sha256_file(paths.target_snapshot):
            raise CutoverError(
                "Recorded PostgreSQL 17 invariant snapshot was modified."
            )
        if state.get("artifacts", {}).get(
            "target_invariant_digest"
        ) != invariant_digest(prepared_target):
            raise CutoverError("Recorded PostgreSQL 17 invariant digest is incorrect.")
        active_snapshot = self.capture_snapshot(target_compose, host="postgres")
        compare_snapshot_structure(prepared_target, active_snapshot)
        target_backup = state.get("artifacts", {}).get("target_backup", {})
        self.verify_backup(
            Path(target_backup.get("path", "")),
            expected_major=TARGET_POSTGRES_MAJOR,
            expected_revision=target.alembic_revision,
            expected_release=target.version,
        )
        if self.maintenance_file.exists():
            self.disable_maintenance()
        if not self.ingress_healthy(target_compose):
            self.enable_maintenance()
            raise CutoverError("PostgreSQL 17 ingress verification failed.")

    def compose(
        self,
        release: ReleaseInfo,
        target: ReleaseInfo,
        paths: CutoverPaths,
        *,
        locale_arguments: str = "--locale-provider=libc --locale=en_US.utf8",
    ) -> Compose:
        return Compose(
            runtime_root=self.runtime_root,
            root=self.root,
            release=release,
            user_env=self.user_env,
            target_release=target,
            paths=paths,
            locale_arguments=locale_arguments,
            runner=self.runner,
        )

    def capture_snapshot(self, compose: Compose, *, host: str) -> dict[str, Any]:
        result = compose.run(
            [
                "run",
                "--rm",
                "-T",
                "--no-deps",
                "-e",
                f"PGHOST={host}",
                "postgres17-client",
                "psql",
                "-X",
                "-v",
                "ON_ERROR_STOP=1",
                "-qAt",
                "-F",
                "\t",
            ],
            cutover=True,
            input_text=SNAPSHOT_SQL,
            timeout=1800,
        )
        return parse_snapshot(result.stdout)

    def create_backup(
        self,
        compose: Compose,
        *,
        label: str,
        release: ReleaseInfo,
    ) -> dict[str, Any]:
        result = compose.run(
            [
                "run",
                "--rm",
                "--no-deps",
                "-e",
                f"BACKUP_LABEL={label}",
                "-e",
                f"RELEASE_VERSION={release.version}",
                "-e",
                f"EXPECTED_ALEMBIC_REVISION={release.alembic_revision}",
                "--entrypoint",
                "/bin/sh",
                "backup-cron",
                "/usr/local/bin/lumoralingo-backup",
            ],
            timeout=1800,
        )
        match = re.findall(
            r"^Database backup complete: /backups/(.+)$", result.stdout, re.MULTILINE
        )
        if not match:
            raise CutoverError("Backup command did not report its output file.")
        backup = compose.paths.backup_root / match[-1]
        return self.verify_backup(
            backup,
            expected_major=release.postgres_major,
            expected_revision=release.alembic_revision,
            expected_release=release.version,
            expected_label=label,
        )

    def verify_backup(
        self,
        backup: Path,
        *,
        expected_major: int,
        expected_revision: str,
        expected_release: str,
        expected_label: str | None = None,
    ) -> dict[str, Any]:
        if not str(backup):
            raise CutoverError("Backup path is missing from cutover state.")
        backup = backup.resolve(strict=True)
        backup_root = absolute_config_path(self.user_env, "BACKUP_ROOT").resolve(
            strict=True
        )
        if backup.parent != backup_root or backup.is_symlink():
            raise CutoverError(f"Backup path is outside BACKUP_ROOT: {backup}")
        manifest_path = Path(f"{backup}.manifest.json")
        if not manifest_path.is_file() or manifest_path.is_symlink():
            raise CutoverError(f"Backup manifest is missing: {manifest_path}")
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        digest = sha256_file(backup)
        expected_sha = manifest.get("sha256")
        if digest != expected_sha:
            raise CutoverError(f"Backup SHA-256 mismatch: {backup}")
        if backup.stat().st_size != manifest.get("size_bytes"):
            raise CutoverError(f"Backup size mismatch: {backup}")
        with gzip.open(backup, "rb") as stream:
            while stream.read(1024 * 1024):
                pass
        checks = {
            "postgres_major": expected_major,
            "alembic_revision": expected_revision,
            "release_version": expected_release,
            "filename": backup.name,
        }
        for key, expected in checks.items():
            if manifest.get(key) != expected:
                raise CutoverError(
                    f"Backup {key} mismatch: {manifest.get(key)!r} != {expected!r}"
                )
        if expected_label is not None and manifest.get("label") != expected_label:
            raise CutoverError("Backup label does not match the cutover phase.")
        return {
            "path": str(backup),
            "manifest_path": str(manifest_path),
            "sha256": digest,
            "size_bytes": backup.stat().st_size,
            "created_at": manifest.get("created_at"),
            "label": manifest.get("label"),
            "postgres_version": manifest.get("postgres_version"),
            "postgres_major": manifest.get("postgres_major"),
        }

    def find_verified_scheduled_backup(
        self,
        backup_root: Path,
        *,
        after: str,
        target: ReleaseInfo,
    ) -> dict[str, Any] | None:
        cutoff = parse_timestamp(after)
        candidates: list[tuple[datetime, Path]] = []
        for manifest_path in backup_root.glob("lumoralingo-*.sql.gz.manifest.json"):
            try:
                manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
                created_at = parse_timestamp(str(manifest.get("created_at", "")))
            except (OSError, ValueError, json.JSONDecodeError):
                continue
            if manifest.get("label") == "scheduled" and created_at > cutoff:
                candidates.append(
                    (
                        created_at,
                        Path(str(manifest_path).removesuffix(".manifest.json")),
                    )
                )
        for _, backup in sorted(candidates, reverse=True):
            try:
                return self.verify_backup(
                    backup,
                    expected_major=TARGET_POSTGRES_MAJOR,
                    expected_revision=target.alembic_revision,
                    expected_release=target.version,
                    expected_label="scheduled",
                )
            except CutoverError:
                continue
        return None

    def validate_active_release(
        self,
        compose: Compose,
        release: ReleaseInfo,
        *,
        expected_major: int,
    ) -> None:
        for service, timeout in (
            ("postgres", 180),
            ("dictionary-service", 180),
            ("app", 300),
            ("gateway", 180),
            ("backup-cron", 60),
        ):
            self.wait_for_service(compose, service, timeout)
        observed_version = self.observed_postgres_version(compose, "postgres")
        if postgres_major(observed_version) != expected_major:
            raise CutoverError(
                f"Observed PostgreSQL {observed_version}; expected major {expected_major}."
            )
        if expected_major == TARGET_POSTGRES_MAJOR and (
            observed_version != TARGET_POSTGRES_VERSION
        ):
            raise CutoverError(
                f"Observed PostgreSQL {observed_version}; expected {TARGET_POSTGRES_VERSION}."
            )
        observed_revision = self.observed_revision(compose, "postgres")
        if observed_revision != release.alembic_revision:
            raise CutoverError(
                f"Observed Alembic {observed_revision}; expected {release.alembic_revision}."
            )
        readiness = compose.run(
            ["exec", "-T", "app", "curl", "-fsS", "http://127.0.0.1:8000/readyz"]
        ).stdout
        if '"db_connected":true' not in readiness:
            raise CutoverError("App is not database-ready.")
        compose.run(
            [
                "exec",
                "-T",
                "dictionary-service",
                "curl",
                "-fsS",
                "http://127.0.0.1:8011/readyz",
            ]
        )
        compose.run(["exec", "-T", "gateway", "nginx", "-t"])
        expected_ids = {
            "app": release.app_image_id,
            "gateway": release.gateway_image_id,
            "postgres": release.postgres_image_id,
        }
        for service, expected_id in expected_ids.items():
            container = compose.run(["ps", "-q", service]).stdout.strip()
            observed_id = self.runner.run(
                ["docker", "inspect", "--format", "{{.Image}}", container]
            ).stdout.strip()
            if observed_id != expected_id:
                raise CutoverError(
                    f"{service} image identity mismatch: {observed_id} != {expected_id}"
                )

    def ingress_healthy(self, compose: Compose) -> bool:
        use_https = self.user_env.get("USE_HTTPS", "").lower() == "true"
        scheme = "https" if use_https else "http"
        wget = ["wget"]
        if use_https:
            wget.append("--no-check-certificate")
        try:
            health = compose.run(
                [
                    "exec",
                    "-T",
                    "gateway",
                    *wget,
                    "-qO-",
                    f"{scheme}://127.0.0.1/health",
                ]
            ).stdout
            root = compose.run(
                [
                    "exec",
                    "-T",
                    "gateway",
                    *wget,
                    "-qO-",
                    f"{scheme}://127.0.0.1/",
                ]
            ).stdout
        except CutoverError:
            return False
        return '"db_connected":true' in health and "<html" in root.lower()

    def wait_for_service(
        self,
        compose: Compose,
        service: str,
        timeout_seconds: int,
        *,
        cutover: bool = False,
    ) -> None:
        deadline = time.monotonic() + timeout_seconds
        while time.monotonic() < deadline:
            container = compose.run(
                ["ps", "-q", service], cutover=cutover
            ).stdout.strip()
            if container:
                status_value = self.runner.run(
                    [
                        "docker",
                        "inspect",
                        "--format",
                        "{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}",
                        container,
                    ]
                ).stdout.strip()
                if status_value in {"healthy", "running"}:
                    return
                if status_value in {"unhealthy", "exited", "dead"}:
                    compose.run(
                        ["logs", "--tail=100", service],
                        cutover=cutover,
                        capture_output=False,
                    )
                    raise CutoverError(
                        f"Service {service} entered state {status_value}."
                    )
            time.sleep(2)
        compose.run(
            ["logs", "--tail=100", service],
            cutover=cutover,
            capture_output=False,
        )
        raise CutoverError(f"Timed out waiting for service {service}.")

    def observed_revision(self, compose: Compose, service: str) -> str:
        return compose.run(
            [
                "exec",
                "-T",
                service,
                "sh",
                "-c",
                'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atqc '
                '"SELECT version_num FROM alembic_version LIMIT 1"',
            ]
        ).stdout.strip()

    def observed_postgres_version(
        self, compose: Compose, service: str, *, cutover: bool = False
    ) -> str:
        output = compose.run(
            ["exec", "-T", service, "postgres", "--version"],
            cutover=cutover,
        ).stdout.strip()
        return output.rsplit(" ", 1)[-1]

    def start_application_services(self, compose: Compose) -> None:
        compose.run(
            [
                "up",
                "-d",
                "--no-build",
                "--no-deps",
                "dictionary-service",
                "app",
                "backup-cron",
                "gateway",
            ],
            capture_output=False,
        )

    def stop_application_services(self, compose: Compose) -> None:
        # Gateway stays up and serves the maintenance response while writers stop.
        compose.run(
            ["stop", "app", "dictionary-service", "backup-cron"],
            capture_output=False,
        )

    def stop_and_remove_postgres(self, compose: Compose) -> None:
        compose.run(["stop", "postgres"], capture_output=False)
        compose.run(["rm", "-f", "postgres"], capture_output=False)

    def verify_image_identity(self, image: str, expected_id: str) -> None:
        observed = self.runner.run(
            ["docker", "image", "inspect", "--format", "{{.Id}}", image]
        ).stdout.strip()
        if observed != expected_id:
            raise CutoverError(
                f"PostgreSQL 17 image identity mismatch: {observed} != {expected_id}"
            )

    def remove_source_postgres_image(self, source: ReleaseInfo) -> None:
        self.verify_image_identity(source.postgres_ref, source.postgres_image_id)
        containers = self.runner.run(
            [
                "docker",
                "ps",
                "-aq",
                "--filter",
                f"ancestor={source.postgres_image_id}",
            ]
        ).stdout.strip()
        if containers:
            raise CutoverError(
                "A container still references the PostgreSQL 16 image; refusing removal."
            )
        self.runner.run(
            ["docker", "image", "rm", "--force", source.postgres_image_id],
            capture_output=False,
        )

    def write_runtime_image(self, image: str, image_id: str) -> None:
        require_image_id(image_id, "POSTGRES_IMAGE_ID")
        atomic_write_text(
            self.runtime_env_path,
            f"POSTGRES_IMAGE={image}\nPOSTGRES_IMAGE_ID={image_id}\n",
        )

    def set_release_link(self, link: Path, release: Path) -> None:
        releases_root = (self.root / "releases").resolve(strict=True)
        if release.parent != releases_root or not release.is_dir():
            raise CutoverError(f"Unsafe Release link target: {release}")
        temporary = link.with_name(f".{link.name}.tmp.{os.getpid()}")
        temporary.unlink(missing_ok=True)
        temporary.symlink_to(Path("releases") / release.name, target_is_directory=True)
        os.replace(temporary, link)
        fsync_directory(link.parent)

    def enable_maintenance(self) -> None:
        self.maintenance_file.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
        self.maintenance_file.touch(mode=0o644, exist_ok=True)
        os.chmod(self.maintenance_file, 0o644)

    def disable_maintenance(self) -> None:
        self.maintenance_file.unlink(missing_ok=True)

    def load_state(self) -> dict[str, Any] | None:
        if not self.state_path.exists():
            return None
        if self.state_path.is_symlink():
            raise CutoverError("Cutover state file must not be a symlink.")
        mode = stat.S_IMODE(self.state_path.stat().st_mode)
        if os.name != "nt" and mode != 0o600:
            raise CutoverError(
                f"Cutover state file must have mode 0600, observed {mode:04o}."
            )
        try:
            state = json.loads(self.state_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            raise CutoverError("Cutover state is not valid JSON.") from exc
        if not isinstance(state, dict):
            raise CutoverError("Cutover state must be a JSON object.")
        return state

    def require_state(self) -> dict[str, Any]:
        state = self.load_state()
        if state is None:
            raise CutoverError("No PostgreSQL 17 cutover state exists.")
        return state

    def validate_state(self, state: Mapping[str, Any]) -> None:
        if state.get("state_version") != STATE_VERSION:
            raise CutoverError("Unsupported PostgreSQL 17 cutover state version.")
        if state.get("phase") not in {
            "not_started",
            "prepared",
            "swapped",
            "healthy",
            "rolled_back",
            "finalized",
        }:
            raise CutoverError("Cutover state has an invalid phase.")
        for key in ("source", "target", "paths", "timestamps", "artifacts"):
            if not isinstance(state.get(key), dict):
                raise CutoverError(f"Cutover state is missing {key}.")
        if state["source"].get("postgres_major") != SOURCE_POSTGRES_MAJOR:
            raise CutoverError("Cutover state source is not PostgreSQL 16.")
        if state["target"].get("postgres_major") != TARGET_POSTGRES_MAJOR:
            raise CutoverError("Cutover state target is not PostgreSQL 17.")

    def write_state(self, state: Mapping[str, Any]) -> None:
        atomic_write_json(self.state_path, state)

    def remove_transition_artifacts(
        self, paths: CutoverPaths, *, keep_state: bool
    ) -> None:
        for artifact in (
            paths.import_dump,
            paths.source_snapshot,
            paths.target_snapshot,
        ):
            if artifact.parent != self.state_path.parent:
                raise CutoverError(f"Unsafe transition artifact path: {artifact}")
            artifact.unlink(missing_ok=True)
        if not keep_state:
            self.state_path.unlink(missing_ok=True)
        try:
            self.state_path.parent.rmdir()
        except OSError:
            pass


def read_env_file(path: Path) -> dict[str, str]:
    if not path.is_file() or path.is_symlink():
        raise CutoverError(f"Environment file is missing or a symlink: {path}")
    values: dict[str, str] = {}
    for line_number, raw_line in enumerate(
        path.read_text(encoding="utf-8").splitlines(), start=1
    ):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].lstrip()
        if "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if key in values:
            raise CutoverError(f"Duplicate {key} in {path}:{line_number}.")
        if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
            value = value[1:-1]
        values[key] = value
    return values


def absolute_config_path(values: Mapping[str, str], key: str) -> Path:
    value = values.get(key, "")
    path = Path(value)
    if not value or not path.is_absolute():
        raise CutoverError(f"{key} must be an absolute path.")
    return path


def validate_release_pair(source: ReleaseInfo, target: ReleaseInfo) -> None:
    if source.postgres_major != SOURCE_POSTGRES_MAJOR:
        raise CutoverError("Cutover source must declare PostgreSQL 16.")
    if target.postgres_major != TARGET_POSTGRES_MAJOR:
        raise CutoverError("Cutover target must declare PostgreSQL 17.")
    if source.alembic_revision != target.alembic_revision:
        raise CutoverError("Source and target Alembic revisions must be identical.")
    if compare_semver(source.version, target.version) >= 0:
        raise CutoverError("Target Release must be greater than the source Release.")


def compare_semver(left: str, right: str) -> int:
    pattern = re.compile(
        r"^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)"
        r"(?:-([0-9A-Za-z.-]+))?$"
    )
    left_match = pattern.fullmatch(left)
    right_match = pattern.fullmatch(right)
    if left_match is None or right_match is None:
        raise CutoverError(f"Invalid Release SemVer: {left!r}, {right!r}")
    left_core = tuple(int(value) for value in left_match.groups()[:3])
    right_core = tuple(int(value) for value in right_match.groups()[:3])
    if left_core != right_core:
        return 1 if left_core > right_core else -1
    left_pre = left_match.group(4)
    right_pre = right_match.group(4)
    if left_pre == right_pre:
        return 0
    if left_pre is None:
        return 1
    if right_pre is None:
        return -1
    return 1 if left_pre > right_pre else -1


def require_host_platform(expected: str) -> None:
    machine = platform.machine().lower()
    observed = (
        "linux/amd64"
        if machine in {"x86_64", "amd64"}
        else "linux/arm64"
        if machine in {"aarch64", "arm64"}
        else ""
    )
    if observed != expected:
        raise CutoverError(
            f"Host platform {observed or machine} does not match {expected}."
        )


def require_image_id(value: str, label: str) -> None:
    if re.fullmatch(r"sha256:[0-9a-f]{64}", value) is None:
        raise CutoverError(f"{label} is not an immutable Docker image ID.")


def postgres_major(version: str) -> int:
    try:
        return int(version.split(".", 1)[0])
    except ValueError as exc:
        raise CutoverError(f"Invalid PostgreSQL version: {version}") from exc


def read_pg_major(path: Path) -> int | None:
    if not path.exists():
        return None
    if path.is_symlink() or not path.is_dir():
        raise CutoverError(f"PostgreSQL data path is not a safe directory: {path}")
    version_path = path / "PG_VERSION"
    if not version_path.is_file() or version_path.is_symlink():
        raise CutoverError(f"PostgreSQL data path has no PG_VERSION: {path}")
    value = version_path.read_text(encoding="ascii").strip()
    try:
        return int(value)
    except ValueError as exc:
        raise CutoverError(f"Invalid PG_VERSION under {path}: {value}") from exc


def resolve_release_link(link: Path) -> Path:
    if not link.is_symlink():
        raise CutoverError(f"Release link is missing: {link}")
    target = link.resolve(strict=True)
    releases_root = (link.parent / "releases").resolve(strict=True)
    if target.parent != releases_root:
        raise CutoverError(f"Release link escapes releases root: {link}")
    return target


def parse_snapshot(output: str) -> dict[str, Any]:
    metadata: dict[str, str] = {}
    extensions: dict[str, str] = {}
    tables: dict[str, dict[str, Any]] = {}
    sequences: dict[str, dict[str, Any]] = {}
    for raw_line in output.splitlines():
        line = raw_line.strip("\r\n")
        if not line:
            continue
        fields = line.split("\t")
        kind = fields[0]
        if kind == "META" and len(fields) == 3:
            metadata[fields[1]] = fields[2]
        elif kind == "EXT" and len(fields) == 3:
            extensions[fields[1]] = fields[2]
        elif kind == "TABLE" and len(fields) == 4:
            tables[fields[1]] = {"row_count": int(fields[2]), "digest": fields[3]}
        elif kind == "SEQUENCE" and len(fields) == 10:
            sequences[fields[1]] = {
                "last_value": int(fields[2]),
                "is_called": fields[3] in {"t", "true"},
                "increment_by": int(fields[4]),
                "min_value": int(fields[5]),
                "max_value": int(fields[6]),
                "start_value": int(fields[7]),
                "cache_size": int(fields[8]),
                "cycle": fields[9] == "true" or fields[9] == "t",
            }
        else:
            raise CutoverError(f"Unexpected invariant output: {line[:160]}")
    required_metadata = {
        "alembic_revision",
        "server_version",
        "data_checksums",
        "encoding",
        "lc_collate",
        "lc_ctype",
        "locale_provider",
        "table_count",
        "index_count",
        "constraint_count",
        "invalid_index_count",
    }
    missing = sorted(required_metadata - metadata.keys())
    if missing:
        raise CutoverError(f"Invariant snapshot is missing: {', '.join(missing)}")
    if int(metadata["table_count"]) != len(tables):
        raise CutoverError("Invariant snapshot table count is internally inconsistent.")
    return {
        "snapshot_version": 1,
        "captured_at": iso_now(),
        "metadata": metadata,
        "extensions": extensions,
        "tables": tables,
        "sequences": sequences,
    }


def comparable_snapshot(snapshot: Mapping[str, Any]) -> dict[str, Any]:
    metadata = snapshot["metadata"]
    return {
        "metadata": {
            key: metadata[key]
            for key in (
                "alembic_revision",
                "data_checksums",
                "encoding",
                "lc_collate",
                "lc_ctype",
                "locale_provider",
                "table_count",
                "index_count",
                "constraint_count",
                "invalid_index_count",
            )
        },
        "extension_names": sorted(snapshot["extensions"]),
        "tables": snapshot["tables"],
        "sequences": snapshot["sequences"],
    }


def compare_snapshots(source: Mapping[str, Any], target: Mapping[str, Any]) -> None:
    source_comparable = comparable_snapshot(source)
    target_comparable = comparable_snapshot(target)
    if source_comparable == target_comparable:
        if target["metadata"]["invalid_index_count"] != "0":
            raise CutoverError("Target snapshot contains invalid indexes.")
        return
    differences: list[str] = []
    for section in ("metadata", "extension_names", "tables", "sequences"):
        if source_comparable[section] != target_comparable[section]:
            differences.append(section)
    raise CutoverError(
        "PostgreSQL 17 data invariants differ in: " + ", ".join(differences)
    )


def compare_snapshot_structure(
    expected: Mapping[str, Any], observed: Mapping[str, Any]
) -> None:
    expected_comparable = comparable_snapshot(expected)
    observed_comparable = comparable_snapshot(observed)
    expected_sequences = {
        name: {
            key: value
            for key, value in sequence.items()
            if key not in {"last_value", "is_called"}
        }
        for name, sequence in expected_comparable["sequences"].items()
    }
    observed_sequences = {
        name: {
            key: value
            for key, value in sequence.items()
            if key not in {"last_value", "is_called"}
        }
        for name, sequence in observed_comparable["sequences"].items()
    }
    if (
        expected_comparable["metadata"] != observed_comparable["metadata"]
        or expected_comparable["extension_names"]
        != observed_comparable["extension_names"]
        or set(expected_comparable["tables"]) != set(observed_comparable["tables"])
        or expected_sequences != observed_sequences
    ):
        raise CutoverError("Active PostgreSQL 17 database structure has drifted.")
    if observed["metadata"]["invalid_index_count"] != "0":
        raise CutoverError("Active PostgreSQL 17 database contains invalid indexes.")


def require_snapshot_source(snapshot: Mapping[str, Any], source: ReleaseInfo) -> None:
    metadata = snapshot["metadata"]
    if postgres_major(metadata["server_version"]) != SOURCE_POSTGRES_MAJOR:
        raise CutoverError("Source invariant snapshot is not PostgreSQL 16.")
    if metadata["alembic_revision"] != source.alembic_revision:
        raise CutoverError("Source invariant snapshot has the wrong Alembic revision.")
    if metadata["invalid_index_count"] != "0":
        raise CutoverError("Source database has invalid indexes.")
    if set(snapshot["extensions"]) != {"pg_stat_statements", "plpgsql"}:
        raise CutoverError("Source database extension set is unexpected.")


def invariant_digest(snapshot: Mapping[str, Any]) -> str:
    payload = json.dumps(
        comparable_snapshot(snapshot),
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def locale_initdb_arguments(snapshot: Mapping[str, Any]) -> str:
    metadata = snapshot["metadata"]
    provider = metadata["locale_provider"]
    provider_name = {"c": "libc", "i": "icu", "b": "builtin"}.get(provider)
    if provider_name != "libc":
        raise CutoverError(f"Unsupported source locale provider: {provider}")
    collate = metadata["lc_collate"]
    ctype = metadata["lc_ctype"]
    if collate != ctype:
        raise CutoverError(
            "Source lc_collate and lc_ctype differ; a reviewed initdb mapping is required."
        )
    if re.fullmatch(r"[A-Za-z0-9_.@-]+", collate) is None:
        raise CutoverError(f"Unsafe source locale value: {collate}")
    return f"--locale-provider=libc --locale={collate}"


def artifact_for_file(path: Path) -> dict[str, Any]:
    if not path.is_file() or path.is_symlink():
        raise CutoverError(f"Cutover artifact is missing or a symlink: {path}")
    return {
        "path": str(path),
        "size_bytes": path.stat().st_size,
        "sha256": sha256_file(path),
    }


def read_snapshot(path: Path) -> dict[str, Any]:
    if not path.is_file() or path.is_symlink():
        raise CutoverError(f"Invariant snapshot is missing: {path}")
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise CutoverError("Invariant snapshot must be a JSON object.")
    return value


def atomic_write_json(path: Path, value: Mapping[str, Any]) -> None:
    payload = json.dumps(value, indent=2, sort_keys=True) + "\n"
    atomic_write_text(path, payload)


def atomic_write_text(path: Path, value: str) -> None:
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    os.chmod(path.parent, 0o700)
    descriptor, temporary_name = tempfile.mkstemp(
        prefix=f".{path.name}.", dir=path.parent
    )
    temporary = Path(temporary_name)
    try:
        os.fchmod(descriptor, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8", newline="\n") as stream:
            stream.write(value)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        os.chmod(path, 0o600)
        fsync_directory(path.parent)
    finally:
        temporary.unlink(missing_ok=True)


def fsync_directory(path: Path) -> None:
    if os.name == "nt":
        # The installed Runtime is Linux-only; Windows executes contract tests.
        return
    descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def remove_exact_tree(path: Path, parent: Path, expected_prefix: str) -> None:
    if not path.exists():
        return
    ensure_exact_child(path, parent, expected_prefix)
    if path.is_symlink() or not path.is_dir():
        raise CutoverError(f"Refusing to remove unsafe cutover path: {path}")
    shutil.rmtree(path)
    fsync_directory(parent)


def ensure_exact_child(path: Path, parent: Path, expected_prefix: str) -> None:
    if path.parent.resolve(strict=True) != parent.resolve(strict=True) or (
        not path.name.startswith(expected_prefix)
    ):
        raise CutoverError(f"Path is outside the cutover namespace: {path}")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def utc_now() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


def iso_now() -> str:
    return utc_now().isoformat().replace("+00:00", "Z")


def parse_timestamp(value: str) -> datetime:
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise CutoverError(f"Invalid cutover timestamp: {value}") from exc
    if parsed.tzinfo is None:
        raise CutoverError(f"Cutover timestamp has no timezone: {value}")
    return parsed.astimezone(timezone.utc)


def shlex_quote(value: str) -> str:
    if re.fullmatch(r"[A-Za-z0-9_./:@{}=-]+", value):
        return value
    return "'" + value.replace("'", "'\\''") + "'"


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("apply", "rollback", "finalize"))
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--runtime-root", type=Path, required=True)
    parser.add_argument("--target-release", type=Path)
    parser.add_argument("--accept-data-loss", action="store_true")
    return parser


def main() -> int:
    args = _build_parser().parse_args()
    try:
        cutover = Postgres17Cutover(
            root=args.root,
            runtime_root=args.runtime_root,
            target_release_path=args.target_release,
        )
        if args.action == "apply":
            cutover.apply()
        elif args.action == "rollback":
            cutover.rollback(accept_data_loss=args.accept_data_loss)
        else:
            cutover.finalize()
        return 0
    except (CutoverError, OSError, json.JSONDecodeError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        state_path = args.root / STATE_RELATIVE_PATH
        if state_path.exists():
            print(f"Cutover state: {state_path}", file=sys.stderr)
            print(
                "Recovery: lumora postgres17-cutover rollback --yes",
                file=sys.stderr,
            )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
