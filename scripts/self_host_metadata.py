#!/usr/bin/env python3
"""Validate and query single-host Release metadata."""

from __future__ import annotations

import argparse
from datetime import datetime
import gzip
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import sys
import tarfile
from typing import Any


SEMVER_RE = re.compile(
    r"^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)"
    r"(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$"
)
TOOL_VERSION_RE = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")
IMAGE_ID_RE = re.compile(r"^sha256:[0-9a-f]{64}$")
COMMIT_RE = re.compile(r"^[0-9a-f]{7,64}$")
REVISION_RE = re.compile(r"^[0-9A-Za-z_]+$")
SAFE_REF_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/:@-]*$")
COMMON_BOOTSTRAP_KEYS = {
    "RUNTIME_CONTRACT",
    "RELEASE_VERSION",
    "RELEASE_PLATFORM",
    "APP_IMAGE_REF",
    "APP_IMAGE_ID",
    "GATEWAY_IMAGE_REF",
    "GATEWAY_IMAGE_ID",
    "DEFAULT_POSTGRES_IMAGE",
    "DEFAULT_POSTGRES_IMAGE_ID",
    "POSTGRES_MAJOR",
    "ALEMBIC_REVISION",
}
LEGACY_BOOTSTRAP_KEYS = COMMON_BOOTSTRAP_KEYS | {
    "IMAGE_ARCHIVE",
}
MANIFEST_BOOTSTRAP_KEYS = COMMON_BOOTSTRAP_KEYS | {"MINIMUM_NOQUITLINGO_VERSION"}
RELEASE_FIELDS = {
    "manifest_version",
    "runtime_contract",
    "release.version",
    "release.source_commit",
    "release.source_dirty",
    "release.created_at",
    "release.platform",
    "runtime.minimum_noquitlingo_version",
    "images.app.ref",
    "images.app.image_id",
    "images.gateway.ref",
    "images.gateway.image_id",
    "images.postgres.ref",
    "images.postgres.image_id",
    "images.postgres.major",
    "database.alembic_revision",
}
BACKUP_FIELDS_V1 = {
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
BACKUP_FIELDS_V2 = BACKUP_FIELDS_V1 | {
    "clip_archive_filename",
    "clip_archive_size_bytes",
    "clip_archive_sha256",
}
BACKUP_FIELDS = BACKUP_FIELDS_V1 | BACKUP_FIELDS_V2


class MetadataError(ValueError):
    pass


def _require_object(value: Any, name: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise MetadataError(f"{name} must be a JSON object")
    return value


def _require_string(
    value: Any,
    name: str,
    *,
    pattern: re.Pattern[str] | None = None,
) -> str:
    if not isinstance(value, str) or not value:
        raise MetadataError(f"{name} must be a non-empty string")
    if pattern is not None and pattern.fullmatch(value) is None:
        raise MetadataError(f"{name} has an invalid value: {value!r}")
    return value


def _require_int(value: Any, name: str, *, minimum: int = 0) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        raise MetadataError(f"{name} must be an integer >= {minimum}")
    return value


def _require_bool(value: Any, name: str) -> bool:
    if not isinstance(value, bool):
        raise MetadataError(f"{name} must be a boolean")
    return value


def _require_exact_keys(value: dict[str, Any], expected: set[str], name: str) -> None:
    actual = set(value)
    missing = sorted(expected - actual)
    extra = sorted(actual - expected)
    if missing:
        raise MetadataError(f"{name} is missing keys: {', '.join(missing)}")
    if extra:
        raise MetadataError(f"{name} has unsupported keys: {', '.join(extra)}")


def _load_json(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise MetadataError(f"metadata file does not exist: {path}") from exc
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise MetadataError(f"metadata file is not valid JSON: {path}: {exc}") from exc
    return _require_object(data, str(path))


def _validate_timestamp(value: Any, name: str) -> str:
    text = _require_string(value, name)
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as exc:
        raise MetadataError(f"{name} must be an ISO-8601 timestamp") from exc
    if parsed.tzinfo is None:
        raise MetadataError(f"{name} must include a timezone")
    return text


def uses_official_images(images: dict[str, Any]) -> bool:
    """Check the public channel and automatic reuse, not custom offline inputs."""
    return all(
        re.fullmatch(
            rf"(?:docker\.io/)?noquitlingo/{role}(?::[\w.-]+)?(?:@sha256:[0-9a-f]{{64}})?",
            images[role]["ref"],
            re.ASCII,
        )
        for role in ("app", "gateway")
    )


def validate_release_manifest(path: Path) -> dict[str, Any]:
    data = _load_json(path)
    manifest_version = _require_int(
        data.get("manifest_version"), "manifest_version", minimum=1
    )
    if manifest_version == 1:
        _require_exact_keys(
            data,
            {
                "manifest_version",
                "runtime_contract",
                "release",
                "images",
                "database",
            },
            "release manifest",
        )
        if data["runtime_contract"] != "self-host-v2":
            raise MetadataError("unsupported runtime_contract")
    elif manifest_version == 2:
        _require_exact_keys(
            data,
            {
                "manifest_version",
                "runtime_contract",
                "release",
                "runtime",
                "images",
                "database",
            },
            "release manifest",
        )
        if data["runtime_contract"] != "single-host-v1":
            raise MetadataError("unsupported runtime_contract")
    else:
        raise MetadataError("unsupported release manifest_version")

    release = _require_object(data["release"], "release")
    release_keys = {"version", "source_commit", "created_at", "platform"}
    if manifest_version == 2:
        release_keys.add("source_dirty")
    _require_exact_keys(release, release_keys, "release")
    _require_string(release["version"], "release.version", pattern=SEMVER_RE)
    _require_string(
        release["source_commit"], "release.source_commit", pattern=COMMIT_RE
    )
    _validate_timestamp(release["created_at"], "release.created_at")
    if manifest_version == 2:
        _require_bool(release["source_dirty"], "release.source_dirty")
    if release["platform"] not in {"linux/amd64", "linux/arm64"}:
        raise MetadataError("release.platform must be linux/amd64 or linux/arm64")

    if manifest_version == 2:
        runtime = _require_object(data["runtime"], "runtime")
        _require_exact_keys(runtime, {"minimum_noquitlingo_version"}, "runtime")
        _require_string(
            runtime["minimum_noquitlingo_version"],
            "runtime.minimum_noquitlingo_version",
            pattern=TOOL_VERSION_RE,
        )

    images = _require_object(data["images"], "images")
    _require_exact_keys(images, {"app", "gateway", "postgres"}, "images")
    for image_name in ("app", "gateway"):
        image = _require_object(images[image_name], f"images.{image_name}")
        _require_exact_keys(image, {"ref", "image_id"}, f"images.{image_name}")
        _require_string(image["ref"], f"images.{image_name}.ref", pattern=SAFE_REF_RE)
        _require_string(
            image["image_id"],
            f"images.{image_name}.image_id",
            pattern=IMAGE_ID_RE,
        )

    postgres = _require_object(images["postgres"], "images.postgres")
    _require_exact_keys(postgres, {"ref", "image_id", "major"}, "images.postgres")
    _require_string(postgres["ref"], "images.postgres.ref", pattern=SAFE_REF_RE)
    _require_string(
        postgres["image_id"], "images.postgres.image_id", pattern=IMAGE_ID_RE
    )
    _require_int(postgres["major"], "images.postgres.major", minimum=1)

    database = _require_object(data["database"], "database")
    _require_exact_keys(database, {"alembic_revision"}, "database")
    _require_string(
        database["alembic_revision"],
        "database.alembic_revision",
        pattern=REVISION_RE,
    )
    return data


def _parse_env(path: Path, *, allowed_keys: set[str] | None = None) -> dict[str, str]:
    try:
        lines = path.read_text(encoding="utf-8-sig").splitlines()
    except (FileNotFoundError, OSError, UnicodeError) as exc:
        raise MetadataError(f"cannot read environment file: {path}: {exc}") from exc
    result: dict[str, str] = {}
    for line_number, raw_line in enumerate(lines, start=1):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[7:].lstrip()
        if "=" not in line:
            raise MetadataError(f"invalid environment line {line_number}: missing =")
        key, value = line.split("=", 1)
        key = key.strip()
        if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", key) is None:
            raise MetadataError(f"invalid environment key on line {line_number}")
        if allowed_keys is not None and key not in allowed_keys:
            raise MetadataError(f"unsupported environment key: {key}")
        if key in result:
            raise MetadataError(f"duplicate environment key: {key}")
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
            value = value[1:-1]
        result[key] = value
    return result


def validate_bootstrap(path: Path, manifest: dict[str, Any]) -> dict[str, str]:
    manifest_version = manifest["manifest_version"]
    bootstrap_keys = (
        LEGACY_BOOTSTRAP_KEYS if manifest_version == 1 else MANIFEST_BOOTSTRAP_KEYS
    )
    values = _parse_env(path, allowed_keys=bootstrap_keys)
    missing = sorted(bootstrap_keys - set(values))
    if missing:
        raise MetadataError(f"release bootstrap is missing keys: {', '.join(missing)}")
    release = manifest["release"]
    images = manifest["images"]
    database = manifest["database"]
    expected = {
        "RUNTIME_CONTRACT": manifest["runtime_contract"],
        "RELEASE_VERSION": release["version"],
        "RELEASE_PLATFORM": release["platform"],
        "APP_IMAGE_REF": images["app"]["ref"],
        "APP_IMAGE_ID": images["app"]["image_id"],
        "GATEWAY_IMAGE_REF": images["gateway"]["ref"],
        "GATEWAY_IMAGE_ID": images["gateway"]["image_id"],
        "DEFAULT_POSTGRES_IMAGE": images["postgres"]["ref"],
        "DEFAULT_POSTGRES_IMAGE_ID": images["postgres"]["image_id"],
        "POSTGRES_MAJOR": str(images["postgres"]["major"]),
        "ALEMBIC_REVISION": database["alembic_revision"],
    }
    if manifest_version == 2:
        expected["MINIMUM_NOQUITLINGO_VERSION"] = manifest["runtime"][
            "minimum_noquitlingo_version"
        ]
    for key, expected_value in expected.items():
        if values[key] != expected_value:
            raise MetadataError(
                f"{key} does not match release manifest: "
                f"{values[key]!r} != {expected_value!r}"
            )
    if manifest_version == 1:
        archive = values["IMAGE_ARCHIVE"]
        if (
            not archive.startswith("images/")
            or archive.startswith("/")
            or ".." in Path(archive).parts
        ):
            raise MetadataError("IMAGE_ARCHIVE must stay under images/")
    return values


def validate_backup_manifest(
    backup_path: Path, manifest_path: Path, *, check_gzip: bool
) -> dict[str, Any]:
    data = _load_json(manifest_path)
    manifest_version = _require_int(
        data.get("manifest_version"), "manifest_version", minimum=1
    )
    if manifest_version == 1:
        _require_exact_keys(data, BACKUP_FIELDS_V1, "backup manifest")
        if data["backup_format"] != "postgres-plain-sql-gzip-v1":
            raise MetadataError("unsupported backup_format")
    elif manifest_version == 2:
        _require_exact_keys(data, BACKUP_FIELDS_V2, "backup manifest")
        if data["backup_format"] != "postgres-plus-podcast-clips-v1":
            raise MetadataError("unsupported backup_format")
    else:
        raise MetadataError("unsupported backup manifest_version")
    if data["filename"] != backup_path.name:
        raise MetadataError("backup filename does not match manifest")
    expected_size = _require_int(data["size_bytes"], "size_bytes", minimum=1)
    _require_string(data["sha256"], "sha256", pattern=re.compile(r"^[0-9a-f]{64}$"))
    _validate_timestamp(data["created_at"], "created_at")
    _require_string(data["label"], "label", pattern=re.compile(r"^[A-Za-z0-9._-]+$"))
    _require_string(
        data["database"], "database", pattern=re.compile(r"^[A-Za-z0-9_-]+$")
    )
    _require_string(data["release_version"], "release_version", pattern=SEMVER_RE)
    _require_string(data["alembic_revision"], "alembic_revision", pattern=REVISION_RE)
    _require_string(
        data["postgres_version"],
        "postgres_version",
        pattern=re.compile(r"^[0-9]+(?:\.[0-9]+)+$"),
    )
    _require_int(data["postgres_major"], "postgres_major", minimum=1)
    try:
        actual_size = backup_path.stat().st_size
    except OSError as exc:
        raise MetadataError(f"cannot read backup: {backup_path}: {exc}") from exc
    if actual_size != expected_size:
        raise MetadataError(f"backup size mismatch: {actual_size} != {expected_size}")
    digest = hashlib.sha256()
    with backup_path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != data["sha256"]:
        raise MetadataError("backup SHA-256 does not match manifest")
    if check_gzip:
        try:
            with gzip.open(backup_path, "rb") as stream:
                for _ in iter(lambda: stream.read(1024 * 1024), b""):
                    pass
        except (OSError, EOFError) as exc:
            raise MetadataError(f"backup gzip validation failed: {exc}") from exc
    if manifest_version == 2:
        _validate_clip_archive(data, backup_path, manifest_path, check_gzip=check_gzip)
    return data


def _validate_clip_archive(
    data: dict[str, Any],
    backup_path: Path,
    manifest_path: Path,
    *,
    check_gzip: bool,
) -> None:
    archive_filename = _require_string(
        data["clip_archive_filename"], "clip_archive_filename"
    )
    expected_filename = f"{backup_path.name}.podcast-clips.tar.gz"
    if (
        archive_filename != expected_filename
        or Path(archive_filename).name != archive_filename
    ):
        raise MetadataError("Clip archive filename does not match backup")
    expected_size = _require_int(
        data["clip_archive_size_bytes"], "clip_archive_size_bytes", minimum=1
    )
    expected_sha256 = _require_string(
        data["clip_archive_sha256"],
        "clip_archive_sha256",
        pattern=re.compile(r"^[0-9a-f]{64}$"),
    )
    archive_path = manifest_path.parent / archive_filename
    try:
        actual_size = archive_path.stat().st_size
    except OSError as exc:
        raise MetadataError(f"cannot read Clip archive: {archive_path}: {exc}") from exc
    if actual_size != expected_size:
        raise MetadataError(
            f"Clip archive size mismatch: {actual_size} != {expected_size}"
        )
    digest = hashlib.sha256()
    with archive_path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != expected_sha256:
        raise MetadataError("Clip archive SHA-256 does not match manifest")
    if not check_gzip:
        return
    try:
        with tarfile.open(archive_path, mode="r:gz") as archive:
            for member in archive.getmembers():
                _validate_clip_archive_member(member)
    except (OSError, tarfile.TarError) as exc:
        raise MetadataError(f"Clip archive validation failed: {exc}") from exc


def _validate_clip_archive_member(member: tarfile.TarInfo) -> None:
    if member.name == ".":
        if not member.isdir():
            raise MetadataError("Clip archive root entry must be a directory")
        return
    path = PurePosixPath(member.name)
    if not member.name or path.is_absolute() or ".." in path.parts:
        raise MetadataError(f"Clip archive contains an unsafe path: {member.name!r}")
    if not (member.isdir() or member.isreg()):
        raise MetadataError(
            f"Clip archive contains an unsupported entry: {member.name!r}"
        )


def _get_field(data: dict[str, Any], field: str, allowed: set[str]) -> Any:
    if field not in allowed:
        raise MetadataError(f"unsupported metadata field: {field}")
    current: Any = data
    for part in field.split("."):
        if not isinstance(current, dict) or part not in current:
            raise MetadataError(f"metadata field does not exist: {field}")
        current = current[part]
    if isinstance(current, bool):
        return "true" if current else "false"
    if not isinstance(current, (str, int)):
        raise MetadataError(f"metadata field is not scalar: {field}")
    return current


def validate_user_env(path: Path) -> dict[str, str]:
    values = _parse_env(path)
    required = ("DB_USER", "DB_PASSWORD", "DB_NAME", "SECRET_KEY", "USE_HTTPS")
    for key in required:
        if not values.get(key):
            raise MetadataError(f"required environment key is missing: {key}")
    for key in ("DB_PASSWORD", "SECRET_KEY"):
        if "change-me" in values[key].lower():
            raise MetadataError(f"{key} still contains a placeholder")
    https = values["USE_HTTPS"].lower()
    if https not in {"true", "false"}:
        raise MetadataError("USE_HTTPS must be true or false")
    if https == "true":
        for key in (
            "HTTPS_SERVER_NAME",
            "TLS_CERTS_PATH",
            "TLS_CERTIFICATE_FILE",
            "TLS_PRIVATE_KEY_FILE",
        ):
            if not values.get(key):
                raise MetadataError(f"HTTPS requires environment key: {key}")
    for key in (
        "DATA_ROOT",
        "CACHE_ROOT",
        "BACKUP_ROOT",
        "RESOURCE_DATA_PATH",
        "DICTIONARY_ARTIFACTS_PATH",
    ):
        value = values.get(key)
        if not value:
            raise MetadataError(f"required environment key is missing: {key}")
        if not value.startswith("/"):
            raise MetadataError(f"{key} must be an absolute Linux path")
    return values


def _cmd_validate_release(args: argparse.Namespace) -> None:
    manifest = validate_release_manifest(args.manifest)
    validate_bootstrap(args.bootstrap, manifest)
    print("ok")


def _cmd_release_field(args: argparse.Namespace) -> None:
    manifest = validate_release_manifest(args.manifest)
    print(_get_field(manifest, args.field, RELEASE_FIELDS))


def _cmd_validate_backup(args: argparse.Namespace) -> None:
    validate_backup_manifest(args.backup, args.manifest, check_gzip=not args.skip_gzip)
    print("ok")


def _cmd_backup_field(args: argparse.Namespace) -> None:
    data = validate_backup_manifest(
        args.backup, args.manifest, check_gzip=not args.skip_gzip
    )
    print(_get_field(data, args.field, BACKUP_FIELDS))


def _cmd_validate_env(args: argparse.Namespace) -> None:
    validate_user_env(args.env_file)
    print("ok")


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)

    release = subparsers.add_parser("validate-release")
    release.add_argument("--manifest", type=Path, required=True)
    release.add_argument("--bootstrap", type=Path, required=True)
    release.set_defaults(handler=_cmd_validate_release)

    release_field = subparsers.add_parser("release-field")
    release_field.add_argument("--manifest", type=Path, required=True)
    release_field.add_argument("--field", required=True)
    release_field.set_defaults(handler=_cmd_release_field)

    backup = subparsers.add_parser("validate-backup")
    backup.add_argument("--backup", type=Path, required=True)
    backup.add_argument("--manifest", type=Path, required=True)
    backup.add_argument("--skip-gzip", action="store_true")
    backup.set_defaults(handler=_cmd_validate_backup)

    backup_field = subparsers.add_parser("backup-field")
    backup_field.add_argument("--backup", type=Path, required=True)
    backup_field.add_argument("--manifest", type=Path, required=True)
    backup_field.add_argument("--field", required=True)
    backup_field.add_argument("--skip-gzip", action="store_true")
    backup_field.set_defaults(handler=_cmd_backup_field)

    env = subparsers.add_parser("validate-env")
    env.add_argument("--env-file", type=Path, required=True)
    env.set_defaults(handler=_cmd_validate_env)
    return parser


def main() -> int:
    parser = _parser()
    args = parser.parse_args()
    try:
        args.handler(args)
    except MetadataError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
