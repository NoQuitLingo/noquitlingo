"""Full Local-Only archive boundary. This module never installs active data."""

from __future__ import annotations

from contextlib import closing
from dataclasses import dataclass
from datetime import UTC, datetime
import hashlib
import json
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import re
import sqlite3
import stat
import struct
import shutil
from tempfile import mkdtemp
from tempfile import TemporaryDirectory
import time
from typing import Callable
import zipfile
import unicodedata

from app.db.reading_target_review_v1 import TARGET_TABLES
from app.db.local_schema import LOCAL_SCHEMA_REVISIONS
from app.db.social_login_v1 import TABLES as SOCIAL_LOGIN_TABLES
from app.db.social_login_v1 import sqlite_account_write_fence_statements
from app.db.sqlite_backup import backup_sqlite_database

FORMAT = "noquitlingo.local-recovery"
VERSION = 1
MAX_FILES = 100_000
MAX_BYTES = 256 * 1024**3
MAX_MANIFEST_BYTES = 32 * 1024**2
MAX_DIRECTORY_BYTES = 32 * 1024**2
ROOT_KEYS = frozenset({"content", "dictionary"})
_PROFILE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
_SHA256 = re.compile(r"^[0-9a-f]{64}$")


class RecoveryArchiveError(ValueError):
    """Stable codes for owner/UI mapping; technical paths are never product copy."""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class _SourceFile:
    path: Path
    size: int
    modified_ns: int
    inode: int


def _regular_stat(path: Path):
    info = path.lstat()
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & getattr(
        stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0
    ):
        raise RecoveryArchiveError("recovery.link_not_allowed")
    return info


def _member_name(value: str) -> str:
    if not isinstance(value, str) or not value or len(value) > 2048:
        raise RecoveryArchiveError("recovery.invalid_archive")
    path = PurePosixPath(value)
    if (
        path.is_absolute()
        or "\\" in value
        or ":" in value
        or any(part in {"", ".", ".."} for part in value.split("/"))
        or any(ord(character) < 32 for character in value)
        or path.as_posix() != value
    ):
        raise RecoveryArchiveError("recovery.invalid_archive")
    # Portable extraction must not create Windows device/ADS/trailing-dot names,
    # including when an archive was originally created on another platform.
    for part in path.parts:
        stem = part.split(".", 1)[0].upper()
        if (
            part.endswith((".", " "))
            or any(char in part for char in '<>"|?*')
            or stem in {"CON", "PRN", "AUX", "NUL"}
            or re.fullmatch(r"(?:COM|LPT)[1-9]", stem)
        ):
            raise RecoveryArchiveError("recovery.invalid_archive")
    return value


def _inventory(
    roots: dict[str, Path], check: Callable[[], None]
) -> dict[str, _SourceFile]:
    result = {}
    byte_size = 0
    folded = set()
    for key, root in sorted(roots.items()):
        if key not in ROOT_KEYS or not stat.S_ISDIR(_regular_stat(root).st_mode):
            raise RecoveryArchiveError("recovery.invalid_root")
        for directory, directories, files in os.walk(root, followlinks=False):
            check()
            for name in directories:
                _regular_stat(Path(directory) / name)
            if key == "content" and Path(directory) == root:
                # This fixed runtime-owned subtree contains leased parser scratch,
                # materialization caches and lifetime locks, not durable content.
                # A live lock cannot be copied on Windows; a copied lock would not
                # establish ownership on restore. Keep link rejection above and
                # do not omit similarly named directories inside imported books.
                directories[:] = [
                    name for name in directories if name != ".managed-work"
                ]
            for name in sorted(files):
                check()
                path = Path(directory) / name
                info = _regular_stat(path)
                if not stat.S_ISREG(info.st_mode):
                    raise RecoveryArchiveError("recovery.file_not_supported")
                for suffix in ("-wal", "-shm", "-journal"):
                    if not name.endswith(suffix):
                        continue
                    main_file = path.with_name(name.removesuffix(suffix))
                    if main_file.is_file():
                        _regular_stat(main_file)
                        with main_file.open("rb") as database_file:
                            if database_file.read(16) == b"SQLite format 3\x00":
                                raise RecoveryArchiveError("recovery.source_busy")
                member = _member_name(
                    f"files/{key}/{path.relative_to(root).as_posix()}"
                )
                portable_key = unicodedata.normalize("NFC", member).casefold()
                if portable_key in folded:
                    raise RecoveryArchiveError("recovery.duplicate_path")
                folded.add(portable_key)
                byte_size += info.st_size
                if len(result) >= MAX_FILES - 3 or byte_size > MAX_BYTES:
                    raise RecoveryArchiveError("recovery.archive_too_large")
                result[member] = _SourceFile(
                    path, info.st_size, info.st_mtime_ns, info.st_ino
                )
    return result


def _read_profile(path: Path) -> dict[str, str]:
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as database:
        rows = database.execute(
            "SELECT local_profile_id, device_id, display_name FROM local_profiles LIMIT 2"
        ).fetchall()
    if len(rows) != 1 or not _PROFILE_ID.fullmatch(str(rows[0][0])):
        raise RecoveryArchiveError("recovery.invalid_profile")
    profile_id, device_id, display_name = rows[0]
    if not isinstance(device_id, str) or not 0 < len(device_id) <= 128:
        raise RecoveryArchiveError("recovery.invalid_profile")
    return {
        "local_profile_id": profile_id,
        "device_id": device_id,
        "display_name": str(display_name)[:128],
    }


def _copy_member(archive, name: str, source: _SourceFile, check):
    digest = hashlib.sha256()
    size = 0
    before = _regular_stat(source.path)
    if (before.st_size, before.st_mtime_ns, before.st_ino) != (
        source.size,
        source.modified_ns,
        source.inode,
    ):
        raise RecoveryArchiveError("recovery.source_changed")
    with (
        source.path.open("rb") as file,
        archive.open(name, "w", force_zip64=True) as output,
    ):
        opened = os.fstat(file.fileno())
        if (opened.st_size, opened.st_mtime_ns, opened.st_ino) != (
            source.size,
            source.modified_ns,
            source.inode,
        ):
            raise RecoveryArchiveError("recovery.source_changed")
        while chunk := file.read(1024 * 1024):
            check()
            size += len(chunk)
            if size > source.size:
                raise RecoveryArchiveError("recovery.source_changed")
            digest.update(chunk)
            output.write(chunk)
    after = _regular_stat(source.path)
    if size != source.size or (after.st_size, after.st_mtime_ns, after.st_ino) != (
        source.size,
        source.modified_ns,
        source.inode,
    ):
        raise RecoveryArchiveError("recovery.source_changed")
    return {"path": name, "byte_size": size, "sha256": digest.hexdigest()}


def create_recovery_archive(
    *,
    business_database: Path,
    profile_database: Path,
    roots: dict[str, Path],
    destination: Path,
    expected_profile_id: str,
    timeout_seconds: float = 900,
    on_progress: Callable[[], None] | None = None,
) -> dict:
    """Create one no-overwrite recovery file from owner-resolved paths."""
    if not 0 < timeout_seconds <= 1800 or not _PROFILE_ID.fullmatch(
        expected_profile_id
    ):
        raise RecoveryArchiveError("recovery.invalid_request")
    if "content" not in roots or not set(roots) <= ROOT_KEYS:
        raise RecoveryArchiveError("recovery.invalid_root")
    roots = {key: path.absolute() for key, path in roots.items()}
    # Reject a linked root itself before canonicalizing allowed ancestor aliases
    # (e.g. macOS /var). Managed local receipts use this same resolved binding.
    for root in roots.values():
        if not stat.S_ISDIR(_regular_stat(root).st_mode):
            raise RecoveryArchiveError("recovery.invalid_root")
    roots = {key: root.resolve(strict=True) for key, root in roots.items()}
    if any(len(root.parts) < 2 for root in roots.values()):
        raise RecoveryArchiveError("recovery.invalid_root")
    destination = destination.absolute()
    if destination.exists() or destination.is_symlink():
        raise FileExistsError("Recovery archive destination already exists")
    if any(
        destination.resolve().is_relative_to(root.resolve()) for root in roots.values()
    ):
        raise RecoveryArchiveError("recovery.destination_inside_content")
    deadline = time.monotonic() + timeout_seconds

    def check():
        if time.monotonic() >= deadline:
            raise RecoveryArchiveError("recovery.timeout")
        if on_progress:
            on_progress()

    inventory = _inventory(roots, check)
    with TemporaryDirectory(
        prefix=".noquitlingo-recovery-", dir=destination.parent
    ) as working:
        working = Path(working)
        profile_path = working / "profile.sqlite"
        business_path = working / "business.sqlite"
        for source, target in (
            (profile_database, profile_path),
            (business_database, business_path),
        ):
            backup_sqlite_database(
                source,
                target,
                timeout_seconds=max(0.001, min(60, deadline - time.monotonic())),
                on_progress=lambda _remaining, _total: check(),
            )
        profile = _read_profile(profile_path)
        if profile["local_profile_id"] != expected_profile_id:
            raise RecoveryArchiveError("recovery.profile_changed")
        _validate_database(business_path, check, business=True)
        _validate_database(profile_path, check, business=False)
        files = []
        staging_archive = working / "archive.zip"
        with zipfile.ZipFile(
            staging_archive, "w", compression=zipfile.ZIP_STORED, allowZip64=True
        ) as archive:
            for name, source in (
                ("databases/business.sqlite", business_path),
                ("databases/profile.sqlite", profile_path),
            ):
                info = source.stat()
                files.append(
                    _copy_member(
                        archive,
                        name,
                        _SourceFile(
                            source, info.st_size, info.st_mtime_ns, info.st_ino
                        ),
                        check,
                    )
                )
            for name, source in inventory.items():
                files.append(_copy_member(archive, name, source, check))
            if _inventory(roots, check) != inventory:
                raise RecoveryArchiveError("recovery.source_changed")
            if _read_profile(profile_database.resolve()) != profile:
                raise RecoveryArchiveError("recovery.profile_changed")
            total = sum(item["byte_size"] for item in files)
            if total > MAX_BYTES:
                raise RecoveryArchiveError("recovery.archive_too_large")
            manifest = {
                "format": FORMAT,
                "version": VERSION,
                "created_at": datetime.now(UTC).isoformat(),
                "profile": profile,
                "roots": {
                    key: {
                        "original_path": str(root),
                        "path_style": "windows" if os.name == "nt" else "posix",
                    }
                    for key, root in roots.items()
                },
                "files": files,
            }
            encoded = json.dumps(manifest, ensure_ascii=False, sort_keys=True).encode(
                "utf-8"
            )
            if len(encoded) > MAX_MANIFEST_BYTES:
                raise RecoveryArchiveError("recovery.archive_too_large")
            archive.writestr("manifest.json", encoded)
        check()
        os.chmod(staging_archive, 0o600)
        with staging_archive.open("r+b") as file:
            os.fsync(file.fileno())
        os.link(staging_archive, destination)
    return {
        "profile": profile,
        "created_at": manifest["created_at"],
        "file_count": len(files),
        "byte_size": total,
    }


def _check_zip_directory(file) -> None:
    """Bound the central directory *before* ZipFile allocates its member list.

    Our versioned format has no archive comment and uses one disk. It supports
    ZIP64 files/offsets, but not arbitrary third-party ZIP container variations.
    """
    file.seek(0, os.SEEK_END)
    length = file.tell()
    if length < 22 or length > MAX_BYTES + MAX_MANIFEST_BYTES + 4 * MAX_DIRECTORY_BYTES:
        raise RecoveryArchiveError("recovery.archive_too_large")
    file.seek(-22, os.SEEK_END)
    signature, disk, directory_disk, disk_count, count, size, offset, comment = (
        struct.unpack("<4s4H2IH", file.read(22))
    )
    directory_end = length - 22
    if (
        signature != b"PK\x05\x06"
        or disk
        or directory_disk
        or comment
        or disk_count != count
    ):
        raise RecoveryArchiveError("recovery.invalid_archive")
    if count == 0xFFFF or size == 0xFFFFFFFF or offset == 0xFFFFFFFF:
        if length < 98:
            raise RecoveryArchiveError("recovery.invalid_archive")
        file.seek(length - 42)
        locator, disk, location, disks = struct.unpack("<4sIQI", file.read(20))
        if (
            locator != b"PK\x06\x07"
            or disk
            or disks != 1
            or not 0 <= location <= length - 98
        ):
            raise RecoveryArchiveError("recovery.invalid_archive")
        file.seek(location)
        (
            signature,
            record_size,
            _made,
            _needed,
            disk,
            directory_disk,
            disk_count,
            count,
            size,
            offset,
        ) = struct.unpack("<4sQ2H2I4Q", file.read(56))
        if (
            signature != b"PK\x06\x06"
            or record_size != 44
            or disk
            or directory_disk
            or disk_count != count
        ):
            raise RecoveryArchiveError("recovery.invalid_archive")
        directory_end = location
    if count > MAX_FILES or size > MAX_DIRECTORY_BYTES:
        raise RecoveryArchiveError("recovery.archive_too_large")
    if offset + size != directory_end:
        raise RecoveryArchiveError("recovery.invalid_archive")
    file.seek(0)


def _validated_manifest(archive: zipfile.ZipFile) -> dict:
    members = archive.infolist()
    names = set()
    portable_names = set()
    for member in members:
        name = _member_name(member.filename)
        portable = unicodedata.normalize("NFC", name).casefold()
        if name in names or portable in portable_names:
            raise RecoveryArchiveError("recovery.duplicate_path")
        if (
            member.is_dir()
            or member.compress_type != zipfile.ZIP_STORED
            or member.compress_size != member.file_size
            or member.flag_bits & 1
            or stat.S_ISLNK(member.external_attr >> 16)
        ):
            raise RecoveryArchiveError("recovery.invalid_archive")
        names.add(name)
        portable_names.add(portable)
    if (
        "manifest.json" not in names
        or archive.getinfo("manifest.json").file_size > MAX_MANIFEST_BYTES
    ):
        raise RecoveryArchiveError("recovery.invalid_archive")
    manifest = json.loads(archive.read("manifest.json"))
    if (
        not isinstance(manifest, dict)
        or manifest.get("format") != FORMAT
        or type(manifest.get("version")) is not int
        or manifest.get("version") != VERSION
    ):
        raise RecoveryArchiveError("recovery.unsupported_version")
    roots = manifest.get("roots")
    if (
        not isinstance(roots, dict)
        or "content" not in roots
        or not set(roots) <= ROOT_KEYS
    ):
        raise RecoveryArchiveError("recovery.invalid_archive")
    for root in roots.values():
        if (
            not isinstance(root, dict)
            or root.get("path_style") not in {"windows", "posix"}
            or not isinstance(root.get("original_path"), str)
            or not 0 < len(root["original_path"]) <= 8192
        ):
            raise RecoveryArchiveError("recovery.invalid_archive")
        original = (
            PureWindowsPath if root["path_style"] == "windows" else PurePosixPath
        )(root["original_path"])
        if (
            not original.is_absolute()
            or len(original.parts) < 2
            or ".." in original.parts
        ):
            raise RecoveryArchiveError("recovery.invalid_archive")
    try:
        timestamp = datetime.fromisoformat(manifest["created_at"])
        if timestamp.utcoffset() is None or timestamp.utcoffset().total_seconds() != 0:
            raise ValueError("non-UTC archive timestamp")
    except (KeyError, TypeError, ValueError) as exc:
        raise RecoveryArchiveError("recovery.invalid_archive") from exc
    files = manifest.get("files")
    if not isinstance(files, list) or len(files) + 1 != len(names):
        raise RecoveryArchiveError("recovery.invalid_archive")
    expected = {"manifest.json"}
    byte_size = 0
    for item in files:
        if not isinstance(item, dict):
            raise RecoveryArchiveError("recovery.invalid_archive")
        name = _member_name(item.get("path"))
        if name in expected or name not in names:
            raise RecoveryArchiveError("recovery.invalid_archive")
        if name not in {"databases/business.sqlite", "databases/profile.sqlite"}:
            if not any(name.startswith(f"files/{key}/") for key in roots):
                raise RecoveryArchiveError("recovery.invalid_archive")
        size = item.get("byte_size")
        if type(size) is not int or size < 0 or size != archive.getinfo(name).file_size:
            raise RecoveryArchiveError("recovery.invalid_archive")
        if not isinstance(item.get("sha256"), str) or not _SHA256.fullmatch(
            item["sha256"]
        ):
            raise RecoveryArchiveError("recovery.invalid_archive")
        byte_size += size
        expected.add(name)
    if byte_size > MAX_BYTES:
        raise RecoveryArchiveError("recovery.archive_too_large")
    if (
        expected != names
        or not {"databases/business.sqlite", "databases/profile.sqlite"} <= expected
    ):
        raise RecoveryArchiveError("recovery.invalid_archive")
    return manifest


def _validate_database(
    path: Path, check: Callable[[], None], *, business: bool
) -> None:
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as database:

        def progress():
            try:
                check()
                return 0
            except RecoveryArchiveError:
                return 1

        database.set_progress_handler(progress, 1000)
        database.execute("PRAGMA trusted_schema=OFF")
        table_names = {
            row[0]
            for row in database.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            )
        }
        expected_triggers = (
            sqlite_account_write_fence_statements(table_names) if business else {}
        )
        stored_triggers = {}
        for kind, name, sql in database.execute(
            "SELECT type, name, sql FROM sqlite_master WHERE type IN ('trigger', 'view')"
        ):
            # Compare the complete trusted definition, not just its name. Never
            # execute DDL from an archive or admit additional executable objects.
            if kind != "trigger" or expected_triggers.get(name) != sql:
                raise RecoveryArchiveError("recovery.invalid_database")
            stored_triggers[name] = sql
        if stored_triggers != expected_triggers:
            raise RecoveryArchiveError("recovery.invalid_database")
        if (
            database.execute("PRAGMA quick_check").fetchall() != [("ok",)]
            or database.execute("PRAGMA foreign_key_check").fetchone()
        ):
            raise RecoveryArchiveError("recovery.invalid_database")
        if business:
            revisions = tuple(
                database.execute(
                    "SELECT revision, name FROM local_schema_migrations ORDER BY revision"
                )
            )
            # Revisions 1/2 are incomplete bootstrap states, not recoverable
            # release snapshots. A known complete prefix can be upgraded by the
            # normal owner on restart; never migrate the archive during preview.
            if (
                len(revisions) < 3
                or revisions != LOCAL_SCHEMA_REVISIONS[: len(revisions)]
            ):
                raise RecoveryArchiveError("recovery.unsupported_version")
            # A copied ledger alone is not proof of a complete business schema.
            # Only inspect structure; never execute DDL from the input file.
            from app.core.db import Base
            import app.models.orm  # noqa: F401

            required = {
                table.name: set(table.columns.keys())
                for table in Base.metadata.tables.values()
            }
            revision = revisions[-1][0]
            # Keep these additive schema boundaries aligned with local_schema.
            # Earlier snapshots must not claim columns only introduced later;
            # all unrelated business structure remains mandatory.
            if revision < 4:
                required.pop("audiobook_transcription_jobs")
            if revision < 5:
                required["podcast_episodes"].remove("transcript_revision")
            if revision < 6:
                required["content_ocr_jobs"].remove("document_revision")
            if revision < 50:
                from app.db.content_upload_limits_v1 import UPLOAD_COLUMNS

                for table, columns in UPLOAD_COLUMNS.items():
                    required[table].difference_update(columns)
            if revision < 7:
                required.pop("content_upload_claims")
                required.pop("content_upload_assets")
            if revision < 49:
                required["social_login_attempts"].remove("invitation_digest")
            if revision < 48:
                from app.db.social_login_v2 import BINDING_COLUMNS

                required["social_login_attempts"].difference_update(BINDING_COLUMNS)
            if revision < 47:
                from app.db.learning_language_v1 import ADDED_COLUMNS

                for table, columns in ADDED_COLUMNS.items():
                    required[table].difference_update(columns)
                # Previously in fresh metadata but not the desktop ledger.
                required["podcast_review_clips"].discard("timed_spans")
            if revision < 45:
                required.pop("signup_invites")
            elif revision == 45:
                required["signup_invites"].add("email_digest")
            if revision < 44:
                from app.db.podcast_episode_import_v1 import EPISODE_IMPORT_COLUMNS

                required["podcast_feeds"].difference_update(EPISODE_IMPORT_COLUMNS)
            if revision < 43:
                for table in SOCIAL_LOGIN_TABLES:
                    required.pop(table)
            if revision < 40:
                for table in TARGET_TABLES:
                    required.pop(table)
            if revision < 39:
                required["podcast_review_sessions"].remove("scope_key")
            if revision < 38:
                required["podcast_review_clips"].remove("origin")
            if revision < 34:
                required.pop("extension_pairing_requests")
                required.pop("extension_sessions")
            if revision < 33:
                required["source_items"].remove("catalog_metadata_json")
            if revision < 32:
                required.pop("content_parse_reports")
            if revision < 31:
                from app.db.signup_verification_v2 import SIGNUP_VERIFICATION_COLUMNS

                required["users"].difference_update(SIGNUP_VERIFICATION_COLUMNS)
                required.pop("auth_retry_limits")
            if revision < 30:
                from app.db.email_verification_v1 import EMAIL_VERIFICATION_COLUMNS

                required["users"].difference_update(EMAIL_VERIFICATION_COLUMNS)
            if revision < 29:
                from app.db.source_item_metadata_v1 import SOURCE_ITEM_METADATA_KEYS

                required["source_items"].difference_update(SOURCE_ITEM_METADATA_KEYS)
        else:
            required = {
                "local_profiles": {
                    "local_profile_id",
                    "device_id",
                    "display_name",
                    "cloud_account_id",
                    "binding_state",
                    "created_at",
                    "updated_at",
                },
                "local_store_metadata": {"key", "value", "updated_at"},
            }
        for table, columns in required.items():
            actual = {
                row[0]
                for row in database.execute(
                    "SELECT name FROM pragma_table_xinfo(?)", (table,)
                )
            }
            if not columns <= actual or (
                table == "signup_invites" and columns != actual
            ):
                raise RecoveryArchiveError("recovery.invalid_database")
        check()


def stage_recovery_archive(
    archive_path: Path, staging_parent: Path, *, timeout_seconds: float = 900
) -> dict:
    """Validate into a new private directory; never overwrite/install active data.

    The privileged caller owns the returned staging path and must remove it when
    the user cancels or after successful installation. Keep at most one preview.
    """
    if not 0 < timeout_seconds <= 1800 or not stat.S_ISREG(
        _regular_stat(archive_path).st_mode
    ):
        raise RecoveryArchiveError("recovery.invalid_request")
    deadline = time.monotonic() + timeout_seconds

    def check():
        if time.monotonic() >= deadline:
            raise RecoveryArchiveError("recovery.timeout")

    staging = Path(
        mkdtemp(prefix="local-recovery-stage-", dir=staging_parent)
    ).resolve()
    try:
        with archive_path.open("rb") as input_file:
            _check_zip_directory(input_file)
            with zipfile.ZipFile(input_file) as archive:
                manifest = _validated_manifest(archive)
                for entry in manifest["files"]:
                    check()
                    target = staging.joinpath(*PurePosixPath(entry["path"]).parts)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    digest = hashlib.sha256()
                    size = 0
                    with (
                        archive.open(entry["path"]) as source,
                        target.open("xb") as output,
                    ):
                        while chunk := source.read(1024 * 1024):
                            check()
                            size += len(chunk)
                            if size > entry["byte_size"]:
                                raise RecoveryArchiveError("recovery.invalid_archive")
                            digest.update(chunk)
                            output.write(chunk)
                        output.flush()
                        os.fsync(output.fileno())
                    if (
                        size != entry["byte_size"]
                        or digest.hexdigest() != entry["sha256"]
                    ):
                        raise RecoveryArchiveError("recovery.checksum_mismatch")
        _validate_database(staging / "databases/business.sqlite", check, business=True)
        _validate_database(staging / "databases/profile.sqlite", check, business=False)
        if _read_profile(staging / "databases/profile.sqlite") != manifest.get(
            "profile"
        ):
            raise RecoveryArchiveError("recovery.invalid_profile")
        for key in manifest["roots"]:
            (staging / "files" / key).mkdir(parents=True, exist_ok=True)
        return {"staging_path": str(staging), "manifest": manifest}
    except BaseException:
        # Exact fresh directory created above; never an active/user-selected root.
        shutil.rmtree(staging)
        raise
