"""Exact archive identity and leases; parsers never reopen mutable source bytes."""

from contextlib import contextmanager
import hashlib
import os
from pathlib import Path

from app.config import settings
from app.services.content.core.source_snapshot import (
    SourceRevisionMismatchError,
    SourceSnapshotSizeLimitError,
    acquire_verified_source_snapshot,
)
from app.services.content_providers.comic.archive_reader import ComicArchiveError
from app.services.content_providers.comic.types import ComicArchiveFingerprint


class ComicDocumentRevisionChanged(ComicArchiveError):
    def __init__(self, current_document_revision: str | None = None):
        super().__init__(
            "Comic document changed; reload the document.",
            diagnostic_code="comic_revision_changed",
        )
        self.current_document_revision = current_document_revision
        self.detail = {
            "code": "comic_revision_changed",
            "message": "Comic document changed; reload the document.",
            **(
                {"current_document_revision": current_document_revision}
                if current_document_revision
                else {}
            ),
        }


def _stat_key(stat):
    return (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)


def _require_size(size: int) -> None:
    if size > settings.COMIC_ARCHIVE_MAX_BYTES:
        raise ComicArchiveError(
            "Comic archive exceeds the configured size limit",
            diagnostic_code="archive_too_large",
        )


def build_comic_fingerprint(path: Path) -> ComicArchiveFingerprint:
    resolved = path.resolve()
    digest = hashlib.sha256()
    with resolved.open("rb") as stream:
        before = os.fstat(stream.fileno())
        _require_size(before.st_size)
        copied = 0
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            copied += len(chunk)
            _require_size(copied)
            digest.update(chunk)
        after = os.fstat(stream.fileno())
        # Windows Python may report creation time from Path.stat but change
        # time from fstat. Compare descriptor identities consistently.
        with resolved.open("rb") as current:
            current_stat = os.fstat(current.fileno())
    if (
        copied != before.st_size
        or _stat_key(before) != _stat_key(after)
        or _stat_key(after) != _stat_key(current_stat)
    ):
        raise ComicDocumentRevisionChanged()
    return ComicArchiveFingerprint(
        resolved_path=str(resolved),
        size_bytes=copied,
        modified_ns=before.st_mtime_ns,
        document_revision=f"sha256:{digest.hexdigest()}",
    )


def require_comic_revision(
    fingerprint: ComicArchiveFingerprint, expected: str | None
) -> None:
    if expected is not None and expected != fingerprint.document_revision:
        raise ComicDocumentRevisionChanged(fingerprint.document_revision)


@contextmanager
def comic_source_snapshot(path: Path, fingerprint: ComicArchiveFingerprint):
    try:
        snapshot = acquire_verified_source_snapshot(
            path,
            expected_document_revision=fingerprint.document_revision,
            expected_size_bytes=fingerprint.size_bytes,
            expected_mtime_ns=fingerprint.modified_ns,
            max_bytes=settings.COMIC_ARCHIVE_MAX_BYTES,
        )
    except SourceSnapshotSizeLimitError as exc:
        _require_size(exc.size_bytes)
        raise
    except SourceRevisionMismatchError as exc:
        raise ComicDocumentRevisionChanged() from exc
    with snapshot:
        yield snapshot
