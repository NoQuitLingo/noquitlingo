from __future__ import annotations

import hashlib
from dataclasses import replace
from pathlib import Path
from zipfile import is_zipfile

from app.config import settings
from app.services.content.core.resource_paths import content_paths
from app.services.content.comic.comic_cover_service import (
    build_comic_cover_thumbnail_url,
    generate_comic_cover_metadata,
)
from app.services.content_providers.comic.archive_reader import (
    ComicArchiveError,
    list_rar_pages,
)
from app.services.content_providers.comic.archive_tool import (
    ArchiveToolConfig,
    resolve_archive_tool,
)
from app.services.content_providers.comic.epub_comic_adapter import (
    build_epub_comic_manifest,
)
from app.services.content_providers.comic.manifest import (
    build_comic_manifest,
    build_comic_manifest_from_pages,
)
from app.services.content_providers.comic.manifest_cache import comic_manifest_cache
from app.services.content_providers.comic.types import ComicManifest
from app.services.content_providers.comic.revision import (
    build_comic_fingerprint,
    comic_source_snapshot,
)


SUPPORTED_COMIC_ARCHIVE_EXTENSIONS = {".cbz", ".zip", ".cbr", ".rar", ".epub"}


class ComicLibraryRepository:
    def __init__(self, main_dir: Path | None = None, local_dir: Path | None = None):
        self.main_dir = Path(main_dir or content_paths.local_comics)
        self.local_dir = Path(local_dir or self.main_dir)

    def _iter_roots(self) -> list[tuple[Path, str]]:
        roots = [(self.main_dir, "")]
        if self.local_dir.resolve() != self.main_dir.resolve():
            roots.append((self.local_dir, "local/"))
        return roots

    def resolve_scoped_filepath(self, filename: str) -> tuple[Path, str] | None:
        if filename.startswith("local/"):
            base = self.local_dir
            relative = filename[len("local/") :]
            prefix = "local/"
        else:
            base = self.main_dir
            relative = filename
            prefix = ""
        filepath = (base / relative).resolve()
        try:
            filepath.relative_to(base.resolve())
        except ValueError:
            return None
        if filepath.suffix.lower() not in SUPPORTED_COMIC_ARCHIVE_EXTENSIONS:
            return None
        if not filepath.exists() or not filepath.is_file():
            return None
        return filepath, prefix

    def compute_book_id(self, filepath: Path) -> str:
        hasher = hashlib.sha1()
        with filepath.open("rb") as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                hasher.update(chunk)
        return hasher.hexdigest()[:16]

    def get_manifest(self, filename: str) -> ComicManifest | None:
        return self.get_manifest_for_item(filename)

    def get_manifest_for_item(
        self,
        filename: str,
        item_id: str | None = None,
        *,
        expected_document_revision: str | None = None,
    ) -> ComicManifest | None:
        resolved = self.resolve_scoped_filepath(filename)
        if not resolved:
            return None
        path, _prefix = resolved
        if item_id and expected_document_revision:
            cached = comic_manifest_cache.get_revision(
                path, item_id, expected_document_revision
            )
            if cached is not None:
                return cached
        fingerprint = build_comic_fingerprint(path)
        resolved_item_id = (item_id or "").strip()
        if not resolved_item_id:
            with comic_source_snapshot(path, fingerprint) as snapshot:
                resolved_item_id = self.compute_book_id(snapshot.path)

        def build_verified():
            with comic_source_snapshot(path, fingerprint) as snapshot:
                manifest = self._build_manifest_for_path(
                    snapshot.path, filename, resolved_item_id
                )
            return replace(manifest, archive_path=path, fingerprint=fingerprint)

        return comic_manifest_cache.get_or_build(
            path,
            build_verified,
            item_id=resolved_item_id,
            fingerprint=fingerprint,
        )

    def _build_manifest_for_path(
        self, path: Path, filename: str, item_id: str
    ) -> ComicManifest:
        suffix = Path(filename).suffix.lower()
        if suffix == ".epub":
            return build_epub_comic_manifest(
                archive_path=path,
                filename=filename,
                item_id=item_id,
            )
        if suffix in {".zip", ".cbz"} or is_zipfile(path):
            return build_comic_manifest(
                archive_path=path,
                filename=filename,
                item_id=item_id,
            )
        if suffix in {".cbr", ".rar"}:
            tool = resolve_archive_tool(
                ArchiveToolConfig(
                    explicit_tool=settings.COMIC_ARCHIVE_TOOL,
                    bundled_tool=settings.COMIC_ARCHIVE_BUNDLED_TOOL,
                )
            )
            if tool is None:
                raise ComicArchiveError(
                    "CBR/RAR support is unavailable in this runtime",
                    diagnostic_code="rar_backend_unavailable",
                )
            pages = list_rar_pages(
                path,
                tool_command=tool.command,
                timeout_seconds=settings.COMIC_ARCHIVE_TIMEOUT_SECONDS,
                max_list_output_bytes=settings.COMIC_ARCHIVE_MAX_LIST_OUTPUT_BYTES,
                max_pages=settings.COMIC_ARCHIVE_MAX_PAGES,
            )
            return build_comic_manifest_from_pages(
                archive_path=path,
                filename=filename,
                item_id=item_id,
                pages=pages,
                metadata=None,
            )
        raise ComicArchiveError(
            "Unsupported comic archive format",
            diagnostic_code="unsupported_format",
        )

    def _catalog_item_from_manifest(self, manifest: ComicManifest) -> dict:
        thumbnail_url = None
        with comic_source_snapshot(
            manifest.archive_path, manifest.fingerprint
        ) as snapshot:
            cover_metadata = generate_comic_cover_metadata(
                replace(manifest, archive_path=snapshot.path)
            )
        if cover_metadata:
            thumbnail_url = build_comic_cover_thumbnail_url(
                manifest.item_id,
                cover_metadata.get("version")
                if isinstance(cover_metadata.get("version"), str)
                else None,
            )
        if manifest.cover_asset_path:
            thumbnail_url = thumbnail_url or (
                f"/api/content/asset?source_id=comic:{manifest.item_id}:0&path={manifest.cover_asset_path}"
            )
        return {
            "id": manifest.item_id,
            "filename": manifest.filename,
            "title": manifest.title,
            "format": manifest.format,
            "page_count": manifest.page_count,
            "document_revision": manifest.fingerprint.document_revision,
            "cover_asset_path": manifest.cover_asset_path,
            "thumbnail_url": thumbnail_url,
            "cover": cover_metadata,
            "metadata": manifest.metadata.to_dict(),
            "size_bytes": manifest.fingerprint.size_bytes,
            "modified_at": manifest.fingerprint.modified_ns / 1_000_000_000,
        }

    def _invalid_catalog_item(
        self, path: Path, filename: str, exc: ComicArchiveError
    ) -> dict:
        stat = path.stat()
        # An unreadable oversized entry must not bypass the admission limit just
        # to compute a legacy ID. This ID is display-only, never a byte revision.
        item_id = (
            "unreadable-"
            + hashlib.sha256(str(path.resolve()).encode()).hexdigest()[:16]
            if exc.diagnostic_code == "archive_too_large"
            else self.compute_book_id(path)
        )
        return {
            "id": item_id,
            "filename": filename,
            "title": path.stem,
            "format": path.suffix.lower().lstrip("."),
            "page_count": 0,
            "cover_asset_path": None,
            "thumbnail_url": None,
            "metadata": _problem_metadata(exc),
            "size_bytes": stat.st_size,
            "modified_at": stat.st_mtime,
        }

    def list_books(self) -> list[dict]:
        books: list[dict] = []
        for root, prefix in self._iter_roots():
            if not root.exists():
                continue
            for path in sorted(root.rglob("*"), key=lambda p: str(p).lower()):
                if (
                    path.suffix.lower() not in SUPPORTED_COMIC_ARCHIVE_EXTENSIONS
                    or not path.is_file()
                ):
                    continue
                relative = path.relative_to(root).as_posix()
                filename = f"{prefix}{relative}"
                try:
                    manifest = self.get_manifest(filename)
                except ComicArchiveError as exc:
                    books.append(self._invalid_catalog_item(path, filename, exc))
                else:
                    if manifest is None:
                        continue
                    books.append(self._catalog_item_from_manifest(manifest))
        return books

    def resolve_item_reference(self, item_reference: str) -> str | None:
        if self.resolve_scoped_filepath(item_reference):
            try:
                self.get_manifest(item_reference)
            except ComicArchiveError:
                return None
            return item_reference
        for book in self.list_books():
            if isinstance(book.get("metadata"), dict) and book["metadata"].get("error"):
                continue
            if book.get("id") == item_reference:
                return str(book.get("filename"))
        return None


def _problem_metadata(exc: ComicArchiveError) -> dict:
    diagnostic_code = getattr(exc, "diagnostic_code", "comic_archive_error")
    label, action = _problem_copy(diagnostic_code)
    detail = str(exc) or label
    return {
        "error": detail,
        "diagnostic_code": diagnostic_code,
        "problem_label": label,
        "problem_detail": detail,
        "recommended_action": action,
    }


def _problem_copy(diagnostic_code: str) -> tuple[str, str]:
    if diagnostic_code == "rar_backend_unavailable":
        return (
            "CBR/RAR support unavailable",
            "Install or bundle a 7-Zip compatible archive tool, then refresh Visual Reading.",
        )
    if diagnostic_code == "archive_encrypted":
        return (
            "Encrypted archive",
            "Use an unencrypted comic archive or convert it to CBZ.",
        )
    if diagnostic_code == "no_readable_pages":
        return (
            "No readable image pages",
            "Check that the archive contains JPG, PNG, WEBP, GIF, or AVIF pages.",
        )
    if diagnostic_code == "unsupported_format":
        return (
            "Unsupported comic format",
            "Use CBZ, ZIP, CBR, or RAR for Visual Reading.",
        )
    return (
        "Unreadable archive",
        "Check the file and refresh Visual Reading after replacing it.",
    )
