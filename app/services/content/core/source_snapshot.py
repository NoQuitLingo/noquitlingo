from __future__ import annotations

import atexit
from dataclasses import dataclass
import hashlib
import os
from pathlib import Path
import shutil
import tempfile
from threading import Event, Lock, RLock
from typing import BinaryIO

_SHA256_PREFIX = "sha256:"
_HASH_CHUNK_BYTES = 1024 * 1024
_SNAPSHOT_CACHE_MAX_ENTRIES = 8
_SNAPSHOT_CACHE_MAX_BYTES = 2 * 1024 * 1024 * 1024
_snapshot_root = Path(tempfile.mkdtemp(prefix="noquitlingo-source-snapshots-"))
_snapshot_cache: dict[tuple[str, str], "_SnapshotEntry"] = {}
_snapshot_lru: list[tuple[str, str]] = []
_snapshot_builds: dict[tuple[str, str], Event] = {}
_snapshot_cache_bytes = 0
_snapshot_cache_lock = RLock()


class SourceRevisionMismatchError(ValueError):
    pass


class SourceSnapshotSizeLimitError(ValueError):
    def __init__(self, *, size_bytes: int, max_bytes: int) -> None:
        super().__init__("Source document exceeds the snapshot size limit")
        self.size_bytes = size_bytes
        self.max_bytes = max_bytes


@dataclass
class _SnapshotEntry:
    path: Path
    size_bytes: int
    source_fingerprint: tuple[int, int, int, int, int]
    references: int = 0
    cached: bool = False


class VerifiedSourceSnapshot:
    """A reference-counted lease on a private, immutable verified copy."""

    def __init__(self, entry: _SnapshotEntry) -> None:
        self.path = entry.path
        self.size_bytes = entry.size_bytes
        self.source_mtime_ns = entry.source_fingerprint[3]
        self._entry = entry
        self._released = False
        self._release_lock = Lock()

    def open(self) -> BinaryIO:
        if self._released:
            raise RuntimeError("Source snapshot lease has been released")
        return self.path.open("rb")

    def release(self) -> None:
        with self._release_lock:
            if self._released:
                return
            self._released = True
        _release_snapshot_entry(self._entry)

    def __enter__(self) -> "VerifiedSourceSnapshot":
        return self

    def __exit__(self, _exc_type, _exc, _traceback) -> None:
        self.release()


def _cleanup_snapshot_root() -> None:
    shutil.rmtree(_snapshot_root, ignore_errors=True)


atexit.register(_cleanup_snapshot_root)


def _expected_sha256(document_revision: str | None) -> str | None:
    if document_revision is None:
        return None
    normalized = document_revision.strip().lower()
    if not normalized.startswith(_SHA256_PREFIX):
        raise SourceRevisionMismatchError("Invalid Source document revision")
    digest = normalized.removeprefix(_SHA256_PREFIX)
    if len(digest) != 64 or any(char not in "0123456789abcdef" for char in digest):
        raise SourceRevisionMismatchError("Invalid Source document revision")
    return digest


def _source_fingerprint(stat: os.stat_result) -> tuple[int, int, int, int, int]:
    return (
        stat.st_dev,
        stat.st_ino,
        stat.st_size,
        stat.st_mtime_ns,
        stat.st_ctime_ns,
    )


def _require_expected_stat(
    stat: os.stat_result,
    *,
    expected_size_bytes: int | None,
    expected_mtime_ns: int | None,
) -> None:
    if (expected_size_bytes is not None and stat.st_size != expected_size_bytes) or (
        expected_mtime_ns is not None and stat.st_mtime_ns != expected_mtime_ns
    ):
        raise SourceRevisionMismatchError(
            "Source document changed after it was indexed"
        )


def _safe_unlink(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except OSError:
        pass


def _remove_lru_key(key: tuple[str, str]) -> None:
    try:
        _snapshot_lru.remove(key)
    except ValueError:
        pass


def _invalidate_cached_entry(key: tuple[str, str], entry: _SnapshotEntry) -> None:
    global _snapshot_cache_bytes
    if _snapshot_cache.get(key) is not entry:
        return
    _snapshot_cache.pop(key, None)
    _remove_lru_key(key)
    _snapshot_cache_bytes = max(0, _snapshot_cache_bytes - entry.size_bytes)
    entry.cached = False
    if entry.references == 0:
        _safe_unlink(entry.path)


def _cached_snapshot(
    key: tuple[str, str],
    fingerprint: tuple[int, int, int, int, int],
) -> VerifiedSourceSnapshot | None:
    with _snapshot_cache_lock:
        entry = _snapshot_cache.get(key)
        if entry is None:
            return None
        if entry.source_fingerprint != fingerprint or not entry.path.is_file():
            _invalidate_cached_entry(key, entry)
            return None
        entry.references += 1
        _remove_lru_key(key)
        _snapshot_lru.append(key)
        return VerifiedSourceSnapshot(entry)


def _evict_for_snapshot(size_bytes: int) -> bool:
    global _snapshot_cache_bytes
    if size_bytes > _SNAPSHOT_CACHE_MAX_BYTES:
        return False
    while (
        len(_snapshot_cache) >= _SNAPSHOT_CACHE_MAX_ENTRIES
        or _snapshot_cache_bytes + size_bytes > _SNAPSHOT_CACHE_MAX_BYTES
    ):
        evicted = False
        for key in list(_snapshot_lru):
            entry = _snapshot_cache.get(key)
            if entry is None:
                _remove_lru_key(key)
                continue
            if entry.references > 0:
                continue
            _invalidate_cached_entry(key, entry)
            evicted = True
            break
        if not evicted:
            return False
    return True


def _install_snapshot(
    key: tuple[str, str],
    *,
    snapshot_path: Path,
    size_bytes: int,
    fingerprint: tuple[int, int, int, int, int],
) -> VerifiedSourceSnapshot:
    global _snapshot_cache_bytes
    with _snapshot_cache_lock:
        existing = _snapshot_cache.get(key)
        if (
            existing is not None
            and existing.source_fingerprint == fingerprint
            and existing.path.is_file()
        ):
            existing.references += 1
            _remove_lru_key(key)
            _snapshot_lru.append(key)
            _safe_unlink(snapshot_path)
            return VerifiedSourceSnapshot(existing)
        if existing is not None:
            _invalidate_cached_entry(key, existing)

        entry = _SnapshotEntry(
            path=snapshot_path,
            size_bytes=size_bytes,
            source_fingerprint=fingerprint,
            references=1,
        )
        if _evict_for_snapshot(size_bytes):
            entry.cached = True
            _snapshot_cache[key] = entry
            _snapshot_lru.append(key)
            _snapshot_cache_bytes += size_bytes
        return VerifiedSourceSnapshot(entry)


def _release_snapshot_entry(entry: _SnapshotEntry) -> None:
    with _snapshot_cache_lock:
        entry.references = max(0, entry.references - 1)
        delete_path = entry.references == 0 and not entry.cached
    if delete_path:
        _safe_unlink(entry.path)


def _copy_verified_snapshot(
    opened_file: BinaryIO,
    *,
    expected_sha256: str,
    expected_size_bytes: int | None,
    expected_mtime_ns: int | None,
    max_bytes: int | None,
) -> tuple[Path, int, tuple[int, int, int, int, int]]:
    before = os.fstat(opened_file.fileno())
    _require_expected_stat(
        before,
        expected_size_bytes=expected_size_bytes,
        expected_mtime_ns=expected_mtime_ns,
    )
    if max_bytes is not None and before.st_size > max_bytes:
        raise SourceSnapshotSizeLimitError(
            size_bytes=before.st_size,
            max_bytes=max_bytes,
        )

    descriptor, snapshot_name = tempfile.mkstemp(
        prefix="verified-",
        suffix=".bin",
        dir=_snapshot_root,
    )
    snapshot_path = Path(snapshot_name)
    digest = hashlib.sha256()
    copied = 0
    try:
        with os.fdopen(descriptor, "wb") as snapshot_file:
            opened_file.seek(0)
            for chunk in iter(lambda: opened_file.read(_HASH_CHUNK_BYTES), b""):
                copied += len(chunk)
                if max_bytes is not None and copied > max_bytes:
                    raise SourceSnapshotSizeLimitError(
                        size_bytes=copied,
                        max_bytes=max_bytes,
                    )
                digest.update(chunk)
                snapshot_file.write(chunk)
        after = os.fstat(opened_file.fileno())
        if _source_fingerprint(after) != _source_fingerprint(before):
            raise SourceRevisionMismatchError(
                "Source document changed while its revision was validated"
            )
        if copied != before.st_size:
            raise SourceRevisionMismatchError(
                "Source document changed while its revision was validated"
            )
        if digest.hexdigest() != expected_sha256:
            raise SourceRevisionMismatchError(
                "Source document bytes do not match the indexed revision"
            )
        return snapshot_path, copied, _source_fingerprint(before)
    except Exception:
        _safe_unlink(snapshot_path)
        raise


def acquire_verified_source_snapshot(
    source_file_path: str | Path,
    *,
    expected_document_revision: str,
    expected_size_bytes: int | None,
    expected_mtime_ns: int | None,
    max_bytes: int | None = None,
    file: BinaryIO | None = None,
) -> VerifiedSourceSnapshot:
    """Return a lease on bytes proven to match the indexed SHA-256 revision.

    Parsers and delivery callers consume the private snapshot rather than
    reopening the mutable source pathname. Positive cache entries contain the
    verified bytes themselves, so an indistinguishable source mutation cannot
    make unverified bytes observable under an old revision.
    """

    expected_sha256 = _expected_sha256(expected_document_revision)
    if expected_sha256 is None:
        raise SourceRevisionMismatchError("Source document revision is required")
    source_path = Path(source_file_path).resolve()
    key = (str(source_path), expected_sha256)

    while True:
        own_file = file is None
        opened_file = file
        original_position: int | None = None
        build_event: Event | None = None
        builder = False
        try:
            if opened_file is None:
                opened_file = source_path.open("rb")
            else:
                original_position = opened_file.tell()
            before = os.fstat(opened_file.fileno())
            _require_expected_stat(
                before,
                expected_size_bytes=expected_size_bytes,
                expected_mtime_ns=expected_mtime_ns,
            )
            if max_bytes is not None and before.st_size > max_bytes:
                raise SourceSnapshotSizeLimitError(
                    size_bytes=before.st_size,
                    max_bytes=max_bytes,
                )
            fingerprint = _source_fingerprint(before)
            cached = _cached_snapshot(key, fingerprint)
            if cached is not None:
                return cached

            with _snapshot_cache_lock:
                build_event = _snapshot_builds.get(key)
                if build_event is None:
                    build_event = Event()
                    _snapshot_builds[key] = build_event
                    builder = True
            if not builder:
                if own_file:
                    opened_file.close()
                    opened_file = None
                elif original_position is not None:
                    opened_file.seek(original_position)
                build_event.wait()
                if file is not None:
                    # A caller-owned descriptor cannot be reopened if another
                    # build invalidated it; retry its current stable identity.
                    original_position = opened_file.tell()
                continue

            snapshot_path, size_bytes, fingerprint = _copy_verified_snapshot(
                opened_file,
                expected_sha256=expected_sha256,
                expected_size_bytes=expected_size_bytes,
                expected_mtime_ns=expected_mtime_ns,
                max_bytes=max_bytes,
            )
            return _install_snapshot(
                key,
                snapshot_path=snapshot_path,
                size_bytes=size_bytes,
                fingerprint=fingerprint,
            )
        except (SourceRevisionMismatchError, SourceSnapshotSizeLimitError):
            raise
        except OSError as exc:
            raise SourceRevisionMismatchError(
                "Source document is unavailable or changed"
            ) from exc
        finally:
            if builder and build_event is not None:
                with _snapshot_cache_lock:
                    _snapshot_builds.pop(key, None)
                    build_event.set()
            if opened_file is not None:
                if own_file:
                    opened_file.close()
                elif original_position is not None:
                    try:
                        opened_file.seek(original_position)
                    except OSError:
                        pass


def validate_source_identity(
    source_file_path: str | Path,
    *,
    expected_document_revision: str | None,
    expected_size_bytes: int | None,
    expected_mtime_ns: int | None,
    file: BinaryIO | None = None,
    max_bytes: int | None = None,
) -> None:
    """Validate indexed identity, populating the immutable snapshot cache."""

    expected_sha256 = _expected_sha256(expected_document_revision)
    if expected_sha256 is None:
        own_file = file is None
        opened_file = file
        try:
            if opened_file is None:
                opened_file = Path(source_file_path).open("rb")
            stat = os.fstat(opened_file.fileno())
            _require_expected_stat(
                stat,
                expected_size_bytes=expected_size_bytes,
                expected_mtime_ns=expected_mtime_ns,
            )
            if max_bytes is not None and stat.st_size > max_bytes:
                raise SourceSnapshotSizeLimitError(
                    size_bytes=stat.st_size,
                    max_bytes=max_bytes,
                )
            return
        except (SourceRevisionMismatchError, SourceSnapshotSizeLimitError):
            raise
        except OSError as exc:
            raise SourceRevisionMismatchError(
                "Source document is unavailable or changed"
            ) from exc
        finally:
            if own_file and opened_file is not None:
                opened_file.close()

    snapshot = acquire_verified_source_snapshot(
        source_file_path,
        expected_document_revision=expected_document_revision or "",
        expected_size_bytes=expected_size_bytes,
        expected_mtime_ns=expected_mtime_ns,
        max_bytes=max_bytes,
        file=file,
    )
    snapshot.release()


def _clear_snapshot_cache_for_tests() -> None:
    global _snapshot_cache_bytes
    with _snapshot_cache_lock:
        entries = list(_snapshot_cache.values())
        _snapshot_cache.clear()
        _snapshot_lru.clear()
        _snapshot_builds.clear()
        _snapshot_cache_bytes = 0
        for entry in entries:
            entry.cached = False
            if entry.references == 0:
                _safe_unlink(entry.path)
