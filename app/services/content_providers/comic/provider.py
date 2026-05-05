from pathlib import Path
from typing import Any

from app.models.content.content_schemas import ContentBundle, SourceType
from app.services.content_providers.base import BaseContentProvider
from app.services.content_providers.comic.archive_reader import read_zip_page_bytes
from app.services.content_providers.comic.library_repository import ComicLibraryRepository
from app.services.content_providers.comic.manifest_builder import (
    build_comic_bundle,
    build_comic_capabilities,
)


class ComicProvider(BaseContentProvider):
    @property
    def source_type(self) -> SourceType:
        return SourceType.COMIC

    def __init__(self, main_dir: Path | None = None, local_dir: Path | None = None):
        self.repository = ComicLibraryRepository(main_dir=main_dir, local_dir=local_dir)

    def get_capabilities(self) -> dict[str, bool]:
        return build_comic_capabilities()

    def list_books(self) -> list[dict[str, Any]]:
        return self.repository.list_books()

    def resolve_item_reference(self, item_reference: str) -> str | None:
        return self.repository.resolve_item_reference(item_reference)

    def get_book_id(self, filename: str) -> str | None:
        resolved = self.repository.resolve_scoped_filepath(filename)
        if not resolved:
            return None
        path, _prefix = resolved
        return self.repository.compute_book_id(path)

    def get_units(self, filename: str) -> dict[str, Any]:
        resolved = self.repository.resolve_scoped_filepath(filename)
        if not resolved:
            raise FileNotFoundError(f"Comic not found: {filename}")
        path, _prefix = resolved
        item_id = self.get_book_id(filename) or filename
        title = path.stem
        page_count = len(
            build_comic_bundle(
                source_item_id=item_id,
                filename=filename,
                title=title,
                archive_path=path,
            ).blocks
        )
        return {
            "source_type": SourceType.COMIC.value,
            "item_id": item_id,
            "title": title,
            "total_units": 1,
            "toc": [],
            "units": [
                {
                    "index": 0,
                    "title": title,
                    "preview": f"{page_count} pages",
                    "source_id": f"comic:{item_id}:0",
                    "sentence_count": 0,
                    "progress_total": page_count,
                    "content_profile": "image_pages",
                    "progress_unit": "page",
                    "capabilities": self.get_capabilities(),
                }
            ],
        }

    async def fetch(self, *args: Any, **kwargs: Any) -> ContentBundle:
        filename = kwargs.get("filename")
        unit_index = int(kwargs.get("unit_index") or kwargs.get("chapter_index") or 0)
        if not filename:
            raise ValueError("Comic filename is required")
        if unit_index != 0:
            raise IndexError("Comic MVP supports only unit index 0")
        resolved = self.repository.resolve_scoped_filepath(str(filename))
        if not resolved:
            raise FileNotFoundError(f"Comic not found: {filename}")
        path, _prefix = resolved
        item_id = self.get_book_id(str(filename)) or str(filename)
        return build_comic_bundle(
            source_item_id=item_id,
            filename=str(filename),
            title=path.stem,
            archive_path=path,
        )

    def get_image(self, filename: str, image_path: str) -> tuple[bytes, str]:
        resolved = self.repository.resolve_scoped_filepath(filename)
        if not resolved:
            raise FileNotFoundError(f"Comic not found: {filename}")
        path, _prefix = resolved
        return read_zip_page_bytes(path, image_path)
