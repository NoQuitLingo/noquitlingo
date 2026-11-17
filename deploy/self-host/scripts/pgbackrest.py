"""Restricted pgBackRest adapter, executed only in the PostgreSQL/tool image.

Repository credentials never enter App's environment or command arguments.
Physical restore exports to a separate empty directory; it never replaces PGDATA
or declares external application content recovered.
"""

from __future__ import annotations

import argparse
import configparser
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import secrets
import shutil
import signal
import subprocess
import sys
from urllib.parse import urlsplit

CONFIG = "/etc/lumora-pgbackrest/pgbackrest.conf"
STATE = Path("/var/lib/lumora-pgbackrest")
RESTORE_ROOT = Path("/restore")
STANZA = "lumoralingo"
LABEL = re.compile(r"\d{8}-\d{6}F(?:_\d{8}-\d{6}[DI])?")


class BackupError(Exception):
    def __init__(self, code: str, native_code: int | None = None):
        self.code = code
        self.native_code = native_code


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def private_file(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        with temporary.open("x", encoding="utf-8", newline="\n") as stream:
            os.chmod(temporary, 0o600)
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def checked(argv: list[str], *, data: str | None = None, timeout: int = 1800) -> str:
    with subprocess.Popen(
        argv,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
    ) as process:
        try:
            output, error = process.communicate(data, timeout=timeout)
        except subprocess.TimeoutExpired:
            # pgBackRest can have workers: terminate their entire session before
            # releasing the host lifecycle lock or returning a failed attempt.
            try:
                os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                process.communicate(timeout=5)
            except subprocess.TimeoutExpired:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                process.communicate()
            raise BackupError("backup.tool_timeout") from None
        if process.returncode:
            match = re.search(r"ERROR:\s*\[(\d+)\]", error + output)
            code = (
                int(match[1])
                if match
                else (process.returncode if argv[0] == "pgbackrest" else None)
            )
            raise BackupError("backup.tool_failed", code)
        return output


def native(command: str, *arguments: str, data: str | None = None) -> str:
    return checked(
        [
            "pgbackrest",
            f"--config={CONFIG}",
            f"--stanza={STANZA}",
            "--log-level-console=off",
            command,
            *arguments,
        ],
        data=data,
    )


def sql(expression: str) -> dict:
    # The configured bootstrap identity is used only inside PostgreSQL. It is
    # never a repository credential and never appears in the returned JSON.
    statement = (
        "BEGIN READ ONLY;SET LOCAL statement_timeout='10s';"
        "SET LOCAL lock_timeout='2s';SELECT " + expression + ";COMMIT;"
    )
    raw = checked(
        [
            "psql",
            "-X",
            "-q",
            "-At",
            "-v",
            "ON_ERROR_STOP=1",
            "-U",
            os.environ.get("POSTGRES_USER", "postgres"),
            "-d",
            os.environ.get("POSTGRES_DB", "postgres"),
        ],
        data=statement,
        timeout=20,
    )
    return json.loads(next(line for line in raw.splitlines() if line.startswith("{")))


def render(
    document: dict,
    root: Path,
    repo_path: str,
    retention: int,
    auto_expire: bool = False,
) -> dict:
    if not re.fullmatch(
        r"/(?:lumoralingo/postgres-backups|backups/postgres)/[A-Za-z0-9][A-Za-z0-9/_-]{7,180}",
        repo_path,
    ) or ".." in repo_path.split("/"):
        raise BackupError("backup.invalid_repository_path")
    if not 1 <= retention <= 365:
        raise BackupError("backup.invalid_retention")
    if root.is_symlink() or (root / "config/pgbackrest.conf").exists():
        raise BackupError("backup.configuration_already_exists")
    values = document["services"]["configuration"]["environment"]
    values = {
        key: str(value).replace("$$", "$")
        for key, value in values.items()
        if value is not None
    }
    required = (
        "AWS_ACCESS_KEY_ID",
        "AWS_SECRET_ACCESS_KEY",
        "AWS_BUCKET_NAME",
        "AWS_ENDPOINT_URL",
    )
    if any(not values.get(key) for key in required):
        raise BackupError("backup.missing_s3_configuration")
    if any(
        any(c in values[key] for c in "\r\n\0") or values[key] != values[key].strip()
        for key in required
    ):
        raise BackupError("backup.invalid_s3_configuration")
    endpoint_value = values["AWS_ENDPOINT_URL"]
    endpoint = urlsplit(
        endpoint_value if "://" in endpoint_value else "https://" + endpoint_value
    )
    region = values.get("AWS_REGION", "")
    b2 = re.fullmatch(r"s3\.([a-z0-9-]+)\.backblazeb2\.com", endpoint.hostname or "")
    if b2 and (not region or region != b2[1]):
        raise BackupError("backup.b2_region_mismatch")
    if not region:
        match = re.fullmatch(
            r"cos\.([a-z0-9-]+)\.myqcloud\.com", endpoint.hostname or ""
        )
        region = match[1] if match else "us-east-1"
    if not re.fullmatch(r"[a-z0-9-]+", region):
        raise BackupError("backup.invalid_region")
    if (
        endpoint.scheme != "https"
        or not endpoint.hostname
        or endpoint.username
        or endpoint.password
        or endpoint.path not in ("", "/")
        or endpoint.query
        or endpoint.fragment
        or endpoint.port not in (None, 443)
    ):
        raise BackupError("backup.invalid_endpoint")
    if not re.fullmatch(r"[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]", values["AWS_BUCKET_NAME"]):
        raise BackupError("backup.invalid_bucket")
    passphrase = secrets.token_urlsafe(48)
    options = {
        "repo1-type": "s3",
        "repo1-path": repo_path,
        "repo1-s3-endpoint": endpoint.hostname,
        "repo1-s3-bucket": values["AWS_BUCKET_NAME"],
        "repo1-s3-region": region,
        "repo1-s3-uri-style": "host",
        "repo1-s3-key": values["AWS_ACCESS_KEY_ID"],
        "repo1-s3-key-secret": values["AWS_SECRET_ACCESS_KEY"],
        "repo1-cipher-type": "aes-256-cbc",
        "repo1-cipher-pass": passphrase,
        "repo1-retention-full-type": "time",
        "repo1-retention-full": str(retention),
        "expire-auto": "y" if auto_expire else "n",
        "repo1-bundle": "y",
        "compress-type": "zst",
        "process-max": "1",
        "start-fast": "n",
        "archive-async": "n",
        "io-timeout": "30",
        "log-level-console": "off",
        "log-level-file": "off",
        "lock-path": "/var/lib/lumora-pgbackrest/lock",
    }
    if values.get("AWS_SESSION_TOKEN"):
        if any(c in values["AWS_SESSION_TOKEN"] for c in "\r\n\0"):
            raise BackupError("backup.invalid_s3_configuration")
        options["repo1-s3-token"] = values["AWS_SESSION_TOKEN"]
    text = "[global]\n" + "".join(f"{key}={value}\n" for key, value in options.items())
    text += f"\n[{STANZA}]\npg1-path=/var/lib/postgresql/data\n"
    owner = pwd.getpwnam("postgres")
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    for path in (root, root / "config", root / "state"):
        path.mkdir(exist_ok=True, mode=0o700)
        os.chmod(path, 0o700)
        os.chown(path, owner.pw_uid, owner.pw_gid)
    private_file(root / "config/pgbackrest.conf", text)
    private_file(root / "config/repository-passphrase", passphrase + "\n")
    for path in (
        root / "config/pgbackrest.conf",
        root / "config/repository-passphrase",
    ):
        os.chown(path, owner.pw_uid, owner.pw_gid)
    return {
        "status": "configured",
        "encrypted": True,
        "retention_days": retention,
        "auto_expire": auto_expire,
        "process_max": 1,
        "off_host_passphrase_escrow_required": True,
    }


def repository_configuration() -> dict:
    """Bind off-host expiration to this repository, passphrase and retention.

    Credentials deliberately do not participate in the repository fingerprint:
    cleanup must use its own access key. Only one-way fingerprints leave the host.
    """
    configuration = configparser.ConfigParser(interpolation=None)
    try:
        configuration.read_string(Path(CONFIG).read_text(encoding="utf-8"))
        settings = configuration["global"]
        if set(configuration.sections()) != {"global", STANZA}:
            raise ValueError
        # Include every non-credential option, not just the storage address:
        # command-specific overrides or changed retention must not slip through.
        binding = {
            section: {
                key: value
                for key, value in configuration[section].items()
                if key not in {"repo1-s3-key", "repo1-s3-key-secret", "repo1-s3-token"}
            }
            for section in configuration.sections()
        }
        if settings["repo1-type"] != "s3":
            raise ValueError
        retention = int(settings["repo1-retention-full"])
        if not 1 <= retention <= 365 or settings.get("expire-auto", "y") not in (
            "y",
            "n",
        ):
            raise ValueError
        credential = settings["repo1-s3-key"]
        if not credential or not settings["repo1-cipher-pass"]:
            raise ValueError
        return {
            "repository_fingerprint": hashlib.sha256(
                json.dumps(binding, sort_keys=True).encode()
            ).hexdigest(),
            "credential_fingerprint": hashlib.sha256(credential.encode()).hexdigest(),
            "retention_days": retention,
            "auto_expire": settings.get("expire-auto", "y") != "n",
        }
    except (OSError, configparser.Error, KeyError, ValueError):
        raise BackupError("backup.invalid_cleanup_configuration") from None


def cleanup_context() -> dict:
    context = repository_configuration()
    if context["auto_expire"]:
        raise BackupError("backup.automatic_expiration_enabled")
    if status(require_healthy=True).get("error_code"):
        raise BackupError("backup.cleanup_requires_healthy_backup")
    return context


def expire_repository(
    expected_repository: str, writer_credential: str, *, dry_run: bool
) -> dict:
    context = repository_configuration()
    if (
        not re.fullmatch(r"[0-9a-f]{64}", expected_repository)
        or context["repository_fingerprint"] != expected_repository
        or context["auto_expire"]
    ):
        raise BackupError("backup.cleanup_repository_mismatch")
    if (
        not re.fullmatch(r"[0-9a-f]{64}", writer_credential)
        or context["credential_fingerprint"] == writer_credential
    ):
        raise BackupError("backup.cleanup_requires_separate_credentials")
    arguments = ["--repo=1"]
    if dry_run:
        arguments.append("--dry-run")
    native("expire", *arguments)
    return {
        "status": "dry_run" if dry_run else "expired",
        "retention_days": context["retention_days"],
    }


def normalized_time(value: str, *, repository: bool = False) -> str:
    try:
        instant = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        raise BackupError(
            "backup.invalid_repository_target_time"
            if repository
            else "backup.invalid_target_time"
        ) from None
    if instant.tzinfo is None:
        raise BackupError(
            "backup.repository_target_requires_timezone"
            if repository
            else "backup.target_requires_timezone"
        )
    instant = instant.astimezone(timezone.utc)
    if repository:
        if instant.year < 1970:
            raise BackupError("backup.invalid_repository_target_time")
        # pgBackRest 2.58's repository view has whole-second precision.
        instant = instant.replace(microsecond=0)
    return instant.isoformat()


def repository_arguments(target: str | None) -> list[str]:
    # Repository history is NOT the database's transaction replay target.
    return (
        [
            "--repo=1",
            # The pinned native parser requires a space, not ISO's T separator.
            "--repo-target-time="
            + normalized_time(target, repository=True).replace("T", " "),
        ]
        if target is not None
        else []
    )


def information(repo_target_time: str | None = None) -> tuple[dict, list[dict]]:
    rows = json.loads(
        native("info", "--output=json", *repository_arguments(repo_target_time))
    )
    if (
        len(rows) != 1
        or rows[0].get("name") != STANZA
        or rows[0].get("status", {}).get("code") != 0
    ):
        raise BackupError("backup.repository_not_ready")
    row = rows[0]
    backups = [
        b
        for b in row.get("backup", [])
        if not b.get("error") and LABEL.fullmatch(b.get("label", ""))
    ]
    return row, backups


def recovery_metadata(stanza: dict, selected: dict) -> dict:
    metadata = selected.get("annotation", {})
    revision = metadata.get("lumora-revision")
    release = metadata.get("lumora-release")
    if (
        backup_database(stanza, selected).get("version") != "17"
        or metadata.get("lumora-scope") != "database_only"
        or not isinstance(revision, str)
        or not re.fullmatch(r"[A-Za-z0-9_]+", revision)
        or not isinstance(release, str)
        or not re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?", release)
    ):
        raise BackupError("backup.invalid_backup_metadata")
    return metadata


def repository_info(repo_target_time: str | None = None) -> dict:
    """Inspect recoverable sets without a running PostgreSQL or live health claim."""
    stanza, backups = information(repo_target_time)
    sets = []
    for item in backups:
        metadata = recovery_metadata(stanza, item)
        sets.append(
            {
                "backup": item["label"],
                "base_revision": metadata["lumora-revision"],
                "base_release": metadata["lumora-release"],
            }
        )
    return {
        "status": "repository_only",
        "repository_target_time": normalized_time(repo_target_time, repository=True)
        if repo_target_time is not None
        else None,
        "backups": sets,
        "application_start_permitted": False,
    }


def database_state() -> dict:
    return sql("""jsonb_build_object(
 'archive_enabled',current_setting('archive_mode')='on',
 'in_recovery',pg_is_in_recovery(),
 'revision',(SELECT version_num FROM alembic_version LIMIT 1),
 'system_identifier',(SELECT system_identifier::text FROM pg_control_system()),
 'postgres_major',split_part(current_setting('server_version'),'.',1)::int,
 'pending_wal',(SELECT count(*) FROM pg_ls_dir('pg_wal/archive_status') n WHERE n ~ '^[0-9A-F]{24}\\.ready$'),
 'oldest_pending_seconds',coalesce((SELECT extract(epoch FROM clock_timestamp()-min((pg_stat_file('pg_wal/archive_status/'||n,true)).modification))::bigint FROM pg_ls_dir('pg_wal/archive_status') n WHERE n ~ '^[0-9A-F]{24}\\.ready$'),0),
 'last_archive_failed',coalesce((SELECT last_failed_time > coalesce(last_archived_time,'-infinity'::timestamptz) FROM pg_stat_archiver),false))""")


def backup_database(stanza: dict, selected: dict) -> dict:
    return next(
        (
            entry
            for entry in stanza.get("db", [])
            if entry.get("id") == selected.get("database", {}).get("id")
            and entry.get("repo-key") == selected.get("database", {}).get("repo-key")
        ),
        {},
    )


def status(*, require_healthy: bool = False, min_free_bytes: int = 1024**3) -> dict:
    if min_free_bytes < 0:
        raise BackupError("backup.invalid_free_space_threshold")
    stanza, backups = information()
    state = database_state()
    pgdata = Path(os.environ.get("PGDATA", "/var/lib/postgresql/data"))
    disk = shutil.disk_usage(pgdata)
    wal_disk = shutil.disk_usage(pgdata / "pg_wal")
    matching = [
        item
        for item in backups
        if str(backup_database(stanza, item).get("system-id"))
        == state["system_identifier"]
        and str(backup_database(stanza, item).get("version"))
        == str(state["postgres_major"])
    ]
    latest = max(matching, key=lambda b: b["timestamp"]["stop"], default=None)
    age = (
        max(
            0, int(datetime.now(timezone.utc).timestamp()) - latest["timestamp"]["stop"]
        )
        if latest
        else None
    )
    healthy = bool(
        latest
        and age <= 26 * 3600
        and state["postgres_major"] == 17
        and state["archive_enabled"]
        and not state["in_recovery"]
        and state["oldest_pending_seconds"] <= 900
        and not state["last_archive_failed"]
        and min(disk.free, wal_disk.free) >= min_free_bytes
    )
    result = {
        "status": "healthy" if healthy else "unhealthy",
        "observed_at": now(),
        "latest_backup": latest["label"] if latest else None,
        "backup_age_seconds": age,
        "archive_enabled": state["archive_enabled"],
        "pending_wal": state["pending_wal"],
        "oldest_pending_seconds": state["oldest_pending_seconds"],
        "last_archive_failed": state["last_archive_failed"],
        "database_free_bytes": disk.free,
        "database_total_bytes": disk.total,
        "wal_free_bytes": wal_disk.free,
        "wal_total_bytes": wal_disk.total,
        "minimum_free_bytes": min_free_bytes,
        "repository_backup_count": len(backups),
        "matching_backup_count": len(matching),
    }
    if require_healthy and not healthy:
        result["error_code"] = "backup.check_failed"
    return result


def run(action: str, release: str | None = None, wal_path: str | None = None) -> dict:
    if action == "archive-push":
        path = Path(wal_path or "").resolve()
        pgdata = Path(os.environ.get("PGDATA", "/var/lib/postgresql/data")).resolve()
        if path.parent != pgdata / "pg_wal" or not re.fullmatch(
            r"[0-9A-F]{24}(?:\.[0-9A-F]{8}\.backup)?|[0-9A-F]{8}\.history", path.name
        ):
            raise BackupError("backup.invalid_wal_path")
        native("archive-push", str(path))
        return {"status": "archived"}
    if action == "stanza-create":
        native("stanza-create")
        native("check")
        return {"status": "initialized"}
    if action == "check":
        native("check")
        return status(require_healthy=True)
    if action != "backup":
        raise BackupError("backup.invalid_action")
    before = database_state()
    if (
        not before["archive_enabled"]
        or before["in_recovery"]
        or before["postgres_major"] != 17
    ):
        raise BackupError("backup.database_not_ready")
    attempt = {
        "status": "running",
        "started_at": now(),
        "release": release,
        "revision": before["revision"],
    }
    private_file(STATE / "last-attempt.json", json.dumps(attempt) + "\n")
    try:
        if (
            not release
            or not re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?", release)
            or not re.fullmatch(r"[A-Za-z0-9_]+", before["revision"])
        ):
            raise BackupError("backup.invalid_release_identity")
        native(
            "backup",
            "--type=full",
            "--annotation=lumora-release=" + release,
            "--annotation=lumora-revision=" + before["revision"],
            "--annotation=lumora-scope=database_only",
        )
        _, backups = information()
        latest = max(backups, key=lambda b: b["timestamp"]["stop"])
        after = database_state()
        if (before["revision"], before["system_identifier"]) != (
            after["revision"],
            after["system_identifier"],
        ):
            raise BackupError("backup.database_identity_changed")
        receipt = {
            "status": "completed",
            "completed_at": now(),
            "backup": latest["label"],
            "release": release,
            "revision": after["revision"],
            "postgres_major": 17,
            "system_identifier": after["system_identifier"],
            "repository_bytes": latest["info"].get("repository", {}).get("size"),
            "database_bytes": latest["info"].get("size"),
            "scope": "database_only",
        }
        # Supported backup annotations carry release/revision off-host without
        # changing SQL/content manifests or using internal repository commands.
        private_file(STATE / "last-success.json", json.dumps(receipt) + "\n")
        private_file(STATE / "last-attempt.json", json.dumps(receipt) + "\n")
        return receipt
    except Exception:
        private_file(
            STATE / "last-attempt.json",
            json.dumps({"status": "failed", "at": now(), "error_code": "backup.failed"})
            + "\n",
        )
        raise


def restore(
    label: str,
    target: str | None,
    destination: Path,
    repo_target_time: str | None = None,
) -> dict:
    if not LABEL.fullmatch(label):
        raise BackupError("backup.invalid_backup_set")
    if (
        destination != RESTORE_ROOT
        or destination.is_symlink()
        or not destination.is_dir()
        or any(destination.iterdir())
    ):
        raise BackupError("backup.restore_requires_empty_export")
    replay_target = normalized_time(target) if target is not None else None
    repo_arguments = repository_arguments(repo_target_time)
    # Read the same historical metadata that the native restore will use.
    stanza, backups = (
        information(repo_target_time) if repo_target_time is not None else information()
    )
    selected = next((backup for backup in backups if backup["label"] == label), None)
    if selected is None:
        raise BackupError("backup.backup_set_not_found")
    metadata = recovery_metadata(stanza, selected)
    arguments = [
        f"--pg1-path={destination}",
        f"--set={label}",
        "--archive-mode=off",
        *repo_arguments,
    ]
    if replay_target is not None:
        arguments.extend(
            [
                "--type=time",
                "--target=" + replay_target.replace("T", " "),
                "--target-action=pause",
            ]
        )
    native("restore", *arguments)
    return {
        "status": "exported",
        "backup": label,
        "scope": "database_only",
        "postgres_major": 17,
        "base_revision": metadata["lumora-revision"],
        "base_release": metadata["lumora-release"],
        "target_time": replay_target,
        "repository_target_time": normalized_time(repo_target_time, repository=True)
        if repo_target_time is not None
        else None,
        "archive_disabled_on_restore": True,
        "application_start_permitted": False,
        "requires_isolated_replay_and_content_acceptance": True,
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Restricted online PostgreSQL backup adapter"
    )
    sub = parser.add_subparsers(dest="command", required=True)
    config = sub.add_parser("render")
    config.add_argument("--root", type=Path, required=True)
    config.add_argument("--repo-path", required=True)
    config.add_argument("--retention-days", type=int, default=14)
    config.add_argument("--auto-expire", choices=("true", "false"), default="false")
    sub.add_parser("cleanup-context")
    expiration = sub.add_parser("expire")
    expiration.add_argument("--expected-repository", required=True)
    expiration.add_argument("--writer-credential", required=True)
    expiration.add_argument("--dry-run", action="store_true")
    action = sub.add_parser("run")
    action.add_argument(
        "action", choices=("stanza-create", "backup", "check", "archive-push")
    )
    action.add_argument("--release")
    action.add_argument("--wal-path")
    state = sub.add_parser("status")
    state.add_argument("--check", action="store_true")
    state.add_argument("--min-free-bytes", type=int, default=1024**3)
    inspect = sub.add_parser("info")
    inspect.add_argument("--repo-target-time")
    export = sub.add_parser("restore")
    export.add_argument("--set", required=True)
    export.add_argument("--target")
    export.add_argument("--repo-target-time")
    args = parser.parse_args()
    try:
        if args.command == "render":
            result = render(
                json.load(sys.stdin),
                args.root,
                args.repo_path,
                args.retention_days,
                auto_expire=args.auto_expire == "true",
            )
        elif args.command == "cleanup-context":
            result = cleanup_context()
        elif args.command == "expire":
            result = expire_repository(
                args.expected_repository, args.writer_credential, dry_run=args.dry_run
            )
        elif args.command == "run":
            result = run(args.action, args.release, args.wal_path)
        elif args.command == "status":
            result = status(
                require_healthy=args.check, min_free_bytes=args.min_free_bytes
            )
        elif args.command == "info":
            result = repository_info(args.repo_target_time)
        else:
            result = restore(args.set, args.target, RESTORE_ROOT, args.repo_target_time)
        print(json.dumps(result))
        return 1 if result.get("error_code") else 0
    except BackupError as exc:
        print(
            json.dumps(
                {
                    "status": "failed",
                    "error_code": exc.code,
                    "native_error_code": exc.native_code,
                }
            )
        )
        return 1
    except Exception:
        print(json.dumps({"status": "failed", "error_code": "backup.operation_failed"}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
