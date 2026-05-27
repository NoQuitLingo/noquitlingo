from __future__ import annotations

import hashlib
from pathlib import Path

from app.services.content.core.resource_paths import content_paths
from app.services.content.comic.comic_cover_service import (
    build_comic_cover_thumbnail_url,
    generate_comic_cover_metadata,
)
from app.services.content_providers.comic.archive_reader import ComicArchiveError
from app.services.content_providers.comic.manifest import build_comic_manifest
from app.services.content_providers.comic.manifest_cache import comic_manifest_cache
from app.services.content_providers.comic.types import ComicManifest


SUPPORTED_COMIC_ARCHIVE_EXTENSIONS = {".cbz", ".zip"}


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
        resolved = self.resolve_scoped_filepath(filename)
        if not resolved:
            return None
        path, _prefix = resolved
        item_id = self.compute_book_id(path)
        return comic_manifest_cache.get_or_build(
            path,
            lambda: build_comic_manifest(archive_path=path, filename=filename, item_id=item_id),
        )

    def _catalog_item_from_manifest(self, manifest: ComicManifest) -> dict:
        thumbnail_url = None
        cover_metadata = generate_comic_cover_metadata(manifest)
        if cover_metadata:
            thumbnail_url = build_comic_cover_thumbnail_url(
                manifest.item_id,
                cover_metadata.get("version") if isinstance(cover_metadata.get("version"), str) else None,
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
            "cover_asset_path": manifest.cover_asset_path,
            "thumbnail_url": thumbnail_url,
            "cover": cover_metadata,
            "metadata": manifest.metadata.to_dict(),
            "size_bytes": manifest.fingerprint.size_bytes,
            "modified_at": manifest.archive_path.stat().st_mtime,
        }

    def _invalid_catalog_item(
        self, path: Path, filename: str, exc: ComicArchiveError
    ) -> dict:
        stat = path.stat()
        return {
            "id": self.compute_book_id(path),
            "filename": filename,
            "title": path.stem,
            "format": path.suffix.lower().lstrip("."),
            "page_count": 0,
            "cover_asset_path": None,
            "thumbnail_url": None,
            "metadata": {"error": str(exc)},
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
