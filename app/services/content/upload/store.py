from __future__ import annotations

import hashlib
import json
import os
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

    def initialize_session(self, *, session_id: str, file_ids: list[str]) -> None: ...

    def session_file_path(self, *, session_id: str, file_id: str) -> Path: ...

    def append_session_chunk(
        self,
        *,
        session_id: str,
        file_id: str,
        offset: int,
        payload: bytes,
        min_free_bytes: int,
    ) -> int: ...

    def truncate_session_file(
        self, *, session_id: str, file_id: str, size_bytes: int
    ) -> None: ...

    def delete_session(self, session_id: str) -> None: ...

    def session_ids(self) -> set[str]: ...

    def create_audiobook_work_dir(self, token: str) -> Path: ...

    def finalize_audiobook_manifest(
        self, work_dir: Path, *, asset_id: str, fingerprint: str
    ) -> None: ...

    def delete_audiobook_work_dir(self, work_dir: Path) -> None: ...

    def publish_audiobook(
        self, work_dir: Path, *, asset_id: str, fingerprint: str
    ) -> PublishedUpload: ...

    def find_published_audiobook(self, *, asset_id: str) -> PublishedUpload | None: ...

    def quarantine_removed_audiobook(
        self, storage_rel_path: str, *, asset_id: str
    ) -> Path | None: ...

    def file_sha256(self, path: Path) -> str: ...


class FilesystemContentUploadStore:
    """Filesystem adapter with atomic publication under ``CONTENT_ROOT``."""

    def __init__(self, paths: ContentResourcePaths):
        self.paths = paths
        self.root = paths.root.resolve()
        self.managed_root = paths.managed_book_uploads.resolve()
        self.managed_audiobook_root = paths.managed_audiobook_uploads.resolve()
        self.staging_root = paths.content_upload_staging.resolve()
        self.incoming_root = self.staging_root / "incoming"
        self.session_root = self.staging_root / "sessions"
        self.work_root = self.staging_root / "work"
        self.removed_root = self.staging_root / "removed"
        for path in (
            self.managed_root,
            self.managed_audiobook_root,
            self.incoming_root,
            self.session_root,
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

    def initialize_session(self, *, session_id: str, file_ids: list[str]) -> None:
        safe_session_id = self._safe_token(session_id)
        safe_file_ids = [self._safe_token(file_id) for file_id in file_ids]
        if not safe_file_ids or len(safe_file_ids) != len(set(safe_file_ids)):
            raise ContentUploadStoreError("invalid managed upload session files")
        directory = self._assert_owned(
            self.session_root / safe_session_id / "files", self.session_root
        )
        if directory.parent.exists():
            raise ContentUploadStoreError("managed upload session already exists")
        try:
            directory.mkdir(parents=True, exist_ok=False)
            for file_id in safe_file_ids:
                self._assert_owned(directory / f"{file_id}.part", directory).touch(
                    exist_ok=False
                )
        except BaseException:
            shutil.rmtree(directory.parent, ignore_errors=True)
            raise

    def session_file_path(self, *, session_id: str, file_id: str) -> Path:
        safe_session_id = self._safe_token(session_id)
        safe_file_id = self._safe_token(file_id)
        directory = self._assert_owned(
            self.session_root / safe_session_id / "files", self.session_root
        )
        return self._assert_owned(directory / f"{safe_file_id}.part", directory)

    def append_session_chunk(
        self,
        *,
        session_id: str,
        file_id: str,
        offset: int,
        payload: bytes,
        min_free_bytes: int,
    ) -> int:
        committed_offset = int(offset)
        if committed_offset < 0 or not payload:
            raise ContentUploadStoreError("invalid managed upload chunk")
        self.ensure_capacity(required_bytes=len(payload), min_free_bytes=min_free_bytes)
        path = self.session_file_path(session_id=session_id, file_id=file_id)
        try:
            with path.open("r+b") as output:
                output.seek(0, os.SEEK_END)
                if output.tell() != committed_offset:
                    raise ContentUploadStoreError(
                        "managed upload staging length did not match its offset"
                    )
                output.write(payload)
                output.flush()
                os.fsync(output.fileno())
        except FileNotFoundError as exc:
            raise ContentUploadStoreError(
                "managed upload session file is missing"
            ) from exc
        return committed_offset + len(payload)

    def truncate_session_file(
        self, *, session_id: str, file_id: str, size_bytes: int
    ) -> None:
        size = int(size_bytes)
        if size < 0:
            raise ContentUploadStoreError("invalid managed upload durable offset")
        path = self.session_file_path(session_id=session_id, file_id=file_id)
        try:
            with path.open("r+b") as output:
                output.truncate(size)
                output.flush()
                os.fsync(output.fileno())
        except FileNotFoundError as exc:
            raise ContentUploadStoreError(
                "managed upload session file is missing"
            ) from exc

    def delete_session(self, session_id: str) -> None:
        safe_session_id = self._safe_token(session_id)
        directory = self._assert_owned(
            self.session_root / safe_session_id, self.session_root
        )
        shutil.rmtree(directory, ignore_errors=True)

    def session_ids(self) -> set[str]:
        result: set[str] = set()
        for path in self.session_root.iterdir():
            if path.is_dir() and _SAFE_TOKEN_RE.fullmatch(path.name):
                result.add(path.name)
        return result

    def create_audiobook_work_dir(self, token: str) -> Path:
        safe_token = self._safe_token(token)
        path = self._assert_owned(
            self.work_root / f"audiobook-{safe_token}.tmp", self.work_root
        )
        if path.exists():
            shutil.rmtree(path)
        path.mkdir(parents=True, exist_ok=False)
        return path

    def finalize_audiobook_manifest(
        self, work_dir: Path, *, asset_id: str, fingerprint: str
    ) -> None:
        safe_asset_id = self._safe_token(asset_id)
        safe_fingerprint = self._safe_sha256(fingerprint)
        owned_work = self._assert_owned(Path(work_dir), self.work_root)
        manifest_path = self._assert_owned(owned_work / "manifest.json", owned_work)
        try:
            payload = json.loads(manifest_path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ContentUploadStoreError(
                "managed audiobook manifest is invalid"
            ) from exc
        if (
            not isinstance(payload, dict)
            or payload.get("kind") != "managed_audiobook"
            or payload.get("fingerprint") != safe_fingerprint
        ):
            raise ContentUploadStoreError("managed audiobook manifest is invalid")
        payload["asset_id"] = safe_asset_id
        payload["book_id"] = f"managed-{safe_asset_id}"
        temporary = manifest_path.with_suffix(".json.tmp")
        temporary.write_text(
            json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
        temporary.replace(manifest_path)

    def delete_audiobook_work_dir(self, work_dir: Path) -> None:
        owned = self._assert_owned(Path(work_dir), self.work_root)
        shutil.rmtree(owned, ignore_errors=True)

    def _audiobook_target_dir(self, asset_id: str) -> Path:
        safe_asset_id = self._safe_token(asset_id)
        return self._assert_owned(
            self.managed_audiobook_root / safe_asset_id[:2] / safe_asset_id,
            self.managed_audiobook_root,
        )

    def publish_audiobook(
        self, work_dir: Path, *, asset_id: str, fingerprint: str
    ) -> PublishedUpload:
        safe_fingerprint = self._safe_sha256(fingerprint)
        source = self._assert_owned(Path(work_dir), self.work_root)
        manifest = self._assert_owned(source / "manifest.json", source)
        if not manifest.is_file():
            raise ContentUploadStoreError("managed audiobook manifest is missing")
        target_dir = self._audiobook_target_dir(asset_id)
        target_manifest = target_dir / "manifest.json"
        target_dir.parent.mkdir(parents=True, exist_ok=True)

        def verify_existing() -> None:
            try:
                payload = json.loads(target_manifest.read_text(encoding="utf-8"))
            except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise ContentUploadStoreError(
                    "managed audiobook publication was incomplete"
                ) from exc
            if payload.get("fingerprint") != safe_fingerprint:
                raise ContentUploadStoreError(
                    "managed audiobook publication contained different bytes"
                )

        if target_dir.exists():
            verify_existing()
            reused = True
            shutil.rmtree(source, ignore_errors=True)
        else:
            try:
                source.replace(target_dir)
                reused = False
            except OSError:
                if not target_dir.exists():
                    raise
                verify_existing()
                reused = True
                shutil.rmtree(source, ignore_errors=True)
        relative = target_manifest.resolve().relative_to(self.root).as_posix()
        return PublishedUpload(
            file_path=target_manifest.resolve(),
            storage_rel_path=relative,
            reused=reused,
        )

    def find_published_audiobook(self, *, asset_id: str) -> PublishedUpload | None:
        target_dir = self._audiobook_target_dir(asset_id)
        manifest = target_dir / "manifest.json"
        if not manifest.is_file():
            return None
        return PublishedUpload(
            file_path=manifest.resolve(),
            storage_rel_path=manifest.resolve().relative_to(self.root).as_posix(),
            reused=True,
        )

    def resolve_audiobook_storage_path(self, storage_rel_path: str) -> Path:
        relative = Path(str(storage_rel_path or ""))
        if relative.is_absolute() or any(
            part in {"", ".", ".."} for part in relative.parts
        ):
            raise ContentUploadStoreError("invalid managed audiobook storage key")
        return self._assert_owned(self.root / relative, self.managed_audiobook_root)

    def quarantine_removed_audiobook(
        self, storage_rel_path: str, *, asset_id: str
    ) -> Path | None:
        safe_asset_id = self._safe_token(asset_id)
        manifest_path = self.resolve_audiobook_storage_path(storage_rel_path)
        source_dir = manifest_path.parent
        if not source_dir.exists():
            return None
        destination = self._assert_owned(
            self.removed_root / safe_asset_id, self.removed_root
        )
        if destination.exists():
            shutil.rmtree(destination)
        source_dir.replace(destination)
        return destination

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
