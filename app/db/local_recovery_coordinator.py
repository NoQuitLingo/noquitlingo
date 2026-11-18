"""Privileged Desktop recovery operations, invoked through a short-lived CLI.

No server/router is started. Electron owns dialogs, serialization and process
shutdown. The renderer never supplies filesystem paths to this boundary.
"""

from __future__ import annotations

from contextlib import closing
import json
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import re
import shutil
import sqlite3
import stat
from tempfile import TemporaryDirectory
import time
from uuid import uuid4

from app.db.local_recovery_archive import (
    FORMAT,
    VERSION,
    MAX_MANIFEST_BYTES,
    RecoveryArchiveError,
    _inventory,
    _member_name,
    _read_profile,
    _regular_stat,
    _validate_database,
    create_recovery_archive,
    stage_recovery_archive,
)
from app.db.local_recovery_install import (
    _fingerprint,
    _owned,
    _read_json,
    _root,
    _sync_directory,
    _write_json,
    install_closed_local_state,
    recover_pending_install,
)
from app.db.sqlite_backup import backup_sqlite_database
from app.db.local_recovery_lock import recovery_worker_lock

_STAGE_ID = re.compile(r"^local-recovery-stage-[a-z0-9_]{8,32}$")


def _summary(manifest: dict) -> dict:
    return {
        "profile": manifest["profile"],
        "created_at": manifest["created_at"],
        "file_count": len(manifest["files"]),
        "byte_size": sum(entry["byte_size"] for entry in manifest["files"]),
    }


def _dictionary_references(root: Path, check) -> None:
    """Runtime manifest references must be portable and actually included.

    Artifact resources live inside their SQLite DB. No rewrite of definitions,
    examples, source provenance or arbitrary metadata is necessary or permitted.
    """
    inventory = _inventory({"dictionary": root}, check)
    for entry in inventory.values():
        check()
        if entry.path.name not in {"registry.json", "manifest.json"}:
            continue
        if entry.size > MAX_MANIFEST_BYTES:
            raise RecoveryArchiveError("recovery.invalid_dictionary")
        value = json.loads(entry.path.read_text(encoding="utf-8"))
        references = []
        if entry.path.name == "registry.json":
            sources = value.get("sources", value) if isinstance(value, dict) else value
            if not isinstance(sources, list):
                raise RecoveryArchiveError("recovery.invalid_dictionary")
            for source in sources:
                if isinstance(source, str):
                    reference = source
                elif isinstance(source, dict):
                    reference = source.get("manifest_path", source.get("path"))
                    if reference is None and isinstance(source.get("source_id"), str):
                        reference = f"{source['source_id']}/manifest.json"
                else:
                    reference = None
                references.append(reference)
        elif isinstance(value, dict) and "source_id" in value:
            references.append(value.get("artifact_file", "dictionary.db"))
        for reference in references:
            relative = _member_name(reference)
            target = entry.path.parent.joinpath(*PurePosixPath(relative).parts)
            if not stat.S_ISREG(_regular_stat(target).st_mode):
                raise RecoveryArchiveError("recovery.missing_content")


def _rebase_content_metadata(
    database_path: Path,
    old_root: dict,
    new_root: Path,
    *,
    available_root: Path | None = None,
) -> None:
    """Only legacy SourceItem.detail_json.source_path is an absolute owner path.

    Current indexed sources use library-relative locators. Authored notes, full
    text, source IDs, exact revisions, pending mutations and dictionary entries
    are deliberately not traversed/replaced.
    """
    path_type = (
        PureWindowsPath if old_root["path_style"] == "windows" else PurePosixPath
    )
    original = path_type(old_root["original_path"])
    with closing(sqlite3.connect(database_path)) as database:
        database.execute("PRAGMA trusted_schema=OFF")
        database.execute("PRAGMA foreign_keys=ON")
        database.execute("PRAGMA synchronous=FULL")
        database.execute("BEGIN IMMEDIATE")
        for row_id, raw in database.execute("SELECT id, detail_json FROM source_items"):
            detail = json.loads(raw) if isinstance(raw, str) else raw
            if not isinstance(detail, dict) or not isinstance(
                detail.get("source_path"), str
            ):
                continue
            old_path = path_type(detail["source_path"])
            if not old_path.is_absolute():
                # Legacy relative metadata remains relative; reject traversal.
                _member_name(detail["source_path"].replace("\\", "/"))
                continue
            relative = detail.get("library_rel_path")
            if isinstance(relative, str) and relative:
                target = (
                    new_root / "library" / _member_name(relative.replace("\\", "/"))
                )
            else:
                try:
                    relative_parts = old_path.relative_to(original).parts
                except ValueError as exc:
                    raise RecoveryArchiveError("recovery.external_content") from exc
                target = new_root.joinpath(
                    *PurePosixPath(_member_name("/".join(relative_parts))).parts
                )
            available = (available_root or new_root) / target.relative_to(new_root)
            if not available.is_file():
                raise RecoveryArchiveError("recovery.missing_content")
            detail["source_path"] = str(target)
            database.execute(
                "UPDATE source_items SET detail_json=? WHERE id=?",
                (json.dumps(detail, ensure_ascii=False), row_id),
            )
        database.commit()


def _rebase_managed_object_locations(
    database_path: Path,
    old_root: dict,
    new_root: Path,
    *,
    verified_files: dict[str, tuple[str, int]],
) -> None:
    """Rebind only local journal locations in the private installation copy.

    Archive staging has already verified all included file hashes. Object IDs,
    immutable keys, byte identities, lifecycle evidence and S3 receipts stay put.
    A non-ready journal may legitimately have no bytes after a crash/deletion.
    """
    from app.services.core.managed_storage import ObjectReceipt, StorageError

    path_type = (
        PureWindowsPath if old_root["path_style"] == "windows" else PurePosixPath
    )
    original = path_type(old_root["original_path"]) / ".managed-objects"
    destination = str(new_root / ".managed-objects")
    with closing(sqlite3.connect(database_path)) as database:
        database.execute("PRAGMA trusted_schema=OFF")
        database.execute("PRAGMA foreign_keys=ON")
        database.execute("PRAGMA synchronous=FULL")
        database.execute("BEGIN IMMEDIATE")
        for row_id, sha256, size, state, raw_intent, raw_receipt in database.execute(
            "SELECT id, sha256, size_bytes, state, intent_json, receipt_json "
            "FROM managed_objects WHERE backend = 'local'"
        ):
            try:
                intent = ObjectReceipt.from_dict(json.loads(raw_intent))
                receipt_value = (
                    json.loads(raw_receipt) if raw_receipt is not None else None
                )
                receipt = (
                    ObjectReceipt.from_dict(receipt_value)
                    if receipt_value is not None
                    else None
                )
            except (TypeError, ValueError, StorageError) as exc:
                raise RecoveryArchiveError("recovery.invalid_database") from exc
            for reference in (intent, receipt):
                if reference is None:
                    continue
                if (
                    reference.backend != "local"
                    or reference.sha256 != sha256
                    or reference.size_bytes != size
                    or reference.key != intent.key
                ):
                    raise RecoveryArchiveError("recovery.invalid_database")
                if path_type(reference.location) != original:
                    raise RecoveryArchiveError("recovery.external_content")
            if state in {"ready", "retired"}:
                if receipt is None:
                    raise RecoveryArchiveError("recovery.invalid_database")
                recorded = verified_files.get(f".managed-objects/{receipt.key}")
                if recorded is None:
                    raise RecoveryArchiveError("recovery.missing_content")
                if recorded != (sha256, size):
                    raise RecoveryArchiveError("recovery.checksum_mismatch")
            changed_intent = {**intent.to_dict(), "location": destination}
            changed_receipt = (
                {**receipt.to_dict(), "location": destination} if receipt else None
            )
            database.execute(
                "UPDATE managed_objects SET intent_json=?, receipt_json=? WHERE id=?",
                (
                    json.dumps(changed_intent, ensure_ascii=False),
                    json.dumps(changed_receipt, ensure_ascii=False)
                    if changed_receipt is not None
                    else raw_receipt,
                    row_id,
                ),
            )
        database.commit()


def _stage_path(root: Path, stage_id: str) -> Path:
    if not isinstance(stage_id, str) or not _STAGE_ID.fullmatch(stage_id):
        raise RecoveryArchiveError("recovery.invalid_request")
    path = _owned(root, "local", "recovery-staging", stage_id, "manifest.json").parent
    if not stat.S_ISDIR(_regular_stat(path).st_mode):
        raise RecoveryArchiveError("recovery.invalid_request")
    return path


def stage_local_recovery(user_data: Path, archive: Path) -> dict:
    root = _root(user_data)
    parent = _owned(
        root, "local", "recovery-staging", "placeholder", create_parent=True
    ).parent
    # The UI owns one preview. Do not silently delete an existing preview just
    # because another caller starts work; cancellation is an explicit operation.
    if any(parent.iterdir()):
        raise RecoveryArchiveError("recovery.preview_exists")
    staged = stage_recovery_archive(archive, parent)
    stage = Path(staged["staging_path"])
    manifest = staged["manifest"]
    try:
        if "dictionary" in manifest["roots"]:
            _dictionary_references(stage / "files/dictionary", lambda: None)
        with (stage / "manifest.json").open("xb") as output:
            output.write(json.dumps(manifest, ensure_ascii=False).encode("utf-8"))
            output.flush()
            os.fsync(output.fileno())
        _sync_directory(stage)
        return {"stage_id": stage.name, **_summary(manifest)}
    except BaseException:
        shutil.rmtree(stage)  # Exact newly-created staging directory only.
        raise


def discard_local_recovery(user_data: Path, stage_id: str) -> dict:
    stage = _stage_path(_root(user_data), stage_id)
    # A private, validated stage id can never select an active content directory.
    shutil.rmtree(stage)
    _sync_directory(stage.parent)
    return {"state": "discarded"}


def install_local_recovery(user_data: Path, stage_id: str) -> dict:
    """Called ONLY after Electron has stopped both owners and frozen settings."""
    root = _root(user_data)
    stage = _stage_path(root, stage_id)
    manifest_path = stage / "manifest.json"
    if _regular_stat(manifest_path).st_size > MAX_MANIFEST_BYTES:
        raise RecoveryArchiveError("recovery.invalid_archive")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("format") != FORMAT or manifest.get("version") != VERSION:
        raise RecoveryArchiveError("recovery.unsupported_version")
    deadline = time.monotonic() + 900

    def check():
        if time.monotonic() >= deadline:
            raise RecoveryArchiveError("recovery.timeout")

    # Recheck preview bytes after confirmation. No unverified edits made while
    # the confirmation dialog was open can become the active database.
    for entry in manifest["files"]:
        check()
        relative = PurePosixPath(_member_name(entry["path"]))
        if relative.parts[:1] not in {("databases",), ("files",)}:
            raise RecoveryArchiveError("recovery.invalid_archive")
        path = _owned(stage, *relative.parts)
        if _fingerprint(path) != {
            "sha256": entry["sha256"],
            "byte_size": entry["byte_size"],
        }:
            raise RecoveryArchiveError("recovery.checksum_mismatch")
    inventory = _inventory(
        {key: stage / "files" / key for key in manifest["roots"]}, check
    )
    if set(inventory) != {
        entry["path"]
        for entry in manifest["files"]
        if entry["path"].startswith("files/")
    }:
        raise RecoveryArchiveError("recovery.invalid_archive")
    business, profile = (
        stage / "databases/business.sqlite",
        stage / "databases/profile.sqlite",
    )
    _validate_database(business, check, business=True)
    _validate_database(profile, check, business=False)
    if _read_profile(profile) != manifest["profile"]:
        raise RecoveryArchiveError("recovery.invalid_profile")
    if "dictionary" in manifest["roots"]:
        _dictionary_references(stage / "files/dictionary", check)
    # Never restore to absolute paths recorded on another device. This fresh
    # owned directory is retained even if a later installation is rolled back.
    destination = _owned(root, "local", "recovered", uuid4().hex, create_parent=True)
    content = destination / "content"
    dictionary = destination / "dictionary"
    settings_path = _owned(root, "desktop-settings.json")
    settings = _read_json(settings_path) if settings_path.exists() else {}
    settings.update(
        {
            "desktopRuntimeMode": "local-only",
            "backendBaseUrl": "",
            "backendOverrideEnabled": False,
            "desktopContentDownloadDir": str(content),
            "dictionaryArtifactDir": str(dictionary),
            "cloudSyncEnabled": False,
            "localMergeRequired": False,
        }
    )
    with TemporaryDirectory(prefix="install-preparation-", dir=stage) as prepared:
        prepared = Path(prepared)
        prepared_business = prepared / "business.sqlite"
        backup_sqlite_database(business, prepared_business)
        _rebase_content_metadata(
            prepared_business,
            manifest["roots"]["content"],
            content,
            available_root=stage / "files/content",
        )
        _rebase_managed_object_locations(
            prepared_business,
            manifest["roots"]["content"],
            content,
            verified_files={
                entry["path"].removeprefix("files/content/"): (
                    entry["sha256"],
                    entry["byte_size"],
                )
                for entry in manifest["files"]
                if entry["path"].startswith("files/content/")
            },
        )
        prepared_settings = prepared / "settings.json"
        _write_json(prepared_settings, settings)
        os.rename(stage / "files", destination)
        _sync_directory(destination.parent)
        _sync_directory(stage)
        dictionary.mkdir(exist_ok=True)
        result = install_closed_local_state(
            root,
            {
                "business": prepared_business,
                "profile": profile,
                "settings": prepared_settings,
            },
        )
    shutil.rmtree(stage)
    return {**result, "profile": manifest["profile"]}


def run_recovery_operation(request: dict) -> dict:
    """Bounded JSON stdin dispatcher; not reachable through HTTP."""
    raw_root = request.get("user_data")
    if not isinstance(raw_root, str) or len(raw_root) > 8192:
        raise RecoveryArchiveError("recovery.invalid_request")
    root = _root(Path(raw_root))
    with recovery_worker_lock(root):
        return _run_locked_operation(root, request)


def _run_locked_operation(root: Path, request: dict) -> dict:
    operation = request.get("operation")
    intent = _owned(root, "local", "recovery-install-intent.json")
    if operation == "recover":
        result = recover_pending_install(root)
        # A delayed old worker must match this intent *after* acquiring the same
        # lock. Clearing it cancels an install that has not begun yet, without
        # racing a worker that is still replacing files.
        intent.unlink(missing_ok=True)
        _sync_directory(intent.parent)
        return result
    if operation == "discard_previews":
        parent = _owned(
            root, "local", "recovery-staging", "placeholder", create_parent=True
        ).parent
        count = 0
        for path in parent.iterdir():
            if _STAGE_ID.fullmatch(path.name):
                discard_local_recovery(root, path.name)
                count += 1
        return {"state": "discarded", "count": count}
    if operation in {"install", "discard"}:
        if operation == "install":
            identifier = request.get("intent_id")
            if (
                not isinstance(identifier, str)
                or not re.fullmatch(r"[0-9a-f]{32}", identifier)
                or not intent.exists()
                or _read_json(intent) != {"id": identifier}
            ):
                raise RecoveryArchiveError("recovery.install_cancelled")
        function = (
            install_local_recovery if operation == "install" else discard_local_recovery
        )
        return function(root, request.get("stage_id"))
    if operation == "stage":
        raw = request.get("archive")
        if not isinstance(raw, str) or not 0 < len(raw) <= 8192:
            raise RecoveryArchiveError("recovery.invalid_request")
        return stage_local_recovery(root, Path(raw))
    if operation == "backup":
        values = {
            key: request.get(key)
            for key in ("destination", "content_root", "profile_id")
        }
        if any(
            not isinstance(value, str) or not 0 < len(value) <= 8192
            for value in values.values()
        ):
            raise RecoveryArchiveError("recovery.invalid_request")
        roots = {"content": Path(values["content_root"])}
        dictionary = request.get("dictionary_root")
        if dictionary:
            if not isinstance(dictionary, str) or len(dictionary) > 8192:
                raise RecoveryArchiveError("recovery.invalid_request")
            roots["dictionary"] = Path(dictionary)
            _dictionary_references(roots["dictionary"], lambda: None)
        return create_recovery_archive(
            business_database=_owned(root, "local", "lumoralingo.sqlite"),
            profile_database=_owned(root, "lumoralingo.sqlite"),
            roots=roots,
            destination=Path(values["destination"]),
            expected_profile_id=values["profile_id"],
        )
    raise RecoveryArchiveError("recovery.invalid_request")
