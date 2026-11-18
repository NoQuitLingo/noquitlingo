"""Exact, versioned ownership of disposable storage sessions (blocking IO).

A create-only sibling marker is locked before the session can do work. Recovery
never adopts old unmarked directories, follows links, or scans intake/inventory.
Locks require a local filesystem with working flock/Windows byte-lock semantics.

An API lock is NOT proof that native descendants died with the API. Before any
path is lent to a caller we durably create an exposure guard; only the surviving,
drained caller can remove it. Crash-during-lease sessions therefore remain for
operator review, even on Windows (kill-on-Job-close termination is asynchronous).
This deliberately avoids PID/age heuristics or a new worker supervision protocol.

Roots are private application directories, not a sandbox against a hostile local
actor concurrently replacing directory entries. Recovery checks identities again
before deletion and refuses links/reparse points, special files and hard links.
"""

from __future__ import annotations

from itertools import islice
import os
from pathlib import Path
import re
import stat
from typing import BinaryIO, Literal
from uuid import uuid4

from app.services.core.managed_storage import StorageError

ScratchKind = Literal["preparation", "materialization"]
_MARKER = re.compile(r"\.(session-[0-9a-f]{32})\.scratch-v1\Z")
_UUID = re.compile(r"[0-9a-f]{32}\Z")
_DOWNLOAD = re.compile(r"\.download-[a-z0-9_]{8}\Z")
_MAX_SCAN = 128
_MAX_ENTRIES = 50_000
_MAX_DEPTH = 64


def _plain(info: os.stat_result, *, directory: bool) -> bool:
    return (
        not getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
        and (stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode))
        and (directory or info.st_nlink == 1)
        and bool(info.st_ino)
    )


def _identity(info: os.stat_result) -> tuple[int, int, int]:
    return info.st_dev, info.st_ino, stat.S_IFMT(info.st_mode)


def _directory(path: Path, *, create: bool = False) -> Path:
    # Do not resolve away the evidence that an ancestor is a link/junction.
    if ".." in path.parts:
        raise OSError("Unsafe scratch directory")
    path = path.absolute()
    for part in (*reversed(path.parents), path):
        try:
            info = part.lstat()
        except FileNotFoundError:
            if not create:
                raise
            try:
                part.mkdir(mode=0o700)
            except FileExistsError:
                pass  # Another creator won; validate instead of adopting a link.
            info = part.lstat()
        if not _plain(info, directory=True):
            raise OSError("Unsafe scratch directory")
    return path


def _marker(path: Path) -> Path:
    return path.parent / f".{path.name}.scratch-v1"


def _evidence(path: Path, kind: ScratchKind) -> bytes:
    if kind not in ("preparation", "materialization"):
        raise ValueError("Invalid scratch kind")
    return f"lumoralingo-scratch-v1\n{kind}\n{path.name}\n".encode("ascii")


def _lock(handle: BinaryIO) -> None:
    handle.seek(0)
    if os.name == "nt":
        import msvcrt

        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
    else:
        import fcntl

        fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)


def _open(path: Path, *, create: bool = False) -> BinaryIO:
    flags = os.O_RDWR | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0)
    if create:
        flags |= os.O_CREAT | os.O_EXCL
    if os.name == "nt":
        # CRT os.open omits FILE_SHARE_DELETE: a cleaner that merely opened our
        # marker before losing its nonblocking lock can then block retirement.
        # Share deletion, not ownership; the OS lock and identity checks still
        # authorize every cleanup. OPEN_REPARSE_POINT preserves no-follow intent.
        import ctypes
        from ctypes import wintypes
        import msvcrt

        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        create_file = kernel.CreateFileW
        create_file.argtypes = [
            wintypes.LPCWSTR,
            wintypes.DWORD,
            wintypes.DWORD,
            wintypes.LPVOID,
            wintypes.DWORD,
            wintypes.DWORD,
            wintypes.HANDLE,
        ]
        create_file.restype = wintypes.HANDLE
        handle = create_file(
            str(path), 0xC0000000, 7, None, 1 if create else 3, 0x00200080, None
        )
        if handle == ctypes.c_void_p(-1).value:
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            descriptor = msvcrt.open_osfhandle(handle, os.O_RDWR | os.O_BINARY)
        except BaseException:
            close = kernel.CloseHandle
            close.argtypes, close.restype = [wintypes.HANDLE], wintypes.BOOL
            close(handle)
            raise
    else:
        descriptor = os.open(path, flags, 0o600)
    try:
        return os.fdopen(descriptor, "r+b", buffering=0)
    except BaseException:
        os.close(descriptor)
        raise


def _unchanged(path: Path, info: os.stat_result) -> None:
    _directory(path.parent)
    current = path.lstat()
    if not _plain(current, directory=stat.S_ISDIR(info.st_mode)) or _identity(
        current
    ) != _identity(info):
        raise OSError("Changed scratch path")


def _retire_marker(path: Path, handle: BinaryIO) -> None:
    # The directory must already be gone. Close the owner lock only now, then
    # recheck the exact marker. Losing cleaner handles permit deletion on Windows.
    info = os.fstat(handle.fileno())
    handle.close()
    _unchanged(path, info)
    path.unlink()


def _inventory(path: Path, kind: ScratchKind, remaining: list[int]):
    """Preflight the entire candidate before deleting anything; one pass budget."""
    root_info = path.lstat()
    if not _plain(root_info, directory=True):
        raise OSError("Unsafe scratch session")
    pending = [(path, 0)]
    entries = [(path, root_info)]
    while pending:
        directory, depth = pending.pop()
        if depth > _MAX_DEPTH:
            raise OSError("Scratch tree too deep")
        _directory(directory)
        with os.scandir(directory) as children:
            for child in children:
                remaining[0] -= 1
                if remaining[0] < 0:
                    raise OSError("Scratch scan exhausted")
                candidate = Path(child.path)
                info = candidate.lstat()
                is_directory = stat.S_ISDIR(info.st_mode)
                if not _plain(info, directory=is_directory):
                    raise OSError("Unsafe scratch entry")
                if directory == path:
                    # Unknown top-level paths (including exposure guards) refuse
                    # the whole session. Descendants of owned preparations are
                    # arbitrary parser output, never another content root.
                    if kind == "preparation":
                        known = is_directory and _UUID.fullmatch(child.name)
                    else:
                        known = not is_directory and (
                            _UUID.fullmatch(child.name)
                            or _DOWNLOAD.fullmatch(child.name)
                        )
                    if not known:
                        raise OSError("Unknown scratch entry")
                entries.append((candidate, info))
                if is_directory:
                    if info.st_dev != root_info.st_dev:
                        raise OSError("Scratch mount boundary")
                    pending.append((candidate, depth + 1))
    return entries


def recover_scratch(
    root: Path,
    kind: ScratchKind,
    *,
    max_scan: int = _MAX_SCAN,
    max_entries: int = _MAX_ENTRIES,
) -> int:
    """Best-effort bounded startup cleanup; failures retain exact ownership evidence.

    At most max_scan immediate entries and max_entries descendant entries are
    inspected, with at most one unlink/rmdir per inventoried entry. No unbounded
    rmtree or recursive root sweep. Oversized/unknown sessions need review; this
    is not a fair periodic collector or a wall-clock bound on filesystem calls.
    """
    _evidence(root, kind)
    if max_scan < 1 or max_entries < 1:
        raise ValueError("Invalid scratch recovery limits")
    root = _directory(root)
    remaining = [max_entries]
    removed = 0
    with os.scandir(root) as children:
        for child in islice(children, max_scan):
            if remaining[0] < 0:
                break
            match = _MARKER.fullmatch(child.name)
            if match is None:
                continue
            path = root / match[1]
            marker = _marker(path)
            handle = None
            try:
                info = marker.lstat()
                expected = _evidence(path, kind)
                if not _plain(info, directory=False) or info.st_size != len(expected):
                    continue
                handle = _open(marker)
                if _identity(os.fstat(handle.fileno())) != _identity(info):
                    continue
                _lock(handle)  # Nonblocking: live owners and other cleaners win.
                if handle.read(len(expected) + 1) != expected:
                    continue
                _unchanged(marker, info)
                try:
                    _directory(path)
                except FileNotFoundError:
                    # Creator died before mkdir, or deletion finished before
                    # marker retirement. A locked exact marker owns only itself.
                    _retire_marker(marker, handle)
                    continue
                entries = _inventory(path, kind, remaining)
                for candidate, original in reversed(entries):
                    _unchanged(path, entries[0][1])
                    _unchanged(marker, info)
                    _unchanged(candidate, original)
                    if stat.S_ISDIR(original.st_mode):
                        candidate.rmdir()
                    else:
                        candidate.unlink()
                _retire_marker(marker, handle)
                removed += 1
            except OSError:
                # Unknown/locked/changed/failed cleanup is not permission to
                # discard a marker or guess whether another process is dead.
                continue
            finally:
                if handle is not None:
                    handle.close()
    return removed


class ScratchSession:
    """One lifetime lock, retained through all issued work and cancellation drain."""

    def __init__(self, root: Path, kind: ScratchKind):
        self._handle: BinaryIO | None = None
        self._exposures: dict[str, os.stat_result] = {}
        made_directory = False
        try:
            root = _directory(root, create=True)
            recover_scratch(root, kind)
            self.root = root / ("session-" + uuid4().hex)
            self._marker = _marker(self.root)
            expected = _evidence(self.root, kind)
            handle = _open(self._marker, create=True)
            self._handle = handle
            try:
                _lock(handle)
                self.root.mkdir(mode=0o700)
                made_directory = True
                self._info = self.root.lstat()
                # Publish valid evidence only after create-only mkdir succeeds.
                # A crash before discovering a name collision must not bless an
                # existing unknown directory with our ownership marker.
                handle.write(expected)
                os.fsync(handle.fileno())
            except BaseException:
                try:
                    if made_directory:
                        self.root.rmdir()
                    _retire_marker(self._marker, handle)
                finally:
                    handle.close()
                raise
        except OSError:
            raise StorageError("storage.local_io_failed") from None

    def expose(self) -> str:
        """Persist BEFORE handing any file/workspace to a potentially native user."""
        token = uuid4().hex
        path = self.root / (".exposed-" + token)
        try:
            _unchanged(self.root, self._info)
            with _open(path, create=True) as handle:
                self._exposures[token] = os.fstat(handle.fileno())
                handle.write(b"native-lifetime-unknown-v1\n")
                os.fsync(handle.fileno())
            return token
        except BaseException as exc:
            # No caller received this guard. Remove only our create-only file;
            # a failed removal still leaves conservative on-disk evidence.
            if token in self._exposures:
                self.unexpose(token)
            if isinstance(exc, OSError):
                raise StorageError("storage.local_io_failed") from None
            raise

    def unexpose(self, token: str) -> None:
        """Only after actual user/worker drain; never as a consequence of API death."""
        info = self._exposures[token]
        path = self.root / (".exposed-" + token)
        try:
            _unchanged(self.root, self._info)
            _unchanged(path, info)
            path.unlink()
            del self._exposures[token]
        except OSError:
            raise StorageError("storage.local_io_failed") from None

    def close(self) -> None:
        """After drain only. Failed removal retains the marker, not an active lease."""
        if self._handle is None:
            return
        handle, self._handle = self._handle, None
        try:
            _unchanged(self.root, self._info)
            self.root.rmdir()  # No recursive deletion of unexpected leftovers.
            _retire_marker(self._marker, handle)
        except OSError:
            raise StorageError("storage.local_io_failed") from None
        finally:
            handle.close()
