"""Future-only interning of sealed review-publication resources.

Callers keep media admission, source/Reference provenance, logical paths and full
logical-byte quotas. This module only shares exact bytes already uploaded into a
NEW owned staging tree. It does not save transfer/generation peak space, migrate
historical files, collect garbage, or provide an OS security sandbox.

Uploaders (including retained writable handles) MUST have exited before sealing.
Read-only modes and seals enforce the cooperative publisher protocol, not hostile
same-user writers. A failed operation leaves its new staging/pool evidence intact;
never automatically retry or rewrite a shared object.
"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import uuid
from collections.abc import Mapping

_MIB = 1024**2
_POOL_MARKER = ".review-resource-pool-v1"
_INCOMING_MARKER = ".review-resource-incoming-v1"
_SEAL = ".review-resource-seal.json"
_MAX_CONTROL = 2 * _MIB
_MAX_ENTRIES = 50_000


class ResourcePoolError(ValueError):
    """An ownership, integrity or immutable-publication contract was refused."""


def _absolute(path: Path) -> Path:
    path = Path(path)
    if ".." in path.parts:
        raise ResourcePoolError("Parent traversal is not admitted")
    return path.absolute()


def _normal(path: Path, *, directory: bool = False) -> os.stat_result:
    for ancestor in reversed((path, *path.parents)):
        info = ancestor.lstat()
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
            raise ResourcePoolError("Reparse/symlink paths are not admitted")
        if ancestor != path and not stat.S_ISDIR(info.st_mode):
            raise ResourcePoolError("A path ancestor is not a directory")
    if directory != stat.S_ISDIR(info.st_mode) or (
        not directory and not stat.S_ISREG(info.st_mode)
    ):
        raise ResourcePoolError("Expected an ordinary file/directory")
    return info


def _identity(info: os.stat_result) -> tuple[int, int, int, int]:
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns


def _relative(value: str) -> PurePosixPath:
    relative = PurePosixPath(value)
    if (
        not value
        or not relative.parts
        or relative.is_absolute()
        or relative.as_posix() != value
        or any(part in {".", ".."} for part in relative.parts)
        or any(c in value for c in ("\\", "\x00", ":"))
        or any(part.endswith((".", " ")) for part in relative.parts)
        or value.startswith(".review-resource-")
    ):
        raise ResourcePoolError("Invalid publication-relative path")
    return relative


def _digest(value: str, size: int, limit: int) -> None:
    if (
        not re.fullmatch(r"[0-9a-f]{64}", value)
        or type(size) is not int
        or not 0 <= size <= limit
    ):
        raise ResourcePoolError("Invalid resource digest/size")


def _verify(path: Path, digest: str, size: int) -> os.stat_result:
    named = _normal(path)
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
    with os.fdopen(os.open(path, flags), "rb", buffering=0) as stream:
        before = os.fstat(stream.fileno())
        if (
            not before.st_ino
            or not before.st_dev
            or _identity(before) != _identity(named)
            or before.st_size != size
        ):
            raise ResourcePoolError("Resource handle/path identity or size differs")
        remaining, hashed = size, hashlib.sha256()
        while remaining:
            block = stream.read(min(_MIB, remaining))
            if not block:
                raise ResourcePoolError("Short resource read")
            hashed.update(block)
            remaining -= len(block)
        if stream.read(1) or hashed.hexdigest() != digest:
            raise ResourcePoolError("Resource bytes differ from their digest")
        if _identity(before) != _identity(os.fstat(stream.fileno())) or _identity(
            before
        ) != _identity(_normal(path)):
            raise ResourcePoolError("Resource changed during verification")
        return before


def _read_control(path: Path, expected_sha256: str | None = None):
    named = _normal(path)
    if named.st_size > _MAX_CONTROL:
        raise ResourcePoolError("Publication control exceeds 2 MiB")
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
    with os.fdopen(os.open(path, flags), "rb", buffering=0) as stream:
        before = os.fstat(stream.fileno())
        if _identity(before) != _identity(named):
            raise ResourcePoolError("Control handle/path identity changed")
        raw = stream.read(before.st_size + 1)
        if (
            len(raw) != before.st_size
            or _identity(before) != _identity(os.fstat(stream.fileno()))
            or _identity(before) != _identity(_normal(path))
        ):
            raise ResourcePoolError("Control changed during read")
    if (
        expected_sha256 is not None
        and hashlib.sha256(raw).hexdigest() != expected_sha256
    ):
        raise ResourcePoolError("Publication control digest differs")

    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ResourcePoolError("Duplicate publication JSON key")
            result[key] = value
        return result

    return json.loads(raw, object_pairs_hook=unique)


def _write_json(path: Path, value: object) -> None:
    body = json.dumps(value, ensure_ascii=True, separators=(",", ":")).encode()
    if len(body) > _MAX_CONTROL:
        raise ResourcePoolError("Resource seal exceeds the control limit")
    with path.open("xb") as stream:
        stream.write(body)
        stream.flush()
        os.fsync(stream.fileno())


def _marker(root: Path, name: str) -> None:
    _normal(root, directory=True)
    path = root / name
    raw = (name + "\n").encode()
    try:
        _verify(path, hashlib.sha256(raw).hexdigest(), len(raw))
    except ResourcePoolError as error:
        raise ResourcePoolError("Not an owned resource namespace") from error


def _create_root(root: Path, marker: str) -> Path:
    root = _absolute(root)
    _normal(root.parent, directory=True)
    root.mkdir(mode=0o700)  # Exclusive: never adopt historical/existing directories.
    with (root / marker).open("xb") as stream:
        stream.write((marker + "\n").encode())
        stream.flush()
        os.fsync(stream.fileno())
    return root


def create_incoming(root: Path) -> Path:
    """Create one new owned transfer tree; existing paths are never adopted."""
    return _create_root(root, _INCOMING_MARKER)


def seal_incoming(
    root: Path,
    expected: Mapping[str, tuple[str, int]],
    *,
    uploaders_stopped: bool,
    max_file_bytes: int = 64 * _MIB,
) -> None:
    """Validate the complete batch before making new uploads read-only.

    ``uploaders_stopped`` acknowledges an external process-tree/transport closure
    proof. Permission changes cannot revoke a writable handle already held by an
    uploader. The caller owns this namespace exclusively after that proof.
    """
    root = _absolute(root)
    _marker(root, _INCOMING_MARKER)
    if uploaders_stopped is not True or not 0 < len(expected) <= _MAX_ENTRIES:
        raise ResourcePoolError("Stopped uploaders and a bounded batch are required")
    if type(max_file_bytes) is not int or max_file_bytes < 1:
        raise ResourcePoolError("Invalid per-file bound")
    with (root / ".review-resource-seal-started").open("xb"):
        pass  # A failed seal is retained and is not automatically replayable.
    snapshots = {}
    normalized = set()
    for relative, (digest, size) in expected.items():
        name = _relative(relative).as_posix()
        if name.casefold() in normalized:
            raise ResourcePoolError("Conflicting portable publication paths")
        normalized.add(name.casefold())
        _digest(digest, size, max_file_bytes)
        info = _verify(root / name, digest, size)
        if info.st_nlink != 1:
            raise ResourcePoolError("Incoming must be fresh singly linked uploads")
        snapshots[name] = {
            "sha256": digest,
            "bytes": size,
            "identity": list(_identity(info)),
        }
    seal = {
        "schema": "review-resource-seal-v1",
        "files": snapshots,
        "uploaders_stopped": True,
    }
    if (
        len(json.dumps(seal, ensure_ascii=True, separators=(",", ":")).encode())
        > _MAX_CONTROL
    ):
        raise ResourcePoolError("Resource seal exceeds the control limit")
    for name, snapshot in snapshots.items():
        path = root / name
        info = _normal(path)
        if list(_identity(info)) != snapshot["identity"] or info.st_nlink != 1:
            raise ResourcePoolError("Incoming changed before sealing")
        path.chmod(0o444)
    _write_json(root / _SEAL, seal)
    (root / _SEAL).chmod(0o444)


@dataclass(frozen=True)
class ResourceLink:
    object_path: Path
    object_created: bool
    incoming_relinked: bool


class ResourcePool:
    def __init__(self, root: Path, *, max_resource_bytes: int = 64 * _MIB):
        self.root = _absolute(root)
        _marker(self.root, _POOL_MARKER)
        if type(max_resource_bytes) is not int or max_resource_bytes < 1:
            raise ResourcePoolError("Invalid resource bound")
        self.max_resource_bytes = max_resource_bytes
        self._seals: dict[Path, tuple[tuple[int, int, int, int], dict]] = {}

    def _sealed_batch(self, root: Path) -> dict:
        path = root / _SEAL
        info = _normal(path)
        if info.st_mode & 0o222:
            raise ResourcePoolError("The closed batch seal is writable")
        identity = _identity(info)
        cached = self._seals.get(root)
        if cached is not None:
            if cached[0] != identity:
                raise ResourcePoolError("The closed batch seal changed")
            return cached[1]
        seal = _read_control(path)
        after = _normal(path)
        if _identity(after) != identity or after.st_mode & 0o222:
            raise ResourcePoolError("The closed batch seal changed")
        self._seals[root] = (identity, seal)
        return seal

    @classmethod
    def create(cls, root: Path, **kwargs: int) -> ResourcePool:
        """Initialize once under the owner's serialized bootstrap, before workers."""
        return cls(_create_root(root, _POOL_MARKER), **kwargs)

    def intern(
        self,
        replica: Path,
        *,
        new_incoming_root: Path,
        expected_sha256: str,
        expected_size: int,
    ) -> ResourceLink:
        """Intern one sealed NEW replica, preserving its logical publication path.

        Only the new transfer replica may change inode/mtime to match the canonical
        object; captured sources and historical outputs are never inputs here.
        Per-batch admission must have reserved the full declared logical bytes.
        """
        root, replica = _absolute(new_incoming_root), _absolute(replica)
        _marker(root, _INCOMING_MARKER)
        _marker(self.root, _POOL_MARKER)
        if (
            root.is_relative_to(self.root)
            or self.root.is_relative_to(root)
            or not replica.is_relative_to(root)
        ):
            raise ResourcePoolError("Pool and new incoming namespaces must be disjoint")
        if (
            _normal(root, directory=True).st_dev
            != _normal(self.root, directory=True).st_dev
        ):
            raise ResourcePoolError("Resource pooling requires the same volume")
        _digest(expected_sha256, expected_size, self.max_resource_bytes)
        seal = self._sealed_batch(root)
        relative = _relative(replica.relative_to(root).as_posix()).as_posix()
        entry = seal.get("files", {}).get(relative)
        if (
            seal.get("schema") != "review-resource-seal-v1"
            or seal.get("uploaders_stopped") is not True
            or not entry
            or (entry["sha256"], entry["bytes"]) != (expected_sha256, expected_size)
        ):
            raise ResourcePoolError("Resource is not enrolled in a closed upload batch")
        before = _verify(replica, expected_sha256, expected_size)
        if (
            list(_identity(before)) != entry["identity"]
            or before.st_nlink != 1
            or before.st_mode & 0o222
        ):
            raise ResourcePoolError("Resource is not a sealed fresh incoming file")
        folder = self.root / expected_sha256[:2]
        folder.mkdir(exist_ok=True)
        _normal(folder, directory=True)
        canonical = folder / expected_sha256
        try:
            os.link(replica, canonical)
            created = True
        except FileExistsError:
            created = False
        actual = _verify(canonical, expected_sha256, expected_size)
        if actual.st_mode & 0o222:
            raise ResourcePoolError("Shared resource object is writable")
        relinked = _identity(before)[:2] != _identity(actual)[:2]
        if relinked:
            current = _verify(replica, expected_sha256, expected_size)
            if _identity(current) != _identity(before) or current.st_nlink != 1:
                raise ResourcePoolError(
                    "New incoming replica changed before replacement"
                )
            temporary = replica.with_name(f".{replica.name}.pool-{uuid.uuid4().hex}")
            os.link(canonical, temporary)
            if os.name == "nt":
                # Only this private singly linked upload is unsealed for Windows
                # replacement. The shared canonical inode is never made writable.
                replica.chmod(0o600)
            os.replace(temporary, replica)  # Failed temp/replica evidence is retained.
        result = _verify(replica, expected_sha256, expected_size)
        if _identity(result)[:2] != _identity(actual)[:2] or result.st_mode & 0o222:
            raise ResourcePoolError("Incoming did not converge to the immutable object")
        return ResourceLink(canonical, created, relinked)
