"""Immutable managed byte adapters, independent of library/HTTP policy.

Only this module maps owned keys to local paths. Receipts are internal location
bindings, not access grants. Async callers use StorageWork outside DB sessions.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
import hashlib
import os
from pathlib import Path
import re
import tempfile
from threading import Lock
from typing import Any, Literal
from uuid import uuid4

from app.services.core.s3_storage import (
    S3ObjectReference,
    S3ObjectStore,
    S3ObjectStream,
    S3StorageError,
    is_backblaze_endpoint,
)

StorageError = S3StorageError
Backend = Literal["local", "s3"]
CHUNK_BYTES = 1024 * 1024
MAX_OBJECT_BYTES = 5 * 1024**3
MAX_READ_BYTES = 8 * 1024**2
_KEY = re.compile(r"lumoralingo/objects/[0-9a-f]{32}")
_DIGEST = re.compile(r"[0-9a-f]{64}")


@dataclass(frozen=True)
class FileIdentity:
    size_bytes: int
    sha256: str


def fingerprint(path: Path) -> FileIdentity:
    """Verify an owned input before publication, never on ordinary range reads."""
    try:
        with path.open("rb") as source:
            before = os.fstat(source.fileno())
            if not 0 <= before.st_size <= MAX_OBJECT_BYTES:
                raise StorageError("storage.object_too_large")
            digest = hashlib.sha256()
            total = 0
            while chunk := source.read(CHUNK_BYTES):
                total += len(chunk)
                if total > MAX_OBJECT_BYTES:
                    raise StorageError("storage.object_too_large")
                digest.update(chunk)
            after = os.fstat(source.fileno())
        if (
            total != before.st_size
            or before.st_size != after.st_size
            or before.st_mtime_ns != after.st_mtime_ns
            or before.st_ctime_ns != after.st_ctime_ns
        ):
            raise StorageError("storage.source_changed")
        return FileIdentity(total, digest.hexdigest())
    except OSError:
        raise StorageError("storage.local_io_failed") from None


@dataclass(frozen=True, repr=False)
class ObjectReceipt:
    """Exact physical publication. Serialize only into internal persistence."""

    backend: Backend
    location: str  # approved local root or explicit S3 endpoint (empty for AWS)
    bucket: str
    key: str
    size_bytes: int
    sha256: str
    content_type: str
    etag: str
    version_id: str | None = None

    def __repr__(self) -> str:
        return "ObjectReceipt(<redacted>)"

    def __post_init__(self) -> None:
        if (
            self.backend not in {"local", "s3"}
            or not isinstance(self.location, str)
            or not isinstance(self.bucket, str)
            or not isinstance(self.key, str)
            or not _KEY.fullmatch(self.key)
            or type(self.size_bytes) is not int
            or not 0 <= self.size_bytes <= MAX_OBJECT_BYTES
            or not isinstance(self.sha256, str)
            or not _DIGEST.fullmatch(self.sha256)
            or not isinstance(self.content_type, str)
            or not 1 <= len(self.content_type) <= 120
            or any(ord(c) < 32 or ord(c) == 127 for c in self.content_type)
            or not isinstance(self.etag, str)
            or not self.etag
            or any(ord(c) < 32 or ord(c) == 127 for c in self.etag)
            or (self.version_id is not None and not isinstance(self.version_id, str))
            or (
                self.backend == "local"
                and (not self.location or self.bucket or self.version_id)
            )
            or (self.backend == "s3" and not self.bucket)
        ):
            raise StorageError("storage.invalid_reference")

    @property
    def retains_versions_on_cleanup(self) -> bool:
        """B2 cleanup hides names; its provider policy owns version retention."""
        return self.backend == "s3" and is_backblaze_endpoint(self.location)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, value: dict[str, Any]) -> ObjectReceipt:
        try:
            return cls(**value)
        except (TypeError, ValueError):
            raise StorageError("storage.invalid_reference") from None

    @classmethod
    def from_s3(cls, value: S3ObjectReference) -> ObjectReceipt:
        return cls(
            backend="s3",
            location=value.endpoint_url,
            bucket=value.bucket,
            key=value.key,
            size_bytes=value.size_bytes,
            sha256=value.sha256,
            content_type=value.content_type,
            etag=value.etag,
            version_id=value.version_id,
        )

    def as_s3(self) -> S3ObjectReference:
        if self.backend != "s3":
            raise StorageError("storage.location_mismatch")
        return S3ObjectReference(
            endpoint_url=self.location,
            bucket=self.bucket,
            key=self.key,
            version_id=self.version_id,
            etag=self.etag,
            size_bytes=self.size_bytes,
            sha256=self.sha256,
            content_type=self.content_type,
        )


class _LocalRangeBody:
    def __init__(self, file, length: int):
        self._file = file
        self._remaining = length

    def read(self, size: int) -> bytes:
        result = self._file.read(min(size, self._remaining))
        self._remaining -= len(result)
        return result

    def close(self) -> None:
        self._file.close()


def _sync_directory(path: Path) -> None:
    # POSIX needs directory entries flushed after atomic link/unlink. Windows
    # does not expose a directory fsync through this file API.
    if os.name == "nt":
        return
    descriptor = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


class FilesystemObjectStore:
    """Private managed root, atomic create-only publication, no path discovery."""

    def __init__(self, root: Path):
        try:
            root.mkdir(parents=True, exist_ok=True)
            self.root = root.resolve(strict=True)
        except OSError:
            raise StorageError("storage.local_io_failed") from None
        self.location = str(self.root)
        self._lock = Lock()
        self._streams = 0
        self._closed = False

    def _path(self, reference: ObjectReceipt) -> Path:
        if reference.backend != "local" or reference.location != self.location:
            raise StorageError("storage.location_mismatch")
        target = self.root.joinpath(*reference.key.split("/"))
        try:
            current = target
            while current != self.root:
                if current.is_symlink() or current.is_junction():
                    raise StorageError("storage.invalid_reference")
                current = current.parent
            if not target.resolve().is_relative_to(self.root):
                raise StorageError("storage.invalid_reference")
        except OSError:
            raise StorageError("storage.local_io_failed") from None
        return target

    def prepare(self, identity: FileIdentity, content_type: str) -> ObjectReceipt:
        # The local digest validator is independent of filesystem mtime/ETag.
        return ObjectReceipt(
            backend="local",
            location=self.location,
            bucket="",
            key=f"lumoralingo/objects/{uuid4().hex}",
            size_bytes=identity.size_bytes,
            sha256=identity.sha256,
            content_type=content_type,
            etag=f'"{identity.sha256}"',
        )

    def publish(self, path: Path, intent: ObjectReceipt) -> ObjectReceipt:
        target = self._path(intent)
        temporary: Path | None = None
        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            with (
                path.open("rb") as source,
                target.with_name(f".publishing-{target.name}").open("xb") as output,
            ):
                temporary = target.with_name(f".publishing-{target.name}")
                digest = hashlib.sha256()
                total = 0
                while chunk := source.read(CHUNK_BYTES):
                    total += len(chunk)
                    if total > intent.size_bytes:
                        raise StorageError("storage.source_changed")
                    digest.update(chunk)
                    output.write(chunk)
                if total != intent.size_bytes or digest.hexdigest() != intent.sha256:
                    raise StorageError("storage.source_changed")
                output.flush()
                os.fsync(output.fileno())
            try:
                # Atomic create without replacing a previously published path.
                os.link(temporary, target)
            except FileExistsError:
                self.verify(intent)
            for directory in (
                target.parent,
                target.parent.parent,
                self.root,
                self.root.parent,
            ):
                _sync_directory(directory)
            return intent
        except OSError:
            raise StorageError("storage.local_io_failed") from None
        finally:
            if temporary is not None:
                try:
                    temporary.unlink(missing_ok=True)
                except OSError:
                    raise StorageError("storage.local_io_failed") from None

    def recover(self, intent: ObjectReceipt) -> ObjectReceipt:
        """Reconcile only the deterministic staging name bound to this intent."""
        target = self._path(intent)
        temporary = target.with_name(f".publishing-{target.name}")
        try:
            if temporary.is_symlink() or temporary.is_junction():
                raise StorageError("storage.invalid_reference")
            if not target.exists():
                if not temporary.is_file():
                    raise StorageError("storage.not_found")
                if fingerprint(temporary) != FileIdentity(
                    intent.size_bytes, intent.sha256
                ):
                    temporary.unlink()
                    raise StorageError("storage.integrity_failed")
                os.link(temporary, target)
                _sync_directory(target.parent)
            self.verify(intent)
            temporary.unlink(missing_ok=True)
            return intent
        except OSError:
            raise StorageError("storage.local_io_failed") from None

    def verify(self, receipt: ObjectReceipt) -> None:
        path = self._path(receipt)
        if not path.is_file():
            raise StorageError("storage.not_found")
        identity = fingerprint(path)
        if identity != FileIdentity(receipt.size_bytes, receipt.sha256):
            raise StorageError("storage.integrity_failed")

    def local_path(self, receipt: ObjectReceipt) -> Path:
        """For a leased file-only job; caller must not mutate the managed file."""
        path = self._path(receipt)
        try:
            if path.stat().st_size != receipt.size_bytes:
                raise StorageError("storage.integrity_failed")
        except FileNotFoundError:
            raise StorageError("storage.not_found") from None
        except OSError:
            raise StorageError("storage.local_io_failed") from None
        return path

    def _release_stream(self) -> None:
        with self._lock:
            self._streams -= 1

    def open_read(
        self,
        receipt: ObjectReceipt,
        *,
        start: int | None = None,
        end: int | None = None,
    ) -> S3ObjectStream:
        path = self._path(receipt)
        ranged = start is not None or end is not None
        if ranged and (
            type(start) is not int
            or type(end) is not int
            or not 0 <= start <= end < receipt.size_bytes
        ):
            raise StorageError("storage.invalid_range")
        length = end - start + 1 if ranged else receipt.size_bytes
        with self._lock:
            if self._closed:
                raise StorageError("storage.closed")
            self._streams += 1
        file = None
        transferred = False
        try:
            file = path.open("rb")
            if os.fstat(file.fileno()).st_size != receipt.size_bytes:
                raise StorageError("storage.integrity_failed")
            file.seek(start or 0)
            stream = S3ObjectStream(
                _LocalRangeBody(file, length), length, self._release_stream
            )
            transferred = True
            return stream
        except FileNotFoundError:
            raise StorageError("storage.not_found") from None
        except OSError:
            raise StorageError("storage.local_io_failed") from None
        finally:
            if not transferred:
                try:
                    if file is not None:
                        file.close()
                finally:
                    self._release_stream()

    def delete(self, receipt: ObjectReceipt) -> None:
        path = self._path(receipt)
        try:
            path.unlink(missing_ok=True)
            if path.parent.is_dir():
                _sync_directory(path.parent)
        except OSError:
            raise StorageError("storage.local_io_failed") from None

    def close(self) -> None:
        with self._lock:
            if self._streams:
                raise StorageError("storage.busy", retryable=True)
            self._closed = True


class ManagedStorage:
    """Two fixed adapters; defaults select writes, receipts always select reads."""

    def __init__(
        self,
        local: FilesystemObjectStore,
        *,
        s3: S3ObjectStore | None = None,
        default: Backend = "local",
    ):
        if default not in {"local", "s3"} or (default == "s3" and s3 is None):
            raise StorageError("storage.invalid_configuration")
        self.local = local
        self.s3 = s3
        self.default = default

    def _s3(self) -> S3ObjectStore:
        if self.s3 is None:
            raise StorageError("storage.invalid_configuration")
        return self.s3

    def prepare(self, identity: FileIdentity, content_type: str) -> ObjectReceipt:
        if self.default == "local":
            return self.local.prepare(identity, content_type)
        store = self._s3()
        return ObjectReceipt(
            backend="s3",
            location=store.config.endpoint_url,
            bucket=store.config.bucket,
            key=store.new_key("objects"),
            size_bytes=identity.size_bytes,
            sha256=identity.sha256,
            content_type=content_type,
            etag="pending",
        )

    def publish(self, path: Path, intent: ObjectReceipt) -> ObjectReceipt:
        if intent.backend == "local":
            return self.local.publish(path, intent)
        store = self._s3()
        # Location binding is checked before the PUT, not only during later reads.
        store.validate_location(intent.as_s3())
        return ObjectReceipt.from_s3(
            store.upload_file(path, key=intent.key, content_type=intent.content_type)
        )

    def recover(self, intent: ObjectReceipt) -> ObjectReceipt:
        """Inspect only the intended key, then verify actual bytes off-session."""
        if intent.backend == "local":
            return self.local.recover(intent)
        receipt = ObjectReceipt.from_s3(self._s3().inspect_upload(intent.as_s3()))
        if (receipt.size_bytes, receipt.sha256) != (intent.size_bytes, intent.sha256):
            raise StorageError("storage.integrity_failed")
        with self.open_read(receipt) as stream:
            digest = hashlib.sha256()
            while chunk := stream.read():
                digest.update(chunk)
        if digest.hexdigest() != intent.sha256:
            raise StorageError("storage.integrity_failed")
        return receipt

    def verify(self, receipt: ObjectReceipt) -> None:
        if receipt.backend == "local":
            self.local.verify(receipt)
        else:
            self._s3().verify(receipt.as_s3())

    def open_read(
        self,
        receipt: ObjectReceipt,
        *,
        start: int | None = None,
        end: int | None = None,
    ) -> S3ObjectStream:
        if receipt.backend == "local":
            return self.local.open_read(receipt, start=start, end=end)
        return self._s3().open_read(receipt.as_s3(), start=start, end=end)

    def read_range(self, receipt: ObjectReceipt, *, start: int, end: int) -> bytes:
        if (
            type(start) is not int
            or type(end) is not int
            or not 0 <= start <= end < receipt.size_bytes
            or end - start + 1 > MAX_READ_BYTES
        ):
            raise StorageError("storage.invalid_range")
        with self.open_read(receipt, start=start, end=end) as stream:
            output = bytearray()
            while chunk := stream.read():
                output.extend(chunk)
            return bytes(output)

    def download(self, receipt: ObjectReceipt, destination: Path) -> None:
        """Caller owns a cache destination; never touch it until bytes verify."""
        temporary: Path | None = None
        try:
            destination.parent.mkdir(parents=True, exist_ok=True)
            with (
                self.open_read(receipt) as source,
                tempfile.NamedTemporaryFile(
                    dir=destination.parent, prefix=".download-", delete=False
                ) as output,
            ):
                temporary = Path(output.name)
                digest = hashlib.sha256()
                while chunk := source.read():
                    digest.update(chunk)
                    output.write(chunk)
                if digest.hexdigest() != receipt.sha256:
                    raise StorageError("storage.integrity_failed")
                output.flush()
                os.fsync(output.fileno())
            os.replace(temporary, destination)
        except OSError:
            raise StorageError("storage.local_io_failed") from None
        finally:
            if temporary is not None:
                try:
                    temporary.unlink(missing_ok=True)
                except OSError:
                    raise StorageError("storage.local_io_failed") from None

    def cleanup(self, receipt: ObjectReceipt) -> None:
        """Collect an unused object without bypassing B2's recovery window."""
        if receipt.retains_versions_on_cleanup:
            self._s3().hide(receipt.as_s3())
        else:
            self.delete(receipt)

    def delete(self, receipt: ObjectReceipt) -> None:
        """Explicit exact deletion, distinct from provider-aware collection."""
        if receipt.backend == "local":
            self.local.delete(receipt)
        else:
            self._s3().delete(receipt.as_s3())

    def close(self) -> None:
        # The owning async module drains work and closes all streams first.
        if self.s3 is not None:
            self.s3.close()
        self.local.close()
