"""Offline complete content backup and local-only restoration.

No App/runtime is started here. The host CLI owns quiescence and maintenance.
The manifest is private recovery metadata, never a public API response.
"""

from __future__ import annotations

import argparse
import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import gzip
import hashlib
import json
import logging
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import sys
import tarfile
from uuid import uuid4

sys.path.insert(0, os.getcwd())

LEGACY_ROOTS = {"library", "downloads", "cache", "staging", "review", "book-archive"}
EXCLUDED_ROOTS = {".managed-objects", ".managed-work"}
_PRIVATE = {".pem", ".key", ".p12", ".pfx", ".jks", ".keystore"}
_DIGEST = re.compile(r"[0-9a-f]{64}")
_OBJECT_ID = re.compile(r"[0-9a-f]{32}")
_SQL_FIELDS = {
    "manifest_version",
    "backup_format",
    "filename",
    "size_bytes",
    "sha256",
    "created_at",
    "label",
    "database",
    "release_version",
    "alembic_revision",
    "postgres_version",
    "postgres_major",
}
_CLIP_FIELDS = {
    "clip_archive_filename",
    "clip_archive_size_bytes",
    "clip_archive_sha256",
}
_CONTENT_FIELDS = {
    "content_manifest_filename",
    "content_manifest_size_bytes",
    "content_manifest_sha256",
}


class RecoveryError(ValueError):
    def __init__(self, code: str, **details):
        super().__init__(code)
        self.details = details


def load(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def canonical(value) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode()


def fingerprint(path: Path) -> dict:
    if not path.is_file() or path.is_symlink() or path.is_junction():
        raise RecoveryError("recovery.regular_file_required")
    with path.open("rb") as source:
        before = os.fstat(source.fileno())
        digest = hashlib.file_digest(source, "sha256").hexdigest()
        after = os.fstat(source.fileno())
    if (before.st_size, before.st_mtime_ns, before.st_ctime_ns) != (
        after.st_size,
        after.st_mtime_ns,
        after.st_ctime_ns,
    ):
        raise RecoveryError("recovery.source_changed")
    return {"size_bytes": after.st_size, "sha256": digest}


def sync_directory(path: Path) -> None:
    if os.name == "nt":
        return
    descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def sync_tree(root: Path) -> None:
    for directory, _, _ in os.walk(root, topdown=False, followlinks=False):
        sync_directory(Path(directory))


def save(path: Path, value) -> None:
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    try:
        with temporary.open("x", encoding="utf-8") as stream:
            os.chmod(temporary, 0o600)
            json.dump(value, stream, indent=2)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        temporary.replace(path)
        sync_directory(path.parent)
    finally:
        temporary.unlink(missing_ok=True)


def safe_path(root: Path, relative: str) -> Path:
    parts = PurePosixPath(relative)
    if not relative or parts.is_absolute() or ".." in parts.parts or "\\" in relative:
        raise RecoveryError("recovery.invalid_path")
    if any(
        Path(part).suffix.lower() in _PRIVATE
        or part.startswith("id_")
        or part in {".ssh", ".gnupg", ".aws"}
        for part in parts.parts
    ):
        raise RecoveryError("recovery.private_key_path")
    target = root.joinpath(*parts.parts)
    current = target
    while current != root:
        if current.is_symlink() or current.is_junction():
            raise RecoveryError("recovery.symlink")
        current = current.parent
    return target


def verify_file(path: Path, expected: dict) -> None:
    if (
        type(expected.get("size_bytes")) is not int
        or expected["size_bytes"] < 0
        or not _DIGEST.fullmatch(expected.get("sha256", ""))
        or fingerprint(path) != {key: expected[key] for key in ("size_bytes", "sha256")}
    ):
        raise RecoveryError("recovery.file_integrity")


def copy_file(source: Path, destination: Path, expected: dict | None = None) -> dict:
    if source.suffix.lower() in _PRIVATE or source.name.startswith("id_"):
        raise RecoveryError("recovery.private_key_path")
    identity = fingerprint(source)
    if expected is not None and identity != {key: expected[key] for key in identity}:
        raise RecoveryError("recovery.source_identity")
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_name(f".{destination.name}.{uuid4().hex}.part")
    try:
        with source.open("rb") as incoming, temporary.open("xb") as output:
            os.chmod(temporary, 0o600)
            shutil.copyfileobj(incoming, output, length=1024**2)
            output.flush()
            os.fsync(output.fileno())
        verify_file(temporary, identity)
        temporary.replace(destination)
        sync_directory(destination.parent)
        verify_file(destination, identity)
        if fingerprint(source) != identity:
            raise RecoveryError("recovery.source_changed")
        return identity
    finally:
        temporary.unlink(missing_ok=True)


def legacy_paths(root: Path) -> list[str]:
    """Inspect the entire allowlisted tree before any archive can read its bytes."""
    result = []
    for entry in sorted(root.iterdir()):
        if entry.is_symlink() or entry.is_junction():
            raise RecoveryError("recovery.symlink")
        if entry.name in EXCLUDED_ROOTS:
            continue
        if entry.name not in LEGACY_ROOTS or not entry.is_dir():
            raise RecoveryError("recovery.unknown_content_root")
        for directory, directories, files in os.walk(entry, followlinks=False):
            for name in directories:
                path = Path(directory) / name
                if path.is_symlink() or path.is_junction():
                    raise RecoveryError("recovery.symlink")
            for name in sorted(files):
                path = Path(directory) / name
                if path.suffix.lower() in _PRIVATE or path.name.startswith("id_"):
                    raise RecoveryError("recovery.private_key_path")
                relative = path.relative_to(root).as_posix()
                safe_path(root, relative)
                if not path.is_file():
                    raise RecoveryError("recovery.regular_file_required")
                result.append(relative)
    return sorted(result)


def legacy_inventory(root: Path) -> list[dict]:
    return [
        {"path": relative, **fingerprint(safe_path(root, relative))}
        for relative in legacy_paths(root)
    ]


async def connect():
    import asyncpg

    return await asyncpg.connect(
        host=os.environ["PGHOST"],
        port=int(os.environ.get("PGPORT", "5432")),
        user=os.environ["PGUSER"],
        password=os.environ["PGPASSWORD"],
        database=os.environ["PGDATABASE"],
        ssl=False,
        command_timeout=1800,
        server_settings={"application_name": "noquitlingo-offline-recovery"},
    )


async def managed_inventory(connection) -> list[dict]:
    rows = await connection.fetch("""
        SELECT o.id, o.state, o.backend, o.sha256, o.size_bytes,
               o.intent_json, o.receipt_json,
               (o.state='ready'
                OR EXISTS(SELECT 1 FROM managed_object_references r WHERE r.object_id=o.id)
                OR EXISTS(SELECT 1 FROM managed_object_publications m WHERE m.object_id=o.id
                          AND m.state IN ('pending','ready'))
                OR EXISTS(SELECT 1 FROM content_publication_resources r
                          JOIN content_publications p ON p.id=r.publication_id
                          WHERE r.object_id=o.id AND p.state='active')) AS required
        FROM managed_objects o ORDER BY o.id
    """)
    result = []
    for row in rows:
        value = dict(row)
        for key in ("intent_json", "receipt_json"):
            if isinstance(value[key], str):
                value[key] = json.loads(value[key])
        if not _OBJECT_ID.fullmatch(value["id"]):
            raise RecoveryError("recovery.object_identity")
        result.append(value)
    return result


def validate_mounts(document: dict) -> dict:
    """Require the helpers to address the same effective bytes as App."""
    services = document["services"]
    content = "/var/lib/lumoralingo/content"
    if services["app"].get("environment", {}).get("CONTENT_ROOT") != content:
        raise RecoveryError("recovery.content_mount_mismatch")

    def binding(service: str, path: str):
        mounts = [
            row
            for row in services[service].get("volumes", [])
            if path == row["target"] or path.startswith(row["target"].rstrip("/") + "/")
        ]
        if not mounts:
            raise RecoveryError("recovery.content_mount_mismatch")
        row = max(mounts, key=lambda value: len(value["target"]))
        source = row.get("source", "")
        suffix = path[len(row["target"]) :].lstrip("/")
        subpath = row.get("volume", {}).get("subpath", "")
        return row["type"], str(PurePosixPath(source) / subpath / suffix)

    expected = binding("app", content)
    if any(
        binding(service, content) != expected
        for service in ("content-export", "content-restore")
    ):
        raise RecoveryError("recovery.content_mount_mismatch")
    clips = content + "/review/podcast-clips"
    if binding("backup-cron", "/podcast-clips") != binding("app", clips):
        raise RecoveryError("recovery.content_mount_mismatch")
    return {"status": "content_mounts_verified"}


async def preflight(source: Path, destination: Path | None) -> dict:
    paths = legacy_paths(source)
    result = {"status": "source_paths_verified", "legacy_files": len(paths)}
    if destination is None:
        return result
    connection = await connect()
    try:
        async with connection.transaction(isolation="repeatable_read", readonly=True):
            inventory = await managed_inventory(connection)
            database_bytes = await connection.fetchval(
                "SELECT pg_database_size(current_database())"
            )
            if await connection.fetchval(
                "SELECT count(*) FROM pg_largeobject_metadata"
            ):
                raise RecoveryError("recovery.large_objects_unsupported")
            if any(
                row["state"] == "pending" for row in inventory
            ) or await connection.fetchval(
                "SELECT count(*) FROM managed_object_publications WHERE state='pending'"
            ):
                raise RecoveryError("recovery.pending_publications_unsettled")
        validate_inventory(inventory)
        required = [row for row in inventory if row["required"]]
        sizes = {
            relative: safe_path(source, relative).stat().st_size for relative in paths
        }
        clips = [
            size
            for path, size in sizes.items()
            if path.startswith("review/podcast-clips/")
        ]
        clip_members = sum(
            1 + len(files)
            for _, _, files in os.walk(
                source / "review/podcast-clips", followlinks=False
            )
        )
        # SQL gzip and the separate compatibility clip archive are written before
        # capture rechecks free space. Budget them without another full dump or
        # compression pass; never rely on compression to provide missing space.
        sql_budget = 2 * database_bytes
        clip_budget = 2 * sum(clips) + 1024 * clip_members
        needed = (
            sum(row["size_bytes"] for row in required)
            + sum(sizes.values())
            + sql_budget
            + clip_budget
            + 256 * 1024**2
        )
        available = shutil.disk_usage(destination).free
        if available < needed:
            raise RecoveryError(
                "recovery.destination_capacity",
                required_bytes=needed,
                available_bytes=available,
            )
        result.update(
            required_bytes=needed,
            available_bytes=available,
            managed_objects=len(required),
            sql_budget_bytes=sql_budget,
            clip_archive_budget_bytes=clip_budget,
        )
        return result
    finally:
        await connection.close()


def validate_inventory(inventory: list[dict]) -> dict[str, dict]:
    from app.services.core.managed_storage import ObjectReceipt

    if not isinstance(inventory, list):
        raise RecoveryError("recovery.managed_inventory")
    rows = {}
    keys = set()
    for row in inventory:
        if (
            not isinstance(row, dict)
            or set(row)
            != {
                "id",
                "state",
                "backend",
                "sha256",
                "size_bytes",
                "intent_json",
                "receipt_json",
                "required",
            }
            or not isinstance(row["id"], str)
            or not _OBJECT_ID.fullmatch(row["id"])
            or row["id"] in rows
            or row["state"] not in {"ready", "retired", "failed", "deleted"}
            or type(row["required"]) is not bool
            or type(row["size_bytes"]) is not int
            or row["size_bytes"] < 0
            or not isinstance(row["sha256"], str)
            or not _DIGEST.fullmatch(row["sha256"])
            or not isinstance(row["intent_json"], dict)
            or (row["required"] and row["receipt_json"] is None)
        ):
            raise RecoveryError("recovery.managed_inventory")
        try:
            intent = ObjectReceipt.from_dict(row["intent_json"])
            receipt = (
                ObjectReceipt.from_dict(row["receipt_json"])
                if row["receipt_json"] is not None
                else None
            )
            for binding in (intent, receipt):
                if binding is None:
                    continue
                if any(
                    getattr(binding, key) != row[key]
                    for key in ("backend", "size_bytes", "sha256")
                ):
                    raise RecoveryError("recovery.receipt_identity")
                safe_path(Path("/__noquitlingo_recovery_validation__"), binding.key)
            if receipt is not None and intent.key != receipt.key:
                raise RecoveryError("recovery.receipt_identity")
        except RecoveryError:
            raise
        except Exception:
            raise RecoveryError("recovery.invalid_binding") from None
        if row["required"]:
            if receipt.key in keys:
                raise RecoveryError("recovery.duplicate_physical_key")
            keys.add(receipt.key)
        rows[row["id"]] = row
    return rows


def validate_sql(backup: Path) -> dict:
    data = load(backup.with_name(backup.name + ".manifest.json"))
    version = data.get("manifest_version")
    if type(version) is not int or version not in {1, 2, 3}:
        raise RecoveryError("recovery.sql_manifest")
    fields = (
        _SQL_FIELDS
        | (_CLIP_FIELDS if version >= 2 else set())
        | (_CONTENT_FIELDS if version == 3 else set())
    )
    formats = {
        1: "postgres-plain-sql-gzip-v1",
        2: "postgres-plus-podcast-clips-v1",
        3: "postgres-plus-content-v1",
    }
    if (
        set(data) != fields
        or data["backup_format"] != formats[version]
        or data["filename"] != backup.name
    ):
        raise RecoveryError("recovery.sql_manifest")
    patterns = {
        "label": r"[A-Za-z0-9._-]+",
        "database": r"[A-Za-z0-9_-]+",
        "release_version": r"v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?",
        "alembic_revision": r"[0-9A-Za-z_]+",
        "postgres_version": r"[0-9]+(?:\.[0-9]+)+",
    }
    if any(
        not isinstance(data[key], str) or re.fullmatch(pattern, data[key]) is None
        for key, pattern in patterns.items()
    ):
        raise RecoveryError("recovery.sql_manifest")
    for key in (
        ("size_bytes", "postgres_major")
        + (("clip_archive_size_bytes",) if version >= 2 else ())
        + (("content_manifest_size_bytes",) if version == 3 else ())
    ):
        if type(data[key]) is not int or data[key] < 1:
            raise RecoveryError("recovery.sql_manifest")
    try:
        if (
            datetime.fromisoformat(data["created_at"].replace("Z", "+00:00")).tzinfo
            is None
        ):
            raise ValueError
    except (ValueError, TypeError, AttributeError):
        raise RecoveryError("recovery.sql_manifest") from None
    if int(data["postgres_version"].split(".")[0]) != data["postgres_major"]:
        raise RecoveryError("recovery.sql_manifest")
    verify_file(backup, data)
    with gzip.open(backup, "rb") as stream:
        while stream.read(1024**2):
            pass
    if data["manifest_version"] >= 2:
        if data.get("clip_archive_filename") != backup.name + ".podcast-clips.tar.gz":
            raise RecoveryError("recovery.clip_manifest")
        archive_path = backup.parent / data["clip_archive_filename"]
        verify_file(
            archive_path,
            {
                "size_bytes": data["clip_archive_size_bytes"],
                "sha256": data["clip_archive_sha256"],
            },
        )
        with tarfile.open(archive_path, "r:gz") as archive:
            for member in archive:
                if member.name in {".", "./"} and member.isdir():
                    continue
                if not member.name or not (member.isdir() or member.isfile()):
                    raise RecoveryError("recovery.clip_archive_member")
                safe_path(backup.parent, member.name)
    return data


def validate_complete(backup: Path) -> tuple[dict, dict, Path]:
    data = validate_sql(backup)
    if (
        data["manifest_version"] != 3
        or data.get("backup_format") != "postgres-plus-content-v1"
    ):
        raise RecoveryError("recovery.complete_manifest_required")
    expected_name = backup.name + ".content/manifest.json"
    if data.get("content_manifest_filename") != expected_name:
        raise RecoveryError("recovery.content_manifest_path")
    manifest_path = safe_path(backup.parent, expected_name)
    verify_file(
        manifest_path,
        {
            "size_bytes": data["content_manifest_size_bytes"],
            "sha256": data["content_manifest_sha256"],
        },
    )
    content = load(manifest_path)
    if (
        content.get("version") != 1
        or content.get("sql_sha256") != data["sha256"]
        or content.get("release_version") != data["release_version"]
        or content.get("alembic_revision") != data["alembic_revision"]
    ):
        raise RecoveryError("recovery.content_sql_binding")
    root = manifest_path.parent
    rows = validate_inventory(content["managed_inventory"])
    required = {identity: row for identity, row in rows.items() if row["required"]}
    actual = {}
    for item in content["objects"]:
        object_id = item["object_id"]
        if (
            object_id in actual
            or object_id not in required
            or item["path"] != "objects/" + object_id
        ):
            raise RecoveryError("recovery.object_coverage")
        row = required[object_id]
        if any(item[key] != row[key] for key in ("size_bytes", "sha256")):
            raise RecoveryError("recovery.object_identity")
        verify_file(safe_path(root, item["path"]), item)
        actual[object_id] = item
    if set(actual) != set(required):
        raise RecoveryError("recovery.object_coverage")
    seen = set()
    for item in content["legacy"]:
        relative = item["path"]
        if relative in seen or PurePosixPath(relative).parts[0] not in LEGACY_ROOTS:
            raise RecoveryError("recovery.legacy_coverage")
        seen.add(relative)
        verify_file(safe_path(root / "legacy", relative), item)
    return data, content, root


async def capture(backup: Path, source: Path) -> dict:
    from app.config import settings
    from app.services.core.managed_storage import ObjectReceipt, FilesystemObjectStore
    from app.services.core.s3_storage import S3ObjectStore, S3StorageConfig

    data = validate_sql(backup)
    if data["manifest_version"] != 2:
        raise RecoveryError("recovery.new_sql_clip_backup_required")
    target = backup.with_name(backup.name + ".content")
    if target.exists():
        raise RecoveryError("recovery.content_target_exists")
    source = source.resolve(strict=True)
    if target.resolve().is_relative_to(source):
        raise RecoveryError("recovery.backup_inside_source")
    connection = await connect()
    try:
        async with connection.transaction(isolation="repeatable_read", readonly=True):
            inventory = await managed_inventory(connection)
            revision = await connection.fetchval(
                "SELECT version_num FROM alembic_version"
            )
            if await connection.fetchval(
                "SELECT count(*) FROM pg_largeobject_metadata"
            ):
                raise RecoveryError("recovery.large_objects_unsupported")
            if any(
                row["state"] == "pending" for row in inventory
            ) or await connection.fetchval(
                "SELECT count(*) FROM managed_object_publications WHERE state='pending'"
            ):
                raise RecoveryError("recovery.pending_publications_unsettled")
        if revision != data["alembic_revision"]:
            raise RecoveryError("recovery.revision_changed")
        validate_inventory(inventory)
        legacy = await asyncio.to_thread(legacy_inventory, source)
        required = [row for row in inventory if row["required"]]
        needed = sum(row["size_bytes"] for row in required) + sum(
            row["size_bytes"] for row in legacy
        )
        if shutil.disk_usage(backup.parent).free < needed + 256 * 1024**2:
            raise RecoveryError("recovery.destination_capacity")
        target.mkdir(mode=0o700)
        local = (
            FilesystemObjectStore(source / ".managed-objects")
            if any(row["backend"] == "local" for row in required)
            else None
        )
        s3 = None
        if any(row["backend"] == "s3" for row in required):
            s3 = S3ObjectStore(S3StorageConfig.from_settings(settings))
        try:

            def export_object(row):
                receipt = ObjectReceipt.from_dict(row["receipt_json"])
                if receipt.backend != row["backend"] or any(
                    getattr(receipt, key) != row[key]
                    for key in ("size_bytes", "sha256")
                ):
                    raise RecoveryError("recovery.receipt_identity")
                destination = target / "objects" / row["id"]
                if receipt.backend == "local":
                    copy_file(local.local_path(receipt), destination, row)
                else:
                    s3.download_file(receipt.as_s3(), destination)
                    verify_file(destination, row)
                return {
                    "object_id": row["id"],
                    "path": "objects/" + row["id"],
                    "size_bytes": row["size_bytes"],
                    "sha256": row["sha256"],
                }

            def copy_content():
                with ThreadPoolExecutor(max_workers=4) as workers:
                    objects = list(workers.map(export_object, required))
                for item in legacy:
                    copy_file(
                        safe_path(source, item["path"]),
                        safe_path(target / "legacy", item["path"]),
                        item,
                    )
                return objects

            objects = await asyncio.to_thread(copy_content)
        finally:
            if s3 is not None:
                s3.close()
            if local is not None:
                local.close()
        async with connection.transaction(isolation="repeatable_read", readonly=True):
            if await managed_inventory(connection) != inventory:
                raise RecoveryError("recovery.inventory_changed")
        if await asyncio.to_thread(legacy_inventory, source) != legacy:
            raise RecoveryError("recovery.legacy_changed")
        content = {
            "version": 1,
            "created_at": datetime.now(timezone.utc).isoformat(),
            "sql_sha256": data["sha256"],
            "release_version": data["release_version"],
            "alembic_revision": data["alembic_revision"],
            "managed_inventory": inventory,
            "objects": objects,
            "legacy": legacy,
        }
        manifest_path = target / "manifest.json"
        sync_tree(target)
        save(manifest_path, content)
        data.update(
            manifest_version=3,
            backup_format="postgres-plus-content-v1",
            content_manifest_filename=manifest_path.relative_to(
                backup.parent
            ).as_posix(),
            content_manifest_size_bytes=manifest_path.stat().st_size,
            content_manifest_sha256=fingerprint(manifest_path)["sha256"],
        )
        # Publish completion only after every destination has been independently read.
        save(backup.with_name(backup.name + ".manifest.json"), data)
        try:
            await asyncio.to_thread(validate_complete, backup)
        except BaseException:
            # A marker that failed the final read must not be usable as complete.
            data.update(
                manifest_version=2, backup_format="postgres-plus-podcast-clips-v1"
            )
            for key in (
                "content_manifest_filename",
                "content_manifest_size_bytes",
                "content_manifest_sha256",
            ):
                data.pop(key, None)
            save(backup.with_name(backup.name + ".manifest.json"), data)
            raise
        return {
            "status": "complete",
            "managed_objects": len(objects),
            "managed_bytes": sum(row["size_bytes"] for row in objects),
            "legacy_files": len(legacy),
            "legacy_bytes": sum(row["size_bytes"] for row in legacy),
        }
    finally:
        await connection.close()


async def restore(backup: Path, destination: Path) -> dict:
    from app.services.core.managed_storage import ObjectReceipt

    data, content, root = await asyncio.to_thread(validate_complete, backup)
    destination = destination.resolve()
    destination.parent.mkdir(parents=True, exist_ok=True)
    needed = (
        sum(item["size_bytes"] for item in content["objects"] + content["legacy"])
        + 256 * 1024**2
    )
    available = shutil.disk_usage(destination.parent).free
    if available < needed:
        raise RecoveryError(
            "recovery.destination_capacity",
            required_bytes=needed,
            available_bytes=available,
        )
    connection = await connect()
    staging = destination.with_name(f".{destination.name}.restore-{uuid4().hex}")
    previous = destination.with_name(f".{destination.name}.previous-{uuid4().hex}")
    switched = False
    try:
        # Do not hold a database transaction while multi-gigabyte file copies run.
        # Its durable role idle timeout must remain effective.
        staging.mkdir(parents=True, mode=0o700)
        rows = {row["id"]: row for row in content["managed_inventory"]}
        keys = set()
        for item in content["objects"]:
            row = rows[item["object_id"]]
            source_receipt = ObjectReceipt.from_dict(row["receipt_json"])
            if source_receipt.key in keys:
                raise RecoveryError("recovery.duplicate_physical_key")
            keys.add(source_receipt.key)
            copy_file(
                safe_path(root, item["path"]),
                safe_path(staging / ".managed-objects", source_receipt.key),
                item,
            )
        for item in content["legacy"]:
            copy_file(
                safe_path(root / "legacy", item["path"]),
                safe_path(staging, item["path"]),
                item,
            )
        sync_tree(staging)
        async with connection.transaction():
            # All managed rows are fenced, including non-required retired/deleted
            # objects, before any physical binding may be activated.
            await connection.execute("LOCK TABLE managed_objects IN EXCLUSIVE MODE")
            actual = await managed_inventory(connection)
            if actual != content["managed_inventory"]:
                raise RecoveryError("recovery.import_inventory_mismatch")
            if (
                await connection.fetchval("SELECT version_num FROM alembic_version")
                != data["alembic_revision"]
            ):
                raise RecoveryError("recovery.import_revision_mismatch")
            for row in actual:

                def rebound(raw):
                    if raw is None:
                        return None
                    old = ObjectReceipt.from_dict(raw)
                    return ObjectReceipt(
                        backend="local",
                        location=str(destination / ".managed-objects"),
                        bucket="",
                        key=old.key,
                        size_bytes=old.size_bytes,
                        sha256=old.sha256,
                        content_type=old.content_type,
                        etag='"' + old.sha256 + '"',
                        version_id=None,
                    ).to_dict()

                intent = rebound(row["intent_json"])
                receipt = rebound(row["receipt_json"])
                await connection.execute(
                    "UPDATE managed_objects SET backend='local', intent_json=$2::json, receipt_json=$3::json WHERE id=$1",
                    row["id"],
                    json.dumps(intent),
                    json.dumps(receipt) if receipt is not None else None,
                )
            if await connection.fetchval(
                "SELECT count(*) FROM managed_objects WHERE backend <> 'local' "
                "OR intent_json->>'backend' <> 'local' "
                "OR (receipt_json IS NOT NULL AND receipt_json->>'backend' <> 'local')"
            ):
                raise RecoveryError("recovery.external_binding_remaining")
            if destination.exists():
                destination.rename(previous)
            staging.rename(destination)
            switched = True
            sync_directory(destination.parent)
        # Connection/commit failure before this point retains maintenance; a caller
        # must inspect SQL and the preserved previous directory before retrying.
        return {
            "status": "restored",
            "managed_objects_rebound": len(content["managed_inventory"]),
            "required_objects_verified": len(content["objects"]),
            "legacy_files_verified": len(content["legacy"]),
            "previous_content_preserved": previous.exists(),
            "original_s3_bindings_remaining": 0,
            "application_started": False,
        }
    except BaseException:
        if switched:
            failed = destination.with_name(f".{destination.name}.failed-{uuid4().hex}")
            destination.rename(failed)
            if previous.exists():
                previous.rename(destination)
            sync_directory(destination.parent)
        elif previous.exists() and not destination.exists():
            previous.rename(destination)
            sync_directory(destination.parent)
        raise
    finally:
        await connection.close()
        if staging.exists():
            shutil.rmtree(staging)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "command",
        choices=("preflight", "capture", "validate", "restore", "field", "mounts"),
    )
    parser.add_argument("--backup", type=Path)
    parser.add_argument("--content-root", type=Path)
    parser.add_argument("--destination", type=Path)
    parser.add_argument("--field")
    args = parser.parse_args()
    if args.command not in {"preflight", "mounts"} and args.backup is None:
        parser.error("--backup is required")
    if (
        args.command in {"capture", "restore", "preflight"}
        and args.content_root is None
    ):
        parser.error("--content-root is required")
    os.umask(0o077)
    logging.disable(logging.CRITICAL)
    # Explicit S3 configuration must never discover local credential/private keys.
    os.environ.update(
        AWS_SHARED_CREDENTIALS_FILE="/dev/null",
        AWS_CONFIG_FILE="/dev/null",
        AWS_EC2_METADATA_DISABLED="true",
    )
    try:
        if args.command == "mounts":
            result = validate_mounts(json.load(sys.stdin))
        elif args.command == "preflight":
            result = asyncio.run(preflight(args.content_root, args.destination))
        elif args.command == "capture":
            result = asyncio.run(capture(args.backup, args.content_root))
        elif args.command == "restore":
            result = asyncio.run(restore(args.backup, args.content_root))
        elif args.command == "validate":
            validate_complete(args.backup)
            result = {"status": "verified"}
        else:
            result = validate_sql(args.backup)[args.field]
    except Exception as error:
        print(
            json.dumps(
                {
                    "status": "failed",
                    "error_type": type(error).__name__,
                    "code": str(error)
                    if isinstance(error, RecoveryError)
                    else "recovery.operation_failed",
                    **(error.details if isinstance(error, RecoveryError) else {}),
                }
            ),
            file=sys.stderr,
        )
        raise SystemExit(1) from None
    print(json.dumps(result) if isinstance(result, dict) else result)


if __name__ == "__main__":
    main()
