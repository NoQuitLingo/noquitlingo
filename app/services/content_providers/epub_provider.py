import copy
import hashlib
import logging
import mimetypes
import os
import posixpath
import re
import threading
import weakref
from dataclasses import dataclass
from pathlib import Path
from types import MappingProxyType
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple
from urllib.parse import unquote

from bs4 import BeautifulSoup
from cachetools import TTLCache
from fastapi.concurrency import run_in_threadpool

from app.models.content.content_schemas import (
    ContentBundle,
    ContentBlock,
    BlockType,
    ListKind,
    SourceType,
)
from app.services.content.core.resource_paths import content_paths
from app.services.content_providers.base import BaseContentProvider
from app.services.content_providers.epub.asset_service import (
    get_resource_media_type,
    read_resource_bytes,
    resolve_document_href,
)
from app.services.content_providers.epub.package_reader import read_epub_package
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


@dataclass(frozen=True)
class EpubLoadResult:
    """Complete, immutable-by-convention result for one EPUB file version."""

    filename: str
    package: EpubPackage
    articles: Tuple[Dict[str, Any], ...]
    parse_report: Mapping[str, Any]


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


def _epub_cache_key(filename: str, epub_dir: Path) -> Optional[Tuple[str, int, int]]:
    try:
        filepath = _cache_filepath(filename, epub_dir)
        mtime_ns, size = _file_version(filepath)
    except OSError:
        return None
    return _normalized_resolved_path(filepath), mtime_ns, size


def _get_singleflight_lock(*key: Any) -> threading.Lock:
    with _cache_lock:
        return _singleflight_locks.setdefault(tuple(key), threading.Lock())


def _get_cached_epub(filename: str, epub_dir: Path) -> Optional[Any]:
    """Read a complete cached result for the current resolved file version."""
    key = _epub_cache_key(filename, epub_dir)
    if key is None:
        return None
    with _cache_lock:
        return _epub_cache.get(key)


def _publish_cached_epub(key: Tuple[str, int, int], data: Any) -> None:
    with _cache_lock:
        _epub_cache[key] = data


def _set_cached_epub(filename: str, data: Any, epub_dir: Path) -> None:
    """Atomically publish one complete result for the current file version."""
    key = _epub_cache_key(filename, epub_dir)
    if key is not None:
        _publish_cached_epub(key, data)


def _read_versioned_cache(
    cache: Dict[str, Tuple[Tuple[int, int], Any]],
    resolved: str,
    version: Tuple[int, int],
) -> Optional[Any]:
    with _cache_lock:
        cached = cache.get(resolved)
        return cached[1] if cached and cached[0] == version else None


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

    # Default EPUB directory for tests that construct the class without settings.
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

    def __init__(self):
        self.EPUB_DIR = content_paths.downloaded_reading
        self.LOCAL_CACHE_EPUB_DIR = content_paths.converted_epub_cache

    def _iter_epub_roots(self) -> List[tuple[Path, str]]:
        roots: List[tuple[Path, str]] = []
        roots.append((self.EPUB_DIR, ""))
        if self.LOCAL_CACHE_EPUB_DIR.resolve() != self.EPUB_DIR.resolve():
            roots.append((self.LOCAL_CACHE_EPUB_DIR, "local-cache/"))
        return roots

    def _resolve_scoped_filepath(
        self, filename: str
    ) -> Optional[tuple[Path, Path, str]]:
        if filename.startswith("local-cache/"):
            relative = filename[len("local-cache/") :]
            base = self.LOCAL_CACHE_EPUB_DIR
            prefix = "local-cache/"
        else:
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
        if not href:
            return None, None
        path, separator, fragment = href.partition("#")
        return path or None, fragment if separator else None

    def _iter_toc_items(self, items: List[EpubTocItem]) -> List[EpubTocItem]:
        flattened: List[EpubTocItem] = []
        for item in items:
            flattened.append(item)
            flattened.extend(self._iter_toc_items(list(item.children)))
        return flattened

    def _same_epub_path(
        self, path: Optional[str], document_path: str, package: Optional[EpubPackage]
    ) -> bool:
        if not path or not package:
            return False
        normalized = posixpath.normpath(path.replace("\\", "/"))
        return normalized in self._toc_path_aliases(document_path, package)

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
        if "block_sentence_count" in article:
            return article["block_sentence_count"]

        raw_html = article.get("raw_html", "")
        if not raw_html:
            return len(self._split_sentences_lenient(article.get("full_text", "")))

        soup = BeautifulSoup(raw_html, "lxml-xml")
        blocks = self._extract_structured_blocks(
            soup, document_base_path=article.get("document_base_path", "")
        )

        sentence_count = 0
        for block in blocks:
            if block.type.value == "paragraph" and block.sentences:
                sentence_count += len(block.sentences)

        return sentence_count

    def split_sentences(self, text: str) -> List[str]:
        """Public sentence splitter used by routers/services."""
        return self._split_sentences_lenient(text)

    def _load_epub(self, filename_or_id: str) -> EpubLoadResult | bool:
        """Load one complete EPUB result without publishing partial state."""
        filename = self.resolve_filename(filename_or_id)
        if not filename:
            return False

        scoped = self._resolve_scoped_filepath(filename)
        if not scoped:
            return False
        base_dir, filepath, _ = scoped

        for _attempt in range(3):
            cache_key = _epub_cache_key(filename, base_dir)
            if cache_key is None:
                return False

            cached = _get_cached_epub(filename, base_dir)
            if isinstance(cached, EpubLoadResult):
                return cached

            flight = _get_singleflight_lock("epub-load", *cache_key)
            with flight:
                cached = _get_cached_epub(filename, base_dir)
                if isinstance(cached, EpubLoadResult):
                    return cached

                try:
                    package = read_epub_package(filepath)
                    articles, parse_report = self._extract_articles_with_report(package)
                    load_result = EpubLoadResult(
                        filename=filename,
                        package=package,
                        articles=tuple(articles),
                        parse_report=MappingProxyType(copy.deepcopy(parse_report)),
                    )
                except Exception:
                    logger.exception("Error loading EPUB %s", filename)
                    return False

                # Never bind bytes parsed from one version to another version's
                # cache identity if the file changes during parsing.
                if _epub_cache_key(filename, base_dir) != cache_key:
                    continue
                if parse_report.get("quality_status") == "failed":
                    # Return the completed diagnostic result to this caller, but
                    # let a same-file retry recover from transient parse failures.
                    return load_result
                _publish_cached_epub(cache_key, load_result)
                return load_result

        logger.warning("EPUB changed repeatedly while loading: %s", filename)
        return False

    def get_image(
        self, filename_or_id: str, image_path: str
    ) -> Optional[Tuple[bytes, str]]:
        """
        Get image binary data and content type.

        Args:
            filename: EPUB filename
            image_path: Path to image within EPUB

        Returns:
            Tuple of (bytes, content_type) or None if not found
        """
        load_result = self._load_epub(filename_or_id)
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
        if (
            epub_path
            and exact_resource is not None
            and self._is_image_asset_path(
                exact_resource.normalized_path, exact_resource.media_type
            )
        ):
            try:
                data = read_resource_bytes(epub_path, exact_resource.normalized_path)
            except (FileNotFoundError, ValueError):
                data = None
            if data is not None:
                content_type = (
                    get_resource_media_type(package, exact_resource.normalized_path)
                    or mimetypes.guess_type(exact_resource.normalized_path)[0]
                    or "image/jpeg"
                )
                return (data, content_type)
        if exact_resource is not None:
            return None

        if epub_path:
            target_basename = posixpath.basename(normalized_path)
            matches = [
                resource
                for resource in package.resources_by_path.values()
                if posixpath.basename(resource.normalized_path) == target_basename
                and self._is_image_asset_path(
                    resource.normalized_path, resource.media_type
                )
            ]
            if len(matches) == 1:
                matched_resource = matches[0]
                try:
                    data = read_resource_bytes(
                        epub_path, matched_resource.normalized_path
                    )
                except (FileNotFoundError, ValueError):
                    data = None
                if data is not None:
                    content_type = (
                        get_resource_media_type(
                            package, matched_resource.normalized_path
                        )
                        or mimetypes.guess_type(matched_resource.normalized_path)[0]
                        or "image/jpeg"
                    )
                    return (data, content_type)
            elif len(matches) > 1:
                return None

        return None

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
        if fixed_layout:
            return "fixed_layout"
        if sentence_count >= 3:
            return "prose"
        if image_count > 0:
            return "image_pages"
        return "mixed"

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
        normalized = posixpath.normpath(path.replace("\\", "/"))
        aliases = {normalized}
        opf_dir = (package.opf_dir or "").strip("/")
        if opf_dir:
            prefix = f"{opf_dir}/"
            if normalized.startswith(prefix):
                aliases.add(normalized[len(prefix) :])
            else:
                aliases.add(posixpath.normpath(posixpath.join(opf_dir, normalized)))
        return aliases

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
        normalized = " ".join(str(title or "").strip().replace("\\", "/").split())
        if not normalized:
            return False
        lower = normalized.lower()
        basename = posixpath.basename(lower)
        if re.fullmatch(r".+\.(xhtml|html|htm)", lower):
            return True
        filename_patterns = (
            r"index_split_\d+\.(xhtml|html|htm)",
            r"part\d+\.(xhtml|html|htm)",
            r"toc\d*\.(xhtml|html|htm)",
            r"copyright[-_\d]*\.(xhtml|html|htm)",
        )
        return any(re.fullmatch(pattern, basename) for pattern in filename_patterns)

    def _is_generated_title(self, title: str) -> bool:
        normalized = " ".join(str(title or "").strip().split())
        if not normalized:
            return False
        lower = normalized.lower().replace("\\", "/")
        exact_titles = {
            "cover",
            "cover page",
            "contents",
            "content",
            "table of contents",
            "document outline",
            "toc",
            "title page",
            "copyright",
            "copyright page",
            "目录",
            "目錄",
            "封面",
            "书名页",
            "書名頁",
            "版权信息",
            "版權信息",
            "版权页",
            "版權頁",
            "优质app推荐",
            "优质App推荐".lower(),
        }
        if lower in exact_titles:
            return True
        if re.fullmatch(r"[a-z]*[._-]?\d{4}[._-]\d{2}[._-]\d{2}", lower):
            return True
        generated_markers = (
            "signup_front",
            "signup_back",
            "ss_us_adult_signup",
            "adult_signup",
        )
        return any(marker in lower for marker in generated_markers)

    def _is_navigation_title(self, title: str) -> bool:
        normalized = " ".join(str(title or "").strip().split()).lower()
        return normalized in {
            "start",
            "begin",
            "beginning",
            "home",
            "next",
            "previous",
            "prev",
            "back",
            "nav",
            "navigation",
            "开始",
            "開始",
            "上一页",
            "下一页",
            "返回",
        }

    def _is_chapter_heading_candidate(self, text: str) -> bool:
        normalized = " ".join(str(text or "").strip().split())
        if not normalized or len(normalized) > 120:
            return False
        if self._is_filename_like_title(normalized):
            return False
        if self._is_generated_title(normalized) or self._is_navigation_title(
            normalized
        ):
            return False
        lower = normalized.lower().rstrip(":：")
        if re.fullmatch(
            r"(?:chapter|chap\.?|part|book|section)\s+([0-9]{1,4}|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)",
            lower,
        ):
            return True
        if re.fullmatch(
            r"第[0-9一二三四五六七八九十百千万零〇两]+[章节回部篇卷]", normalized
        ):
            return True
        if re.fullmatch(r"[0-9]{1,3}", normalized):
            return True
        return False

    def _has_generated_path_marker(self, article: Dict[str, Any]) -> bool:
        path_values = {
            str(article.get("source_file_title") or ""),
            str(article.get("source_id") or ""),
            str(article.get("document_path") or ""),
            str(article.get("href") or ""),
        }
        combined = " ".join(path_values).lower().replace("\\", "/")
        return any(
            marker in combined
            for marker in (
                "signup_front",
                "signup_back",
                "ss_us_adult_signup",
                "adult_signup",
                "cover.xhtml",
                "cover.html",
            )
        )

    def _title_matches_source_file_stem(
        self, title: str, item_name: str, document_path: str
    ) -> bool:
        normalized_title = " ".join(str(title or "").strip().split()).lower()
        if not normalized_title:
            return False
        for path in {
            item_name,
            document_path,
            posixpath.basename(item_name),
            posixpath.basename(document_path),
        }:
            normalized_path = str(path or "").replace("\\", "/").strip().lower()
            if not normalized_path:
                continue
            basename = posixpath.basename(normalized_path)
            stem = re.sub(r"\.(xhtml|html|htm)$", "", basename)
            if stem and normalized_title == stem and self._is_generated_file_stem(stem):
                return True
        return False

    def _is_generated_file_stem(self, stem: str) -> bool:
        normalized = str(stem or "").strip().lower()
        if not normalized:
            return False
        if re.search(r"\d{4}[._-]\d{2}[._-]\d{2}", normalized):
            return True
        return bool(
            re.fullmatch(
                r"(index_split_\d+|part\d+|toc\d*|titlepage|cover|contents|copyright[-_\d]*)",
                normalized,
            )
        )

    def _is_front_matter_unit(self, article: Dict[str, Any]) -> bool:
        title = str(article.get("title") or "")
        sentence_count = self.get_block_sentence_count(article)
        content_profile = str(article.get("content_profile") or "")
        if article.get("is_toc"):
            return True
        if self._has_generated_path_marker(article):
            return True
        if self._title_matches_source_file_stem(
            title,
            str(article.get("source_id") or ""),
            str(article.get("document_path") or ""),
        ):
            return True
        if self._is_generated_title(title):
            if title.strip().lower() == "cover":
                return (
                    content_profile in {"image_pages", "mixed", "fixed_layout"}
                    or sentence_count <= 1
                )
            return True
        return False

    def _first_meaningful_short_body_line(
        self, article: Dict[str, Any]
    ) -> Optional[str]:
        blocks = article.get("blocks")
        if not blocks and article.get("raw_html"):
            soup = BeautifulSoup(str(article.get("raw_html") or ""), "lxml-xml")
            blocks = self._extract_structured_blocks(
                soup, document_base_path=str(article.get("document_base_path") or "")
            )
        for block in blocks or []:
            text = " ".join(str(getattr(block, "text", "") or "").split())
            if not text and isinstance(block, dict):
                text = " ".join(str(block.get("text") or "").split())
            if not text or len(text) > 120:
                continue
            if self._is_filename_like_title(text) or self._is_generated_title(text):
                continue
            if self._is_navigation_title(text):
                continue
            return text
        return None

    def _select_visible_unit_title(
        self,
        article: Dict[str, Any],
        index: int,
        *,
        preferred_title: Optional[str] = None,
    ) -> str:
        candidates = [
            preferred_title,
            article.get("heading_title"),
            article.get("title"),
            self._first_meaningful_short_body_line(article),
        ]
        for candidate in candidates:
            title = " ".join(str(candidate or "").split())
            if not title:
                continue
            if self._is_filename_like_title(title):
                continue
            if self._is_generated_title(title):
                continue
            if self._is_navigation_title(title):
                continue
            return title
        return f"Chapter {index + 1}"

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
        """Extract articles and their parse report as one complete result."""
        articles: List[Dict[str, Any]] = []
        fixed_layout = self._is_fixed_layout_package(package)
        toc_document_titles = self._build_toc_document_title_map(package)
        for resource, document_path, spine_index in self._iter_article_resources(
            package
        ):
            try:
                content = read_resource_bytes(
                    package.epub_path, resource.normalized_path
                )
                soup = BeautifulSoup(content, "xml")

                # Get title
                title_elem = soup.find(["h1", "h2", "h3", "title"])
                raw_title = title_elem.get_text(strip=True) if title_elem else None
                item_name = resource.normalized_path.replace("\\", "/")
                title = self._select_article_title(
                    raw_title,
                    item_name,
                    document_path,
                    toc_document_titles,
                )
                body_fallback_title = self._extract_body_fallback_title(soup)

                # Determine if it's a TOC page (before cleanup)
                is_toc = bool(
                    soup.find(class_="calibre_feed_list")
                ) or self._is_generated_toc_like_document(
                    soup,
                    title=title,
                    body_fallback_title=body_fallback_title,
                )

                # Cleanup scripts/styles
                for script in soup(["script", "style"]):
                    script.decompose()

                # Cleanup Calibre generated navigation
                for nav in soup.find_all(
                    class_=["calibre_navbar", "calibre_nav", "calibre_feed_list"]
                ):
                    nav.decompose()

                # Extract images with their context (before removing them for text extraction)
                images = []
                document_base_path = posixpath.dirname(document_path)
                for img in soup.find_all(["img", "image"]):
                    src = img.get("src") or img.get("xlink:href") or img.get("href")
                    if src:
                        try:
                            resolved_src = resolve_document_href(
                                document_base_path, src
                            )
                        except ValueError:
                            continue

                        images.append(
                            {
                                "path": resolved_src,
                                "alt": img.get("alt", ""),
                                "caption": self._find_caption(img),
                            }
                        )

                # Precompute block-based sentence count for consistency with article content
                blocks = self._extract_structured_blocks(
                    soup, document_base_path=document_base_path
                )
                image_count = sum(1 for block in blocks if block.type.value == "image")
                preview_sentence = next(
                    (
                        block.sentences[0]
                        for block in blocks
                        if block.type.value == "paragraph" and block.sentences
                    ),
                    None,
                )

                # Get text content
                content_root = soup.find("body") or soup
                text = content_root.get_text(separator=" ", strip=True)
                title = self._select_generated_article_fallback_title(
                    title,
                    item_name,
                    document_path,
                    body_fallback_title=body_fallback_title,
                    image_count=image_count,
                    full_text=text,
                )

                block_sentence_count = sum(
                    len(block.sentences)
                    for block in blocks
                    if block.type.value == "paragraph" and block.sentences
                )
                sentence_anchor_digest = self._sentence_anchor_digest(blocks)
                previous_sentence_anchor_map = self._v4_sentence_anchor_map(blocks)
                content_profile = self._classify_content_profile(
                    sentence_count=block_sentence_count,
                    image_count=image_count,
                    fixed_layout=fixed_layout,
                )

                # Skip short/empty prose while preserving non-sentence units.
                if len(text) < 100 and content_profile not in {
                    "image_pages",
                    "fixed_layout",
                }:
                    continue

                articles.append(
                    {
                        "title": title,
                        "full_text": text,
                        "source_id": document_path,
                        "raw_images": images,
                        "raw_html": str(soup),  # Store for structured parsing
                        "is_toc": is_toc,
                        "block_sentence_count": block_sentence_count,  # Cached for performance
                        "sentence_anchor_digest": sentence_anchor_digest,
                        "previous_unit_model_version": 4,
                        "previous_sentence_anchor_map": previous_sentence_anchor_map,
                        "preview_sentence": preview_sentence,
                        "document_path": document_path,
                        "document_base_path": posixpath.dirname(document_path),
                        "spine_index": spine_index,
                        "physical_article_index": len(articles),
                        "content_profile": content_profile,
                        "progress_unit": get_article_progress_unit(content_profile),
                    }
                )
            except Exception:
                continue
        return self._plan_logical_articles(articles, package)

    def _build_logical_articles(
        self, articles: List[Dict[str, Any]], package: Optional[EpubPackage]
    ) -> List[Dict[str, Any]]:
        """Compatibility wrapper returning only the selected logical units."""
        logical_articles, _parse_report = self._plan_logical_articles(articles, package)
        return logical_articles

    def _plan_logical_articles(
        self, articles: List[Dict[str, Any]], package: Optional[EpubPackage]
    ) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
        candidates = [
            candidate
            for candidate in (
                self._build_toc_spine_candidate(articles, package),
                self._build_toc_fragment_candidate(articles, package),
                self._build_heading_fallback_candidate(articles, package),
                self._build_spine_fallback_candidate(articles, package),
            )
            if candidate is not None and candidate.get("units")
        ]
        if not candidates:
            report = self._build_parse_report(
                {
                    "strategy": "none",
                    "units": [],
                    "metrics": {"unit_count": 0, "useful_unit_count": 0},
                    "warnings": ["collapsed_units"],
                    "score": -999,
                },
                package,
            )
            return [], report

        selected = self._select_logical_candidate(candidates)
        report = self._build_parse_report(selected, package)
        if report.get("quality_status") == "failed":
            return [], report

        logical_articles = [dict(article) for article in selected.get("units", [])]
        for index, article in enumerate(logical_articles):
            article["title"] = self._select_visible_unit_title(article, index)
            article["logical_unit_index"] = index
            article["parse_quality_status"] = report.get("quality_status")
            article["parse_report"] = report
            article["fallback_strategy"] = selected.get("strategy")
            if (
                self._degraded_parse_requires_mixed_profile(report)
                and article.get("content_profile") == "prose"
            ):
                article["content_profile"] = "mixed"
                article["progress_unit"] = get_article_progress_unit("mixed")
            article["unit_model_version"] = EPUB_UNIT_MODEL_VERSION
        return logical_articles, report

    def _build_toc_spine_candidate(
        self, articles: List[Dict[str, Any]], package: Optional[EpubPackage]
    ) -> Optional[Dict[str, Any]]:
        """Merge Calibre continuation files into official TOC-sized units."""
        if package is None or not package.toc:
            return None

        anchors: list[tuple[int, EpubTocItem, Optional[str]]] = []
        for item in self._iter_toc_items(list(package.toc)):
            path, fragment = self._split_toc_href(item.href)
            if not path:
                continue
            article_index = next(
                (
                    index
                    for index, article in enumerate(articles)
                    if self._same_epub_path(
                        path, str(article.get("document_path") or ""), package
                    )
                ),
                None,
            )
            if article_index is None:
                continue
            same_document = [anchor for anchor in anchors if anchor[0] == article_index]
            if same_document:
                if any(
                    existing_fragment != fragment
                    for _, _, existing_fragment in same_document
                ):
                    return None
                continue
            anchors.append((article_index, item, fragment))

        anchors.sort(key=lambda value: value[0])
        if len(anchors) < 2:
            return None

        units: list[Dict[str, Any]] = []
        for position, (start_index, toc_item, fragment) in enumerate(anchors):
            end_index = (
                anchors[position + 1][0]
                if position + 1 < len(anchors)
                else len(articles)
            )
            source_articles = articles[start_index:end_index]
            if source_articles:
                units.append(
                    self._merge_article_units(source_articles, toc_item, fragment)
                )
        if len(units) < 2:
            return None
        return self._make_candidate("toc_spine_range", units, package)

    def _article_blocks(self, article: Dict[str, Any]) -> List[ContentBlock]:
        if article.get("blocks"):
            return [block.model_copy(deep=True) for block in article["blocks"]]
        raw_html = str(article.get("raw_html") or "")
        if not raw_html:
            return []
        return self._extract_structured_blocks(
            BeautifulSoup(raw_html, "lxml-xml"),
            document_base_path=str(article.get("document_base_path") or ""),
        )

    def _sentence_anchor_digest(self, blocks: List[ContentBlock]) -> str:
        digest = hashlib.sha256()
        for block in blocks:
            if block.type != BlockType.PARAGRAPH:
                continue
            for sentence in block.sentences or []:
                encoded = str(sentence).strip().encode("utf-8")
                digest.update(len(encoded).to_bytes(8, "big"))
                digest.update(encoded)
        return digest.hexdigest()

    def _v4_sentence_anchor_map(self, blocks: List[ContentBlock]) -> list[int]:
        """Map stale v4 sentence ordinals to v5 after list-item recovery."""

        anchor_map: list[int] = []
        current_sentence_index = 0
        for block_index, block in enumerate(blocks):
            sentence_count = (
                len(block.sentences or []) if block.type == BlockType.PARAGRAPH else 0
            )
            was_v4_subtitle = (
                sentence_count > 0
                and block.list_kind is not None
                and block_index < 3
                and len(str(block.text or "")) < 100
                and not str(block.text or "").endswith(".")
            )
            if not was_v4_subtitle:
                anchor_map.extend(
                    range(
                        current_sentence_index,
                        current_sentence_index + sentence_count,
                    )
                )
            current_sentence_index += sentence_count
        return anchor_map

    def _merge_article_units(
        self,
        source_articles: List[Dict[str, Any]],
        toc_item: EpubTocItem,
        fragment: Optional[str],
    ) -> Dict[str, Any]:
        blocks: list[ContentBlock] = []
        document_spans: list[dict[str, Any]] = []
        sentence_offset = 0
        for article in source_articles:
            article_blocks = self._article_blocks(article)
            blocks.extend(article_blocks)
            sentence_count = sum(
                len(block.sentences or [])
                for block in article_blocks
                if block.type == BlockType.PARAGRAPH
            )
            document_spans.append(
                {
                    "document_path": article.get("document_path"),
                    "physical_start": int(article.get("physical_sentence_start") or 0),
                    "physical_end": int(
                        article.get("physical_sentence_end") or sentence_count
                    ),
                    "logical_start": sentence_offset,
                    "logical_end": sentence_offset + sentence_count,
                    "sentence_anchor_digest": article.get("sentence_anchor_digest")
                    or self._sentence_anchor_digest(article_blocks),
                    "previous_unit_model_version": int(
                        article.get("previous_unit_model_version") or 4
                    ),
                    "previous_sentence_anchor_map": list(
                        article.get("previous_sentence_anchor_map")
                        or self._v4_sentence_anchor_map(article_blocks)
                    ),
                }
            )
            sentence_offset += sentence_count

        first = source_articles[0]
        document_path = str(first.get("document_path") or "")
        raw_images = [
            {"path": block.image_path, "alt": block.alt or "", "caption": block.caption}
            for block in blocks
            if block.type == BlockType.IMAGE and block.image_path
        ]
        content_profile = self._classify_content_profile(
            sentence_count=sentence_offset,
            image_count=len(raw_images),
            fixed_layout=any(
                article.get("content_profile") == "fixed_layout"
                for article in source_articles
            ),
        )
        return {
            **first,
            "title": toc_item.title,
            "full_text": " ".join(
                str(block.text or "").strip()
                for block in blocks
                if str(block.text or "").strip()
            ),
            "raw_html": "",
            "blocks": blocks,
            "raw_images": raw_images,
            "is_toc": False,
            "block_sentence_count": sentence_offset,
            "sentence_anchor_digest": self._sentence_anchor_digest(blocks),
            "previous_unit_model_version": 4,
            "previous_sentence_anchor_map": [],
            "preview_sentence": next(
                (
                    block.sentences[0]
                    for block in blocks
                    if block.type == BlockType.PARAGRAPH and block.sentences
                ),
                None,
            ),
            "content_profile": content_profile,
            "progress_unit": get_article_progress_unit(content_profile),
            "href": f"{document_path}#{fragment}" if fragment else document_path,
            "toc_href": toc_item.href,
            "start_fragment": fragment,
            "end_fragment": None,
            "split_strategy": "toc_spine_range",
            "document_spans": document_spans,
            "physical_sentence_start": 0,
            "physical_sentence_end": sentence_offset,
            "physical_sentence_count": sentence_offset,
            "logical_sentence_start": 0,
            "logical_sentence_end": sentence_offset,
        }

    def _candidate_sort_key(self, candidate: Dict[str, Any]) -> tuple[float, int]:
        strategy_priority = {
            "toc_spine_range": 4,
            "toc_fragment": 3,
            "heading_fallback": 2,
            "spine_fallback": 1,
            "none": 0,
        }
        return (
            float(candidate.get("score") or 0),
            strategy_priority.get(str(candidate.get("strategy") or ""), 0),
        )

    def _select_logical_candidate(
        self, candidates: List[Dict[str, Any]]
    ) -> Dict[str, Any]:
        selected = max(candidates, key=self._candidate_sort_key)
        if selected.get("strategy") != "heading_fallback":
            return selected

        toc_candidates = [
            candidate
            for candidate in candidates
            if candidate.get("strategy") == "toc_fragment"
        ]
        if not toc_candidates:
            return selected
        toc_candidate = max(toc_candidates, key=self._candidate_sort_key)
        if self._toc_candidate_has_dominant_coverage(
            toc_candidate=toc_candidate,
            selected_candidate=selected,
            candidates=candidates,
        ):
            return toc_candidate
        return selected

    def _toc_candidate_has_dominant_coverage(
        self,
        *,
        toc_candidate: Dict[str, Any],
        selected_candidate: Dict[str, Any],
        candidates: List[Dict[str, Any]],
    ) -> bool:
        toc_metrics = dict(toc_candidate.get("metrics") or {})
        selected_metrics = dict(selected_candidate.get("metrics") or {})
        toc_warnings = set(toc_candidate.get("warnings") or [])
        if toc_warnings.intersection(
            {"low_fragment_match_rate", "weak_toc", "collapsed_units"}
        ):
            return False
        if float(toc_metrics.get("fragment_match_rate") or 0) < 0.65:
            return False
        if int(toc_metrics.get("useful_unit_count") or 0) < 3:
            return False

        toc_sentences = int(toc_metrics.get("total_sentence_count") or 0)
        selected_sentences = int(selected_metrics.get("total_sentence_count") or 0)
        max_sentences = max(
            (
                int(
                    dict(candidate.get("metrics") or {}).get("total_sentence_count")
                    or 0
                )
                for candidate in candidates
            ),
            default=0,
        )
        if max_sentences <= 0:
            return False
        return bool(
            toc_sentences / max_sentences >= 0.70
            and selected_sentences / max_sentences < 0.50
            and toc_sentences >= selected_sentences * 1.5
        )

    def _build_toc_fragment_candidate(
        self, articles: List[Dict[str, Any]], package: Optional[EpubPackage]
    ) -> Optional[Dict[str, Any]]:
        if package is None or not package.toc:
            return None
        units: List[Dict[str, Any]] = []
        total_fragments = 0
        matched_fragments = 0
        for item in self._iter_toc_items(list(package.toc)):
            _path, fragment = self._split_toc_href(item.href)
            if fragment:
                total_fragments += 1
        for article in articles:
            if article.get("is_toc") or self._is_front_matter_unit(article):
                continue
            split_articles = self._split_article_by_toc_fragments(article, package)
            matched_fragments += len(split_articles)
            units.extend(split_articles)
        if not units:
            return None
        return self._make_candidate(
            "toc_fragment",
            units,
            package,
            extra_metrics={
                "toc_fragment_count": total_fragments,
                "matched_fragment_count": matched_fragments,
                "fragment_match_rate": matched_fragments / max(total_fragments, 1),
            },
        )

    def _build_heading_fallback_candidate(
        self, articles: List[Dict[str, Any]], package: Optional[EpubPackage]
    ) -> Optional[Dict[str, Any]]:
        units: List[Dict[str, Any]] = []
        for article in articles:
            if article.get("is_toc") or self._is_front_matter_unit(article):
                continue
            units.extend(self._split_article_by_headings(article))
        if len(units) < 2:
            return None
        return self._make_candidate("heading_fallback", units, package)

    def _build_spine_fallback_candidate(
        self, articles: List[Dict[str, Any]], package: Optional[EpubPackage]
    ) -> Optional[Dict[str, Any]]:
        units: List[Dict[str, Any]] = []
        for article in articles:
            if article.get("is_toc"):
                continue
            units.append(self._build_spine_unit(article))
        if not units:
            return None
        return self._make_candidate("spine_fallback", units, package)

    def _build_spine_unit(self, article: Dict[str, Any]) -> Dict[str, Any]:
        retained = dict(article)
        sentence_count = self.get_block_sentence_count(retained)
        title = str(retained.get("title") or "")
        if self._is_filename_like_title(title):
            retained.setdefault("source_file_title", title)
        retained.update(
            {
                "href": retained.get("document_path"),
                "split_strategy": "spine",
                "unit_model_version": EPUB_UNIT_MODEL_VERSION,
                "physical_sentence_start": 0,
                "physical_sentence_end": sentence_count,
                "physical_sentence_count": sentence_count,
                "logical_sentence_start": 0,
                "logical_sentence_end": sentence_count,
            }
        )
        return retained

    def _make_candidate(
        self,
        strategy: str,
        units: List[Dict[str, Any]],
        package: Optional[EpubPackage],
        *,
        extra_metrics: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        filtered_units: List[Dict[str, Any]] = []
        dropped_generated_units = 0
        raw_filename_title_count = 0
        for unit in units:
            copied = dict(unit)
            raw_title = str(copied.get("title") or "")
            raw_filename_like = self._is_filename_like_title(raw_title)
            if raw_filename_like:
                copied.setdefault("source_file_title", raw_title)
            if self._is_front_matter_unit(copied):
                if raw_filename_like:
                    raw_filename_title_count += 1
                dropped_generated_units += 1
                continue
            filtered_units.append(copied)

        metrics = self._candidate_metrics(
            filtered_units,
            raw_filename_title_count=raw_filename_title_count,
            dropped_generated_units=dropped_generated_units,
        )
        metrics.update(extra_metrics or {})
        warnings = self._candidate_warnings(strategy, metrics, package)
        candidate = {
            "strategy": strategy,
            "units": filtered_units,
            "metrics": metrics,
            "warnings": warnings,
        }
        candidate["score"] = self._score_toc_candidate(candidate)
        return candidate

    def _candidate_metrics(
        self,
        units: List[Dict[str, Any]],
        *,
        raw_filename_title_count: int,
        dropped_generated_units: int,
    ) -> Dict[str, Any]:
        sentence_counts = [self.get_block_sentence_count(unit) for unit in units]
        raw_titles = [str(unit.get("title") or "") for unit in units]
        visible_titles = [
            self._select_visible_unit_title(unit, index)
            for index, unit in enumerate(units)
        ]
        normalized_titles = [
            " ".join(title.split()).lower() for title in visible_titles
        ]
        duplicate_title_ratio = 0.0
        if normalized_titles:
            duplicate_title_ratio = 1 - (
                len(set(normalized_titles)) / max(len(normalized_titles), 1)
            )
        filename_title_count = raw_filename_title_count + sum(
            1 for title in raw_titles if self._is_filename_like_title(title)
        )
        visible_generated_title_count = sum(
            1 for title in visible_titles if self._is_generated_title(title)
        )
        generated_unit_count = dropped_generated_units + visible_generated_title_count
        useful_unit_count = sum(
            1
            for unit, sentence_count in zip(units, sentence_counts)
            if sentence_count >= 3
            or unit.get("content_profile") in {"image_pages", "fixed_layout"}
        )
        return {
            "unit_count": len(units),
            "useful_unit_count": useful_unit_count,
            "total_sentence_count": sum(sentence_counts),
            "max_sentence_count": max(sentence_counts, default=0),
            "filename_title_count": filename_title_count,
            "generated_unit_count": generated_unit_count,
            "visible_generated_title_count": visible_generated_title_count,
            "dropped_generated_unit_count": dropped_generated_units,
            "numeric_sequence_anomaly_count": self._numeric_sequence_anomaly_count(
                visible_titles
            ),
            "empty_unit_count": sum(1 for count in sentence_counts if count == 0),
            "duplicate_title_ratio": duplicate_title_ratio,
            "sample_titles": self._sample_titles(visible_titles),
        }

    def _numeric_sequence_anomaly_count(self, titles: List[str]) -> int:
        numbers: List[int] = []
        for title in titles:
            normalized = " ".join(str(title or "").strip().split())
            if re.fullmatch(r"\d{1,3}", normalized):
                numbers.append(int(normalized))
        if len(numbers) < 5:
            return 0
        anomalies = 0
        for current, next_value in zip(numbers, numbers[1:]):
            if next_value == current or next_value > current + 1:
                anomalies += 1
        return anomalies

    def _sample_titles(self, titles: List[str]) -> Dict[str, List[str]]:
        return {
            "first": titles[:5],
            "last": titles[-5:] if len(titles) > 5 else [],
        }

    def _candidate_warnings(
        self, strategy: str, metrics: Dict[str, Any], package: Optional[EpubPackage]
    ) -> List[str]:
        warnings: set[str] = set()
        if self._is_weak_package_toc(package):
            warnings.add("weak_toc")
        if int(metrics.get("filename_title_count") or 0) > 0:
            warnings.add("filename_titles")
        if int(metrics.get("generated_unit_count") or 0) > 0:
            warnings.add("generated_units")
        if int(metrics.get("max_sentence_count") or 0) > 1200:
            warnings.add("giant_unit")
        if (
            int(metrics.get("unit_count") or 0) <= 1
            and int(metrics.get("max_sentence_count") or 0) >= 50
        ):
            warnings.add("collapsed_units")
        if (
            int(metrics.get("toc_fragment_count") or 0) > 0
            and float(metrics.get("fragment_match_rate") or 0) < 0.65
        ):
            warnings.add("low_fragment_match_rate")
        if int(metrics.get("numeric_sequence_anomaly_count") or 0) > 0:
            warnings.add("numeric_sequence_anomaly")
        if (
            float(metrics.get("duplicate_title_ratio") or 0) >= 0.25
            and int(metrics.get("unit_count") or 0) <= 5
        ):
            warnings.add("duplicate_titles")
        if strategy == "heading_fallback":
            warnings.add("heading_fallback_used")
        elif strategy == "spine_fallback" and (
            "collapsed_units" in warnings
            or "filename_titles" in warnings
            or "weak_toc" in warnings
        ):
            warnings.add("spine_fallback_used")
        return sorted(warnings)

    def _is_weak_package_toc(self, package: Optional[EpubPackage]) -> bool:
        if package is None or not package.toc:
            return False
        flattened = self._iter_toc_items(list(package.toc))
        if len(flattened) == 1:
            only = flattened[0]
            return self._is_navigation_title(only.title) or self._is_generated_title(
                only.title
            )
        useful = [
            item
            for item in flattened
            if not self._is_navigation_title(item.title)
            and not self._is_generated_title(item.title)
            and not self._is_filename_like_title(item.title)
        ]
        return len(useful) < max(2, len(flattened) // 3)

    def _score_toc_candidate(self, candidate: Dict[str, Any]) -> float:
        metrics = dict(candidate.get("metrics") or {})
        strategy = str(candidate.get("strategy") or "")
        warnings = set(candidate.get("warnings") or [])
        unit_count = int(metrics.get("unit_count") or 0)
        useful_count = int(metrics.get("useful_unit_count") or 0)
        max_sentences = int(metrics.get("max_sentence_count") or 0)
        score = 0.0
        if useful_count >= 3:
            score += 45
        elif useful_count == 2:
            score += 25
        elif useful_count == 1:
            score += 5
        score += min(useful_count, 20)
        if strategy == "toc_spine_range":
            score += 20
        elif strategy == "toc_fragment":
            score += 20 * float(metrics.get("fragment_match_rate") or 0)
        elif strategy == "heading_fallback":
            score += 8 if useful_count >= 2 else 0
        elif strategy == "spine_fallback" and useful_count >= 2:
            score += 6
        score -= 25 * int(metrics.get("filename_title_count") or 0)
        visible_generated_count = int(metrics.get("visible_generated_title_count") or 0)
        score -= 35 * visible_generated_count
        if int(metrics.get("generated_unit_count") or 0) > visible_generated_count:
            score -= 8
        score -= 30 * float(metrics.get("duplicate_title_ratio") or 0)
        if max_sentences > 1200:
            score -= 45
        elif max_sentences > 300:
            score -= 15
        if "weak_toc" in warnings and unit_count <= 1:
            score -= 35
        if "collapsed_units" in warnings:
            score -= 45
        if "low_fragment_match_rate" in warnings:
            score -= 60 if float(metrics.get("fragment_match_rate") or 0) < 0.4 else 35
        return score

    def _build_parse_report(
        self, candidate: Dict[str, Any], package: Optional[EpubPackage]
    ) -> Dict[str, Any]:
        metrics = dict(candidate.get("metrics") or {})
        warnings = sorted(set(candidate.get("warnings") or []))
        report = {
            "quality_status": "ready",
            "strategy": candidate.get("strategy"),
            "warnings": warnings,
            "metrics": metrics,
            "sample_titles": metrics.get("sample_titles") or {"first": [], "last": []},
        }
        report["quality_status"] = self._classify_parse_quality(report)
        return report

    def _classify_parse_quality(self, report: Dict[str, Any]) -> str:
        metrics = dict(report.get("metrics") or {})
        warnings = set(report.get("warnings") or [])
        if int(metrics.get("unit_count") or 0) == 0:
            return "failed"
        if int(metrics.get("useful_unit_count") or 0) == 0:
            return (
                "degraded"
                if int(metrics.get("max_sentence_count") or 0) > 0
                else "failed"
            )
        if "collapsed_units" in warnings or (
            "filename_titles" in warnings and int(metrics.get("unit_count") or 0) <= 1
        ):
            return "degraded"
        if "giant_unit" in warnings and int(metrics.get("unit_count") or 0) <= 2:
            return "degraded"
        if (
            "weak_toc" in warnings
            and int(metrics.get("unit_count") or 0) <= 1
            and int(metrics.get("max_sentence_count") or 0) == 0
            and int(metrics.get("empty_unit_count") or 0)
            >= int(metrics.get("unit_count") or 0)
        ):
            return "degraded"
        if "numeric_sequence_anomaly" in warnings:
            return "degraded"
        if "duplicate_titles" in warnings:
            return "degraded"
        if (
            report.get("strategy") == "heading_fallback"
            and int(metrics.get("unit_count") or 0) <= 2
            and int(metrics.get("max_sentence_count") or 0) < 50
        ):
            return "degraded"
        if warnings:
            return "ready_with_warnings"
        return "ready"

    def _degraded_parse_requires_mixed_profile(self, report: Dict[str, Any]) -> bool:
        if report.get("quality_status") != "degraded":
            return False
        metrics = dict(report.get("metrics") or {})
        warnings = set(report.get("warnings") or [])
        unit_count = int(metrics.get("unit_count") or 0)
        if "collapsed_units" in warnings:
            return True
        if "giant_unit" in warnings and unit_count <= 2:
            return True
        if (
            report.get("strategy") == "heading_fallback"
            and unit_count <= 2
            and int(metrics.get("max_sentence_count") or 0) < 50
        ):
            return True
        return False

    def _split_article_by_headings(
        self, article: Dict[str, Any]
    ) -> List[Dict[str, Any]]:
        if article.get("content_profile") != "prose" or not article.get("raw_html"):
            return []

        soup = BeautifulSoup(str(article.get("raw_html") or ""), "lxml-xml")
        blocks = self._extract_structured_blocks(
            soup, document_base_path=str(article.get("document_base_path") or "")
        )
        if not blocks:
            return []

        boundaries: List[tuple[int, ContentBlock]] = []
        for block_index, block in enumerate(blocks):
            if block.type != BlockType.HEADING:
                continue
            text = str(block.text or "").strip()
            if self._is_chapter_heading_candidate(text):
                boundaries.append((block_index, block))

        if len(boundaries) < 2:
            return []

        physical_sentence_count = sum(
            len(block.sentences or [])
            for block in blocks
            if block.type == BlockType.PARAGRAPH
        )
        split_articles: List[Dict[str, Any]] = []
        for boundary_index, (start_block, heading_block) in enumerate(boundaries):
            end_block = (
                boundaries[boundary_index + 1][0]
                if boundary_index + 1 < len(boundaries)
                else len(blocks)
            )
            segment_blocks = [
                block.model_copy(deep=True) for block in blocks[start_block:end_block]
            ]
            sentence_start = sum(
                len(block.sentences or [])
                for block in blocks[:start_block]
                if block.type == BlockType.PARAGRAPH
            )
            sentence_count = sum(
                len(block.sentences or [])
                for block in segment_blocks
                if block.type == BlockType.PARAGRAPH
            )
            if sentence_count < 3:
                continue
            image_count = sum(
                1 for block in segment_blocks if block.type == BlockType.IMAGE
            )
            full_text = " ".join(
                str(block.text or "").strip()
                for block in segment_blocks
                if str(block.text or "").strip()
            )
            preview_sentence = next(
                (
                    block.sentences[0]
                    for block in segment_blocks
                    if block.type == BlockType.PARAGRAPH and block.sentences
                ),
                None,
            )
            content_profile = self._classify_content_profile(
                sentence_count=sentence_count,
                image_count=image_count,
                fixed_layout=False,
            )
            document_path = str(article.get("document_path") or "")
            split_article = dict(article)
            split_article.update(
                {
                    "title": str(heading_block.text or "").strip(),
                    "heading_title": str(heading_block.text or "").strip(),
                    "full_text": full_text,
                    "raw_html": "",
                    "blocks": segment_blocks,
                    "raw_images": [
                        {
                            "path": block.image_path,
                            "alt": block.alt or "",
                            "caption": block.caption,
                        }
                        for block in segment_blocks
                        if block.type == BlockType.IMAGE and block.image_path
                    ],
                    "is_toc": False,
                    "block_sentence_count": sentence_count,
                    "sentence_anchor_digest": self._sentence_anchor_digest(
                        segment_blocks
                    ),
                    "previous_unit_model_version": 4,
                    "previous_sentence_anchor_map": [
                        sentence_start + anchor
                        for anchor in self._v4_sentence_anchor_map(segment_blocks)
                    ],
                    "preview_sentence": preview_sentence,
                    "content_profile": content_profile,
                    "progress_unit": get_article_progress_unit(content_profile),
                    "href": document_path,
                    "start_fragment": heading_block.source_fragment,
                    "end_fragment": boundaries[boundary_index + 1][1].source_fragment
                    if boundary_index + 1 < len(boundaries)
                    else None,
                    "split_strategy": "heading_fallback",
                    "unit_model_version": EPUB_UNIT_MODEL_VERSION,
                    "physical_sentence_start": sentence_start,
                    "physical_sentence_end": sentence_start + sentence_count,
                    "physical_sentence_count": physical_sentence_count,
                    "logical_sentence_start": 0,
                    "logical_sentence_end": sentence_count,
                }
            )
            split_articles.append(split_article)

        return split_articles if len(split_articles) >= 2 else []

    def _split_article_by_toc_fragments(
        self, article: Dict[str, Any], package: Optional[EpubPackage]
    ) -> List[Dict[str, Any]]:
        if (
            package is None
            or not package.toc
            or article.get("content_profile") != "prose"
            or not article.get("raw_html")
        ):
            return []

        document_path = str(article.get("document_path") or "").replace("\\", "/")
        if not document_path:
            return []

        soup = BeautifulSoup(str(article.get("raw_html") or ""), "lxml-xml")
        blocks = self._extract_structured_blocks(
            soup, document_base_path=str(article.get("document_base_path") or "")
        )
        if not blocks:
            return []

        fragment_to_block_index: Dict[str, int] = {}
        for block_index, block in enumerate(blocks):
            fragment = block.source_fragment
            if fragment and fragment not in fragment_to_block_index:
                fragment_to_block_index[fragment] = block_index

        candidates: List[tuple[int, str, EpubTocItem]] = []
        seen_block_indexes: set[int] = set()
        for toc_item in self._iter_toc_items(list(package.toc)):
            path, fragment = self._split_toc_href(toc_item.href)
            if not fragment or not self._same_epub_path(path, document_path, package):
                continue
            fragment_candidates = [fragment]
            try:
                decoded = unquote(fragment)
            except Exception:
                decoded = fragment
            if decoded != fragment:
                fragment_candidates.append(decoded)
            block_index = next(
                (
                    fragment_to_block_index[value]
                    for value in fragment_candidates
                    if value in fragment_to_block_index
                ),
                None,
            )
            if block_index is None or block_index in seen_block_indexes:
                continue
            seen_block_indexes.add(block_index)
            candidates.append((block_index, fragment, toc_item))

        candidates.sort(key=lambda candidate: candidate[0])
        if len(candidates) < 2:
            return []
        if any(
            current[0] >= next_candidate[0]
            for current, next_candidate in zip(candidates, candidates[1:])
        ):
            return []

        physical_sentence_count = sum(
            len(block.sentences or [])
            for block in blocks
            if block.type == BlockType.PARAGRAPH
        )
        split_articles: List[Dict[str, Any]] = []
        for candidate_index, (start_block, fragment, toc_item) in enumerate(candidates):
            end_block = (
                candidates[candidate_index + 1][0]
                if candidate_index + 1 < len(candidates)
                else len(blocks)
            )
            segment_blocks = [
                block.model_copy(deep=True) for block in blocks[start_block:end_block]
            ]
            sentence_start = sum(
                len(block.sentences or [])
                for block in blocks[:start_block]
                if block.type == BlockType.PARAGRAPH
            )
            sentence_count = sum(
                len(block.sentences or [])
                for block in segment_blocks
                if block.type == BlockType.PARAGRAPH
            )
            if sentence_count < 3:
                continue
            image_count = sum(
                1 for block in segment_blocks if block.type == BlockType.IMAGE
            )
            full_text = " ".join(
                str(block.text or "").strip()
                for block in segment_blocks
                if str(block.text or "").strip()
            )
            preview_sentence = next(
                (
                    block.sentences[0]
                    for block in segment_blocks
                    if block.type == BlockType.PARAGRAPH and block.sentences
                ),
                None,
            )
            content_profile = self._classify_content_profile(
                sentence_count=sentence_count,
                image_count=image_count,
                fixed_layout=False,
            )
            end_fragment = (
                candidates[candidate_index + 1][1]
                if candidate_index + 1 < len(candidates)
                else None
            )
            split_article = dict(article)
            split_article.update(
                {
                    "title": toc_item.title,
                    "full_text": full_text,
                    "raw_html": "",
                    "blocks": segment_blocks,
                    "raw_images": [
                        {
                            "path": block.image_path,
                            "alt": block.alt or "",
                            "caption": block.caption,
                        }
                        for block in segment_blocks
                        if block.type == BlockType.IMAGE and block.image_path
                    ],
                    "is_toc": False,
                    "block_sentence_count": sentence_count,
                    "sentence_anchor_digest": self._sentence_anchor_digest(
                        segment_blocks
                    ),
                    "previous_unit_model_version": 4,
                    "previous_sentence_anchor_map": [
                        sentence_start + anchor
                        for anchor in self._v4_sentence_anchor_map(segment_blocks)
                    ],
                    "preview_sentence": preview_sentence,
                    "content_profile": content_profile,
                    "progress_unit": get_article_progress_unit(content_profile),
                    "href": f"{document_path}#{fragment}",
                    "toc_href": toc_item.href,
                    "start_fragment": fragment,
                    "end_fragment": end_fragment,
                    "split_strategy": "toc_fragment",
                    "unit_model_version": EPUB_UNIT_MODEL_VERSION,
                    "physical_sentence_start": sentence_start,
                    "physical_sentence_end": sentence_start + sentence_count,
                    "physical_sentence_count": physical_sentence_count,
                    "logical_sentence_start": 0,
                    "logical_sentence_end": sentence_count,
                }
            )
            split_articles.append(split_article)

        return split_articles if len(split_articles) >= 2 else []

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
        """
        Traverse DOM in order, extracting content blocks.
        Preserves original positions of images, paragraphs, and headings.
        """
        blocks = []
        body = soup.find("body") or soup
        seen_texts = set()  # Deduplicate repeated content
        pending_fragment: Optional[str] = None
        block_element_names = {
            "h1",
            "h2",
            "h3",
            "h4",
            "p",
            "div",
            "img",
            "image",
            "figure",
            "li",
        }

        for element in body.descendants:
            # Skip NavigableString and other non-tag elements
            if not hasattr(element, "name") or element.name is None:
                continue

            if element.name not in block_element_names:
                fragment = self._extract_element_fragment_id(element)
                if fragment and not self._has_block_ancestor(
                    element, block_element_names
                ):
                    pending_fragment = fragment
                continue

            source_fragment = self._resolve_block_source_fragment(
                element, pending_fragment
            )
            element_fragment = self._extract_element_fragment_id(element)
            emitted_block = False

            if element.name in ["h1", "h2", "h3", "h4"]:
                text = element.get_text(strip=True)
                if text and len(text) >= 3 and text not in seen_texts:
                    seen_texts.add(text)
                    blocks.append(
                        ContentBlock(
                            type=BlockType.HEADING,
                            text=text,
                            level=int(element.name[1]),
                            source_fragment=source_fragment,
                        )
                    )
                    emitted_block = True
            elif self._is_text_block_element(element):
                # Use separator to preserve whitespace between spans
                text = " ".join(element.get_text(separator=" ").split())
                list_kind, list_level, list_index = self._get_list_item_metadata(
                    element
                )
                if (
                    text
                    and self._is_chapter_heading_candidate(text)
                    and text not in seen_texts
                ):
                    seen_texts.add(text)
                    blocks.append(
                        ContentBlock(
                            type=BlockType.HEADING,
                            text=text,
                            level=2,
                            source_fragment=source_fragment,
                        )
                    )
                    emitted_block = True
                elif text and len(text) >= 10 and text not in seen_texts:
                    # Filter out date/metadata paragraphs
                    if self._is_metadata_text(text):
                        continue
                    seen_texts.add(text)
                    sentences = self._split_sentences_lenient(text)
                    if sentences:
                        # Check if this looks like a subtitle (short, no period, before main content)
                        if (
                            list_kind is None
                            and len(blocks) < 3
                            and len(text) < 100
                            and not text.endswith(".")
                        ):
                            blocks.append(
                                ContentBlock(
                                    type=BlockType.SUBTITLE,
                                    text=text,
                                    source_fragment=source_fragment,
                                )
                            )
                        else:
                            blocks.append(
                                ContentBlock(
                                    type=BlockType.PARAGRAPH,
                                    text=text,
                                    sentences=sentences,
                                    source_fragment=source_fragment,
                                    list_kind=list_kind,
                                    list_level=list_level,
                                    list_index=list_index,
                                )
                            )
                        emitted_block = True
            elif element.name in ["img", "image"]:
                src = (
                    element.get("src")
                    or element.get("xlink:href")
                    or element.get("href")
                )
                if src:
                    try:
                        image_path = resolve_document_href(document_base_path, src)
                    except ValueError:
                        continue
                    if image_path not in seen_texts:  # Dedupe images too
                        seen_texts.add(image_path)
                        blocks.append(
                            ContentBlock(
                                type=BlockType.IMAGE,
                                image_path=image_path,
                                alt=element.get("alt", ""),
                                caption=self._find_caption(element),
                                source_fragment=source_fragment,
                            )
                        )
                        emitted_block = True
            elif element.name == "figure":
                # Handle figure with nested img
                img = element.find(["img", "image"])
                if img:
                    src = img.get("src") or img.get("xlink:href") or img.get("href")
                    if src:
                        try:
                            image_path = resolve_document_href(document_base_path, src)
                        except ValueError:
                            continue
                        if image_path not in seen_texts:
                            seen_texts.add(image_path)
                            blocks.append(
                                ContentBlock(
                                    type=BlockType.IMAGE,
                                    image_path=image_path,
                                    alt=img.get("alt", ""),
                                    caption=self._find_caption(element),
                                    source_fragment=source_fragment,
                                )
                            )
                            emitted_block = True

            if emitted_block:
                if source_fragment == pending_fragment:
                    pending_fragment = None
            elif element_fragment:
                pending_fragment = element_fragment

        return blocks

    def _split_sentences_lenient(self, text: str) -> List[str]:
        """Split text into sentences with minimal filtering."""
        # Normalize whitespace
        text = re.sub(r"\s+", " ", text).strip()

        # Fix drop-cap issue: single letter + space + uppercase letters at start
        # Pattern: "T HE BIG" -> "THE BIG", "A NOTHER" -> "ANOTHER"
        text = re.sub(r"^([A-Z])\s+([A-Z]+)", r"\1\2", text)

        sentences = []
        start = 0
        title_abbreviations = (
            "mr.",
            "mrs.",
            "ms.",
            "dr.",
            "prof.",
            "rev.",
            "gen.",
            "capt.",
            "lt.",
            "col.",
            "sgt.",
            "mx.",
        )
        st_sentence_starters = {
            "a",
            "an",
            "he",
            "i",
            "it",
            "she",
            "that",
            "the",
            "there",
            "they",
            "this",
            "we",
        }
        title_sentence_starters = st_sentence_starters | {
            "afterward",
            "afterwards",
            "later",
            "meanwhile",
            "next",
            "suddenly",
            "tomorrow",
            "yesterday",
        }
        for match in re.finditer(r"(?<=[.!?])\s+", text):
            boundary_end = match.end()
            abbreviation_match = re.search(r"\b([A-Za-z]+)\.$", text[: match.start()])
            abbreviation = (
                f"{abbreviation_match.group(1).lower()}." if abbreviation_match else ""
            )
            next_word_match = re.match(r"[A-Z][A-Za-z'-]*", text[boundary_end:])
            next_word = next_word_match.group(0).lower() if next_word_match else ""
            paired_title_match = re.match(
                r"and\s+(?:mr|mrs|ms|dr)\.\s+[A-Z]", text[boundary_end:], re.IGNORECASE
            )
            if (
                text[match.start() - 1] == "."
                and abbreviation == "no."
                and boundary_end < len(text)
                and text[boundary_end].isdigit()
            ):
                continue
            if (
                text[match.start() - 1] == "."
                and abbreviation in title_abbreviations
                and boundary_end < len(text)
                and (
                    paired_title_match
                    or (next_word_match and next_word not in title_sentence_starters)
                )
            ):
                continue
            if (
                text[match.start() - 1] == "."
                and abbreviation == "st."
                and text[start : match.start()].strip().lower() == "st."
                and next_word
                and next_word not in st_sentence_starters
            ):
                continue
            sentences.append(text[start : match.start()])
            start = boundary_end
        sentences.append(text[start:])
        # Only filter trivially invalid content
        return [s.strip() for s in sentences if len(s.strip()) >= 5]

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

    def fetch_sync(
        self, filename: Optional[str] = None, **kwargs: Any
    ) -> ContentBundle:
        """
        Fetch a specific chapter from an EPUB.

        Args:
            filename: EPUB filename in resources/epub/
            chapter_index: Index of the chapter to load (0-based)
        """
        filename = filename or kwargs.get("filename")
        chapter_index = kwargs.get("chapter_index", 0)
        source_item_id = kwargs.get("source_item_id")
        file_ref = source_item_id or filename
        if not file_ref:
            raise ValueError("filename or source_item_id is required")

        load_result = self._load_epub(file_ref)
        if not isinstance(load_result, EpubLoadResult):
            raise FileNotFoundError(f"EPUB file not found: {file_ref}")

        articles = load_result.articles
        if not articles:
            raise ValueError(f"No valid articles found in {filename}")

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

        # Parse HTML to extract structured blocks
        raw_html = article.get("raw_html", "")
        if raw_html:
            soup = BeautifulSoup(raw_html, "lxml-xml")
            blocks = self._extract_structured_blocks(
                soup, document_base_path=article.get("document_base_path", "")
            )
        elif article.get("blocks"):
            blocks = [block.model_copy(deep=True) for block in article.get("blocks")]
        else:
            blocks = []

        # Construct ID: filename:chapter_index
        stable_id = self.get_book_id(file_ref)
        if not stable_id:
            raise FileNotFoundError(f"Unable to resolve EPUB id: {file_ref}")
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

    async def fetch(
        self, filename: Optional[str] = None, **kwargs: Any
    ) -> ContentBundle:
        return await run_in_threadpool(self.fetch_sync, filename, **kwargs)
