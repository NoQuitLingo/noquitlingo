"""Crash-recoverable replacement of the *closed* Desktop local owners.

Only Electron supplies user_data and prepared replacements. This is not a public
filesystem API. A pending journal MUST be recovered before opening either SQLite
owner. Original content, browser accounts, downloads and caches are not targets.
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import stat
from typing import Callable
from uuid import uuid4

from app.db.local_recovery_archive import RecoveryArchiveError, _regular_stat

_TARGETS = {
    "business": ("local", "lumoralingo.sqlite"),
    "profile": ("lumoralingo.sqlite",),
    "settings": ("desktop-settings.json",),
}
for _owner in ("business", "profile"):
    for _suffix in ("-wal", "-shm", "-journal"):
        _parts = _TARGETS[_owner]
        _TARGETS[_owner + _suffix] = (*_parts[:-1], _parts[-1] + _suffix)
_REPLACEMENTS = frozenset({"business", "profile", "settings"})
_ID = re.compile(r"^[0-9a-f]{32}$")
_DIGEST = re.compile(r"^[0-9a-f]{64}$")
_MAX_JSON = 64 * 1024


def _sync_directory(path: Path) -> None:
    if os.name != "nt":
        descriptor = os.open(path, os.O_RDONLY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)


def _move(source: Path, destination: Path, *, replace: bool = False) -> None:
    """Same-volume durable move; never replace user files by default."""
    if os.name == "nt":
        import ctypes
        from ctypes import wintypes

        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        move = kernel.MoveFileExW
        move.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD]
        move.restype = wintypes.BOOL
        # WRITE_THROUGH, optionally REPLACE_EXISTING. No cross-volume copy flag.
        if not move(str(source), str(destination), 8 | (1 if replace else 0)):
            raise ctypes.WinError(ctypes.get_last_error())
    elif replace:
        os.replace(source, destination)
    else:
        # link/unlink provides no-overwrite on POSIX. Recovery also accepts the
        # intermediate state where both names refer to the same verified bytes.
        os.link(source, destination)
        _sync_directory(destination.parent)
        source.unlink()
    _sync_directory(source.parent)
    if destination.parent != source.parent:
        _sync_directory(destination.parent)


def _root(path: Path) -> Path:
    if not path.is_absolute() or not stat.S_ISDIR(_regular_stat(path).st_mode):
        raise RecoveryArchiveError("recovery.invalid_destination")
    resolved = path.resolve()
    if len(resolved.parts) < 2:
        raise RecoveryArchiveError("recovery.invalid_destination")
    return resolved


def _owned(root: Path, *parts: str, create_parent: bool = False) -> Path:
    """Every component comes from constants or a validated random id."""
    target = root.joinpath(*parts)
    current = root
    for part in parts[:-1]:
        current = current / part
        if create_parent:
            current.mkdir(exist_ok=True)
        if not stat.S_ISDIR(_regular_stat(current).st_mode):
            raise RecoveryArchiveError("recovery.invalid_destination")
    if target.exists() or target.is_symlink():
        _regular_stat(target)
    return target


def _fingerprint(path: Path) -> dict | None:
    try:
        before = _regular_stat(path)
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(before.st_mode):
        raise RecoveryArchiveError("recovery.invalid_destination")
    digest = hashlib.sha256()
    with path.open("rb") as source:
        opened = os.fstat(source.fileno())
        if (opened.st_ino, opened.st_size, opened.st_mtime_ns) != (
            before.st_ino,
            before.st_size,
            before.st_mtime_ns,
        ):
            raise RecoveryArchiveError("recovery.source_changed")
        while chunk := source.read(1024 * 1024):
            digest.update(chunk)
    after = _regular_stat(path)
    if (after.st_ino, after.st_size, after.st_mtime_ns) != (
        before.st_ino,
        before.st_size,
        before.st_mtime_ns,
    ):
        raise RecoveryArchiveError("recovery.source_changed")
    return {"sha256": digest.hexdigest(), "byte_size": before.st_size}


def _write_json(path: Path, value: dict, *, replace: bool = False) -> None:
    encoded = json.dumps(value, sort_keys=True, separators=(",", ":")).encode()
    if len(encoded) > _MAX_JSON:
        raise RecoveryArchiveError("recovery.invalid_request")
    temporary = path.with_name(f".{path.name}.{uuid4().hex}.tmp")
    with temporary.open("xb") as output:
        os.chmod(temporary, 0o600)
        output.write(encoded)
        output.flush()
        os.fsync(output.fileno())
    try:
        _move(temporary, path, replace=replace)
    finally:
        temporary.unlink(missing_ok=True)


def _read_json(path: Path) -> dict:
    info = _regular_stat(path)
    if not stat.S_ISREG(info.st_mode) or info.st_size > _MAX_JSON:
        raise RecoveryArchiveError("recovery.invalid_journal")
    with path.open("rb") as source:
        value = json.loads(source.read(_MAX_JSON + 1))
    if not isinstance(value, dict):
        raise RecoveryArchiveError("recovery.invalid_journal")
    return value


def _valid_fingerprint(value: object) -> bool:
    return (
        isinstance(value, dict)
        and set(value) == {"sha256", "byte_size"}
        and isinstance(value["sha256"], str)
        and bool(_DIGEST.fullmatch(value["sha256"]))
        and type(value["byte_size"]) is int
        and value["byte_size"] >= 0
    )


def _load_pending(root: Path) -> tuple[Path, Path, dict, dict] | None:
    local = root / "local"
    if not local.exists():
        return None
    pending = _owned(root, "local", "recovery-pending.json")
    if not pending.exists():
        return None
    pointer = _read_json(pending)
    identifier = pointer.get("id")
    if (
        set(pointer) != {"id", "phase"}
        or not isinstance(identifier, str)
        or not _ID.fullmatch(identifier)
        or pointer["phase"] not in {"prepared", "committed"}
    ):
        raise RecoveryArchiveError("recovery.invalid_journal")
    bank = _owned(root, "local", "recovery-history", identifier, "plan.json").parent
    plan = _read_json(bank / "plan.json")
    old, new = plan.get("old"), plan.get("new")
    if (
        set(plan) != {"version", "id", "old", "new"}
        or type(plan.get("version")) is not int
        or plan["version"] != 1
        or plan.get("id") != identifier
        or not isinstance(old, dict)
        or set(old) != set(_TARGETS)
        or not all(value is None or _valid_fingerprint(value) for value in old.values())
        or not isinstance(new, dict)
        or set(new) != _REPLACEMENTS
        or not all(_valid_fingerprint(value) for value in new.values())
    ):
        raise RecoveryArchiveError("recovery.invalid_journal")
    return pending, bank, pointer, plan


def recover_pending_install(
    user_data: Path, *, on_step: Callable[[str], None] = lambda _: None
) -> dict:
    """Roll back incomplete installation before owners open; keep safety files.

    Unexpected bytes fail closed. They are never overwritten/deleted to force a
    successful recovery. The caller must keep the backend and profile closed.
    """
    root = _root(user_data)
    loaded = _load_pending(root)
    if loaded is None:
        return {"state": "none"}
    pending, bank, pointer, plan = loaded
    active = {role: _owned(root, *parts) for role, parts in _TARGETS.items()}
    if pointer["phase"] == "committed":
        if any(
            _fingerprint(path) != plan["new"].get(role) for role, path in active.items()
        ):
            raise RecoveryArchiveError("recovery.destination_changed")
        result = "committed"
    else:
        # Preflight the entire set before the first rollback mutation.
        originals = {}
        for role, path in active.items():
            saved = _owned(bank, "originals", role)
            saved_fingerprint, current = _fingerprint(saved), _fingerprint(path)
            old, new = plan["old"][role], plan["new"].get(role)
            if saved_fingerprint is not None:
                if saved_fingerprint != old or current not in (None, old, new):
                    raise RecoveryArchiveError("recovery.destination_changed")
            elif old is not None and current != old:
                raise RecoveryArchiveError("recovery.original_missing")
            elif old is None and current not in (None, new):
                raise RecoveryArchiveError("recovery.destination_changed")
            originals[role] = saved if saved_fingerprint is not None else None
        for role, path in active.items():
            saved, old = originals[role], plan["old"][role]
            current = _fingerprint(path)
            if current is not None and (saved is not None or old is None):
                if current == old:
                    # Interrupted POSIX link/unlink or an already rolled-back
                    # equal replacement: both contain the original bytes.
                    if saved is not None:
                        saved.unlink()
                        _sync_directory(saved.parent)
                    on_step(f"rollback:{role}")
                    continue
                displaced = _owned(bank, "displaced", role, create_parent=True)
                if displaced.exists():
                    if _fingerprint(displaced) != current:
                        raise RecoveryArchiveError("recovery.destination_changed")
                    path.unlink()
                    _sync_directory(path.parent)
                else:
                    _move(path, displaced)
            if saved is not None:
                _move(saved, path)
            on_step(f"rollback:{role}")
        result = "rolled_back"
    _write_json(bank / "outcome.json", {"state": result}, replace=True)
    pending.unlink()
    _sync_directory(pending.parent)
    on_step("recovered")
    return {"state": result, "recovery_id": pointer["id"]}


def install_closed_local_state(
    user_data: Path,
    replacements: dict[str, Path],
    *,
    on_step: Callable[[str], None] = lambda _: None,
) -> dict:
    """Install three owner-prepared files; every owner must already be stopped.

    This internal transaction primitive does not validate archive semantics or
    stop processes. The recovery coordinator must do both before calling it.
    """
    root = _root(user_data)
    if set(replacements) != _REPLACEMENTS or _load_pending(root) is not None:
        raise RecoveryArchiveError("recovery.invalid_request")
    identifier = uuid4().hex
    bank = _owned(
        root, "local", "recovery-history", identifier, "plan.json", create_parent=True
    ).parent
    active = {
        role: _owned(root, *parts, create_parent=True)
        for role, parts in _TARGETS.items()
    }
    old = {role: _fingerprint(path) for role, path in active.items()}
    new = {}
    for role, source in replacements.items():
        expected = _fingerprint(source)
        if expected is None:
            raise RecoveryArchiveError("recovery.invalid_request")
        target = _owned(bank, "replacement", role, create_parent=True)
        with source.open("rb") as input_file, target.open("xb") as output:
            os.chmod(target, 0o600)
            while chunk := input_file.read(1024 * 1024):
                output.write(chunk)
            output.flush()
            os.fsync(output.fileno())
        if _fingerprint(target) != expected or _fingerprint(source) != expected:
            raise RecoveryArchiveError("recovery.source_changed")
        new[role] = expected
    plan = {"version": 1, "id": identifier, "old": old, "new": new}
    _write_json(bank / "plan.json", plan)
    pending = root / "local" / "recovery-pending.json"
    _owned(bank, "originals", "placeholder", create_parent=True)
    _write_json(pending, {"id": identifier, "phase": "prepared"})
    on_step("prepared")
    try:
        # Move all old SQLite side files BEFORE installing any new main file.
        for role, path in active.items():
            if _fingerprint(path) != old[role]:
                raise RecoveryArchiveError("recovery.source_changed")
            if old[role] is not None:
                _move(path, bank / "originals" / role)
            on_step(f"saved:{role}")
        for role in replacements:
            _move(bank / "replacement" / role, active[role])
            on_step(f"installed:{role}")
        _write_json(pending, {"id": identifier, "phase": "committed"}, replace=True)
        on_step("committed")
        return recover_pending_install(root, on_step=on_step)
    except Exception:
        # Kill/power loss has no cleanup. Ordinary failures use the same startup
        # recovery path. If recovery itself fails, owners must remain closed.
        recover_pending_install(root)
        raise
