from __future__ import annotations

import hashlib
from pathlib import Path

from app.config import settings
from app.services.content_providers.comic.archive_reader import ComicArchiveError, list_zip_pages


SUPPORTED_COMIC_ARCHIVE_EXTENSIONS = {".cbz", ".zip"}


class ComicLibraryRepository:
    def __init__(self, main_dir: Path | None = None, local_dir: Path | None = None):
        self.main_dir = Path(main_dir or settings.comic_library_dir)
        self.local_dir = Path(local_dir or settings.local_comic_library_dir)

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

    def list_books(self) -> list[dict]:
        books: list[dict] = []
        for root, prefix in self._iter_roots():
            if not root.exists():
                continue
            for path in sorted(root.rglob("*"), key=lambda p: str(p).lower()):
                if path.suffix.lower() not in SUPPORTED_COMIC_ARCHIVE_EXTENSIONS or not path.is_file():
                    continue
                relative = path.relative_to(root).as_posix()
                filename = f"{prefix}{relative}"
                try:
                    page_count = len(list_zip_pages(path))
                except ComicArchiveError:
                    page_count = 0
                books.append(
                    {
                        "id": self.compute_book_id(path),
                        "filename": filename,
                        "title": path.stem,
                        "format": path.suffix.lower().lstrip("."),
                        "page_count": page_count,
                        "size_bytes": path.stat().st_size,
                        "modified_at": path.stat().st_mtime,
                    }
                )
        return books

    def resolve_item_reference(self, item_reference: str) -> str | None:
        if self.resolve_scoped_filepath(item_reference):
            return item_reference
        for book in self.list_books():
            if book.get("id") == item_reference:
                return str(book.get("filename"))
        return None
