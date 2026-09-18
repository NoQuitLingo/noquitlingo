from __future__ import annotations

import hashlib
import re
import shutil
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import BinaryIO, Protocol, runtime_checkable

from app.services.content.core.resource_paths import ContentResourcePaths, content_paths


_CHUNK_BYTES = 1024 * 1024
_SAFE_TOKEN_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9-]{0,63}$")
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_FORMAT_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,30}$")


class ContentUploadStoreError(RuntimeError):
    pass


class ContentUploadTooLargeError(ContentUploadStoreError):
    pass


class ContentUploadEmptyError(ContentUploadStoreError):
    pass


class ContentUploadInsufficientStorageError(ContentUploadStoreError):
    pass


@dataclass(frozen=True, slots=True)
class StagedUpload:
    path: Path
    sha256: str
    size_bytes: int


@dataclass(frozen=True, slots=True)
class PublishedUpload:
    file_path: Path
    storage_rel_path: str
    reused: bool


@runtime_checkable
class ContentUploadStore(Protocol):
    """Storage seam for upload staging, publication, recovery, and removal.

    Validation and the current Reading scanner require a local materialization path.
    A future object-store adapter can keep staging/materialization local while owning
    durable publication keys and remote byte lifecycle behind this interface.
    """

    def ensure_capacity(self, *, required_bytes: int, min_free_bytes: int) -> None: ...

    def receive(
        self,
        source: BinaryIO,
        *,
        token: str,
        max_bytes: int,
        min_free_bytes: int,
    ) -> StagedUpload: ...

    def adopt_staged(self, staged_path: Path, *, asset_id: str) -> Path: ...

    def staged_path(self, asset_id: str) -> Path: ...

    def delete_staged(self, path: Path) -> None: ...

    def publish(
        self,
        staged_path: Path,
        *,
        asset_id: str,
        sha256: str,
        format_name: str,
        metadata_opf: bytes,
    ) -> PublishedUpload: ...

    def expected_storage_rel_path(self, *, sha256: str, format_name: str) -> str: ...

    def find_published(
        self, *, sha256: str, format_name: str
    ) -> PublishedUpload | None: ...

    def quarantine_removed(
        self, storage_rel_path: str, *, asset_id: str
    ) -> Path | None: ...

    def quarantined_path(self, asset_id: str) -> Path: ...

    def delete_removed(self, path: Path | None) -> None: ...

    def cleanup_stale_parts(
        self,
        *,
        stale_after_seconds: int,
        owned_asset_ids: set[str] | None = None,
        now: float | None = None,
    ) -> int: ...

    def file_sha256(self, path: Path) -> str: ...


class FilesystemContentUploadStore:
    """Filesystem adapter with atomic publication under ``CONTENT_ROOT``."""

    def __init__(self, paths: ContentResourcePaths):
        self.paths = paths
        self.root = paths.root.resolve()
        self.managed_root = paths.managed_book_uploads.resolve()
        self.staging_root = paths.content_upload_staging.resolve()
        self.incoming_root = self.staging_root / "incoming"
        self.work_root = self.staging_root / "work"
        self.removed_root = self.staging_root / "removed"
        for path in (
            self.managed_root,
            self.incoming_root,
            self.work_root,
            self.removed_root,
        ):
            path.mkdir(parents=True, exist_ok=True)

    @staticmethod
    def _safe_token(token: str) -> str:
        normalized = str(token or "").strip()
        if not _SAFE_TOKEN_RE.fullmatch(normalized):
            raise ContentUploadStoreError("invalid managed upload token")
        return normalized

    @staticmethod
    def _safe_sha256(sha256: str) -> str:
        normalized = str(sha256 or "").strip().lower()
        if not _SHA256_RE.fullmatch(normalized):
            raise ContentUploadStoreError("invalid managed upload digest")
        return normalized

    @staticmethod
    def _safe_format(format_name: str) -> str:
        normalized = str(format_name or "").strip().lower()
        if not _FORMAT_RE.fullmatch(normalized):
            raise ContentUploadStoreError("invalid managed upload format")
        return normalized

    @staticmethod
    def _assert_owned(path: Path, root: Path) -> Path:
        resolved = path.resolve()
        try:
            resolved.relative_to(root)
        except ValueError as exc:
            raise ContentUploadStoreError(
                "managed upload path escaped its root"
            ) from exc
        return resolved

    def ensure_capacity(self, *, required_bytes: int, min_free_bytes: int) -> None:
        required = max(0, int(required_bytes))
        reserve = max(0, int(min_free_bytes))
        usage = shutil.disk_usage(self.staging_root)
        if int(usage.free) - required < reserve:
            raise ContentUploadInsufficientStorageError(
                "content upload free-disk reserve would be crossed"
            )

    def receive(
        self,
        source: BinaryIO,
        *,
        token: str,
        max_bytes: int,
        min_free_bytes: int,
    ) -> StagedUpload:
        safe_token = self._safe_token(token)
        limit = int(max_bytes)
        if limit <= 0:
            raise ValueError("max_bytes must be positive")
        self.ensure_capacity(required_bytes=limit, min_free_bytes=min_free_bytes)

        destination = self._assert_owned(
            self.incoming_root / f"{safe_token}.part", self.incoming_root
        )
        temporary = destination.with_name(f".{destination.name}.tmp")
        self._assert_owned(temporary, self.incoming_root)
        digest = hashlib.sha256()
        total_bytes = 0
        temporary.unlink(missing_ok=True)
        try:
            with temporary.open("xb") as output:
                while True:
                    chunk = source.read(_CHUNK_BYTES)
                    if not chunk:
                        break
                    if not isinstance(chunk, bytes):
                        chunk = bytes(chunk)
                    total_bytes += len(chunk)
                    if total_bytes > limit:
                        raise ContentUploadTooLargeError(
                            "content upload exceeded its byte limit"
                        )
                    digest.update(chunk)
                    output.write(chunk)
            if total_bytes <= 0:
                raise ContentUploadEmptyError("content upload was empty")
            self.ensure_capacity(required_bytes=0, min_free_bytes=min_free_bytes)
            temporary.replace(destination)
        except BaseException:
            temporary.unlink(missing_ok=True)
            destination.unlink(missing_ok=True)
            raise
        return StagedUpload(
            path=destination,
            sha256=digest.hexdigest(),
            size_bytes=total_bytes,
        )

    def adopt_staged(self, staged_path: Path, *, asset_id: str) -> Path:
        safe_asset_id = self._safe_token(asset_id)
        source = self._assert_owned(Path(staged_path), self.incoming_root)
        destination = self._assert_owned(
            self.incoming_root / f"{safe_asset_id}.part", self.incoming_root
        )
        if source == destination:
            return destination
        if destination.exists():
            destination.unlink()
        source.replace(destination)
        return destination

    def staged_path(self, asset_id: str) -> Path:
        safe_asset_id = self._safe_token(asset_id)
        return self._assert_owned(
            self.incoming_root / f"{safe_asset_id}.part", self.incoming_root
        )

    def delete_staged(self, path: Path) -> None:
        owned = self._assert_owned(Path(path), self.incoming_root)
        owned.unlink(missing_ok=True)

    def publish(
        self,
        staged_path: Path,
        *,
        asset_id: str,
        sha256: str,
        format_name: str,
        metadata_opf: bytes,
    ) -> PublishedUpload:
        safe_asset_id = self._safe_token(asset_id)
        safe_sha256 = self._safe_sha256(sha256)
        safe_format = self._safe_format(format_name)
        source = self._assert_owned(Path(staged_path), self.incoming_root)
        if not source.is_file():
            raise ContentUploadStoreError("managed upload staging file is missing")

        target_dir = self._assert_owned(
            self.managed_root / safe_sha256[:2] / safe_sha256,
            self.managed_root,
        )
        target_file = target_dir / f"content.{safe_format}"
        work_dir = self._assert_owned(
            self.work_root / f"{safe_asset_id}.tmp", self.work_root
        )
        if work_dir.exists():
            shutil.rmtree(work_dir)
        work_dir.mkdir(parents=True, exist_ok=False)
        work_file = work_dir / target_file.name
        try:
            source.replace(work_file)
            (work_dir / "metadata.opf").write_bytes(metadata_opf)
            target_dir.parent.mkdir(parents=True, exist_ok=True)

            def verify_existing_target() -> None:
                if (
                    not target_file.is_file()
                    or not (target_dir / "metadata.opf").is_file()
                ):
                    raise ContentUploadStoreError(
                        "managed upload digest directory was incomplete"
                    )
                if self.file_sha256(target_file) != safe_sha256:
                    raise ContentUploadStoreError(
                        "managed upload digest directory contained different bytes"
                    )

            if target_dir.exists():
                verify_existing_target()
                reused = True
                shutil.rmtree(work_dir, ignore_errors=True)
            else:
                try:
                    work_dir.replace(target_dir)
                    reused = False
                except OSError:
                    if not target_dir.exists():
                        raise
                    verify_existing_target()
                    reused = True
                    shutil.rmtree(work_dir, ignore_errors=True)
            if not target_file.is_file():
                raise ContentUploadStoreError(
                    "managed upload publication did not produce its content file"
                )
            relative = target_file.resolve().relative_to(self.root).as_posix()
            return PublishedUpload(
                file_path=target_file.resolve(),
                storage_rel_path=relative,
                reused=reused,
            )
        except BaseException:
            if work_file.exists() and not source.exists():
                try:
                    work_file.replace(source)
                except OSError:
                    pass
            shutil.rmtree(work_dir, ignore_errors=True)
            raise

    def expected_storage_rel_path(self, *, sha256: str, format_name: str) -> str:
        safe_sha256 = self._safe_sha256(sha256)
        safe_format = self._safe_format(format_name)
        path = self._assert_owned(
            self.managed_root
            / safe_sha256[:2]
            / safe_sha256
            / f"content.{safe_format}",
            self.managed_root,
        )
        return path.relative_to(self.root).as_posix()

    def find_published(
        self, *, sha256: str, format_name: str
    ) -> PublishedUpload | None:
        storage_rel_path = self.expected_storage_rel_path(
            sha256=sha256,
            format_name=format_name,
        )
        file_path = self.resolve_storage_path(storage_rel_path)
        if not file_path.is_file() or not (file_path.parent / "metadata.opf").is_file():
            return None
        return PublishedUpload(
            file_path=file_path,
            storage_rel_path=storage_rel_path,
            reused=True,
        )

    def resolve_storage_path(self, storage_rel_path: str) -> Path:
        relative = Path(str(storage_rel_path or ""))
        if relative.is_absolute() or any(
            part in {"", ".", ".."} for part in relative.parts
        ):
            raise ContentUploadStoreError("invalid managed upload storage key")
        return self._assert_owned(self.root / relative, self.managed_root)

    def quarantine_removed(
        self, storage_rel_path: str, *, asset_id: str
    ) -> Path | None:
        safe_asset_id = self._safe_token(asset_id)
        file_path = self.resolve_storage_path(storage_rel_path)
        source_dir = file_path.parent
        if not source_dir.exists():
            return None
        destination = self._assert_owned(
            self.removed_root / safe_asset_id, self.removed_root
        )
        if destination.exists():
            shutil.rmtree(destination)
        source_dir.replace(destination)
        return destination

    def quarantined_path(self, asset_id: str) -> Path:
        safe_asset_id = self._safe_token(asset_id)
        return self._assert_owned(self.removed_root / safe_asset_id, self.removed_root)

    def delete_removed(self, path: Path | None) -> None:
        if path is None:
            return
        owned = self._assert_owned(Path(path), self.removed_root)
        if owned.is_dir():
            shutil.rmtree(owned)
        else:
            owned.unlink(missing_ok=True)

    def cleanup_stale_parts(
        self,
        *,
        stale_after_seconds: int,
        owned_asset_ids: set[str] | None = None,
        now: float | None = None,
    ) -> int:
        threshold = (time.time() if now is None else float(now)) - max(
            0, int(stale_after_seconds)
        )
        protected = {self._safe_token(item) for item in (owned_asset_ids or set())}
        removed = 0
        for path in self.incoming_root.glob("*.part"):
            asset_id = path.stem
            if asset_id in protected:
                continue
            try:
                if path.stat().st_mtime > threshold:
                    continue
                path.unlink()
                removed += 1
            except FileNotFoundError:
                continue
        for path in self.work_root.glob("*.tmp"):
            asset_id = path.name.removesuffix(".tmp")
            if asset_id in protected:
                continue
            try:
                if path.stat().st_mtime > threshold:
                    continue
                shutil.rmtree(path)
                removed += 1
            except FileNotFoundError:
                continue
        return removed

    def file_sha256(self, path: Path) -> str:
        owned = self._assert_owned(Path(path), self.root)
        digest = hashlib.sha256()
        with owned.open("rb") as stream:
            for chunk in iter(lambda: stream.read(_CHUNK_BYTES), b""):
                digest.update(chunk)
        return digest.hexdigest()


_default_store_lock = threading.Lock()
_default_store: ContentUploadStore | None = None


def get_default_content_upload_store() -> ContentUploadStore:
    """Return the process-wide filesystem adapter for the configured content root."""

    global _default_store
    with _default_store_lock:
        if _default_store is None:
            _default_store = FilesystemContentUploadStore(content_paths)
        return _default_store
