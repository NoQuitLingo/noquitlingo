from pathlib import Path
from dataclasses import replace
from typing import Any
from zipfile import ZipFile
from fastapi.concurrency import run_in_threadpool

from app.models.content.content_schemas import ContentBundle, SourceType
from app.services.content_providers.base import BaseContentProvider
from app.config import settings
from app.services.content_providers.comic.archive_reader import (
    ComicArchiveError,
    read_rar_page_bytes,
)
from app.services.content_providers.comic.archive_tool import (
    ArchiveToolConfig,
    resolve_archive_tool,
)
from app.services.content_providers.comic.epub_comic_adapter import (
    read_epub_comic_page_bytes,
)
from app.services.content.comic.comic_cover_service import (
    get_or_create_comic_cover_thumbnail_asset,
)
from app.services.content.comic.comic_page_variant_service import (
    get_optimized_comic_page_asset,
)
from app.services.content_providers.comic.library_repository import (
    ComicLibraryRepository,
)
from app.services.content_providers.comic.manifest_builder import (
    build_comic_bundle_from_manifest,
    build_comic_capabilities,
)
from app.services.content_providers.comic.revision import (
    comic_source_snapshot,
    require_comic_revision,
)
from app.services.content_providers.comic.types import ComicManifest


class ComicProvider(BaseContentProvider):
    @property
    def source_type(self) -> SourceType:
        return SourceType.COMIC

    def __init__(self, main_dir: Path | None = None, local_dir: Path | None = None):
        self.repository = ComicLibraryRepository(main_dir=main_dir, local_dir=local_dir)

    def get_capabilities(self) -> dict[str, bool]:
        return build_comic_capabilities()

    def get_manifest(
        self,
        filename: str,
        *,
        item_id: str | None = None,
        expected_document_revision: str | None = None,
    ) -> ComicManifest | None:
        manifest = self.repository.get_manifest_for_item(
            filename, item_id, expected_document_revision=expected_document_revision
        )
        if manifest is not None and expected_document_revision is not None:
            require_comic_revision(manifest.fingerprint, expected_document_revision)
            # The manifest cache alone does not prove current source identity.
            # Verify its immutable lease before using a hot versioned directory.
            with comic_source_snapshot(manifest.archive_path, manifest.fingerprint):
                pass
        return manifest

    def list_books(self) -> list[dict[str, Any]]:
        return self.repository.list_books()

    def resolve_item_reference(self, item_reference: str) -> str | None:
        return self.repository.resolve_item_reference(item_reference)

    def get_book_id(self, filename: str) -> str | None:
        manifest = self.repository.get_manifest(filename)
        if manifest is None:
            return None
        return manifest.item_id

    def get_units(self, filename: str) -> dict[str, Any]:
        manifest = self.repository.get_manifest(filename)
        if manifest is None:
            raise FileNotFoundError(f"Comic not found: {filename}")
        return {
            "source_type": SourceType.COMIC.value,
            "item_id": manifest.item_id,
            "title": manifest.title,
            "total_units": 1,
            "toc": [],
            "units": [
                {
                    "index": 0,
                    "title": manifest.title,
                    "preview": f"{manifest.page_count} pages",
                    "source_id": f"comic:{manifest.item_id}:0",
                    "sentence_count": 0,
                    "progress_total": manifest.page_count,
                    "content_profile": "image_pages",
                    "progress_unit": "page",
                    "capabilities": self.get_capabilities(),
                }
            ],
        }

    async def fetch(self, *args: Any, **kwargs: Any) -> ContentBundle:
        filename = kwargs.get("filename")
        item_id = kwargs.get("item_id")
        unit_index = int(kwargs.get("unit_index") or kwargs.get("chapter_index") or 0)
        if not filename:
            raise ValueError("Comic filename is required")
        if unit_index != 0:
            raise IndexError("Comic MVP supports only unit index 0")
        manifest = await run_in_threadpool(
            self.repository.get_manifest_for_item,
            str(filename),
            str(item_id) if isinstance(item_id, str) and item_id.strip() else None,
        )
        if manifest is None:
            raise FileNotFoundError(f"Comic not found: {filename}")
        return build_comic_bundle_from_manifest(manifest)

    def get_image(
        self,
        filename: str,
        image_path: str,
        *,
        item_id: str | None = None,
        expected_document_revision: str | None = None,
    ) -> tuple[bytes, str]:
        manifest = self.repository.get_manifest_for_item(
            filename,
            item_id,
            expected_document_revision=expected_document_revision,
        )
        if manifest is None:
            raise FileNotFoundError(f"Comic not found: {filename}")
        require_comic_revision(manifest.fingerprint, expected_document_revision)
        with comic_source_snapshot(
            manifest.archive_path, manifest.fingerprint
        ) as snapshot:
            return self._read_page_asset(
                replace(manifest, archive_path=snapshot.path), image_path
            )

    def _read_page_asset(
        self, manifest: ComicManifest, image_path: str
    ) -> tuple[bytes, str]:
        page = next(
            (page for page in manifest.pages if page.asset_path == image_path), None
        )
        if page is None:
            raise ComicArchiveError("Invalid comic page asset path")
        if manifest.format in {"cbr", "rar"}:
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
            data, media_type = read_rar_page_bytes(
                manifest.archive_path,
                page.entry_name,
                tool_command=tool.command,
                timeout_seconds=settings.COMIC_ARCHIVE_TIMEOUT_SECONDS,
                max_page_bytes=settings.COMIC_ARCHIVE_MAX_PAGE_BYTES,
            )
            return get_optimized_comic_page_asset(manifest, page, data, media_type)
        if manifest.format == "epub":
            data, media_type = read_epub_comic_page_bytes(manifest, image_path)
            return get_optimized_comic_page_asset(manifest, page, data, media_type)
        with ZipFile(manifest.archive_path) as zf:
            data = zf.read(page.entry_name)
        return get_optimized_comic_page_asset(manifest, page, data, page.media_type)

    def get_cover_thumbnail(
        self,
        filename: str,
        *,
        item_id: str | None = None,
    ) -> tuple[bytes, str] | None:
        manifest = self.repository.get_manifest_for_item(filename, item_id)
        if manifest is None:
            return None
        with comic_source_snapshot(
            manifest.archive_path, manifest.fingerprint
        ) as snapshot:
            return get_or_create_comic_cover_thumbnail_asset(
                replace(manifest, archive_path=snapshot.path)
            )
