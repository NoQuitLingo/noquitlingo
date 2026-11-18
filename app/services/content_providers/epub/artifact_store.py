from __future__ import annotations

from app.services.content_providers.epub.access_scan import EpubAccessMetadata

import gzip
import hashlib
import logging
import os
import re
import tempfile
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Literal, Protocol

from app.services.content.core.resource_paths import content_paths
from app.services.content_providers.epub.artifact_access import (
    EpubArtifactAccessError,
    EpubArtifactAccessRead,
    EpubArtifactAccessStore,
    EpubArtifactAccessUnavailableError,
    indexed_gzip_version,
)
from app.services.content_providers.epub.artifact_codec import (
    EpubArtifactCodecError,
    EpubArtifactEnvelopeLayout,
    artifact_envelope,
    artifact_from_envelope,
    canonical_json_bytes,
    iter_artifact_envelope_bytes,
)
from app.services.content_providers.epub.rich_content import ParsedEpubArtifact


logger = logging.getLogger(__name__)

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

    def save(
        self,
        artifact: ParsedEpubArtifact,
        *,
        publish_access: bool = True,
    ) -> None: ...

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


@dataclass(frozen=True)
class EpubArtifactAccessBackfillResult:
    artifact_key: str
    status: Literal[
        "created",
        "already_present",
        "canonical_missing",
        "unavailable",
        "failed",
    ]
    access_bytes: int = 0


class FilesystemEpubArtifactStore:
    """Immutable content-addressed gzip store with atomic publication."""

    def __init__(self, root: str | Path) -> None:
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.access_store = EpubArtifactAccessStore(self.root)

    def access_sidecar_is_current(self, artifact_key: str) -> bool:
        return self.access_store.has_current_data(artifact_key)

    @staticmethod
    def can_publish_access_sidecars() -> bool:
        try:
            indexed_gzip_version()
        except EpubArtifactAccessUnavailableError:
            return False
        return True

    def backfill_access_sidecar(
        self,
        artifact_key: str,
    ) -> EpubArtifactAccessBackfillResult:
        """Publish optional access data without replacing canonical bytes."""

        access_path = self.access_store.access_path(artifact_key)
        if self.access_sidecar_is_current(artifact_key):
            try:
                access_bytes = access_path.stat().st_size
            except FileNotFoundError:
                pass
            else:
                return EpubArtifactAccessBackfillResult(
                    artifact_key=artifact_key,
                    status="already_present",
                    access_bytes=access_bytes,
                )

        if not self.can_publish_access_sidecars():
            return EpubArtifactAccessBackfillResult(
                artifact_key=artifact_key,
                status="unavailable",
            )

        from app.services.content_providers.epub.access_scan import scan_access_metadata

        artifact_path = self._path(artifact_key)
        try:
            artifact, layout, envelope_digest = scan_access_metadata(
                artifact_path, artifact_key
            )
        except FileNotFoundError:
            return EpubArtifactAccessBackfillResult(
                artifact_key=artifact_key,
                status="canonical_missing",
            )

        published = self._publish_access_best_effort(
            artifact,
            layout,
            artifact_path=artifact_path,
            envelope_digest=envelope_digest,
        )
        try:
            access_bytes = access_path.stat().st_size
        except FileNotFoundError:
            access_bytes = 0
        return EpubArtifactAccessBackfillResult(
            artifact_key=artifact_key,
            status="created" if published and access_bytes else "failed",
            access_bytes=access_bytes,
        )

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

    def load_access_article(
        self,
        artifact_key: str,
        chapter_index: int,
        *,
        source_path: str | Path,
        expected_source_sha256: str,
        expected_source_item_id: str,
        expected_build_fingerprint: str | None = None,
    ) -> EpubArtifactAccessRead | None:
        return self.access_store.load_article(
            artifact_key,
            chapter_index,
            source_path=source_path,
            expected_source_sha256=expected_source_sha256,
            expected_source_item_id=expected_source_item_id,
            expected_build_fingerprint=expected_build_fingerprint,
        )

    def save(
        self,
        artifact: ParsedEpubArtifact,
        *,
        publish_access: bool = True,
    ) -> None:
        path = self._path(artifact.artifact_key)
        path.parent.mkdir(parents=True, exist_ok=True)

        if path.exists():
            expected_digest, expected_size, layout = self._artifact_envelope_digest(
                artifact,
                include_layout=publish_access,
            )
            self._validate_persisted_digest(path, expected_digest, expected_size)
            if publish_access:
                self._publish_access_best_effort(
                    artifact,
                    layout,
                    artifact_path=path,
                    envelope_digest=expected_digest,
                )
            return

        fd, temporary_name = tempfile.mkstemp(
            prefix=f".{artifact.artifact_key}.",
            suffix=".tmp",
            dir=path.parent,
        )
        temporary_path = Path(temporary_name)
        expected_digest = hashlib.sha256()
        expected_size = 0
        observed_layouts: list[EpubArtifactEnvelopeLayout] = []
        try:
            with os.fdopen(fd, "wb") as raw_stream:
                with gzip.GzipFile(
                    filename="",
                    mode="wb",
                    compresslevel=6,
                    fileobj=raw_stream,
                    mtime=0,
                ) as stream:
                    for chunk in iter_artifact_envelope_bytes(
                        artifact,
                        layout_callback=(
                            observed_layouts.append if publish_access else None
                        ),
                    ):
                        expected_digest.update(chunk)
                        expected_size += len(chunk)
                        stream.write(chunk)
                raw_stream.flush()
                os.fsync(raw_stream.fileno())
            digest = expected_digest.digest()
            layout = (
                self._optional_completed_layout(
                    observed_layouts,
                    expected_size,
                    artifact_key=artifact.artifact_key,
                )
                if publish_access
                else None
            )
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
        if publish_access:
            self._publish_access_best_effort(
                artifact,
                layout,
                artifact_path=path,
                envelope_digest=digest,
            )

    @staticmethod
    def _artifact_envelope_digest(
        artifact: ParsedEpubArtifact,
        *,
        include_layout: bool = True,
    ) -> tuple[bytes, int, EpubArtifactEnvelopeLayout | None]:
        digest = hashlib.sha256()
        size = 0
        observed_layouts: list[EpubArtifactEnvelopeLayout] = []
        for chunk in iter_artifact_envelope_bytes(
            artifact,
            layout_callback=observed_layouts.append if include_layout else None,
        ):
            digest.update(chunk)
            size += len(chunk)
        layout = (
            FilesystemEpubArtifactStore._optional_completed_layout(
                observed_layouts,
                size,
                artifact_key=artifact.artifact_key,
            )
            if include_layout
            else None
        )
        return digest.digest(), size, layout

    @staticmethod
    def _completed_layout(
        observed_layouts: list[EpubArtifactEnvelopeLayout],
        expected_size: int,
    ) -> EpubArtifactEnvelopeLayout:
        if len(observed_layouts) != 1:
            raise EpubArtifactCodecError("artifact stream did not produce one layout")
        layout = observed_layouts[0]
        if layout.envelope_size != expected_size:
            raise EpubArtifactCodecError("artifact stream layout size mismatch")
        return layout

    @staticmethod
    def _optional_completed_layout(
        observed_layouts: list[EpubArtifactEnvelopeLayout],
        expected_size: int,
        *,
        artifact_key: str,
    ) -> EpubArtifactEnvelopeLayout | None:
        try:
            return FilesystemEpubArtifactStore._completed_layout(
                observed_layouts,
                expected_size,
            )
        except EpubArtifactCodecError:
            logger.exception(
                "Unable to record optional EPUB access layout artifact_key=%s",
                artifact_key,
            )
            return None

    def _publish_access_best_effort(
        self,
        artifact: ParsedEpubArtifact | EpubAccessMetadata,
        layout: EpubArtifactEnvelopeLayout | None,
        *,
        artifact_path: Path,
        envelope_digest: bytes,
    ) -> bool:
        if layout is None:
            return False
        try:
            self.access_store.publish(
                artifact,
                layout,
                artifact_path=artifact_path,
                envelope_sha256=envelope_digest.hex(),
            )
        except EpubArtifactAccessUnavailableError as exc:
            logger.info("EPUB random access unavailable: %s", exc)
        except EpubArtifactAccessError:
            logger.exception(
                "Unable to publish EPUB access index artifact_key=%s",
                artifact.artifact_key,
            )
        except Exception:
            logger.exception(
                "Unexpected EPUB access-index publication failure artifact_key=%s",
                artifact.artifact_key,
            )
        else:
            return True
        return False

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
        self.access_store.retain_for_grace(artifact_key, now=timestamp)
        return True

    def delete(self, artifact_key: str) -> bool:
        path = self._path(artifact_key)
        try:
            path.unlink()
        except FileNotFoundError:
            canonical_deleted = False
        else:
            canonical_deleted = True
        access_deleted = self.access_store.delete(artifact_key)
        if canonical_deleted or access_deleted:
            self._remove_empty_shard(path.parent)
        return canonical_deleted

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
        self.access_store.sweep_temporary_files(
            grace_seconds=grace_seconds,
            now=current_time,
        )
        entries: list[tuple[float, int, str, Path]] = []
        canonical_keys: set[str] = set()
        for path in self.root.glob("[0-9a-f][0-9a-f]/*.json.gz"):
            key = path.name.removesuffix(".json.gz")
            if not _ARTIFACT_KEY_RE.fullmatch(key):
                continue
            stat = path.stat()
            canonical_keys.add(key)
            access_path = self.access_store.access_path(key)
            try:
                access_stat = access_path.stat()
            except FileNotFoundError:
                access_size = 0
            else:
                access_size = access_stat.st_size
            artifact_mtime = stat.st_mtime
            entries.append((artifact_mtime, stat.st_size + access_size, key, path))

        orphan_access_entries: list[tuple[float, int, str, Path]] = []
        for path in self.root.glob("[0-9a-f][0-9a-f]/*.access.zip"):
            key = path.name.removesuffix(".access.zip")
            if not _ARTIFACT_KEY_RE.fullmatch(key) or key in canonical_keys:
                continue
            stat = path.stat()
            orphan_access_entries.append((stat.st_mtime, stat.st_size, key, path))

        bytes_before = sum(
            size for _mtime, size, _key, _path in [*entries, *orphan_access_entries]
        )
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

        orphan_eligible = [
            entry
            for entry in orphan_access_entries
            if entry[2] not in protected_keys
            and current_time - entry[0] >= grace_seconds
        ]
        retained_protected += sum(
            1 for entry in orphan_access_entries if entry[2] in protected_keys
        )
        retained_in_grace += sum(
            1
            for entry in orphan_access_entries
            if entry[2] not in protected_keys
            and current_time - entry[0] < grace_seconds
        )
        # Expired sidecars without canonical artifacts are always garbage. Remove
        # them even when the combined store is already below its byte budget.
        for _mtime, size, key, path in sorted(orphan_eligible):
            try:
                path.unlink()
            except FileNotFoundError:
                continue
            self.access_store.invalidate(key)
            deleted += 1
            bytes_after -= size
            self._remove_empty_shard(path.parent)

        # Without a budget, every expired unreferenced canonical artifact is
        # garbage. With a budget, remove oldest eligible pairs until under it.
        target = 0 if max_bytes is None else max_bytes
        for _mtime, size, key, path in sorted(eligible):
            if bytes_after <= target:
                break
            try:
                path.unlink()
            except FileNotFoundError:
                continue
            self.access_store.delete(key)
            deleted += 1
            bytes_after -= size
            self._remove_empty_shard(path.parent)

        return ArtifactGcResult(
            scanned=len(entries) + len(orphan_access_entries),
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

    def save(
        self,
        artifact: ParsedEpubArtifact,
        *,
        publish_access: bool = True,
    ) -> None:
        del publish_access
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
