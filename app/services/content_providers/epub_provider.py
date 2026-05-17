import re
import ebooklib
import time
import hashlib
import posixpath
from pathlib import Path
from typing import Optional, List, Dict, Any, Tuple
from bs4 import BeautifulSoup
from ebooklib import epub
import mimetypes
from zipfile import ZipFile

from app.models.content.content_schemas import (
    ContentBundle,
    ContentBlock,
    BlockType,
    SourceType,
)
from app.services.content.resource_paths import content_paths
from app.services.content_providers.base import BaseContentProvider
from app.services.content_providers.epub.asset_service import (
    get_resource_media_type,
    read_resource_bytes,
    resolve_document_href,
)
from app.services.content_providers.epub.package_reader import read_epub_package
from app.services.content_providers.epub.types import EpubPackage, EpubTocItem
from app.services.content.content_catalog_service import (
    build_article_capabilities,
    get_article_progress_unit,
)
import logging

logger = logging.getLogger(__name__)


# ============================================================
# Module-level EPUB Cache (Singleton Pattern)
# ============================================================
# This prevents re-parsing EPUB files on each API request.
# Cache entry: {filename: {"data": parsed_data, "mtime": file_mtime, "accessed": timestamp}}

_epub_cache: Dict[str, Dict[str, Any]] = {}
_CACHE_MAX_ENTRIES = 5
_CACHE_TTL_SECONDS = 300  # 5 minutes
_book_id_cache: Dict[str, Dict[str, Any]] = {}
_book_cover_cache: Dict[str, Dict[str, Any]] = {}
_book_list_cache: Dict[str, Any] = {"signature": None, "books": None}


def _get_cached_epub(filename: str, epub_dir: Path) -> Optional[Dict[str, Any]]:
    """Get cached EPUB data if valid (not expired, file not modified)."""
    if filename not in _epub_cache:
        return None

    entry = _epub_cache[filename]
    filepath = (epub_dir / filename).resolve()
    if not filepath.exists() and filename.startswith("local-cache/"):
        filepath = (epub_dir / filename[len("local-cache/") :]).resolve()

    # Check if file still exists and hasn't been modified
    if not filepath.exists():
        del _epub_cache[filename]
        return None

    current_mtime = filepath.stat().st_mtime
    if entry["mtime"] != current_mtime:
        del _epub_cache[filename]
        return None

    # Check TTL
    if time.time() - entry["accessed"] > _CACHE_TTL_SECONDS:
        del _epub_cache[filename]
        return None

    # Update access time
    entry["accessed"] = time.time()
    return entry["data"]


def _set_cached_epub(filename: str, data: Dict[str, Any], mtime: float) -> None:
    """Store parsed EPUB in module-level cache with LRU eviction."""
    # LRU eviction if at capacity
    if len(_epub_cache) >= _CACHE_MAX_ENTRIES and filename not in _epub_cache:
        oldest = min(_epub_cache.items(), key=lambda x: x[1]["accessed"])
        del _epub_cache[oldest[0]]

    _epub_cache[filename] = {
        "data": data,
        "mtime": mtime,
        "accessed": time.time(),
    }


def _compute_book_id(filepath: Path) -> str:
    """Compute stable ID for an EPUB file based on its bytes."""
    cache_key = str(filepath.resolve())
    mtime = filepath.stat().st_mtime
    cached = _book_id_cache.get(cache_key)
    if cached and cached.get("mtime") == mtime:
        return cached["id"]

    hasher = hashlib.sha1()
    with filepath.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            hasher.update(chunk)

    book_id = hasher.hexdigest()[:16]
    _book_id_cache[cache_key] = {"mtime": mtime, "id": book_id}
    return book_id


def _compute_book_cover_path(filepath: Path) -> Optional[str]:
    """Compute best-effort EPUB cover image path (cached by mtime)."""
    cache_key = str(filepath.resolve())
    mtime = filepath.stat().st_mtime
    cached = _book_cover_cache.get(cache_key)
    if cached and cached.get("mtime") == mtime:
        return cached.get("cover_path")

    cover_path: Optional[str] = None
    try:
        book = epub.read_epub(str(filepath))

        # EPUB3 preferred: image item with cover-image property
        for item in book.get_items_of_type(ebooklib.ITEM_IMAGE):
            item_properties = getattr(item, "properties", []) or []
            if "cover-image" in item_properties:
                cover_path = item.get_name()
                break

        # EPUB2 fallback: metadata meta[name=cover] -> image id
        if not cover_path:
            meta_entries = []
            for ns in ("OPF", "http://www.idpf.org/2007/opf"):
                meta_entries.extend(book.get_metadata(ns, "meta"))

            cover_id: Optional[str] = None
            for _, attrs in meta_entries:
                if attrs.get("name") == "cover" and attrs.get("content"):
                    cover_id = attrs.get("content")
                    break

            if cover_id:
                cover_item = book.get_item_with_id(cover_id)
                if cover_item is not None:
                    cover_path = cover_item.get_name()

        # Heuristic fallback
        if not cover_path:
            for item in book.get_items_of_type(ebooklib.ITEM_IMAGE):
                name = (item.get_name() or "").lower()
                if any(token in name for token in ("cover", "front", "folder")):
                    cover_path = item.get_name()
                    break
    except Exception:
        cover_path = None

    _book_cover_cache[cache_key] = {"mtime": mtime, "cover_path": cover_path}
    return cover_path


class _PackageOnlyEpubItem:
    def __init__(
        self,
        *,
        item_id: str,
        name: str,
        media_type: Optional[str],
        content: bytes,
    ) -> None:
        self.id = item_id
        self._name = name
        self._media_type = media_type
        self._content = content

    def get_id(self) -> str:
        return self.id

    def get_name(self) -> str:
        return self._name

    def get_content(self) -> bytes:
        return self._content

    def get_type(self) -> int:
        media_type = (self._media_type or "").lower().split(";", 1)[0].strip()
        if media_type in {"application/xhtml+xml", "text/html", "application/html"}:
            return ebooklib.ITEM_DOCUMENT
        if media_type.startswith("image/"):
            return ebooklib.ITEM_IMAGE
        return ebooklib.ITEM_UNKNOWN


class _PackageOnlyEpubBook:
    def __init__(self, items: list[_PackageOnlyEpubItem]) -> None:
        self._items = items

    def get_items(self) -> list[_PackageOnlyEpubItem]:
        return list(self._items)


def _build_package_only_book(package: EpubPackage) -> _PackageOnlyEpubBook:
    items: list[_PackageOnlyEpubItem] = []
    with ZipFile(package.epub_path) as zf:
        for resource in package.manifest.values():
            try:
                content = zf.read(resource.normalized_path)
            except KeyError:
                continue
            items.append(
                _PackageOnlyEpubItem(
                    item_id=resource.item_id,
                    name=resource.normalized_path,
                    media_type=resource.media_type,
                    content=content,
                )
            )
    return _PackageOnlyEpubBook(items)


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
        self._current_book: Optional[epub.EpubBook] = None
        self._current_package: Optional[EpubPackage] = None
        self._current_epub_path: Optional[Path] = None
        self._current_filename: Optional[str] = None
        self._cached_articles: List[Dict] = []
        self._cached_images: Dict[str, bytes] = {}  # {image_path: bytes}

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

    def list_books(self) -> List[Dict[str, Any]]:
        """List available EPUB files in the resources directory."""
        discovered: List[tuple[Path, str, float, int]] = []
        signature_parts: List[str] = []
        for root, prefix in self._iter_epub_roots():
            if not root.exists():
                continue
            for f in root.rglob("*.epub"):
                stat = f.stat()
                discovered.append((f, prefix, stat.st_mtime, stat.st_size))
                signature_parts.append(
                    f"{f.resolve()}|{stat.st_mtime}|{stat.st_size}|{prefix}"
                )

        signature = tuple(sorted(signature_parts))
        cached_signature = _book_list_cache.get("signature")
        cached_books = _book_list_cache.get("books")
        if cached_signature == signature and isinstance(cached_books, list):
            return [dict(book) for book in cached_books]

        books: List[Dict[str, Any]] = []
        for f, prefix, _, size_bytes in discovered:
            if prefix == "local-cache/":
                root = self.LOCAL_CACHE_EPUB_DIR
            else:
                root = self.EPUB_DIR
            relative_filename = prefix + str(f.relative_to(root)).replace("\\", "/")
            book_id = _compute_book_id(f)
            cover_path = _compute_book_cover_path(f)
            books.append(
                {
                    "id": book_id,
                    "filename": relative_filename,
                    "title": f.stem.replace(".", " ")
                    .replace("_", " ")
                    .replace("-", " ")
                    .title(),
                    "size_bytes": size_bytes,
                    "cover_path": cover_path,
                }
            )

        _book_list_cache["signature"] = signature
        _book_list_cache["books"] = [dict(book) for book in books]
        return books

    def resolve_filename(self, filename_or_id: str) -> Optional[str]:
        """Resolve file reference (filename or stable id) to filename."""
        if not filename_or_id:
            return None

        scoped = self._resolve_scoped_filepath(filename_or_id)
        if scoped:
            return filename_or_id

        for book in self.list_books():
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
        if not self._load_epub(filename_or_id):
            return []

        return list(self._cached_articles)

    def get_toc(self, filename_or_id: str) -> List[Dict[str, Any]]:
        """Return package TOC items mapped to existing EPUB reading units."""
        if not self._load_epub(filename_or_id):
            return []

        book_id = self.get_book_id(filename_or_id)
        if not book_id:
            return []

        package_toc = self._current_package.toc if self._current_package else []
        if package_toc:
            article_paths = self._build_article_path_index()
            return [
                self._map_toc_item(item, article_paths, book_id)
                for item in package_toc
            ]

        return self._build_article_title_toc(book_id)

    def _build_article_path_index(self) -> Dict[str, int]:
        path_index: Dict[str, int] = {}
        opf_dir = self._current_package.opf_dir if self._current_package else ""
        for chapter_index, article in enumerate(self._cached_articles):
            for raw_path in {article.get("document_path"), article.get("source_id")}:
                if not raw_path:
                    continue
                path = str(raw_path).replace("\\", "/")
                path_index[path] = chapter_index
                if opf_dir and not path.startswith(f"{opf_dir}/"):
                    normalized_path = posixpath.normpath(posixpath.join(opf_dir, path))
                    path_index[normalized_path] = chapter_index
        return path_index

    def _map_toc_item(
        self,
        item: EpubTocItem,
        article_paths: Dict[str, int],
        book_id: str,
        inherited_article_path: Optional[str] = None,
    ) -> Dict[str, Any]:
        path, fragment = self._split_toc_href(item.href)
        article_path = path if path in article_paths else None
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
                    target_path or inherited_article_path,
                )
                for child in item.children
            ],
        }
        if fragment:
            payload["fragment"] = fragment
        if target_path and target_path in article_paths:
            chapter_index = article_paths[target_path]
            payload["source_id"] = f"epub:{book_id}:{chapter_index}"
            payload["chapter_index"] = chapter_index
        return payload

    def _split_toc_href(self, href: Optional[str]) -> tuple[Optional[str], Optional[str]]:
        if not href:
            return None, None
        path, separator, fragment = href.partition("#")
        return path or None, fragment if separator else None

    def _build_article_title_toc(self, book_id: str) -> List[Dict[str, Any]]:
        items: List[Dict[str, Any]] = []
        for chapter_index, article in enumerate(self._cached_articles):
            items.append(
                {
                    "id": f"chapter-{chapter_index}",
                    "title": article.get("title") or f"Chapter {chapter_index + 1}",
                    "href": article.get("document_path") or article.get("source_id"),
                    "source_id": f"epub:{book_id}:{chapter_index}",
                    "chapter_index": chapter_index,
                    "children": [],
                }
            )
        return items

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

    def _load_epub(self, filename_or_id: str) -> bool:
        """Load EPUB file, using module-level cache if available."""
        filename = self.resolve_filename(filename_or_id)
        if not filename:
            return False

        # Check if already loaded in this instance
        if self._current_filename == filename and self._current_book:
            return True

        scoped = self._resolve_scoped_filepath(filename)
        if not scoped:
            return False
        base_dir, filepath, _ = scoped

        # Try module-level cache first
        cached = _get_cached_epub(filename, base_dir)
        if cached:
            self._current_filename = filename
            self._cached_articles = cached["articles"]
            self._cached_images = cached["images"]
            self._current_package = cached.get("package")
            cached_epub_path = cached.get("epub_path")
            self._current_epub_path = Path(cached_epub_path) if cached_epub_path else None
            # Note: _current_book is not cached (large object, rarely needed after parsing)
            return True

        # Cache miss - parse EPUB
        try:
            try:
                package = read_epub_package(filepath)
            except Exception:
                logger.exception("Error reading EPUB package metadata %s", filename)
                package = None

            try:
                book = epub.read_epub(str(filepath))
            except Exception:
                if package is None:
                    raise
                logger.warning(
                    "ebooklib rejected EPUB %s; falling back to package spine parser",
                    filename,
                )
                book = _build_package_only_book(package)
            self._current_book = book
            self._current_package = package
            self._current_epub_path = filepath
            self._current_filename = filename

            self._cached_images = (
                {} if package is not None else self._extract_images(book)
            )

            # Extract articles with image position tracking
            self._cached_articles = self._extract_articles(book, package)

            # Store in module-level cache
            _set_cached_epub(
                filename,
                {
                    "articles": self._cached_articles,
                    "images": self._cached_images,
                    "package": self._current_package,
                    "epub_path": str(filepath),
                },
                filepath.stat().st_mtime,
            )

            return True
        except Exception:
            logger.exception("Error loading EPUB %s", filename)
            return False

    def _extract_images(self, book: epub.EpubBook) -> Dict[str, bytes]:
        """Extract all images from the EPUB and cache them."""
        images = {}
        for item in book.get_items():
            if item.get_type() in {ebooklib.ITEM_IMAGE, ebooklib.ITEM_COVER}:
                # Store with the item's file name as key
                images[item.get_name()] = item.get_content()
        return images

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
        if not self._load_epub(filename_or_id):
            return None

        try:
            normalized_path = resolve_document_href("", image_path)
        except ValueError:
            return None

        if self._current_package:
            epub_path = self._current_package.epub_path or (
                str(self._current_epub_path) if self._current_epub_path else None
            )
            manifest_paths = [normalized_path]
            if self._current_package.opf_dir:
                manifest_paths.append(
                    posixpath.normpath(
                        posixpath.join(self._current_package.opf_dir, normalized_path)
                    )
                )
            exact_resource = next(
                (
                    resource
                    for path in manifest_paths
                    if (resource := self._current_package.resources_by_path.get(path))
                    is not None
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
                        get_resource_media_type(
                            self._current_package, exact_resource.normalized_path
                        )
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
                    for resource in self._current_package.resources_by_path.values()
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
                                self._current_package, matched_resource.normalized_path
                            )
                            or mimetypes.guess_type(matched_resource.normalized_path)[0]
                            or "image/jpeg"
                        )
                        return (data, content_type)
                elif len(matches) > 1:
                    return None

        # Legacy fallback for tests or cache entries created before manifest-backed reads.
        if normalized_path in self._cached_images:
            content_type = mimetypes.guess_type(normalized_path)[0] or "image/jpeg"
            return (self._cached_images[normalized_path], content_type)

        target_basename = posixpath.basename(normalized_path)
        cached_matches = [
            (cached_path, data)
            for cached_path, data in self._cached_images.items()
            if posixpath.basename(cached_path) == target_basename
        ]
        if len(cached_matches) == 1:
            cached_path, data = cached_matches[0]
            content_type = mimetypes.guess_type(cached_path)[0] or "image/jpeg"
            return (data, content_type)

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
        if re.fullmatch(r".+\.(xhtml|html|htm)", lower):
            descriptive_score = 0
        return (exact_score, descriptive_score, len(title))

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

    def _is_generated_article_title(
        self, title: str, item_name: str, document_path: str
    ) -> bool:
        normalized_title = title.strip().replace("\\", "/")
        lower_title = normalized_title.lower()
        if re.fullmatch(r".+\.(xhtml|html|htm)", lower_title):
            return True
        generated_names = {
            item_name,
            document_path,
            posixpath.basename(item_name),
            posixpath.basename(document_path),
        }
        return lower_title in {name.lower() for name in generated_names if name}

    def _extract_articles(
        self, book: epub.EpubBook, package: Optional[EpubPackage] = None
    ) -> List[Dict]:
        """Extract all articles/chapters from the book with image positions."""
        articles = []
        fixed_layout = self._is_fixed_layout_package(package)
        toc_document_titles = self._build_toc_document_title_map(package)
        for item, document_path, spine_index in self._iter_article_items(book, package):
            if item.get_type() == ebooklib.ITEM_DOCUMENT or (
                item.get_type() == ebooklib.ITEM_UNKNOWN
                and item.get_name().lower().endswith((".html", ".xhtml", ".htm"))
            ):
                try:
                    content = item.get_content().decode("utf-8")
                    soup = BeautifulSoup(content, "xml")

                    # Get title
                    title_elem = soup.find(["h1", "h2", "h3", "title"])
                    raw_title = title_elem.get_text(strip=True) if title_elem else None
                    item_name = (item.get_name() or document_path or "").replace(
                        "\\", "/"
                    )
                    title = self._select_article_title(
                        raw_title,
                        item_name,
                        document_path,
                        toc_document_titles,
                    )
                    body_fallback_title = self._extract_body_fallback_title(soup)

                    # Determine if it's a TOC page (before cleanup)
                    is_toc = bool(soup.find(class_="calibre_feed_list"))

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
                    image_count = sum(
                        1 for block in blocks if block.type.value == "image"
                    )
                    preview_sentence = next(
                        (
                            block.sentences[0]
                            for block in blocks
                            if block.type.value == "paragraph" and block.sentences
                        ),
                        None,
                    )

                    # Get text content
                    text = soup.get_text(separator=" ", strip=True)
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
                            "source_id": item.get_name(),
                            "raw_images": images,
                            "raw_html": str(soup),  # Store for structured parsing
                            "is_toc": is_toc,
                            "block_sentence_count": block_sentence_count,  # Cached for performance
                            "preview_sentence": preview_sentence,
                            "document_path": document_path,
                            "document_base_path": posixpath.dirname(document_path),
                            "spine_index": spine_index,
                            "content_profile": content_profile,
                            "progress_unit": get_article_progress_unit(content_profile),
                        }
                    )
                except Exception:
                    continue
        return articles

    def _iter_article_items(
        self, book: epub.EpubBook, package: Optional[EpubPackage]
    ) -> List[Tuple[Any, str, Optional[int]]]:
        items = list(book.get_items())
        if package:
            items_by_path: Dict[str, Any] = {}
            items_by_id: Dict[str, Any] = {}
            for item in items:
                name = (item.get_name() or "").replace("\\", "/")
                if not name:
                    continue
                items_by_path[name] = item
                if package.opf_dir:
                    items_by_path[
                        posixpath.normpath(posixpath.join(package.opf_dir, name))
                    ] = item
                item_id = getattr(item, "id", None) or getattr(
                    item, "get_id", lambda: None
                )()
                if item_id:
                    items_by_id[item_id] = item

            spine_items: List[Tuple[Any, str, Optional[int]]] = []
            seen_names = set()
            for index, spine_item in enumerate(package.spine):
                if not spine_item.linear:
                    continue
                if not self._is_html_media_type(
                    spine_item.media_type, spine_item.normalized_path
                ):
                    continue
                item = items_by_path.get(spine_item.normalized_path) or items_by_id.get(
                    spine_item.item_id
                )
                if item is None:
                    continue
                item_name = (item.get_name() or spine_item.normalized_path).replace(
                    "\\", "/"
                )
                if item_name in seen_names:
                    continue
                seen_names.add(item_name)
                spine_items.append((item, item_name, index))
            if spine_items:
                return spine_items

        return [
            (item, (item.get_name() or "").replace("\\", "/"), index)
            for index, item in enumerate(items)
        ]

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
        for attr in ("id", "xml:id"):
            value = element.get(attr) if hasattr(element, "get") else None
            if isinstance(value, str) and value.strip():
                return value.strip()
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
        return pending_fragment

    def _is_text_block_element(self, element: Any) -> bool:
        name = getattr(element, "name", None)
        if name == "p":
            return True
        if name != "div":
            return False
        nested_blocks = element.find_all(
            ["h1", "h2", "h3", "h4", "p", "div", "img", "image", "figure"],
            recursive=False,
        )
        return not nested_blocks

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
        }

        for element in body.descendants:
            # Skip NavigableString and other non-tag elements
            if not hasattr(element, "name") or element.name is None:
                continue

            if element.name not in block_element_names:
                pending_fragment = self._extract_element_fragment_id(element) or pending_fragment
                continue

            source_fragment = self._resolve_block_source_fragment(element, pending_fragment)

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
                    if source_fragment == pending_fragment:
                        pending_fragment = None
            elif self._is_text_block_element(element):
                # Use separator to preserve whitespace between spans
                text = " ".join(element.get_text(separator=" ").split())
                if text and len(text) >= 10 and text not in seen_texts:
                    # Filter out date/metadata paragraphs
                    if self._is_metadata_text(text):
                        continue
                    seen_texts.add(text)
                    sentences = self._split_sentences_lenient(text)
                    if sentences:
                        # Check if this looks like a subtitle (short, no period, before main content)
                        if (
                            len(blocks) < 3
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
                                )
                            )
                        if source_fragment == pending_fragment:
                            pending_fragment = None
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
                        if source_fragment == pending_fragment:
                            pending_fragment = None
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
                            if source_fragment == pending_fragment:
                                pending_fragment = None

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
                f"{abbreviation_match.group(1).lower()}."
                if abbreviation_match
                else ""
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

    async def fetch(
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

        if not self._load_epub(file_ref):
            raise FileNotFoundError(f"EPUB file not found: {file_ref}")

        if not self._cached_articles:
            raise ValueError(f"No valid articles found in {filename}")

        if chapter_index < 0 or chapter_index >= len(self._cached_articles):
            raise IndexError(
                f"Chapter index {chapter_index} out of range (Total: {len(self._cached_articles)})"
            )

        article = self._cached_articles[chapter_index]
        content_profile = article.get("content_profile") or self._classify_content_profile(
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
        else:
            blocks = []

        # Construct ID: filename:chapter_index
        stable_id = self.get_book_id(file_ref)
        if not stable_id:
            raise FileNotFoundError(f"Unable to resolve EPUB id: {file_ref}")
        bundle_id = f"epub:{stable_id}:{chapter_index}"
        blocks = self._assign_stable_anchors(blocks, bundle_id, progress_unit)
        toc = self.get_toc(file_ref)

        return ContentBundle(
            id=bundle_id,
            source_type=SourceType.EPUB,
            title=article["title"],
            full_text=article["full_text"],
            blocks=blocks,
            metadata={
                "filename": self._current_filename,
                "source_item_id": stable_id,
                "chapter_index": chapter_index,
                "total_chapters": len(self._cached_articles),
                "content_profile": content_profile,
                "progress_unit": progress_unit,
                "toc": toc,
                "capabilities": capabilities,
                "has_stable_anchors": True,
                "anchor_version": 1,
            },
        )
