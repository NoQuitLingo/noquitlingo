from __future__ import annotations

import copy
import hashlib
import io
import json
import logging
import os
import tempfile
import threading
import time
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from types import MappingProxyType
from typing import Any, Literal
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile, ZipInfo

from cachetools import TTLCache
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.services.content_providers.epub.access_scan import (
    EpubAccessMetadata,
    _CanonicalReader,
)
from app.services.content_providers.epub.artifact_codec import (
    EpubArtifactCodecError,
    EpubArtifactEnvelopeLayout,
    artifact_article_from_payload,
    canonical_json_bytes,
    epub_package_from_payload,
)
from app.services.content_providers.epub.rich_content import ParsedEpubArtifact
from app.services.content_providers.epub.types import EpubPackage

try:
    import indexed_gzip as _indexed_gzip
except Exception as exc:  # pragma: no cover - depends on native loader/platform
    _indexed_gzip = None
    _indexed_gzip_import_error: Exception | None = exc
else:
    _indexed_gzip_import_error = None


logger = logging.getLogger(__name__)

EPUB_ACCESS_SCHEMA_VERSION = 2
EPUB_ACCESS_INDEX_SPACING_BYTES = 4 * 1024 * 1024
EPUB_ACCESS_DESCRIPTOR_CACHE_BYTES = 64 * 1024 * 1024
EPUB_ACCESS_DESCRIPTOR_CACHE_MIN_ENTRY_BYTES = 64 * 1024
EPUB_ACCESS_DESCRIPTOR_CACHE_TTL_SECONDS = 300
EPUB_ACCESS_MAX_ARCHIVE_BYTES = 128 * 1024 * 1024
EPUB_ACCESS_MAX_MANIFEST_BYTES = 32 * 1024 * 1024
EPUB_ACCESS_MAX_INDEX_BYTES = 64 * 1024 * 1024
EPUB_ACCESS_MAX_FRAGMENT_BYTES = 256 * 1024 * 1024
EPUB_ACCESS_MAX_ENVELOPE_BYTES = 16 * 1024 * 1024 * 1024
EPUB_ACCESS_MAX_ARTICLES = 10_000

_SHA256_PATTERN = r"^[0-9a-f]{64}$"
_ACCESS_ENTRY_NAMES = frozenset({"manifest.json", "seek.gzidx"})
_ARTICLE_DESCRIPTOR_FIELDS = (
    "title",
    "source_id",
    "document_path",
    "href",
    "toc_href",
    "start_fragment",
    "end_fragment",
    "unit_model_version",
)


class EpubArtifactAccessError(RuntimeError):
    """Base error for optional EPUB random-access data."""


class EpubArtifactAccessUnavailableError(EpubArtifactAccessError):
    """The optional native reader is unavailable in this runtime."""


class EpubArtifactAccessCorruptError(EpubArtifactAccessError):
    """The access sidecar does not match its canonical artifact."""


class EpubArtifactAccessFragment(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    offset: int = Field(ge=0, le=EPUB_ACCESS_MAX_ENVELOPE_BYTES)
    length: int = Field(ge=1, le=EPUB_ACCESS_MAX_FRAGMENT_BYTES)
    sha256: str = Field(pattern=_SHA256_PATTERN)

    @property
    def end(self) -> int:
        return self.offset + self.length


class EpubArtifactAccessArticle(EpubArtifactAccessFragment):
    ordinal: int = Field(ge=0, lt=EPUB_ACCESS_MAX_ARTICLES)
    descriptor: dict[str, Any]

    @field_validator("descriptor")
    @classmethod
    def validate_descriptor(cls, value: dict[str, Any]) -> dict[str, Any]:
        unknown = set(value) - set(_ARTICLE_DESCRIPTOR_FIELDS)
        if unknown:
            raise ValueError(
                f"unsupported article descriptor fields: {sorted(unknown)}"
            )
        title = value.get("title")
        if not isinstance(title, str) or not title:
            raise ValueError("article descriptor title must be a non-empty string")
        source_id = value.get("source_id")
        if source_id is not None and not isinstance(source_id, str):
            raise ValueError("article descriptor source_id must be a string")
        unit_model_version = value.get("unit_model_version")
        if isinstance(unit_model_version, bool) or not isinstance(
            unit_model_version, int
        ):
            raise ValueError("article descriptor unit_model_version must be an integer")
        for field in (
            "document_path",
            "href",
            "toc_href",
            "start_fragment",
            "end_fragment",
        ):
            field_value = value.get(field)
            if field_value is not None and not isinstance(field_value, str):
                raise ValueError(f"article descriptor {field} must be a string")
        if len(canonical_json_bytes(value)) > 256 * 1024:
            raise ValueError("article descriptor exceeds its byte limit")
        return copy.deepcopy(value)


class EpubArtifactAccessManifest(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    schema_version: Literal[EPUB_ACCESS_SCHEMA_VERSION]
    indexed_gzip_version: str = Field(min_length=1, max_length=32)
    spacing_bytes: int = Field(ge=32 * 1024, le=1024 * 1024 * 1024)
    artifact_key: str = Field(pattern=_SHA256_PATTERN)
    artifact_format_version: int = Field(ge=1)
    build_fingerprint: str = Field(pattern=_SHA256_PATTERN)
    source_sha256: str = Field(pattern=_SHA256_PATTERN)
    source_item_id: str = Field(min_length=1, max_length=512)
    parser_schema_version: int = Field(ge=1)
    unit_model_version: int = Field(ge=1)
    index_schema_version: int = Field(ge=1)
    gzip_sha256: str = Field(pattern=_SHA256_PATTERN)
    gzip_size: int = Field(ge=1, le=EPUB_ACCESS_MAX_ENVELOPE_BYTES)
    seek_index_sha256: str = Field(pattern=_SHA256_PATTERN)
    envelope_sha256: str = Field(pattern=_SHA256_PATTERN)
    envelope_size: int = Field(ge=1, le=EPUB_ACCESS_MAX_ENVELOPE_BYTES)
    package: EpubArtifactAccessFragment
    parse_report: EpubArtifactAccessFragment
    articles: tuple[EpubArtifactAccessArticle, ...]

    @model_validator(mode="after")
    def validate_layout(self) -> EpubArtifactAccessManifest:
        if self.indexed_gzip_version != indexed_gzip_version():
            raise ValueError("indexed_gzip version does not match this runtime")
        if len(self.articles) > EPUB_ACCESS_MAX_ARTICLES:
            raise ValueError("access manifest has too many articles")
        ordinals = [article.ordinal for article in self.articles]
        if ordinals != list(range(len(self.articles))):
            raise ValueError("access article ordinals must be contiguous and ordered")

        fragments: list[EpubArtifactAccessFragment] = [
            self.package,
            self.parse_report,
            *self.articles,
        ]
        for fragment in fragments:
            if fragment.end > self.envelope_size:
                raise ValueError("access fragment exceeds the canonical envelope")
        previous_end = -1
        for fragment in sorted(fragments, key=lambda item: item.offset):
            if fragment.offset < previous_end:
                raise ValueError("access fragment ranges overlap")
            previous_end = fragment.end
        return self


@dataclass(frozen=True)
class EpubArtifactAccessDescriptor:
    manifest: EpubArtifactAccessManifest
    index_bytes: bytes
    artifact_path: Path
    access_path: Path
    access_archive_bytes: int
    manifest_bytes: int

    @property
    def cache_bytes(self) -> int:
        retained_bytes = (
            len(self.index_bytes) + self.manifest_bytes + self.access_archive_bytes
        )
        return max(EPUB_ACCESS_DESCRIPTOR_CACHE_MIN_ENTRY_BYTES, retained_bytes)


@dataclass(frozen=True)
class _EpubArtifactAccessDescriptorLookup:
    descriptor: EpubArtifactAccessDescriptor
    gzip_identity_ms: float
    seek_index_import_ms: float


@dataclass(frozen=True)
class EpubArtifactAccessRead:
    artifact_key: str
    source_sha256: str
    source_item_id: str
    build_fingerprint: str
    package: EpubPackage
    articles: tuple[dict[str, Any], ...]
    selected_index: int
    metrics: Mapping[str, float | int]

    @property
    def article(self) -> dict[str, Any]:
        return self.articles[self.selected_index]


def _validate_artifact_key(artifact_key: str) -> None:
    if len(artifact_key) != 64 or any(
        character not in "0123456789abcdef" for character in artifact_key
    ):
        raise ValueError("artifact_key must be a lowercase SHA-256 digest")


def indexed_gzip_available() -> bool:
    return _indexed_gzip is not None


def indexed_gzip_version() -> str:
    if _indexed_gzip is None:
        raise EpubArtifactAccessUnavailableError(
            "indexed_gzip native extension is unavailable"
        ) from _indexed_gzip_import_error
    return str(_indexed_gzip.__version__)


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _article_descriptor(
    article: Mapping[str, Any], *, unit_model_version: int
) -> dict[str, Any]:
    descriptor = {
        field: copy.deepcopy(article[field])
        for field in _ARTICLE_DESCRIPTOR_FIELDS
        if field in article and article[field] is not None
    }
    descriptor.setdefault("title", str(article.get("title") or ""))
    descriptor.setdefault("unit_model_version", unit_model_version)
    return descriptor


def _build_manifest(
    artifact: ParsedEpubArtifact | EpubAccessMetadata,
    layout: EpubArtifactEnvelopeLayout,
    *,
    gzip_sha256: str,
    gzip_size: int,
    seek_index_sha256: str,
    envelope_sha256: str,
    spacing_bytes: int,
) -> EpubArtifactAccessManifest:
    package = layout.fragment("package")
    parse_report = layout.fragment("parse_report")
    article_layouts = {
        fragment.ordinal: fragment
        for fragment in layout.fragments
        if fragment.kind == "article"
    }
    if set(article_layouts) != set(range(len(artifact.articles))):
        raise EpubArtifactAccessCorruptError(
            "artifact layout does not contain every canonical article"
        )

    return EpubArtifactAccessManifest(
        schema_version=EPUB_ACCESS_SCHEMA_VERSION,
        indexed_gzip_version=indexed_gzip_version(),
        spacing_bytes=spacing_bytes,
        artifact_key=artifact.artifact_key,
        artifact_format_version=artifact.artifact_format_version,
        build_fingerprint=artifact.build_fingerprint,
        source_sha256=artifact.source_sha256,
        source_item_id=artifact.source_item_id,
        parser_schema_version=artifact.parser_schema_version,
        unit_model_version=artifact.unit_model_version,
        index_schema_version=artifact.index_schema_version,
        gzip_sha256=gzip_sha256,
        gzip_size=gzip_size,
        seek_index_sha256=seek_index_sha256,
        envelope_sha256=envelope_sha256,
        envelope_size=layout.envelope_size,
        package=EpubArtifactAccessFragment(
            offset=package.offset,
            length=package.length,
            sha256=package.sha256,
        ),
        parse_report=EpubArtifactAccessFragment(
            offset=parse_report.offset,
            length=parse_report.length,
            sha256=parse_report.sha256,
        ),
        articles=tuple(
            EpubArtifactAccessArticle(
                ordinal=ordinal,
                offset=article_layouts[ordinal].offset,
                length=article_layouts[ordinal].length,
                sha256=article_layouts[ordinal].sha256,
                descriptor=_article_descriptor(
                    artifact.articles[ordinal],
                    unit_model_version=artifact.unit_model_version,
                ),
            )
            for ordinal in range(len(artifact.articles))
        ),
    )


def _deterministic_zip_info(name: str) -> ZipInfo:
    info = ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
    info.compress_type = ZIP_DEFLATED
    info.create_system = 3
    info.external_attr = 0o100644 << 16
    return info


def _write_access_zip(
    path: Path,
    *,
    manifest_bytes: bytes,
    index_bytes: bytes,
) -> None:
    if len(manifest_bytes) > EPUB_ACCESS_MAX_MANIFEST_BYTES:
        raise EpubArtifactAccessCorruptError("access manifest exceeds its byte limit")
    if len(index_bytes) > EPUB_ACCESS_MAX_INDEX_BYTES:
        raise EpubArtifactAccessCorruptError("gzip seek index exceeds its byte limit")
    with ZipFile(path, "w", compression=ZIP_DEFLATED, compresslevel=6) as archive:
        archive.writestr(
            _deterministic_zip_info("manifest.json"),
            manifest_bytes,
            compress_type=ZIP_DEFLATED,
            compresslevel=6,
        )
        archive.writestr(
            _deterministic_zip_info("seek.gzidx"),
            index_bytes,
            compress_type=ZIP_DEFLATED,
            compresslevel=6,
        )
    with path.open("r+b") as stream:
        stream.flush()
        os.fsync(stream.fileno())
    if path.stat().st_size > EPUB_ACCESS_MAX_ARCHIVE_BYTES:
        raise EpubArtifactAccessCorruptError("access archive exceeds its byte limit")


def _read_access_zip(path: Path) -> tuple[bytes, bytes]:
    try:
        if path.stat().st_size > EPUB_ACCESS_MAX_ARCHIVE_BYTES:
            raise EpubArtifactAccessCorruptError(
                "access archive exceeds its byte limit"
            )
        with ZipFile(path, "r") as archive:
            entries = archive.infolist()
            names = [entry.filename for entry in entries]
            if len(names) != len(set(names)):
                raise EpubArtifactAccessCorruptError(
                    "access archive contains duplicate entries"
                )
            if set(names) != _ACCESS_ENTRY_NAMES or len(names) != 2:
                raise EpubArtifactAccessCorruptError(
                    "access archive entry set is invalid"
                )
            for entry in entries:
                limit = (
                    EPUB_ACCESS_MAX_MANIFEST_BYTES
                    if entry.filename == "manifest.json"
                    else EPUB_ACCESS_MAX_INDEX_BYTES
                )
                if entry.file_size > limit or entry.compress_size > limit:
                    raise EpubArtifactAccessCorruptError(
                        f"access archive entry {entry.filename!r} exceeds its limit"
                    )
            return archive.read("manifest.json"), archive.read("seek.gzidx")
    except (BadZipFile, OSError, RuntimeError, ValueError) as exc:
        if isinstance(exc, EpubArtifactAccessCorruptError):
            raise
        raise EpubArtifactAccessCorruptError(
            f"EPUB access archive {path.name} failed validation"
        ) from exc


def _build_seek_index(artifact_path: Path, *, spacing_bytes: int) -> bytes:
    if _indexed_gzip is None:
        indexed_gzip_version()
    try:
        with _indexed_gzip.IndexedGzipFile(  # type: ignore[union-attr]
            str(artifact_path), spacing=spacing_bytes
        ) as stream:
            stream.build_full_index()
            output = io.BytesIO()
            stream.export_index(fileobj=output)
    except Exception as exc:
        raise EpubArtifactAccessCorruptError(
            f"unable to build gzip seek index for {artifact_path.name}"
        ) from exc
    encoded = output.getvalue()
    if not encoded or len(encoded) > EPUB_ACCESS_MAX_INDEX_BYTES:
        raise EpubArtifactAccessCorruptError("gzip seek index size is invalid")
    return encoded


def _validate_imported_index(artifact_path: Path, index_bytes: bytes) -> None:
    if _indexed_gzip is None:
        indexed_gzip_version()
    try:
        with _indexed_gzip.IndexedGzipFile(str(artifact_path)) as stream:  # type: ignore[union-attr]
            stream.import_index(fileobj=io.BytesIO(index_bytes))
    except Exception as exc:
        raise EpubArtifactAccessCorruptError(
            f"EPUB access index for {artifact_path.name} failed import"
        ) from exc


class _FragmentReader(io.RawIOBase):
    """Bounded random-read view; closing it does not close the shared gzip."""

    def __init__(self, stream, fragment):
        self.stream = stream
        self.offset = fragment.offset
        self.remaining = fragment.length

    def readable(self):
        return True

    def readinto(self, buffer):
        size = min(len(buffer), self.remaining, 64 * 1024)
        if not size:
            return 0
        chunk = self.stream.pread(size, self.offset)
        buffer[: len(chunk)] = chunk
        self.offset += len(chunk)
        self.remaining -= len(chunk)
        return len(chunk)


def _decode_fragment(encoded: bytes, fragment: EpubArtifactAccessFragment) -> Any:
    if len(encoded) != fragment.length:
        raise EpubArtifactAccessCorruptError("random read returned a short fragment")
    if hashlib.sha256(encoded).hexdigest() != fragment.sha256:
        raise EpubArtifactAccessCorruptError("random-read fragment digest mismatch")
    try:
        value = json.loads(encoded.decode("utf-8"))
    except (UnicodeDecodeError, ValueError, TypeError) as exc:
        raise EpubArtifactAccessCorruptError(
            "random-read fragment is not valid UTF-8 JSON"
        ) from exc
    if canonical_json_bytes(value) != encoded:
        raise EpubArtifactAccessCorruptError(
            "random-read fragment is not canonical JSON"
        )
    return value


class EpubArtifactAccessStore:
    """Disposable random-access sidecars bound to canonical EPUB artifacts."""

    def __init__(self, root: str | Path) -> None:
        self.root = Path(root)
        self._cache: TTLCache = TTLCache(
            maxsize=EPUB_ACCESS_DESCRIPTOR_CACHE_BYTES,
            ttl=EPUB_ACCESS_DESCRIPTOR_CACHE_TTL_SECONDS,
            getsizeof=lambda descriptor: descriptor.cache_bytes,
        )
        self._cache_lock = threading.RLock()

    def access_path(self, artifact_key: str) -> Path:
        _validate_artifact_key(artifact_key)
        return self.root / artifact_key[:2] / f"{artifact_key}.access.zip"

    def has_current_data(self, artifact_key: str) -> bool:
        """Bounded backfill preflight, without reading the canonical gzip body.

        Normal reads still validate canonical identity, import the native index
        and verify fragments. This only decides whether access data needs repair.
        """
        access_path = self.access_path(artifact_key)
        artifact_path = self.root / artifact_key[:2] / f"{artifact_key}.json.gz"
        try:
            manifest_bytes, index_bytes = _read_access_zip(access_path)
            manifest = EpubArtifactAccessManifest.model_validate_json(manifest_bytes)
            return (
                canonical_json_bytes(manifest.model_dump(mode="json")) == manifest_bytes
                and manifest.artifact_key == artifact_key
                and hashlib.sha256(index_bytes).hexdigest()
                == manifest.seek_index_sha256
                and artifact_path.stat().st_size == manifest.gzip_size
            )
        except (EpubArtifactAccessError, OSError, ValueError, TypeError):
            return False

    def publish(
        self,
        artifact: ParsedEpubArtifact | EpubAccessMetadata,
        layout: EpubArtifactEnvelopeLayout,
        *,
        artifact_path: Path,
        envelope_sha256: str,
        spacing_bytes: int = EPUB_ACCESS_INDEX_SPACING_BYTES,
    ) -> Path:
        indexed_gzip_version()
        if layout.envelope_size <= 0:
            raise EpubArtifactAccessCorruptError("canonical envelope layout is empty")
        access_path = self.access_path(artifact.artifact_key)
        access_path.parent.mkdir(parents=True, exist_ok=True)
        gzip_size = artifact_path.stat().st_size
        gzip_sha256 = _sha256_file(artifact_path)

        try:
            existing = self._load_descriptor(
                artifact.artifact_key,
                artifact_path=artifact_path,
                expected_source_sha256=artifact.source_sha256,
                expected_build_fingerprint=artifact.build_fingerprint,
                expected_envelope_sha256=envelope_sha256,
            )
        except EpubArtifactAccessError:
            self.invalidate(artifact.artifact_key)
            existing = None
        if existing is not None:
            self._validate_sampled_fragments(existing.descriptor)
            return access_path

        index_bytes = _build_seek_index(artifact_path, spacing_bytes=spacing_bytes)
        manifest = _build_manifest(
            artifact,
            layout,
            gzip_sha256=gzip_sha256,
            gzip_size=gzip_size,
            seek_index_sha256=hashlib.sha256(index_bytes).hexdigest(),
            envelope_sha256=envelope_sha256,
            spacing_bytes=spacing_bytes,
        )
        manifest_bytes = canonical_json_bytes(manifest.model_dump(mode="json"))
        fd, temporary_name = tempfile.mkstemp(
            prefix=f".{artifact.artifact_key}.",
            suffix=".access.tmp",
            dir=access_path.parent,
        )
        os.close(fd)
        temporary_path = Path(temporary_name)
        try:
            _write_access_zip(
                temporary_path,
                manifest_bytes=manifest_bytes,
                index_bytes=index_bytes,
            )
            temporary_lookup = self._read_descriptor_file(
                temporary_path,
                artifact_path=artifact_path,
                expected_artifact_key=artifact.artifact_key,
                expected_source_sha256=artifact.source_sha256,
                expected_build_fingerprint=artifact.build_fingerprint,
                expected_envelope_sha256=envelope_sha256,
            )
            self._validate_sampled_fragments(temporary_lookup.descriptor)
            try:
                os.link(temporary_path, access_path)
            except FileExistsError:
                try:
                    concurrent_lookup = self._read_descriptor_file(
                        access_path,
                        artifact_path=artifact_path,
                        expected_artifact_key=artifact.artifact_key,
                        expected_source_sha256=artifact.source_sha256,
                        expected_build_fingerprint=artifact.build_fingerprint,
                        expected_envelope_sha256=envelope_sha256,
                    )
                    self._validate_sampled_fragments(concurrent_lookup.descriptor)
                except EpubArtifactAccessError:
                    os.replace(temporary_path, access_path)
            temporary_path.unlink(missing_ok=True)
        except Exception:
            temporary_path.unlink(missing_ok=True)
            raise

        lookup = self._read_descriptor_file(
            access_path,
            artifact_path=artifact_path,
            expected_artifact_key=artifact.artifact_key,
            expected_source_sha256=artifact.source_sha256,
            expected_build_fingerprint=artifact.build_fingerprint,
            expected_envelope_sha256=envelope_sha256,
        )
        self._validate_sampled_fragments(lookup.descriptor)
        self._publish_cached_descriptor(lookup.descriptor)
        return access_path

    def load_article(
        self,
        artifact_key: str,
        chapter_index: int,
        *,
        source_path: str | Path,
        expected_source_sha256: str,
        expected_source_item_id: str,
        expected_build_fingerprint: str | None = None,
    ) -> EpubArtifactAccessRead | None:
        load_started = time.perf_counter()
        artifact_path = self.root / artifact_key[:2] / f"{artifact_key}.json.gz"
        descriptor_started = time.perf_counter()
        lookup = self._load_descriptor(
            artifact_key,
            artifact_path=artifact_path,
            expected_source_sha256=expected_source_sha256,
            expected_build_fingerprint=expected_build_fingerprint,
        )
        descriptor_ms = (time.perf_counter() - descriptor_started) * 1000
        if lookup is None:
            return None
        descriptor = lookup.descriptor
        manifest = descriptor.manifest
        if manifest.source_item_id != expected_source_item_id:
            raise EpubArtifactAccessCorruptError(
                "access manifest source item identity mismatch"
            )
        if chapter_index < 0 or chapter_index >= len(manifest.articles):
            raise IndexError(
                f"Chapter index {chapter_index} out of range "
                f"(Total: {len(manifest.articles)})"
            )

        article_fragment = manifest.articles[chapter_index]
        pread_started = time.perf_counter()
        package_bytes, article_bytes = self._pread_fragments(
            descriptor,
            (manifest.package, article_fragment),
        )
        pread_ms = (time.perf_counter() - pread_started) * 1000
        decode_started = time.perf_counter()
        raw_package = _decode_fragment(package_bytes, manifest.package)
        raw_article = _decode_fragment(article_bytes, article_fragment)
        if not isinstance(raw_package, Mapping):
            raise EpubArtifactAccessCorruptError(
                "canonical package fragment must be an object"
            )
        try:
            package = epub_package_from_payload(
                raw_package,
                source_path=source_path,
            )
            article = artifact_article_from_payload(
                raw_article,
                artifact_key=artifact_key,
            )
        except (EpubArtifactCodecError, ValueError, TypeError) as exc:
            raise EpubArtifactAccessCorruptError(
                "random-read EPUB payload failed model validation"
            ) from exc
        article["source_item_id"] = manifest.source_item_id
        self._validate_article_identity(article, article_fragment)
        decode_ms = (time.perf_counter() - decode_started) * 1000

        articles = tuple(
            article if item.ordinal == chapter_index else copy.deepcopy(item.descriptor)
            for item in manifest.articles
        )
        return EpubArtifactAccessRead(
            artifact_key=manifest.artifact_key,
            source_sha256=manifest.source_sha256,
            source_item_id=manifest.source_item_id,
            build_fingerprint=manifest.build_fingerprint,
            package=package,
            articles=articles,
            selected_index=chapter_index,
            metrics=MappingProxyType(
                {
                    "descriptor_ms": descriptor_ms,
                    "gzip_identity_ms": lookup.gzip_identity_ms,
                    "seek_index_import_ms": lookup.seek_index_import_ms,
                    "pread_ms": pread_ms,
                    "fragment_decode_ms": decode_ms,
                    "fragment_bytes": len(package_bytes) + len(article_bytes),
                    "access_total_ms": (time.perf_counter() - load_started) * 1000,
                }
            ),
        )

    def load_parse_report(
        self,
        artifact_key: str,
        *,
        expected_source_sha256: str | None = None,
    ) -> dict[str, Any] | None:
        artifact_path = self.root / artifact_key[:2] / f"{artifact_key}.json.gz"
        lookup = self._load_descriptor(
            artifact_key,
            artifact_path=artifact_path,
            expected_source_sha256=expected_source_sha256,
        )
        if lookup is None:
            return None
        descriptor = lookup.descriptor
        encoded = self._pread_fragments(
            descriptor, (descriptor.manifest.parse_report,)
        )[0]
        report = _decode_fragment(encoded, descriptor.manifest.parse_report)
        if not isinstance(report, dict):
            raise EpubArtifactAccessCorruptError(
                "canonical parse report fragment must be an object"
            )
        report["artifact_key"] = artifact_key
        return report

    def retain_for_grace(self, artifact_key: str, *, now: float) -> bool:
        path = self.access_path(artifact_key)
        try:
            os.utime(path, (now, now))
        except FileNotFoundError:
            return False
        return True

    def delete(self, artifact_key: str) -> bool:
        path = self.access_path(artifact_key)
        deleted = True
        try:
            path.unlink()
        except FileNotFoundError:
            deleted = False
        self.invalidate(artifact_key)
        return deleted

    def invalidate(self, artifact_key: str) -> None:
        with self._cache_lock:
            stale = [key for key in self._cache if key[0] == artifact_key]
            for key in stale:
                self._cache.pop(key, None)

    def sweep_temporary_files(
        self,
        *,
        grace_seconds: int,
        now: float,
    ) -> int:
        deleted = 0
        for path in self.root.glob("[0-9a-f][0-9a-f]/.*.access.tmp"):
            try:
                if now - path.stat().st_mtime < grace_seconds:
                    continue
                path.unlink()
            except FileNotFoundError:
                continue
            deleted += 1
        return deleted

    def _load_descriptor(
        self,
        artifact_key: str,
        *,
        artifact_path: Path,
        expected_source_sha256: str | None = None,
        expected_build_fingerprint: str | None = None,
        expected_envelope_sha256: str | None = None,
    ) -> _EpubArtifactAccessDescriptorLookup | None:
        access_path = self.access_path(artifact_key)
        try:
            artifact_stat = artifact_path.stat()
            access_stat = access_path.stat()
        except FileNotFoundError:
            return None
        key = (
            artifact_key,
            artifact_stat.st_mtime_ns,
            artifact_stat.st_size,
            access_stat.st_mtime_ns,
            access_stat.st_size,
        )
        with self._cache_lock:
            cached = self._cache.get(key)
            if isinstance(cached, EpubArtifactAccessDescriptor):
                self._validate_expected_identity(
                    cached.manifest,
                    artifact_key=artifact_key,
                    expected_source_sha256=expected_source_sha256,
                    expected_build_fingerprint=expected_build_fingerprint,
                    expected_envelope_sha256=expected_envelope_sha256,
                )
                return _EpubArtifactAccessDescriptorLookup(
                    descriptor=cached,
                    gzip_identity_ms=0.0,
                    seek_index_import_ms=0.0,
                )

            lookup = self._read_descriptor_file(
                access_path,
                artifact_path=artifact_path,
                expected_artifact_key=artifact_key,
                expected_source_sha256=expected_source_sha256,
                expected_build_fingerprint=expected_build_fingerprint,
                expected_envelope_sha256=expected_envelope_sha256,
            )
            try:
                self._cache[key] = lookup.descriptor
            except ValueError:
                logger.debug(
                    "EPUB access descriptor exceeds cache budget artifact_key=%s",
                    artifact_key,
                )
            return lookup

    def _read_descriptor_file(
        self,
        access_path: Path,
        *,
        artifact_path: Path,
        expected_artifact_key: str,
        expected_source_sha256: str | None,
        expected_build_fingerprint: str | None,
        expected_envelope_sha256: str | None,
    ) -> _EpubArtifactAccessDescriptorLookup:
        manifest_bytes, index_bytes = _read_access_zip(access_path)
        try:
            manifest = EpubArtifactAccessManifest.model_validate_json(manifest_bytes)
        except (ValueError, TypeError) as exc:
            raise EpubArtifactAccessCorruptError(
                f"EPUB access manifest {access_path.name} failed validation"
            ) from exc
        if canonical_json_bytes(manifest.model_dump(mode="json")) != manifest_bytes:
            raise EpubArtifactAccessCorruptError(
                "EPUB access manifest is not canonical JSON"
            )
        self._validate_expected_identity(
            manifest,
            artifact_key=expected_artifact_key,
            expected_source_sha256=expected_source_sha256,
            expected_build_fingerprint=expected_build_fingerprint,
            expected_envelope_sha256=expected_envelope_sha256,
        )
        gzip_identity_started = time.perf_counter()
        try:
            artifact_stat = artifact_path.stat()
        except FileNotFoundError as exc:
            raise EpubArtifactAccessCorruptError(
                "canonical artifact is missing for its access sidecar"
            ) from exc
        if artifact_stat.st_size != manifest.gzip_size:
            raise EpubArtifactAccessCorruptError(
                "canonical gzip size does not match access manifest"
            )
        if _sha256_file(artifact_path) != manifest.gzip_sha256:
            raise EpubArtifactAccessCorruptError(
                "canonical gzip digest does not match access manifest"
            )
        gzip_identity_ms = (time.perf_counter() - gzip_identity_started) * 1000

        if hashlib.sha256(index_bytes).hexdigest() != manifest.seek_index_sha256:
            raise EpubArtifactAccessCorruptError(
                "gzip seek index digest does not match access manifest"
            )
        seek_index_import_started = time.perf_counter()
        _validate_imported_index(artifact_path, index_bytes)
        seek_index_import_ms = (time.perf_counter() - seek_index_import_started) * 1000
        descriptor = EpubArtifactAccessDescriptor(
            manifest=manifest,
            index_bytes=index_bytes,
            artifact_path=artifact_path,
            access_path=access_path,
            access_archive_bytes=access_path.stat().st_size,
            manifest_bytes=len(manifest_bytes),
        )
        return _EpubArtifactAccessDescriptorLookup(
            descriptor=descriptor,
            gzip_identity_ms=gzip_identity_ms,
            seek_index_import_ms=seek_index_import_ms,
        )

    def _validate_sampled_fragments(
        self,
        descriptor: EpubArtifactAccessDescriptor,
    ) -> None:
        manifest = descriptor.manifest
        sampled_articles = (
            sorted({0, len(manifest.articles) // 2, len(manifest.articles) - 1})
            if manifest.articles
            else []
        )
        fragments: tuple[EpubArtifactAccessFragment, ...] = (
            manifest.package,
            manifest.parse_report,
            *(manifest.articles[index] for index in sampled_articles),
        )
        # Publication verifies seek results, but must not decode several giant
        # chapters simultaneously merely to compare their identity fields.
        try:
            with _indexed_gzip.IndexedGzipFile(str(descriptor.artifact_path)) as stream:
                stream.import_index(fileobj=io.BytesIO(descriptor.index_bytes))
                for fragment in fragments:
                    with io.TextIOWrapper(
                        io.BufferedReader(_FragmentReader(stream, fragment)),
                        encoding="utf-8",
                        newline="",
                    ) as text:
                        reader = _CanonicalReader(text)
                        if reader.peek() != "{":
                            raise EpubArtifactAccessCorruptError(
                                "canonical fragment must be an object"
                            )
                        article = isinstance(fragment, EpubArtifactAccessArticle)
                        payload = reader.projected_value(
                            retain=article, fields=_ARTICLE_DESCRIPTOR_FIELDS
                        )
                        if reader.peek() or reader.position != fragment.length:
                            raise EpubArtifactAccessCorruptError(
                                "random read returned an invalid fragment length"
                            )
                        if reader.envelope_digest.hexdigest() != fragment.sha256:
                            raise EpubArtifactAccessCorruptError(
                                "random-read fragment digest mismatch"
                            )
                        if article:
                            self._validate_article_identity(payload, fragment)
        except Exception as exc:
            if isinstance(exc, EpubArtifactAccessCorruptError):
                raise
            raise EpubArtifactAccessCorruptError(
                "indexed gzip fragment validation failed"
            ) from exc

    @staticmethod
    def _validate_expected_identity(
        manifest: EpubArtifactAccessManifest,
        *,
        artifact_key: str,
        expected_source_sha256: str | None,
        expected_build_fingerprint: str | None,
        expected_envelope_sha256: str | None,
    ) -> None:
        if manifest.artifact_key != artifact_key:
            raise EpubArtifactAccessCorruptError("access artifact key mismatch")
        if (
            expected_source_sha256 is not None
            and manifest.source_sha256 != expected_source_sha256
        ):
            raise EpubArtifactAccessCorruptError("access source checksum mismatch")
        if (
            expected_build_fingerprint is not None
            and manifest.build_fingerprint != expected_build_fingerprint
        ):
            raise EpubArtifactAccessCorruptError("access build fingerprint mismatch")
        if (
            expected_envelope_sha256 is not None
            and manifest.envelope_sha256 != expected_envelope_sha256
        ):
            raise EpubArtifactAccessCorruptError(
                "access canonical envelope digest mismatch"
            )

    @staticmethod
    def _validate_article_identity(
        article: Mapping[str, Any],
        fragment: EpubArtifactAccessArticle,
    ) -> None:
        for field, expected in fragment.descriptor.items():
            if article.get(field) != expected:
                raise EpubArtifactAccessCorruptError(
                    f"random-read article field {field!r} does not match manifest"
                )

    @staticmethod
    def _pread_fragments(
        descriptor: EpubArtifactAccessDescriptor,
        fragments: tuple[EpubArtifactAccessFragment, ...],
    ) -> tuple[bytes, ...]:
        if _indexed_gzip is None:
            indexed_gzip_version()
        try:
            with _indexed_gzip.IndexedGzipFile(  # type: ignore[union-attr]
                str(descriptor.artifact_path)
            ) as stream:
                stream.import_index(fileobj=io.BytesIO(descriptor.index_bytes))
                return tuple(
                    stream.pread(fragment.length, fragment.offset)
                    for fragment in fragments
                )
        except Exception as exc:
            raise EpubArtifactAccessCorruptError(
                "indexed gzip fragment read failed"
            ) from exc

    def _publish_cached_descriptor(
        self, descriptor: EpubArtifactAccessDescriptor
    ) -> None:
        artifact_stat = descriptor.artifact_path.stat()
        access_stat = descriptor.access_path.stat()
        key = (
            descriptor.manifest.artifact_key,
            artifact_stat.st_mtime_ns,
            artifact_stat.st_size,
            access_stat.st_mtime_ns,
            access_stat.st_size,
        )
        with self._cache_lock:
            try:
                self._cache[key] = descriptor
            except ValueError:
                logger.debug(
                    "EPUB access descriptor exceeds cache budget artifact_key=%s",
                    descriptor.manifest.artifact_key,
                )
