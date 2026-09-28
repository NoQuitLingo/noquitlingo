import copy
import hashlib
import logging
import mimetypes
import os
import posixpath
import re
import threading
import time
import weakref
from dataclasses import dataclass, replace
from pathlib import Path
from types import MappingProxyType
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from bs4 import BeautifulSoup
from cachetools import TTLCache
from fastapi.concurrency import run_in_threadpool

from app.config import settings
from app.models.content.content_schemas import (
    ContentBundle,
    ContentBlock,
    BlockType,
    ListKind,
    SourceType,
)
from app.services.content.core.resource_paths import content_paths
from app.services.content_providers.base import BaseContentProvider
from app.services.content_providers.epub.artifact import (
    build_artifact_fingerprint,
    build_parsed_epub_artifact,
    compute_source_sha256,
    project_artifact_articles,
)
from app.services.content_providers.epub.artifact_access import (
    EpubArtifactAccessError,
    EpubArtifactAccessRead,
)
from app.services.content_providers.epub.artifact_builder import (
    EpubArtifactBuilder,
    create_default_epub_artifact_builder,
)
from app.services.content_providers.epub.artifact_store import (
    EpubArtifactCorruptError,
    EpubArtifactStore,
    get_default_epub_artifact_store,
)
from app.services.content_providers.epub.asset_service import (
    get_resource_media_type,
    read_resource_bytes,
    resolve_document_href,
)
from app.services.content.core.source_snapshot import (
    SourceRevisionMismatchError,
    SourceSnapshotSizeLimitError,
    acquire_verified_source_snapshot,
)
from app.services.content_providers.epub.document_parser import parse_epub_document
from app.services.content_providers.epub.article_metadata import (
    count_epub_article_sentences,
    split_epub_sentences,
)
from app.services.content_providers.epub.logical_units import (
    _LogicalUnitPlanner,
    classify_content_profile,
    is_chapter_heading_candidate,
    is_filename_like_title,
    is_generated_file_stem,
    is_generated_title,
    is_navigation_title,
    plan_logical_units,
    sentence_anchor_digest,
    split_toc_href,
    toc_path_aliases,
    v4_sentence_anchor_map,
)
from app.services.content_providers.epub.package_reader import read_epub_package
from app.services.content_providers.epub.projection import project_rich_blocks
from app.services.content_providers.epub.rich_content import ParsedEpubArtifact
from app.services.content_providers.epub.types import (
    EpubManifestResource,
    EpubPackage,
    EpubTocItem,
)
from app.services.content.core.content_catalog_service import (
    build_article_capabilities,
    get_article_progress_unit,
)
from app.services.core.source_id import (
    EPUB_UNIT_MODEL_VERSION,
    build_epub_source_id,
)

logger = logging.getLogger(__name__)


# ============================================================
# Module-level EPUB caches
# ============================================================


class EpubArtifactConsistencyError(RuntimeError):
    """The active key cannot be reproduced from the currently resolved bytes."""


@dataclass(frozen=True)
class EpubLoadResult:
    """Complete result projected from one immutable whole-book artifact."""

    filename: str
    package: EpubPackage
    articles: Tuple[Dict[str, Any], ...]
    parse_report: Mapping[str, Any]
    artifact: Optional[ParsedEpubArtifact] = None
    access_metrics: Mapping[str, float | int] | None = None


@dataclass(frozen=True)
class _CatalogSnapshot:
    signature: Tuple[Tuple[str, int, int, str], ...]
    payload: Tuple[Dict[str, Any], ...]


_CACHE_MAX_ENTRIES = 5
_CACHE_TTL_SECONDS = 300  # 5 minutes
# All module-level cache reads and writes pass through this lock. Slow parsing is
# serialized only by the narrower per-key single-flight locks below.
_cache_lock = threading.RLock()
_singleflight_locks: weakref.WeakValueDictionary[Tuple[Any, ...], threading.Lock] = (
    weakref.WeakValueDictionary()
)
_epub_cache: TTLCache = TTLCache(
    maxsize=_CACHE_MAX_ENTRIES,
    ttl=_CACHE_TTL_SECONDS,
)
_artifact_cache: TTLCache = TTLCache(
    maxsize=_CACHE_MAX_ENTRIES,
    ttl=_CACHE_TTL_SECONDS,
)
_source_sha256_cache: Dict[str, Tuple[Tuple[int, int], str]] = {}
_book_id_cache: Dict[str, Tuple[Tuple[int, int], str]] = {}
_book_cover_cache: Dict[str, Tuple[Tuple[int, int], Optional[str]]] = {}
# Dict wrappers retain the existing reset seam while publishing each catalog as
# one immutable signature/payload value.
_book_identity_cache: Dict[str, Any] = {}
_book_list_cache: Dict[str, Any] = {}


def _normalized_resolved_path(filepath: Path) -> str:
    return os.path.normcase(str(filepath.resolve()))


def _file_version(filepath: Path) -> Tuple[int, int]:
    stat = filepath.stat()
    return stat.st_mtime_ns, stat.st_size


def _cache_filepath(filename: str, epub_dir: Path) -> Path:
    relative_filename = (
        filename.split("/", 1)[1] if filename.startswith("local-cache/") else filename
    )
    return (epub_dir / relative_filename).resolve()


def _epub_cache_key(
    filename: str,
    epub_dir: Path,
    expected_artifact_key: str | None = None,
) -> Optional[Tuple[str, int, int, str]]:
    try:
        filepath = _cache_filepath(filename, epub_dir)
        mtime_ns, size = _file_version(filepath)
    except OSError:
        return None
    return (
        _normalized_resolved_path(filepath),
        mtime_ns,
        size,
        expected_artifact_key or "candidate",
    )


def _get_singleflight_lock(*key: Any) -> threading.Lock:
    with _cache_lock:
        return _singleflight_locks.setdefault(tuple(key), threading.Lock())


def _get_cached_epub(
    filename: str,
    epub_dir: Path,
    expected_artifact_key: str | None = None,
) -> Optional[Any]:
    """Read a complete cached result for one file version and artifact key."""
    key = _epub_cache_key(filename, epub_dir, expected_artifact_key)
    if key is None:
        return None
    with _cache_lock:
        cached = _epub_cache.get(key)
    if (
        expected_artifact_key
        and isinstance(cached, EpubLoadResult)
        and (
            cached.artifact is None
            or cached.artifact.artifact_key != expected_artifact_key
        )
    ):
        return None
    return cached


def _publish_cached_epub(key: Tuple[str, int, int, str], data: Any) -> None:
    with _cache_lock:
        _epub_cache[key] = data


def _set_cached_epub(
    filename: str,
    data: Any,
    epub_dir: Path,
    expected_artifact_key: str | None = None,
) -> None:
    """Atomically publish one complete result for the current file version."""
    key = _epub_cache_key(filename, epub_dir, expected_artifact_key)
    if key is not None:
        _publish_cached_epub(key, data)


def _get_cached_artifact(artifact_key: str) -> Optional[ParsedEpubArtifact]:
    with _cache_lock:
        cached = _artifact_cache.get(artifact_key)
    return cached if isinstance(cached, ParsedEpubArtifact) else None


def _publish_cached_artifact(artifact: ParsedEpubArtifact) -> None:
    with _cache_lock:
        _artifact_cache[artifact.artifact_key] = artifact


def _read_versioned_cache(
    cache: Dict[str, Tuple[Tuple[int, int], Any]],
    resolved: str,
    version: Tuple[int, int],
) -> Optional[Any]:
    with _cache_lock:
        cached = cache.get(resolved)
        return cached[1] if cached and cached[0] == version else None


def _compute_source_sha256(filepath: Path) -> str:
    """Compute and version-cache the source digest used by artifact binding."""

    resolved = _normalized_resolved_path(filepath)
    version = _file_version(filepath)
    cached = _read_versioned_cache(_source_sha256_cache, resolved, version)
    if cached is not None:
        return str(cached)

    flight = _get_singleflight_lock("source-sha256", resolved, *version)
    with flight:
        version = _file_version(filepath)
        cached = _read_versioned_cache(_source_sha256_cache, resolved, version)
        if cached is not None:
            return str(cached)

        source_sha256 = compute_source_sha256(filepath)
        with _cache_lock:
            _source_sha256_cache[resolved] = (version, source_sha256)
        return source_sha256


def _compute_book_id(filepath: Path) -> str:
    """Compute stable ID for an EPUB file based on its bytes."""
    resolved = _normalized_resolved_path(filepath)
    version = _file_version(filepath)
    cached = _read_versioned_cache(_book_id_cache, resolved, version)
    if cached is not None:
        return str(cached)

    flight = _get_singleflight_lock("book-id", resolved, *version)
    with flight:
        version = _file_version(filepath)
        cached = _read_versioned_cache(_book_id_cache, resolved, version)
        if cached is not None:
            return str(cached)

        hasher = hashlib.sha1()
        with filepath.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                hasher.update(chunk)

        book_id = hasher.hexdigest()[:16]
        with _cache_lock:
            _book_id_cache[resolved] = (version, book_id)
        return book_id


def _compute_book_cover_path(filepath: Path) -> Optional[str]:
    """Compute best-effort EPUB cover image path (cached by file version)."""
    resolved = _normalized_resolved_path(filepath)
    version = _file_version(filepath)
    with _cache_lock:
        cached = _book_cover_cache.get(resolved)
        if cached and cached[0] == version:
            return cached[1]

    flight = _get_singleflight_lock("book-cover", resolved, *version)
    with flight:
        version = _file_version(filepath)
        with _cache_lock:
            cached = _book_cover_cache.get(resolved)
            if cached and cached[0] == version:
                return cached[1]

        cover_path: Optional[str] = None
        try:
            package = read_epub_package(filepath)
            cover_resource = package.manifest.get(package.cover_resource_id or "")
            if cover_resource and _is_manifest_image(cover_resource):
                cover_path = cover_resource.normalized_path

            # Heuristic fallback
            if not cover_path:
                for resource in package.manifest.values():
                    if not _is_manifest_image(resource):
                        continue
                    name = resource.normalized_path.lower()
                    if any(token in name for token in ("cover", "front", "folder")):
                        cover_path = resource.normalized_path
                        break
        except Exception:
            cover_path = None

        with _cache_lock:
            _book_cover_cache[resolved] = (version, cover_path)
        return cover_path


def _read_catalog_snapshot(
    cache: Dict[str, Any],
    signature: Tuple[Tuple[str, int, int, str], ...],
) -> Optional[List[Dict[str, Any]]]:
    with _cache_lock:
        snapshot = cache.get("snapshot")
        if not isinstance(snapshot, _CatalogSnapshot):
            return None
        if snapshot.signature != signature:
            return None
        return [copy.deepcopy(item) for item in snapshot.payload]


def _publish_catalog_snapshot(
    cache: Dict[str, Any],
    signature: Tuple[Tuple[str, int, int, str], ...],
    payload: Sequence[Dict[str, Any]],
) -> None:
    snapshot = _CatalogSnapshot(
        signature=signature,
        payload=tuple(copy.deepcopy(item) for item in payload),
    )
    with _cache_lock:
        cache["snapshot"] = snapshot


def _is_manifest_image(resource: EpubManifestResource) -> bool:
    media_type = (resource.media_type or "").lower().split(";", 1)[0].strip()
    return media_type.startswith("image/") or bool(
        (mimetypes.guess_type(resource.normalized_path)[0] or "").startswith("image/")
    )


class EpubProvider(BaseContentProvider):
    """
    Provider for local EPUB files.
    Supports image extraction and serving.
    """

    # Kept as a configurable parser test seam. Runtime points it at the managed
    # local-book cache and never at the retired Reading downloads directory.
    EPUB_DIR = Path("resources/epub")

    @property
    def source_type(self) -> SourceType:
        return SourceType.EPUB

    def get_capabilities(self) -> dict[str, bool]:
        return {
            "has_catalog": True,
            "has_units": True,
            "has_text": True,
            "has_segments": True,
            "has_audio": False,
            "has_images": True,
            "has_timeline": False,
            "has_region_alignment": False,
            "supports_tts_fallback": True,
            "supports_highlight": True,
            "supports_sentence_study": True,
        }

    def __init__(
        self,
        artifact_store: EpubArtifactStore | None = None,
        *,
        artifact_builder: EpubArtifactBuilder | None = None,
        indexed_gzip_reads_enabled: bool | None = None,
    ):
        self.EPUB_DIR = content_paths.converted_epub_cache
        self.LOCAL_CACHE_EPUB_DIR = content_paths.converted_epub_cache
        self.artifact_store = artifact_store or get_default_epub_artifact_store()
        self.artifact_builder = (
            artifact_builder
            or create_default_epub_artifact_builder(
                read_package=lambda path: read_epub_package(path),
                build_artifact=lambda package, **kwargs: build_parsed_epub_artifact(
                    package, **kwargs
                ),
                read_resource=lambda epub_path, resource_path: read_resource_bytes(
                    epub_path, resource_path
                ),
            )
        )
        self.indexed_gzip_reads_enabled = (
            settings.ENABLE_EPUB_INDEXED_GZIP_READS
            if indexed_gzip_reads_enabled is None
            else indexed_gzip_reads_enabled
        )

    def _iter_epub_roots(self) -> List[tuple[Path, str]]:
        if self.LOCAL_CACHE_EPUB_DIR.resolve() == self.EPUB_DIR.resolve():
            return [(self.LOCAL_CACHE_EPUB_DIR, "local-cache/")]
        return [
            (self.EPUB_DIR, ""),
            (self.LOCAL_CACHE_EPUB_DIR, "local-cache/"),
        ]

    def _resolve_scoped_filepath(
        self, filename: str
    ) -> Optional[tuple[Path, Path, str]]:
        if filename.startswith("local-cache/"):
            relative = filename[len("local-cache/") :]
            base = self.LOCAL_CACHE_EPUB_DIR
            prefix = "local-cache/"
        else:
            if self.LOCAL_CACHE_EPUB_DIR.resolve() == self.EPUB_DIR.resolve():
                return None
            relative = filename
            base = self.EPUB_DIR
            prefix = ""

        filepath = (base / relative).resolve()
        try:
            if filepath.is_relative_to(base.resolve()) and filepath.exists():
                return base, filepath, prefix
        except (ValueError, RuntimeError):
            return None
        return None

    def _discover_epub_files(
        self,
    ) -> tuple[
        List[tuple[Path, str, int, int]],
        Tuple[Tuple[str, int, int, str], ...],
    ]:
        discovered: List[tuple[Path, str, int, int]] = []
        signature_parts: List[Tuple[str, int, int, str]] = []
        for root, prefix in self._iter_epub_roots():
            if not root.exists():
                continue
            for filepath in root.rglob("*.epub"):
                stat = filepath.stat()
                discovered.append((filepath, prefix, stat.st_mtime_ns, stat.st_size))
                signature_parts.append(
                    (
                        _normalized_resolved_path(filepath),
                        stat.st_mtime_ns,
                        stat.st_size,
                        prefix,
                    )
                )
        return discovered, tuple(sorted(signature_parts))

    def _relative_epub_filename(self, path: Path, prefix: str) -> str:
        root = self.LOCAL_CACHE_EPUB_DIR if prefix == "local-cache/" else self.EPUB_DIR
        return prefix + str(path.relative_to(root)).replace("\\", "/")

    def _catalog_scope_key(self, kind: str) -> Tuple[Any, ...]:
        roots = tuple(
            (_normalized_resolved_path(root), prefix)
            for root, prefix in self._iter_epub_roots()
        )
        return (kind, *roots)

    def _list_book_identity_entries(self) -> List[Dict[str, Any]]:
        for _attempt in range(3):
            discovered, signature = self._discover_epub_files()
            cached = _read_catalog_snapshot(_book_identity_cache, signature)
            if cached is not None:
                return cached

            flight = _get_singleflight_lock(*self._catalog_scope_key("book-identities"))
            with flight:
                discovered, signature = self._discover_epub_files()
                cached = _read_catalog_snapshot(_book_identity_cache, signature)
                if cached is not None:
                    return cached

                entries = [
                    {
                        "id": _compute_book_id(filepath),
                        "filename": self._relative_epub_filename(filepath, prefix),
                        "size_bytes": size_bytes,
                    }
                    for filepath, prefix, _mtime_ns, size_bytes in discovered
                ]
                _latest_files, latest_signature = self._discover_epub_files()
                if latest_signature != signature:
                    continue
                _publish_catalog_snapshot(_book_identity_cache, signature, entries)
                return entries

        # A library that is actively changing is still readable; avoid caching a
        # payload whose signature could already describe another file set.
        discovered, _signature = self._discover_epub_files()
        return [
            {
                "id": _compute_book_id(filepath),
                "filename": self._relative_epub_filename(filepath, prefix),
                "size_bytes": size_bytes,
            }
            for filepath, prefix, _mtime_ns, size_bytes in discovered
        ]

    def list_books(self) -> List[Dict[str, Any]]:
        """List available EPUB files in the resources directory."""
        for _attempt in range(3):
            discovered, signature = self._discover_epub_files()
            cached = _read_catalog_snapshot(_book_list_cache, signature)
            if cached is not None:
                return cached

            flight = _get_singleflight_lock(*self._catalog_scope_key("book-list"))
            with flight:
                discovered, signature = self._discover_epub_files()
                cached = _read_catalog_snapshot(_book_list_cache, signature)
                if cached is not None:
                    return cached

                books: List[Dict[str, Any]] = []
                for filepath, prefix, _mtime_ns, size_bytes in discovered:
                    relative_filename = self._relative_epub_filename(filepath, prefix)
                    books.append(
                        {
                            "id": _compute_book_id(filepath),
                            "filename": relative_filename,
                            "title": filepath.stem.replace(".", " ")
                            .replace("_", " ")
                            .replace("-", " ")
                            .title(),
                            "size_bytes": size_bytes,
                            "cover_path": _compute_book_cover_path(filepath),
                        }
                    )

                _latest_files, latest_signature = self._discover_epub_files()
                if latest_signature != signature:
                    continue
                _publish_catalog_snapshot(_book_list_cache, signature, books)
                return books

        discovered, _signature = self._discover_epub_files()
        return [
            {
                "id": _compute_book_id(filepath),
                "filename": self._relative_epub_filename(filepath, prefix),
                "title": filepath.stem.replace(".", " ")
                .replace("_", " ")
                .replace("-", " ")
                .title(),
                "size_bytes": size_bytes,
                "cover_path": _compute_book_cover_path(filepath),
            }
            for filepath, prefix, _mtime_ns, size_bytes in discovered
        ]

    def resolve_filename(self, filename_or_id: str) -> Optional[str]:
        """Resolve file reference (filename or stable id) to filename."""
        if not filename_or_id:
            return None

        scoped = self._resolve_scoped_filepath(filename_or_id)
        if scoped:
            return filename_or_id

        for book in self._list_book_identity_entries():
            if book.get("id") == filename_or_id:
                return book.get("filename")

        return None

    def get_book_id(self, filename_or_id: str) -> Optional[str]:
        """Resolve file reference to stable EPUB item id."""
        filename = self.resolve_filename(filename_or_id)
        if not filename:
            return None

        scoped = self._resolve_scoped_filepath(filename)
        if not scoped:
            return None
        _, filepath, _ = scoped
        return _compute_book_id(filepath)

    def get_articles(self, filename_or_id: str) -> List[Dict[str, Any]]:
        """
        Get extracted article payloads for a specific EPUB.

        Returns empty list if the EPUB cannot be loaded.
        """
        load_result = self._load_epub(filename_or_id)
        if not isinstance(load_result, EpubLoadResult):
            return []
        return list(load_result.articles)

    def get_articles_for_indexing(self, filename_or_id: str) -> List[Dict[str, Any]]:
        """Load candidate articles and publish optional access data off-request."""

        if type(self).get_articles is not EpubProvider.get_articles:
            return self.get_articles(filename_or_id)
        load_result = self._load_epub(filename_or_id, publish_access=True)
        if not isinstance(load_result, EpubLoadResult):
            return []
        return list(load_result.articles)

    def get_toc(self, filename_or_id: str) -> List[Dict[str, Any]]:
        """Return package TOC items mapped to existing EPUB reading units."""
        load_result = self._load_epub(filename_or_id)
        if not isinstance(load_result, EpubLoadResult):
            return []

        book_id = self.get_book_id(filename_or_id)
        if not book_id:
            return []
        return self._build_toc_from_load(load_result, book_id)

    def _build_toc_from_load(
        self, load_result: EpubLoadResult, book_id: str
    ) -> List[Dict[str, Any]]:
        package_toc = load_result.package.toc
        if package_toc:
            article_paths = self._build_article_path_index(load_result)
            return [
                self._map_toc_item(
                    item,
                    article_paths,
                    book_id,
                    load_result.articles,
                )
                for item in package_toc
            ]
        return self._build_article_title_toc(book_id, load_result.articles)

    def get_parse_report(self, filename_or_id: str) -> Dict[str, Any]:
        """Return the parse-quality report produced while loading an EPUB."""
        load_result = self._load_epub(filename_or_id)
        if not isinstance(load_result, EpubLoadResult):
            return {}
        return dict(load_result.parse_report)

    def _build_article_path_index(self, load_result: EpubLoadResult) -> Dict[str, int]:
        path_index: Dict[str, int] = {}
        opf_dir = load_result.package.opf_dir or ""
        for chapter_index, article in enumerate(load_result.articles):
            for raw_path in {
                article.get("document_path"),
                article.get("source_id"),
                article.get("href"),
                article.get("toc_href"),
            }:
                if not raw_path:
                    continue
                path = str(raw_path).replace("\\", "/")
                path_index.setdefault(path, chapter_index)
                if opf_dir and not path.startswith(f"{opf_dir}/"):
                    normalized_path = posixpath.normpath(posixpath.join(opf_dir, path))
                    path_index.setdefault(normalized_path, chapter_index)
            document_path = str(article.get("document_path") or "").replace("\\", "/")
            start_fragment = article.get("start_fragment")
            if document_path and start_fragment:
                for alias in self._toc_path_aliases(document_path, load_result.package):
                    path_index[f"{alias}#{start_fragment}"] = chapter_index
        return path_index

    def _map_toc_item(
        self,
        item: EpubTocItem,
        article_paths: Dict[str, int],
        book_id: str,
        articles: Sequence[Mapping[str, Any]],
        inherited_article_path: Optional[str] = None,
    ) -> Dict[str, Any]:
        path, fragment = self._split_toc_href(item.href)
        exact_path = f"{path}#{fragment}" if path and fragment else None
        article_path = exact_path if exact_path in article_paths else None
        if article_path is None and path in article_paths:
            article_path = path
        target_path = article_path or (inherited_article_path if fragment else None)
        payload: Dict[str, Any] = {
            "id": item.id,
            "title": item.title,
            "href": item.href,
            "children": [
                self._map_toc_item(
                    child,
                    article_paths,
                    book_id,
                    articles,
                    target_path or inherited_article_path,
                )
                for child in item.children
            ],
        }
        if fragment:
            payload["fragment"] = fragment
        if target_path and target_path in article_paths:
            chapter_index = article_paths[target_path]
            payload["source_id"] = self._build_article_source_id(
                book_id, chapter_index, articles
            )
            payload["chapter_index"] = chapter_index
        return payload

    def _split_toc_href(
        self, href: Optional[str]
    ) -> tuple[Optional[str], Optional[str]]:
        return split_toc_href(href)

    def _build_article_title_toc(
        self, book_id: str, articles: Sequence[Mapping[str, Any]]
    ) -> List[Dict[str, Any]]:
        items: List[Dict[str, Any]] = []
        for chapter_index, article in enumerate(articles):
            items.append(
                {
                    "id": f"chapter-{chapter_index}",
                    "title": article.get("title") or f"Chapter {chapter_index + 1}",
                    "href": article.get("document_path") or article.get("source_id"),
                    "source_id": self._build_article_source_id(
                        book_id, chapter_index, articles
                    ),
                    "chapter_index": chapter_index,
                    "children": [],
                }
            )
        return items

    def _build_article_source_id(
        self,
        book_id: str,
        chapter_index: int,
        articles: Sequence[Mapping[str, Any]],
    ) -> str:
        article = articles[chapter_index] if 0 <= chapter_index < len(articles) else {}
        return build_epub_source_id(
            book_id,
            chapter_index,
            unit_model_version=int(
                article.get("unit_model_version") or EPUB_UNIT_MODEL_VERSION
            ),
        )

    def get_block_sentence_count(self, article: Dict[str, Any]) -> int:
        """
        Get sentence count from structured blocks (paragraphs only).

        Uses cached value from EPUB loading for performance and falls back
        to on-demand parsing for backward compatibility.
        """
        return count_epub_article_sentences(
            article, split_sentences=self._split_sentences_lenient
        )

    def split_sentences(self, text: str) -> List[str]:
        """Public sentence splitter used by routers/services."""
        return self._split_sentences_lenient(text)

    def _load_access_epub(
        self,
        filename_or_id: str,
        *,
        expected_artifact_key: str,
        chapter_index: int,
    ) -> EpubLoadResult | None:
        """Load one active logical article through an optional access sidecar."""

        if not self.indexed_gzip_reads_enabled:
            return None
        load_access_article = getattr(
            self.artifact_store,
            "load_access_article",
            None,
        )
        if not callable(load_access_article):
            return None

        filename = self.resolve_filename(filename_or_id)
        if not filename:
            return None
        scoped = self._resolve_scoped_filepath(filename)
        if not scoped:
            return None
        _base_dir, filepath, _prefix = scoped
        try:
            version = _file_version(filepath)
        except OSError:
            return None

        started = time.perf_counter()
        try:
            source_identity_started = time.perf_counter()
            source_sha256 = _compute_source_sha256(filepath)
            source_item_id = _compute_book_id(filepath)
            source_identity_ms = (time.perf_counter() - source_identity_started) * 1000
            access_result = load_access_article(
                expected_artifact_key,
                chapter_index,
                source_path=filepath,
                expected_source_sha256=source_sha256,
                expected_source_item_id=source_item_id,
                expected_build_fingerprint=build_artifact_fingerprint(source_sha256),
            )
        except IndexError:
            raise
        except EpubArtifactAccessError as exc:
            logger.warning(
                "EPUB indexed access artifact_key=%s unit_index=%s "
                "access_hit=false access_fallback_reason=%s",
                expected_artifact_key,
                chapter_index,
                type(exc).__name__,
            )
            return None
        except Exception:
            logger.exception(
                "EPUB indexed access artifact_key=%s unit_index=%s "
                "access_hit=false access_fallback_reason=unexpected_error",
                expected_artifact_key,
                chapter_index,
            )
            return None
        if access_result is None:
            logger.info(
                "EPUB indexed access artifact_key=%s unit_index=%s "
                "access_hit=false access_fallback_reason=missing_sidecar",
                expected_artifact_key,
                chapter_index,
            )
            return None
        if not isinstance(access_result, EpubArtifactAccessRead):
            logger.warning(
                "EPUB indexed access artifact_key=%s unit_index=%s "
                "access_hit=false access_fallback_reason=invalid_result",
                expected_artifact_key,
                chapter_index,
            )
            return None
        try:
            if _file_version(filepath) != version:
                logger.warning(
                    "EPUB indexed access artifact_key=%s unit_index=%s "
                    "access_hit=false access_fallback_reason=source_changed",
                    expected_artifact_key,
                    chapter_index,
                )
                return None
        except OSError:
            logger.warning(
                "EPUB indexed access artifact_key=%s unit_index=%s "
                "access_hit=false access_fallback_reason=source_unavailable",
                expected_artifact_key,
                chapter_index,
            )
            return None

        access_metrics = dict(access_result.metrics)
        access_metrics["source_identity_ms"] = source_identity_ms
        access_metrics["provider_access_ms"] = (time.perf_counter() - started) * 1000
        return EpubLoadResult(
            filename=filename,
            package=access_result.package,
            articles=access_result.articles,
            parse_report=MappingProxyType({}),
            artifact=None,
            access_metrics=MappingProxyType(access_metrics),
        )

    def _load_epub(
        self,
        filename_or_id: str,
        *,
        expected_artifact_key: str | None = None,
        publish_access: bool = False,
    ) -> EpubLoadResult | bool:
        """Load a candidate or one exact active artifact without partial reads.

        An expected key is the request-path consistency guard. A missing cache
        file may be repaired from current source bytes, but only when rebuilding
        produces that exact key; a request can never activate different output.
        """

        filename = self.resolve_filename(filename_or_id)
        if not filename:
            return False

        scoped = self._resolve_scoped_filepath(filename)
        if not scoped:
            return False
        base_dir, filepath, _ = scoped

        for _attempt in range(3):
            cache_key = _epub_cache_key(filename, base_dir, expected_artifact_key)
            if cache_key is None:
                return False

            cached = _get_cached_epub(filename, base_dir, expected_artifact_key)
            if isinstance(cached, EpubLoadResult):
                if publish_access:
                    self._publish_candidate_access(cached)
                return cached

            flight = _get_singleflight_lock("epub-load", *cache_key)
            with flight:
                cached = _get_cached_epub(filename, base_dir, expected_artifact_key)
                if isinstance(cached, EpubLoadResult):
                    if publish_access:
                        self._publish_candidate_access(cached)
                    return cached

                try:
                    source_sha256 = _compute_source_sha256(filepath)
                    source_item_id = _compute_book_id(filepath)
                    artifact: ParsedEpubArtifact | None = None
                    if expected_artifact_key:
                        artifact = _get_cached_artifact(expected_artifact_key)
                        if artifact is not None:
                            if artifact.source_sha256 != source_sha256:
                                raise EpubArtifactConsistencyError(
                                    "active EPUB artifact source checksum does not match file"
                                )
                            artifact = self._bind_artifact_source_path(
                                artifact, filepath
                            )
                        else:
                            artifact = self.artifact_store.load(
                                expected_artifact_key,
                                source_path=filepath,
                                expected_source_sha256=source_sha256,
                            )

                    if artifact is None:
                        artifact = self.artifact_builder.build(
                            filepath,
                            source_sha256=source_sha256,
                            source_item_id=source_item_id,
                            artifact_store=self.artifact_store,
                            spill_documents=publish_access,
                        )
                        if (
                            expected_artifact_key
                            and artifact.artifact_key != expected_artifact_key
                        ):
                            raise EpubArtifactConsistencyError(
                                "rebuilt EPUB artifact does not match active key"
                            )
                        if artifact.parse_report.get("quality_status") != "failed":
                            self.artifact_store.save(
                                artifact,
                                publish_access=publish_access
                                and expected_artifact_key is None,
                            )

                    if artifact.source_item_id != source_item_id:
                        raise EpubArtifactConsistencyError(
                            "active EPUB artifact source item id does not match file"
                        )
                    articles = project_artifact_articles(
                        artifact, for_indexing=publish_access
                    )
                    parse_report = dict(artifact.parse_report)
                    load_result = EpubLoadResult(
                        filename=filename,
                        package=artifact.package,
                        articles=articles,
                        parse_report=MappingProxyType(copy.deepcopy(parse_report)),
                        artifact=artifact,
                    )
                except EpubArtifactConsistencyError:
                    raise
                except EpubArtifactCorruptError as exc:
                    raise EpubArtifactConsistencyError(
                        "active EPUB artifact failed content-address validation"
                    ) from exc
                except Exception:
                    logger.exception("Error loading EPUB %s", filename)
                    return False

                # Never bind bytes parsed from one version to another version's
                # cache identity if the file changes during parsing.
                if (
                    _epub_cache_key(filename, base_dir, expected_artifact_key)
                    != cache_key
                ):
                    continue
                if parse_report.get("quality_status") == "failed":
                    # Return the completed diagnostic result to this caller, but
                    # let a same-file retry recover from transient parse failures.
                    return load_result
                _publish_cached_artifact(artifact)
                _publish_cached_epub(cache_key, load_result)
                return load_result

        logger.warning("EPUB changed repeatedly while loading: %s", filename)
        return False

    def _publish_candidate_access(self, load_result: EpubLoadResult) -> None:
        artifact = load_result.artifact
        if artifact is None or artifact.parse_report.get("quality_status") == "failed":
            return
        self.artifact_store.save(artifact, publish_access=True)

    @staticmethod
    def _bind_artifact_source_path(
        artifact: ParsedEpubArtifact, filepath: Path
    ) -> ParsedEpubArtifact:
        if str(artifact.package.epub_path) == str(filepath):
            return artifact
        return replace(
            artifact,
            package=replace(artifact.package, epub_path=str(filepath)),
        )

    def get_image(
        self,
        filename_or_id: str,
        image_path: str,
        *,
        expected_artifact_key: str | None = None,
    ) -> Optional[Tuple[bytes, str]]:
        """
        Get image binary data and content type.

        Args:
            filename: EPUB filename
            image_path: Path to image within EPUB

        Returns:
            Tuple of (bytes, content_type) or None if not found
        """
        load_result = (
            self._load_epub(filename_or_id, expected_artifact_key=expected_artifact_key)
            if expected_artifact_key
            else self._load_epub(filename_or_id)
        )
        if not isinstance(load_result, EpubLoadResult):
            return None

        try:
            normalized_path = resolve_document_href("", image_path)
        except ValueError:
            return None

        package = load_result.package
        epub_path = package.epub_path
        manifest_paths = [normalized_path]
        if package.opf_dir:
            manifest_paths.append(
                posixpath.normpath(posixpath.join(package.opf_dir, normalized_path))
            )
        exact_resource = next(
            (
                resource
                for path in manifest_paths
                if (resource := package.resources_by_path.get(path)) is not None
            ),
            None,
        )
        if exact_resource is not None:
            if not self._is_image_asset_path(
                exact_resource.normalized_path, exact_resource.media_type
            ):
                return None
            selected_resource = exact_resource
        else:
            target_basename = posixpath.basename(normalized_path)
            matches = [
                resource
                for resource in package.resources_by_path.values()
                if posixpath.basename(resource.normalized_path) == target_basename
                and self._is_image_asset_path(
                    resource.normalized_path, resource.media_type
                )
            ]
            if len(matches) != 1:
                return None
            selected_resource = matches[0]
        if not epub_path:
            return None
        try:
            if expected_artifact_key:
                artifact = load_result.artifact
                if artifact is None or artifact.artifact_key != expected_artifact_key:
                    raise EpubArtifactConsistencyError(
                        "EPUB image artifact is not active"
                    )
                # Read only the verified immutable ZIP. A pathname replacement
                # after metadata loading cannot splice new image bytes into an
                # old cached chapter. Sibling images reuse the bounded snapshot.
                with acquire_verified_source_snapshot(
                    epub_path,
                    expected_document_revision=f"sha256:{artifact.source_sha256}",
                    expected_size_bytes=None,
                    expected_mtime_ns=None,
                    max_bytes=2 * 1024 * 1024 * 1024,
                ) as snapshot:
                    data = read_resource_bytes(
                        snapshot.path, selected_resource.normalized_path
                    )
            else:
                data = read_resource_bytes(epub_path, selected_resource.normalized_path)
        except SourceSnapshotSizeLimitError:
            raise
        except SourceRevisionMismatchError as exc:
            raise EpubArtifactConsistencyError(
                "EPUB image source no longer matches its artifact"
            ) from exc
        except (FileNotFoundError, ValueError):
            return None
        content_type = (
            get_resource_media_type(package, selected_resource.normalized_path)
            or mimetypes.guess_type(selected_resource.normalized_path)[0]
            or "image/jpeg"
        )
        return data, content_type

    def _is_image_asset_path(self, path: str, media_type: Optional[str] = None) -> bool:
        content_type = media_type or mimetypes.guess_type(path)[0] or ""
        return content_type.lower().startswith("image/")

    def _classify_content_profile(
        self,
        *,
        sentence_count: int,
        image_count: int,
        fixed_layout: bool = False,
    ) -> str:
        return classify_content_profile(
            sentence_count=sentence_count,
            image_count=image_count,
            fixed_layout=fixed_layout,
        )

    def _is_fixed_layout_package(self, package: Optional[EpubPackage]) -> bool:
        layout = (package.layout if package else None) or ""
        return layout.strip().lower() == "pre-paginated"

    def _build_toc_document_title_map(
        self, package: Optional[EpubPackage]
    ) -> Dict[str, str]:
        if package is None or not package.toc:
            return {}

        candidates: Dict[str, tuple[tuple[int, int, int], str]] = {}

        def add_candidate(path: str, title: str, exact_document_href: bool) -> None:
            clean_title = " ".join(title.split())
            if not path or not clean_title:
                return
            score = self._score_toc_document_title(clean_title, exact_document_href)
            for alias in self._toc_path_aliases(path, package):
                current = candidates.get(alias)
                if current is None or score > current[0]:
                    candidates[alias] = (score, clean_title)

        def visit(items: List[EpubTocItem]) -> None:
            for item in items:
                if item.href:
                    path, separator, _fragment = item.href.partition("#")
                    add_candidate(path, item.title, not separator)
                visit(list(item.children))

        visit(package.toc)
        return {path: title for path, (_score, title) in candidates.items()}

    def _toc_path_aliases(self, path: str, package: EpubPackage) -> set[str]:
        return toc_path_aliases(path, package)

    def _score_toc_document_title(
        self, title: str, exact_document_href: bool
    ) -> tuple[int, int, int]:
        exact_score = 1 if exact_document_href else 0
        lower = title.strip().lower()
        descriptive_score = 0 if re.fullmatch(r"\d+|[ivxlcdm]+", lower) else 1
        if self._is_filename_like_title(lower):
            descriptive_score = 0
        return (exact_score, descriptive_score, len(title))

    def _is_filename_like_title(self, title: str) -> bool:
        return is_filename_like_title(title)

    def _is_generated_title(self, title: str) -> bool:
        return is_generated_title(title)

    def _is_navigation_title(self, title: str) -> bool:
        return is_navigation_title(title)

    def _is_chapter_heading_candidate(self, text: str) -> bool:
        return is_chapter_heading_candidate(text)

    def _is_generated_file_stem(self, stem: str) -> bool:
        return is_generated_file_stem(stem)

    def _select_article_title(
        self,
        extracted_title: Optional[str],
        item_name: str,
        document_path: str,
        toc_titles: Dict[str, str],
    ) -> str:
        title = " ".join((extracted_title or "").split())
        normalized_item_name = item_name.replace("\\", "/")
        normalized_document_path = document_path.replace("\\", "/")
        toc_title = toc_titles.get(normalized_document_path) or toc_titles.get(
            normalized_item_name
        )
        if toc_title and (
            not title
            or self._is_generated_article_title(
                title, normalized_item_name, normalized_document_path
            )
        ):
            return toc_title
        return title or toc_title or normalized_item_name

    def _extract_body_fallback_title(self, soup: BeautifulSoup) -> Optional[str]:
        body = soup.find("body") or soup
        known_section_titles = {
            "contents": "Contents",
            "table of contents": "Contents",
            "copyright": "Copyright",
            "acknowledgments": "Acknowledgments",
            "acknowledgements": "Acknowledgments",
            "references": "References",
            "index": "Index",
        }
        for element in body.find_all(["h1", "h2", "h3", "h4", "p"]):
            text = " ".join(element.get_text(separator=" ").split())
            if not text:
                continue
            lower = text.lower()
            if lower in known_section_titles:
                return known_section_titles[lower]
            if element.name in {"h1", "h2", "h3", "h4"} and 3 <= len(text) <= 120:
                return text
        return None

    def _select_generated_article_fallback_title(
        self,
        title: str,
        item_name: str,
        document_path: str,
        *,
        body_fallback_title: Optional[str],
        image_count: int,
        full_text: str,
    ) -> str:
        if not self._is_generated_article_title(title, item_name, document_path):
            return title
        if body_fallback_title:
            return body_fallback_title
        if image_count > 0 and not full_text.strip():
            return "Cover"
        return title

    def _is_generated_toc_like_document(
        self,
        soup: BeautifulSoup,
        *,
        title: str,
        body_fallback_title: Optional[str],
    ) -> bool:
        heading = (body_fallback_title or title or "").strip().lower()
        if heading not in {
            "contents",
            "table of contents",
            "document outline",
            "toc",
            "目录",
            "目錄",
        }:
            return False

        links = soup.find_all("a")
        if len(links) < 2:
            return False

        body = soup.find("body") or soup
        total_text = " ".join(body.get_text(separator=" ").split())
        if not total_text:
            return False
        link_text = " ".join(
            " ".join(link.get_text(separator=" ").split()) for link in links
        )
        link_chars = len(link_text)
        total_chars = len(total_text)
        non_link_chars = max(
            total_chars - link_chars - len(body_fallback_title or ""), 0
        )
        internal_links = [
            link
            for link in links
            if isinstance(link.get("href"), str)
            and not str(link.get("href")).startswith(("http://", "https://", "mailto:"))
        ]
        return (
            len(internal_links) >= 2
            and link_chars / max(total_chars, 1) >= 0.45
            and non_link_chars < 120
        )

    def _is_generated_article_title(
        self, title: str, item_name: str, document_path: str
    ) -> bool:
        normalized_title = title.strip().replace("\\", "/")
        lower_title = normalized_title.lower()
        if self._is_filename_like_title(lower_title) or self._is_generated_title(
            lower_title
        ):
            return True
        generated_names = {
            item_name,
            document_path,
            posixpath.basename(item_name),
            posixpath.basename(document_path),
        }
        for name in list(generated_names):
            basename = posixpath.basename(str(name or "").replace("\\", "/"))
            stem = re.sub(r"\.(xhtml|html|htm)$", "", basename)
            if stem and self._is_generated_file_stem(stem):
                generated_names.add(stem)
        return lower_title in {name.lower() for name in generated_names if name}

    def _extract_articles(self, package: EpubPackage) -> List[Dict]:
        """Compatibility wrapper returning only completed logical articles."""
        articles, _parse_report = self._extract_articles_with_report(package)
        return articles

    def _extract_articles_with_report(
        self, package: EpubPackage
    ) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
        """Project logical articles from one canonical whole-book artifact."""
        artifact = build_parsed_epub_artifact(
            package,
            read_resource=read_resource_bytes,
        )
        return list(project_artifact_articles(artifact)), dict(artifact.parse_report)

    def _logical_unit_planner(self) -> _LogicalUnitPlanner:
        return _LogicalUnitPlanner(
            extract_structured_blocks=self._extract_structured_blocks,
            get_block_sentence_count=self.get_block_sentence_count,
        )

    def _build_logical_articles(
        self, articles: List[Dict[str, Any]], package: Optional[EpubPackage]
    ) -> List[Dict[str, Any]]:
        """Compatibility wrapper returning only the selected logical units."""
        logical_articles, _parse_report = self._plan_logical_articles(articles, package)
        return logical_articles

    def _plan_logical_articles(
        self, articles: List[Dict[str, Any]], package: Optional[EpubPackage]
    ) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
        return plan_logical_units(
            articles,
            package,
            extract_structured_blocks=self._extract_structured_blocks,
            get_block_sentence_count=self.get_block_sentence_count,
        )

    def _sentence_anchor_digest(self, blocks: List[ContentBlock]) -> str:
        return sentence_anchor_digest(blocks)

    def _v4_sentence_anchor_map(self, blocks: List[ContentBlock]) -> list[int]:
        return v4_sentence_anchor_map(blocks)

    def _make_candidate(
        self,
        strategy: str,
        units: List[Dict[str, Any]],
        package: Optional[EpubPackage],
        *,
        extra_metrics: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        return self._logical_unit_planner()._make_candidate(
            strategy,
            units,
            package,
            extra_metrics=extra_metrics,
        )

    def _candidate_warnings(
        self, strategy: str, metrics: Dict[str, Any], package: Optional[EpubPackage]
    ) -> List[str]:
        return self._logical_unit_planner()._candidate_warnings(
            strategy, metrics, package
        )

    def _score_toc_candidate(self, candidate: Dict[str, Any]) -> float:
        return self._logical_unit_planner()._score_toc_candidate(candidate)

    def _classify_parse_quality(self, report: Dict[str, Any]) -> str:
        return self._logical_unit_planner()._classify_parse_quality(report)

    def _iter_article_resources(
        self, package: EpubPackage
    ) -> List[Tuple[EpubManifestResource, str, Optional[int]]]:
        spine_resources: List[Tuple[EpubManifestResource, str, Optional[int]]] = []
        seen_paths: set[str] = set()
        for index, spine_item in enumerate(package.spine):
            if not spine_item.linear:
                continue
            if not self._is_html_media_type(
                spine_item.media_type, spine_item.normalized_path
            ):
                continue
            resource = package.manifest.get(
                spine_item.item_id
            ) or package.resources_by_path.get(spine_item.normalized_path)
            if resource is None or resource.normalized_path in seen_paths:
                continue
            seen_paths.add(resource.normalized_path)
            document_path = resource.normalized_path
            opf_prefix = f"{package.opf_dir}/" if package.opf_dir else ""
            if opf_prefix and document_path.startswith(opf_prefix):
                document_path = document_path[len(opf_prefix) :]
            spine_resources.append((resource, document_path, index))
        return spine_resources

    def _is_html_media_type(self, media_type: Optional[str], path: str) -> bool:
        if media_type:
            normalized = media_type.lower().split(";", 1)[0].strip()
            if normalized in {"application/xhtml+xml", "text/html", "application/html"}:
                return True
        return path.lower().endswith((".xhtml", ".html", ".htm"))

    def _find_caption(self, img_tag) -> Optional[str]:
        """Try to find a caption near the image."""
        # Look for figcaption in parent figure
        parent = img_tag.find_parent("figure")
        if parent:
            figcaption = parent.find("figcaption")
            if figcaption:
                return figcaption.get_text(strip=True)

        # Look for next sibling that might be a caption
        next_sib = img_tag.find_next_sibling()
        if next_sib and next_sib.name in ["p", "span", "div"]:
            text = next_sib.get_text(strip=True)
            # Only use short text as caption
            if len(text) < 200:
                return text

        return None

    def _is_metadata_text(self, text: str) -> bool:
        """
        Check if text is metadata (date, author, etc.) rather than content.
        """
        # Date patterns: "Dec 19, 2025 12:54 AM", "January 1, 2025", etc.
        date_patterns = [
            r"^[A-Z][a-z]{2,8}\s+\d{1,2},?\s+\d{4}",  # "Dec 19, 2025" or "December 19, 2025"
            r"^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}",  # "12/19/2025"
            r"^\d{1,2}:\d{2}\s*(AM|PM)",  # "12:54 AM"
        ]
        for pattern in date_patterns:
            if re.match(pattern, text, re.IGNORECASE):
                return True

        # Very short text that looks like metadata
        if len(text) < 30:
            # Check if it's mostly a date/time string
            if re.search(r"\d{4}.*\d{1,2}:\d{2}", text):  # Contains year and time
                return True

        return False

    def _extract_element_fragment_id(self, element: Any) -> Optional[str]:
        for attr in ("id", "xml:id", "name"):
            value = element.get(attr) if hasattr(element, "get") else None
            if isinstance(value, str) and value.strip():
                return value.strip()
        return None

    def _extract_descendant_fragment_id(self, element: Any) -> Optional[str]:
        if not hasattr(element, "find_all"):
            return None
        for descendant in element.find_all(True):
            fragment = self._extract_element_fragment_id(descendant)
            if fragment:
                return fragment
        return None

    def _resolve_block_source_fragment(
        self, element: Any, pending_fragment: Optional[str]
    ) -> Optional[str]:
        current = element
        while current is not None and hasattr(current, "name"):
            fragment = self._extract_element_fragment_id(current)
            if fragment:
                return fragment
            if getattr(current, "name", None) == "body":
                break
            current = getattr(current, "parent", None)
        descendant_fragment = self._extract_descendant_fragment_id(element)
        if descendant_fragment:
            return descendant_fragment
        return pending_fragment

    def _has_block_ancestor(self, element: Any, block_element_names: set[str]) -> bool:
        current = getattr(element, "parent", None)
        while current is not None and hasattr(current, "name"):
            name = getattr(current, "name", None)
            if name in block_element_names:
                return True
            if name == "body":
                break
            current = getattr(current, "parent", None)
        return False

    def _is_text_block_element(self, element: Any) -> bool:
        name = getattr(element, "name", None)
        if name == "p":
            return True
        if name not in {"div", "li"}:
            return False
        nested_blocks = element.find_all(
            [
                "h1",
                "h2",
                "h3",
                "h4",
                "p",
                "div",
                "img",
                "image",
                "figure",
                "ul",
                "ol",
                "li",
            ],
            recursive=False,
        )
        return not nested_blocks

    def _get_list_item_metadata(
        self, element: Any
    ) -> Tuple[Optional[ListKind], Optional[int], Optional[int]]:
        list_item = (
            element
            if getattr(element, "name", None) == "li"
            else element.find_parent("li")
        )
        if list_item is None:
            return None, None, None

        list_container = list_item.find_parent(["ol", "ul"])
        if list_container is None:
            return None, None, None

        list_level = max(0, len(list_item.find_parents(["ol", "ul"])) - 1)
        if list_container.name == "ul":
            return ListKind.UNORDERED, list_level, None

        try:
            current_index = int(list_container.get("start", 1))
        except (TypeError, ValueError):
            current_index = 1

        for sibling in list_container.find_all("li", recursive=False):
            explicit_index = sibling.get("value")
            if explicit_index is not None:
                try:
                    current_index = int(explicit_index)
                except (TypeError, ValueError):
                    pass
            if sibling is list_item:
                return ListKind.ORDERED, list_level, current_index
            current_index += 1

        return ListKind.ORDERED, list_level, current_index

    def _extract_structured_blocks(
        self, soup: BeautifulSoup, document_base_path: str = ""
    ) -> List[ContentBlock]:
        """Compatibility projection through the canonical document parser."""
        document_path = posixpath.join(
            document_base_path.replace("\\", "/"),
            "__inline__.xhtml",
        )
        document = parse_epub_document(
            str(soup).encode("utf-8"),
            document_path=document_path,
            spine_index=0,
        )
        return project_rich_blocks(document.blocks)

    def _split_sentences_lenient(self, text: str) -> List[str]:
        """Project exact sentence spans from the canonical sentence policy."""
        return split_epub_sentences(text)

    def _assign_stable_anchors(
        self,
        blocks: List[ContentBlock],
        bundle_id: str,
        progress_unit: str = "sentence",
    ) -> List[ContentBlock]:
        page_index = 0
        for block_index, block in enumerate(blocks):
            block.block_id = f"b{block_index}"
            block.anchor_id = f"{bundle_id}#{block.block_id}"
            if progress_unit == "page" and block.type == BlockType.IMAGE:
                block.page_index = page_index
                page_index += 1
        return blocks

    def _bundle_from_load_result(
        self,
        load_result: EpubLoadResult,
        *,
        file_ref: str,
        requested_filename: str | None,
        chapter_index: int,
    ) -> ContentBundle:
        """Project one article identically for whole and random artifact reads."""

        articles = load_result.articles
        if not articles:
            raise ValueError(f"No valid articles found in {requested_filename}")
        if chapter_index < 0 or chapter_index >= len(articles):
            raise IndexError(
                f"Chapter index {chapter_index} out of range (Total: {len(articles)})"
            )

        article = articles[chapter_index]
        content_profile = article.get(
            "content_profile"
        ) or self._classify_content_profile(
            sentence_count=self.get_block_sentence_count(article),
            image_count=len(article.get("raw_images", [])),
        )
        progress_unit = article.get("progress_unit") or get_article_progress_unit(
            content_profile
        )
        capabilities = self.get_capabilities()
        capabilities.update(build_article_capabilities(content_profile))

        blocks = [block.model_copy(deep=True) for block in article.get("blocks") or []]

        # Construct public identity from the same immutable artifact as the
        # bundle projection, never from a second read of mutable source bytes.
        stable_id = (
            load_result.artifact.source_item_id
            if load_result.artifact is not None
            else article.get("source_item_id")
        )
        if not stable_id:
            stable_id = self.get_book_id(file_ref)
        if not stable_id:
            raise FileNotFoundError(f"Unable to resolve EPUB id: {file_ref}")
        stable_id = str(stable_id)
        bundle_id = self._build_article_source_id(stable_id, chapter_index, articles)
        blocks = self._assign_stable_anchors(blocks, bundle_id, progress_unit)
        toc = self._build_toc_from_load(load_result, stable_id)

        metadata = {
            "filename": load_result.filename,
            "source_item_id": stable_id,
            "chapter_index": chapter_index,
            "total_chapters": len(articles),
            "content_profile": content_profile,
            "progress_unit": progress_unit,
            "toc": toc,
            "capabilities": capabilities,
            "has_stable_anchors": True,
            "anchor_version": 1,
            "artifact_key": (
                load_result.artifact.artifact_key
                if load_result.artifact is not None
                else article.get("artifact_key")
            ),
            "artifact_schema_version": article.get("artifact_schema_version"),
            "parser_schema_version": article.get("parser_schema_version"),
            "document_schema_version": article.get("document_schema_version"),
            "index_schema_version": article.get("index_schema_version"),
        }
        for field in (
            "unit_model_version",
            "href",
            "document_path",
            "spine_index",
            "physical_article_index",
            "toc_href",
            "start_fragment",
            "end_fragment",
            "split_strategy",
            "physical_sentence_start",
            "physical_sentence_end",
            "physical_sentence_count",
            "logical_sentence_start",
            "logical_sentence_end",
            "document_spans",
        ):
            if field in article:
                metadata[field] = article.get(field)

        return ContentBundle(
            id=bundle_id,
            source_type=SourceType.EPUB,
            title=article["title"],
            full_text=article["full_text"],
            blocks=blocks,
            metadata=metadata,
        )

    def project_admitted_article(
        self, load_result: EpubLoadResult, *, chapter_index: int
    ) -> ContentBundle:
        """Pure managed-reader projection; never resolve or reopen source bytes.

        The caller has decoded an exact admitted chapter plus shared navigation.
        Explicit identity prevents the legacy mutable-file fallback in projection.
        """
        article = load_result.articles[chapter_index]
        if not article.get("source_item_id") or not article.get("artifact_key"):
            raise EpubArtifactConsistencyError("Managed EPUB identity is missing")
        return self._bundle_from_load_result(
            load_result,
            file_ref=load_result.filename,
            requested_filename=load_result.filename,
            chapter_index=chapter_index,
        )

    def fetch_sync(
        self, filename: Optional[str] = None, **kwargs: Any
    ) -> ContentBundle:
        """Fetch one logical EPUB chapter through the active artifact key."""

        filename = filename or kwargs.get("filename")
        chapter_index = kwargs.get("chapter_index", 0)
        source_item_id = kwargs.get("source_item_id")
        raw_expected_artifact_key = kwargs.get("expected_artifact_key")
        expected_artifact_key = (
            str(raw_expected_artifact_key) if raw_expected_artifact_key else None
        )
        file_ref = source_item_id or filename
        if not file_ref:
            raise ValueError("filename or source_item_id is required")

        load_result: EpubLoadResult | None = None
        if expected_artifact_key:
            load_result = self._load_access_epub(
                file_ref,
                expected_artifact_key=expected_artifact_key,
                chapter_index=chapter_index,
            )
        if load_result is None:
            legacy_result = self._load_epub(
                file_ref,
                expected_artifact_key=expected_artifact_key,
            )
            if not isinstance(legacy_result, EpubLoadResult):
                raise FileNotFoundError(f"EPUB file not found: {file_ref}")
            load_result = legacy_result

        projection_started = time.perf_counter()
        bundle = self._bundle_from_load_result(
            load_result,
            file_ref=str(file_ref),
            requested_filename=filename,
            chapter_index=chapter_index,
        )
        bundle_projection_ms = (time.perf_counter() - projection_started) * 1000
        if load_result.access_metrics is not None:
            metrics = load_result.access_metrics
            provider_access_ms = float(metrics.get("provider_access_ms") or 0)
            logger.info(
                "EPUB indexed access artifact_key=%s unit_index=%s "
                "access_hit=true access_fallback_reason=none "
                "source_identity_ms=%.3f gzip_identity_ms=%.3f "
                "seek_index_import_ms=%.3f pread_ms=%.3f "
                "fragment_decode_ms=%.3f access_total_ms=%.3f "
                "bundle_projection_ms=%.3f fragment_bytes=%s "
                "provider_access_ms=%.3f provider_total_ms=%.3f",
                expected_artifact_key,
                chapter_index,
                float(metrics.get("source_identity_ms") or 0),
                float(metrics.get("gzip_identity_ms") or 0),
                float(metrics.get("seek_index_import_ms") or 0),
                float(metrics.get("pread_ms") or 0),
                float(metrics.get("fragment_decode_ms") or 0),
                float(metrics.get("access_total_ms") or 0),
                bundle_projection_ms,
                int(metrics.get("fragment_bytes") or 0),
                provider_access_ms,
                provider_access_ms + bundle_projection_ms,
            )
        return bundle

    async def fetch(
        self, filename: Optional[str] = None, **kwargs: Any
    ) -> ContentBundle:
        return await run_in_threadpool(self.fetch_sync, filename, **kwargs)
