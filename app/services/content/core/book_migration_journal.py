"""Private, durable JSON for the offline retained-book migration (blocking IO).

The caller owns this handle through physical work and cancellation drain. Calls
may move between admitted worker threads; no thread lock spans the lifetime.
This requires a local private directory with working OS locks, not a sandbox
against a hostile local actor replacing ancestors concurrently. Only the three
fixed entries are accessed; no inventory, source cleanup or domain schema lives
here. The parent must already exist. Modes are best effort (including on Windows,
where the parent's ACL also matters).
"""

from __future__ import annotations

import errno
import json
import math
import os
from pathlib import Path
import stat
from threading import Lock
import time
from typing import BinaryIO

_MAX_STATE_BYTES = 16 * 1024 * 1024
_OWNER = "owner.lock"
_STATE = "state.json"
_TEMP = "state.json.tmp"
# Windows may temporarily deny replacement of a closed, fsynced file. Never
# retry other operations, POSIX errors, or a changed journal/temporary. Persistent
# access/ACL/readonly failures still stop after this short finite window.
_WINDOWS_REPLACE_ERRORS = frozenset({5, 32, 33}) if os.name == "nt" else frozenset()
_REPLACE_DELAYS = (0.01, 0.03, 0.1, 0.2)
_CODES = frozenset(
    {
        "book_migration.invalid_journal",
        "book_migration.journal_exists",
        "book_migration.journal_busy",
        "book_migration.unsafe_path",
        "book_migration.invalid_state",
        "book_migration.state_too_large",
        "book_migration.journal_closed",
        "book_migration.journal_io_failed",
    }
)


class BookMigrationJournalError(Exception):
    """Finite operator-safe code, never a path or an underlying OS message."""

    def __init__(self, code: str):
        self.code = (
            code
            if isinstance(code, str) and code in _CODES
            else "book_migration.journal_io_failed"
        )
        super().__init__(self.code)


def _plain(info: os.stat_result, *, directory: bool = False) -> bool:
    return (
        not getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
        and (stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode))
        and (directory or info.st_nlink == 1)
        and bool(info.st_ino)
    )


def _identity(info: os.stat_result) -> tuple[int, int]:
    return info.st_dev, info.st_ino


def _directory(path: Path) -> os.stat_result:
    # Never resolve away evidence of symlink/junction ancestors.
    for part in (*reversed(path.parents), path):
        try:
            info = part.lstat()
        except FileNotFoundError:
            raise BookMigrationJournalError("book_migration.invalid_journal") from None
        if not _plain(info, directory=True):
            raise BookMigrationJournalError("book_migration.unsafe_path")
    return info


def _entry(path: Path) -> os.stat_result | None:
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None
    if not _plain(info):
        raise BookMigrationJournalError("book_migration.unsafe_path")
    return info


def _private_mode(path: Path, mode: int) -> None:
    try:
        os.chmod(path, mode)
    except OSError:
        pass  # Some filesystems cannot express POSIX modes; never widen them.


def _open_file(path: Path, *, writable: bool = False, create: bool = False) -> BinaryIO:
    _directory(path.parent)
    before = _entry(path)
    if create and before is not None:
        raise BookMigrationJournalError("book_migration.unsafe_path")
    if not create and before is None:
        raise BookMigrationJournalError("book_migration.invalid_journal")
    flags = (os.O_RDWR if writable else os.O_RDONLY) | getattr(os, "O_BINARY", 0)
    if os.name == "nt":
        # CRT open lacks O_NOFOLLOW. OPEN_REPARSE_POINT plus fstat preserves
        # no-follow semantics on Windows too. The owner is never unlinked, so
        # FILE_SHARE_DELETE is deliberately absent while its lock is alive.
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
            str(path),
            0xC0000000 if writable else 0x80000000,
            3,
            None,
            1 if create else 3,
            0x00200080,
            None,
        )
        if handle == ctypes.c_void_p(-1).value:
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            descriptor = msvcrt.open_osfhandle(handle, flags)
        except BaseException:
            close = kernel.CloseHandle
            close.argtypes, close.restype = [wintypes.HANDLE], wintypes.BOOL
            close(handle)
            raise
    else:
        flags |= getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
        if create:
            flags |= os.O_CREAT | os.O_EXCL
        descriptor = os.open(path, flags, 0o600)
    try:
        opened = os.fstat(descriptor)
        current = _entry(path)
        if (
            not _plain(opened)
            or current is None
            or _identity(opened) != _identity(current)
            or (before is not None and _identity(opened) != _identity(before))
        ):
            raise BookMigrationJournalError("book_migration.unsafe_path")
        if create:
            _private_mode(path, 0o600)
        return os.fdopen(descriptor, "r+b" if writable else "rb", buffering=0)
    except BaseException:
        os.close(descriptor)
        raise


def _lock(handle: BinaryIO) -> None:
    handle.seek(0)
    try:
        if os.name == "nt":
            import msvcrt

            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as exc:
        if exc.errno in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
            raise BookMigrationJournalError("book_migration.journal_busy") from None
        raise


def _write_all(handle: BinaryIO, value: bytes) -> None:
    pending = memoryview(value)
    while pending:
        count = os.write(handle.fileno(), pending[: 64 * 1024])
        if count <= 0:
            raise BookMigrationJournalError("book_migration.journal_io_failed")
        pending = pending[count:]


def _sync_directory(path: Path) -> None:
    if os.name == "nt":
        return  # Windows does not support POSIX directory fsync.
    before = _directory(path)
    descriptor = os.open(
        path, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
    )
    try:
        opened = os.fstat(descriptor)
        if not _plain(opened, directory=True) or _identity(opened) != _identity(before):
            raise BookMigrationJournalError("book_migration.unsafe_path")
        try:
            os.fsync(descriptor)
        except OSError as exc:
            if exc.errno not in (errno.EINVAL, errno.ENOTSUP, errno.EOPNOTSUPP):
                raise
    finally:
        os.close(descriptor)


def _validate_json(value: object) -> None:
    if value is None or type(value) in (bool, int):
        return
    if type(value) is str:
        value.encode("utf-8")  # Reject unpaired surrogates, including on reads.
        return
    if type(value) is float and math.isfinite(value):
        return
    if type(value) is list:
        for child in value:
            _validate_json(child)
        return
    if type(value) is dict:
        for key, child in value.items():
            if type(key) is not str:
                raise ValueError
            _validate_json(key)
            _validate_json(child)
        return
    raise ValueError


def _object(pairs: list[tuple[str, object]]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError
        result[key] = value
    return result


def _reject_constant(_value: str) -> None:
    raise ValueError


def _encode(value: dict) -> bytes:
    try:
        if type(value) is not dict:
            raise ValueError
        _validate_json(value)
        output = bytearray()
        encoder = json.JSONEncoder(
            ensure_ascii=False, allow_nan=False, sort_keys=True, separators=(",", ":")
        )
        for chunk in encoder.iterencode(value):
            if len(chunk) > _MAX_STATE_BYTES - len(output):
                raise BookMigrationJournalError("book_migration.state_too_large")
            encoded = chunk.encode("utf-8")
            if len(output) + len(encoded) > _MAX_STATE_BYTES:
                raise BookMigrationJournalError("book_migration.state_too_large")
            output.extend(encoded)
        return bytes(output)
    except (ValueError, TypeError, RecursionError, OverflowError):
        raise BookMigrationJournalError("book_migration.invalid_state") from None


class BookMigrationJournal:
    """A create-only journal directory or an exclusively locked existing journal.

    Construction validates ownership and acquires the OS lock; close (also
    context exit) releases it. State decoding is deferred to read so the caller
    can admit its memory first. Interrupted creation is not adopted. Only the
    directory-bound v1 marker authorizes the exact stale temporary's removal.
    """

    def __init__(self, root: Path, *, create: bool = False):
        self._mutex = Lock()
        self._owner: BinaryIO | None = None
        try:
            if ".." in root.parts:
                raise BookMigrationJournalError("book_migration.unsafe_path")
            self._root = root.absolute()
            _directory(self._root.parent)
            if create:
                try:
                    self._root.mkdir(mode=0o700)
                except FileExistsError:
                    raise BookMigrationJournalError(
                        "book_migration.journal_exists"
                    ) from None
            self._root_info = _directory(self._root)
            if create:
                _private_mode(self._root, 0o700)
            self._expected = (
                "lumoralingo-book-migration-journal-v1\n"
                f"{self._root_info.st_dev}:{self._root_info.st_ino}\n"
            ).encode("ascii")
            self._entries()
            self._owner = _open_file(self._root / _OWNER, writable=True, create=create)
            _lock(self._owner)
            if create:
                _write_all(self._owner, self._expected)
                os.fsync(self._owner.fileno())
                _sync_directory(self._root)
                _sync_directory(self._root.parent)
            self._owned()
        except BaseException as exc:
            if self._owner is not None:
                try:
                    self._owner.close()
                except OSError:
                    pass  # Preserve the original safe failure, not close's OS detail.
                self._owner = None
            # Retain incomplete creation for operator review; never scan/undo it.
            if isinstance(exc, (OSError, ValueError)):
                raise BookMigrationJournalError(
                    "book_migration.journal_io_failed"
                ) from None
            raise

    @property
    def root(self) -> Path:
        """Absolute, non-resolved directory for the caller's state.json admission."""
        return self._root

    def _entries(self) -> None:
        for name in (_OWNER, _STATE, _TEMP):
            _entry(self._root / name)

    def _owned(self) -> None:
        if self._owner is None:
            raise BookMigrationJournalError("book_migration.journal_closed")
        if _identity(_directory(self._root)) != _identity(self._root_info):
            raise BookMigrationJournalError("book_migration.unsafe_path")
        self._entries()
        current = _entry(self._root / _OWNER)
        opened = os.fstat(self._owner.fileno())
        if (
            current is None
            or not _plain(opened)
            or _identity(current) != _identity(opened)
        ):
            raise BookMigrationJournalError("book_migration.invalid_journal")
        self._owner.seek(0)
        if self._owner.read(len(self._expected) + 1) != self._expected:
            raise BookMigrationJournalError("book_migration.invalid_journal")

    def _read_state(self) -> dict | None:
        info = _entry(self._root / _STATE)
        if info is None:
            return None
        if info.st_size > _MAX_STATE_BYTES:
            raise BookMigrationJournalError("book_migration.state_too_large")
        with _open_file(self._root / _STATE) as source:
            # Admit the measured file, not the maximum envelope: BufferedReader
            # can allocate its requested ceiling even for a tiny journal.
            encoded = source.read(info.st_size + 1)
        if len(encoded) != info.st_size:
            raise BookMigrationJournalError("book_migration.invalid_state")
        try:
            value = json.loads(
                encoded.decode("utf-8"),
                object_pairs_hook=_object,
                parse_constant=_reject_constant,
            )
            if type(value) is not dict:
                raise ValueError
            _validate_json(value)
            return value
        except (ValueError, TypeError, RecursionError, OverflowError):
            raise BookMigrationJournalError("book_migration.invalid_state") from None

    def _remove_temporary(self) -> None:
        if _entry(self._root / _TEMP) is not None:
            (self._root / _TEMP).unlink()
            _sync_directory(self._root)

    def read(self) -> dict | None:
        with self._mutex:
            try:
                self._owned()
                value = self._read_state()
                self._remove_temporary()
                return value
            except (OSError, ValueError):
                raise BookMigrationJournalError(
                    "book_migration.journal_io_failed"
                ) from None

    def _replace_state(self, temporary: Path, temporary_info: os.stat_result) -> None:
        destination = self._root / _STATE
        self._owned()
        before = _entry(temporary)
        if before is None or _identity(before) != _identity(temporary_info):
            raise BookMigrationJournalError("book_migration.unsafe_path")

        def controls(info):
            return (
                None
                if info is None
                else (
                    info.st_dev,
                    info.st_ino,
                    info.st_mode,
                    info.st_nlink,
                    info.st_size,
                    info.st_mtime_ns,
                    info.st_ctime_ns,
                )
            )

        expected_temporary = controls(before)
        expected_destination = controls(_entry(destination))
        for attempt in range(len(_REPLACE_DELAYS) + 1):
            self._owned()
            if (
                controls(_entry(temporary)) != expected_temporary
                or controls(_entry(destination)) != expected_destination
            ):
                raise BookMigrationJournalError("book_migration.unsafe_path")
            try:
                os.replace(temporary, destination)
                return
            except OSError as error:
                if getattr(
                    error, "winerror", None
                ) not in _WINDOWS_REPLACE_ERRORS or attempt == len(_REPLACE_DELAYS):
                    raise
                # The caller already owns a blocking worker and journal mutex.
                # Cancellation drains this bounded physical attempt before close.
                time.sleep(_REPLACE_DELAYS[attempt])

    def write(self, value: dict) -> None:
        with self._mutex:
            try:
                self._owned()
                encoded = _encode(value)
                self._remove_temporary()
                temporary = self._root / _TEMP
                with _open_file(temporary, writable=True, create=True) as target:
                    temporary_info = os.fstat(target.fileno())
                    _write_all(target, encoded)
                    os.fsync(target.fileno())
                self._replace_state(temporary, temporary_info)
                # replace is the commit point. A later directory-sync failure is
                # ambiguous durability, not permission to roll back new state.
                _sync_directory(self._root)
            except (OSError, ValueError):
                # Leave only our exact temporary for the next locked attempt.
                raise BookMigrationJournalError(
                    "book_migration.journal_io_failed"
                ) from None

    def close(self) -> None:
        with self._mutex:
            if self._owner is not None:
                try:
                    self._owner.close()  # Closing releases flock / the byte lock.
                except OSError:
                    raise BookMigrationJournalError(
                        "book_migration.journal_io_failed"
                    ) from None
                finally:
                    self._owner = None

    def __enter__(self) -> BookMigrationJournal:
        with self._mutex:
            if self._owner is None:
                raise BookMigrationJournalError("book_migration.journal_closed")
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()
