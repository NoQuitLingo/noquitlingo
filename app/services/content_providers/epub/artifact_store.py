from __future__ import annotations

import gzip
import hashlib
import os
import re
import tempfile
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from app.services.content.core.resource_paths import content_paths
from app.services.content_providers.epub.artifact_codec import (
    EpubArtifactCodecError,
    artifact_envelope,
    artifact_from_envelope,
    canonical_json_bytes,
    iter_artifact_envelope_bytes,
)
from app.services.content_providers.epub.rich_content import ParsedEpubArtifact


_ARTIFACT_KEY_RE = re.compile(r"^[0-9a-f]{64}$")
DEFAULT_EPUB_ARTIFACT_GRACE_SECONDS = 24 * 60 * 60


class EpubArtifactStoreError(RuntimeError):
    """Base error for the immutable parsed-artifact store."""


class EpubArtifactCorruptError(EpubArtifactStoreError):
    """Raised when addressed bytes fail envelope or content-hash validation."""


class EpubArtifactStore(Protocol):
    """Small seam shared by the filesystem and in-memory adapters."""

    def load(
        self,
        artifact_key: str,
        *,
        source_path: str | Path | None = None,
        expected_source_sha256: str | None = None,
        expected_build_fingerprint: str | None = None,
    ) -> ParsedEpubArtifact | None: ...

    def save(self, artifact: ParsedEpubArtifact) -> None: ...

    def retain_for_grace(
        self,
        artifact_key: str,
        *,
        now: float | None = None,
    ) -> bool: ...


@dataclass(frozen=True)
class ArtifactGcResult:
    scanned: int
    deleted: int
    retained_protected: int
    retained_in_grace: int
    bytes_before: int
    bytes_after: int


class FilesystemEpubArtifactStore:
    """Immutable content-addressed gzip store with atomic publication."""

    def __init__(self, root: str | Path) -> None:
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)

    def load(
        self,
        artifact_key: str,
        *,
        source_path: str | Path | None = None,
        expected_source_sha256: str | None = None,
        expected_build_fingerprint: str | None = None,
    ) -> ParsedEpubArtifact | None:
        path = self._path(artifact_key)
        try:
            encoded = path.read_bytes()
        except FileNotFoundError:
            return None
        try:
            import json

            envelope = json.loads(gzip.decompress(encoded).decode("utf-8"))
            artifact = artifact_from_envelope(envelope, source_path=source_path)
        except (
            OSError,
            UnicodeDecodeError,
            ValueError,
            TypeError,
            EpubArtifactCodecError,
        ) as exc:
            raise EpubArtifactCorruptError(
                f"EPUB artifact {artifact_key} failed validation"
            ) from exc
        self._validate_loaded(
            artifact,
            artifact_key=artifact_key,
            expected_source_sha256=expected_source_sha256,
            expected_build_fingerprint=expected_build_fingerprint,
        )
        return artifact

    def save(self, artifact: ParsedEpubArtifact) -> None:
        path = self._path(artifact.artifact_key)
        path.parent.mkdir(parents=True, exist_ok=True)

        if path.exists():
            expected_digest, expected_size = self._artifact_envelope_digest(artifact)
            self._validate_persisted_digest(path, expected_digest, expected_size)
            return

        fd, temporary_name = tempfile.mkstemp(
            prefix=f".{artifact.artifact_key}.",
            suffix=".tmp",
            dir=path.parent,
        )
        temporary_path = Path(temporary_name)
        expected_digest = hashlib.sha256()
        expected_size = 0
        try:
            with os.fdopen(fd, "wb") as raw_stream:
                with gzip.GzipFile(
                    filename="",
                    mode="wb",
                    compresslevel=6,
                    fileobj=raw_stream,
                    mtime=0,
                ) as stream:
                    for chunk in iter_artifact_envelope_bytes(artifact):
                        expected_digest.update(chunk)
                        expected_size += len(chunk)
                        stream.write(chunk)
                raw_stream.flush()
                os.fsync(raw_stream.fileno())
            digest = expected_digest.digest()
            try:
                # A hard-link publish is create-if-absent across processes. It
                # never overwrites an addressed artifact and readers can only
                # observe the fully written inode.
                os.link(temporary_path, path)
            except FileExistsError:
                self._validate_persisted_digest(path, digest, expected_size)
            finally:
                temporary_path.unlink(missing_ok=True)
        except Exception:
            temporary_path.unlink(missing_ok=True)
            raise

        # Validate the published stream without decoding a second full artifact
        # or retaining the canonical envelope in memory.
        self._validate_persisted_digest(path, digest, expected_size)

    @staticmethod
    def _artifact_envelope_digest(
        artifact: ParsedEpubArtifact,
    ) -> tuple[bytes, int]:
        digest = hashlib.sha256()
        size = 0
        for chunk in iter_artifact_envelope_bytes(artifact):
            digest.update(chunk)
            size += len(chunk)
        return digest.digest(), size

    @staticmethod
    def _validate_persisted_digest(
        path: Path,
        expected_digest: bytes,
        expected_size: int,
    ) -> None:
        digest = hashlib.sha256()
        size = 0
        try:
            with gzip.open(path, "rb") as stream:
                while chunk := stream.read(1024 * 1024):
                    digest.update(chunk)
                    size += len(chunk)
        except (OSError, EOFError) as exc:
            raise EpubArtifactCorruptError(
                f"EPUB artifact {path.name} failed publication validation"
            ) from exc
        if size != expected_size or digest.digest() != expected_digest:
            raise EpubArtifactCorruptError(
                f"EPUB artifact {path.name} failed publication validation"
            )

    def retain_for_grace(
        self,
        artifact_key: str,
        *,
        now: float | None = None,
    ) -> bool:
        """Start a fresh in-flight grace window before retiring an active key."""

        path = self._path(artifact_key)
        timestamp = time.time() if now is None else now
        try:
            os.utime(path, (timestamp, timestamp))
        except FileNotFoundError:
            return False
        return True

    def delete(self, artifact_key: str) -> bool:
        path = self._path(artifact_key)
        try:
            path.unlink()
        except FileNotFoundError:
            return False
        self._remove_empty_shard(path.parent)
        return True

    def collect_garbage(
        self,
        *,
        protected_keys: set[str],
        grace_seconds: int = DEFAULT_EPUB_ARTIFACT_GRACE_SECONDS,
        max_bytes: int | None = None,
        now: float | None = None,
    ) -> ArtifactGcResult:
        """Remove only unprotected artifacts outside the in-flight grace window."""

        if grace_seconds < 0:
            raise ValueError("grace_seconds must be non-negative")
        if max_bytes is not None and max_bytes < 0:
            raise ValueError("max_bytes must be non-negative")
        current_time = time.time() if now is None else now
        entries: list[tuple[float, int, str, Path]] = []
        for path in self.root.glob("[0-9a-f][0-9a-f]/*.json.gz"):
            key = path.name.removesuffix(".json.gz")
            if not _ARTIFACT_KEY_RE.fullmatch(key):
                continue
            stat = path.stat()
            entries.append((stat.st_mtime, stat.st_size, key, path))

        bytes_before = sum(size for _mtime, size, _key, _path in entries)
        bytes_after = bytes_before
        deleted = 0
        retained_protected = 0
        retained_in_grace = 0
        eligible: list[tuple[float, int, str, Path]] = []
        for entry in entries:
            mtime, _size, key, _path = entry
            if key in protected_keys:
                retained_protected += 1
            elif current_time - mtime < grace_seconds:
                retained_in_grace += 1
            else:
                eligible.append(entry)

        # Without a budget, every expired unreferenced artifact is garbage. With
        # a budget, oldest eligible entries are removed only until under budget.
        target = 0 if max_bytes is None else max_bytes
        for _mtime, size, _key, path in sorted(eligible):
            if bytes_after <= target:
                break
            try:
                path.unlink()
            except FileNotFoundError:
                continue
            deleted += 1
            bytes_after -= size
            self._remove_empty_shard(path.parent)

        return ArtifactGcResult(
            scanned=len(entries),
            deleted=deleted,
            retained_protected=retained_protected,
            retained_in_grace=retained_in_grace,
            bytes_before=bytes_before,
            bytes_after=bytes_after,
        )

    def _path(self, artifact_key: str) -> Path:
        if not _ARTIFACT_KEY_RE.fullmatch(artifact_key):
            raise ValueError("artifact_key must be a lowercase SHA-256 digest")
        return self.root / artifact_key[:2] / f"{artifact_key}.json.gz"

    @staticmethod
    def _validate_loaded(
        artifact: ParsedEpubArtifact,
        *,
        artifact_key: str,
        expected_source_sha256: str | None,
        expected_build_fingerprint: str | None,
    ) -> None:
        if artifact.artifact_key != artifact_key:
            raise EpubArtifactCorruptError("artifact key header mismatch")
        if (
            expected_source_sha256 is not None
            and artifact.source_sha256 != expected_source_sha256
        ):
            raise EpubArtifactCorruptError("artifact source checksum mismatch")
        if (
            expected_build_fingerprint is not None
            and artifact.build_fingerprint != expected_build_fingerprint
        ):
            raise EpubArtifactCorruptError("artifact build fingerprint mismatch")

    @staticmethod
    def _remove_empty_shard(path: Path) -> None:
        try:
            path.rmdir()
        except OSError:
            pass


class InMemoryEpubArtifactStore:
    """Byte-level test adapter that exercises the same immutable codec."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._encoded: dict[str, bytes] = {}

    def load(
        self,
        artifact_key: str,
        *,
        source_path: str | Path | None = None,
        expected_source_sha256: str | None = None,
        expected_build_fingerprint: str | None = None,
    ) -> ParsedEpubArtifact | None:
        with self._lock:
            encoded = self._encoded.get(artifact_key)
        if encoded is None:
            return None
        try:
            import json

            artifact = artifact_from_envelope(
                json.loads(encoded.decode("utf-8")), source_path=source_path
            )
        except (
            UnicodeDecodeError,
            ValueError,
            TypeError,
            EpubArtifactCodecError,
        ) as exc:
            raise EpubArtifactCorruptError(
                f"EPUB artifact {artifact_key} failed validation"
            ) from exc
        FilesystemEpubArtifactStore._validate_loaded(
            artifact,
            artifact_key=artifact_key,
            expected_source_sha256=expected_source_sha256,
            expected_build_fingerprint=expected_build_fingerprint,
        )
        return artifact

    def save(self, artifact: ParsedEpubArtifact) -> None:
        encoded = canonical_json_bytes(artifact_envelope(artifact))
        with self._lock:
            existing = self._encoded.get(artifact.artifact_key)
            if existing is not None and existing != encoded:
                raise EpubArtifactStoreError("immutable artifact key collision")
            self._encoded[artifact.artifact_key] = encoded

    def retain_for_grace(
        self,
        artifact_key: str,
        *,
        now: float | None = None,
    ) -> bool:
        del now
        with self._lock:
            return artifact_key in self._encoded

    def delete(self, artifact_key: str) -> bool:
        with self._lock:
            return self._encoded.pop(artifact_key, None) is not None

    def corrupt(self, artifact_key: str, encoded: bytes = b"corrupt") -> None:
        """Test-only helper for exercising fail-closed reads."""

        with self._lock:
            self._encoded[artifact_key] = encoded


_default_store_lock = threading.Lock()
_default_store: FilesystemEpubArtifactStore | None = None


def get_default_epub_artifact_store() -> FilesystemEpubArtifactStore:
    global _default_store
    with _default_store_lock:
        if _default_store is None:
            _default_store = FilesystemEpubArtifactStore(
                content_paths.parsed_epub_artifacts
            )
        return _default_store
