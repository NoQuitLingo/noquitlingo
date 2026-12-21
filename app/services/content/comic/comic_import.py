"""Targeted Comic import; ZIP extents or one bounded prepared page at a time.

Build in an admitted worker, then publish outside DB transactions. This module
never discovers a library or promotes an incomplete page directory to Ready.
"""

import asyncio
from contextlib import asynccontextmanager
from dataclasses import dataclass
import hashlib
from app.language_core.material import material_language
from io import BytesIO
from pathlib import Path
import shutil
import tempfile
from typing import Literal
from zipfile import ZipFile, is_zipfile

from pydantic import BaseModel, ConfigDict, ValidationError, model_validator
from sqlalchemy import update

from app.config import settings
from app.core.datetime_utils import utc_now
from app.models.content.content_orm import SourceItemUnit
from app.models.content.content_publication_schemas import (
    ContentPublicationSpec,
    ContentResourceSpec,
    ContentUnitSpec,
    WholeObjectDelivery,
    ZipMemberDelivery,
)
from app.models.content.cover_variant_schemas import COVER_VARIANT_RECIPE
from app.services.content.comic.comic_cover_service import build_comic_cover_asset_url
from app.services.content.core.content_publications import ContentPublicationError
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.core.cover_preparation import (
    build_cover_variants,
    publish_cover_variants,
)
from app.services.content.core.file_preparation import prepare_content_files
from app.services.content.core.library_entries import lock_imported_item
from app.services.content.core.reader_sql_snapshot import discard_reader_failure_frames
from app.services.content.core.zip_members import ZipMemberArchive, ZipMemberLimits
from app.services.content.index.content_index_repository import upsert_source_item_unit
from app.services.content.index.managed_build_policy import record_managed_build_policy
from app.services.content_providers.comic.archive_reader import (
    ComicArchiveError,
    _normalize_entry_name,
    list_rar_pages,
    read_rar_page_bytes,
)
from app.services.content_providers.comic.archive_tool import (
    ArchiveToolConfig,
    resolve_archive_tool,
)
from app.services.content_providers.comic.delivery_manifest import (
    ComicDeliveryManifest,
    ComicDeliveryPage,
    ComicDirectoryMetadata,
    ComicPageMetadata,
    ComicPreparedImage,
    validate_comic_pages,
)
from app.services.content_providers.comic.epub_comic_adapter import (
    build_epub_comic_manifest,
)
from app.services.content_providers.comic.image_metadata import (
    read_image_dimensions_from_stream,
)
from app.services.content_providers.comic.manifest import (
    build_comic_manifest,
    build_comic_manifest_from_pages,
)
from app.services.content_providers.comic.manifest_builder import (
    build_comic_capabilities,
)
from app.services.content_providers.epub.artifact_codec import canonical_json_bytes
from app.services.core.managed_storage import fingerprint
from app.services.core.storage_work import drain_task

COMIC_IMPORT_BUILD_VERSION = 2
COMIC_CANDIDATE_NAME = "candidate.json"
COMIC_MANIFEST_NAME = "resources.json"
COMIC_DIRECTORY_MAX_BYTES = 8 * 1024 * 1024


class ComicImportError(ValueError):
    def __init__(self, code="content.invalid_candidate"):
        self.code = code
        super().__init__(code)


class ComicImportPage(ComicPageMetadata):
    # Private worker lookup only. Not a public locator or a filesystem destination.
    entry_name: str
    member: ZipMemberDelivery | None = None

    @model_validator(mode="after")
    def safe_entry(self):
        if _normalize_entry_name(self.entry_name) != self.entry_name:
            raise ValueError("noncanonical comic entry")
        return self


class ComicImportCandidate(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)
    format_version: Literal[1] = 1
    container: Literal["zip", "rar"]
    metadata: ComicDirectoryMetadata
    pages: tuple[ComicImportPage, ...]

    @model_validator(mode="after")
    def complete_candidate(self):
        validate_comic_pages(self.metadata, self.pages)
        if len({page.entry_name for page in self.pages}) != len(self.pages) or (
            self.container == "rar" and any(page.member for page in self.pages)
        ):
            raise ValueError("ambiguous page representation")
        return self


@dataclass(frozen=True)
class ComicImportSummary:
    item_id: str
    revision: str
    page_count: int
    candidate_sha256: str
    candidate_size: int


@dataclass(frozen=True)
class PublishedComicCandidate:
    manifest: ComicDeliveryManifest
    spec: ContentPublicationSpec


@dataclass(frozen=True)
class _PreparedPage:
    directory: Path
    path: Path
    image: ComicPreparedImage
    dimensions: tuple[int, int] | None

    def close(self):
        shutil.rmtree(self.directory)


def _zip_limits() -> ZipMemberLimits:
    return ZipMemberLimits(
        max_entries=20_000,
        max_entry_bytes=settings.COMIC_ARCHIVE_MAX_PAGE_BYTES,
        max_expanded_bytes=16 * 1024 * 1024 * 1024,
        max_ratio=2000,
    )


def _rar_tool():
    tool = resolve_archive_tool(
        ArchiveToolConfig(
            explicit_tool=settings.COMIC_ARCHIVE_TOOL,
            bundled_tool=settings.COMIC_ARCHIVE_BUNDLED_TOOL,
        )
    )
    if tool is None:
        raise ComicArchiveError(
            "Comic archive support unavailable",
            diagnostic_code="rar_backend_unavailable",
        )
    return tool


def _bounded_json(value) -> bytes:
    encoded = canonical_json_bytes(value.model_dump(mode="json"))
    if len(encoded) > COMIC_DIRECTORY_MAX_BYTES:
        raise ComicImportError("content.candidate_metadata_limit")
    return encoded


def build_comic_import_candidate(
    source: Path,
    output_dir: Path,
    *,
    item_id: str,
    filename: str,
    fallback_title: str | None = None,
) -> ComicImportSummary:
    """Validate direct pages, record fallback work, and return only small IPC data.

    The caller owns the admitted immutable input and workspace. Alternate-codec
    ZIP and RAR images remain unprepared here; publication must finish every page.
    """
    source, output_dir = source.resolve(), output_dir.resolve()
    format_name = Path(filename).suffix.lower().lstrip(".")
    if (
        source.is_relative_to(output_dir)
        or format_name not in {"cbz", "zip", "cbr", "rar", "epub"}
        or not 0
        < source.stat().st_size
        <= min(settings.COMIC_ARCHIVE_MAX_BYTES, 2 * 1024 * 1024 * 1024)
    ):
        raise ComicImportError()
    output_dir.mkdir(exist_ok=False)
    try:
        identity = fingerprint(source)
        pages = []
        if is_zipfile(source):
            container = "zip"
            # Preflight the entire directory before old XML/image-header readers.
            with ZipMemberArchive(source, limits=_zip_limits()) as archive:
                manifest = (
                    build_epub_comic_manifest
                    if format_name == "epub"
                    else build_comic_manifest
                )(archive_path=source, filename=filename, item_id=item_id)
                if len(manifest.pages) > settings.COMIC_ARCHIVE_MAX_PAGES:
                    raise ComicImportError("content.archive_limit")
                for page in manifest.pages:
                    size = archive.declared_size(page.entry_name)
                    pages.append(
                        ComicImportPage(
                            **{
                                name: getattr(page, name)
                                for name in ComicPageMetadata.model_fields
                                if name != "byte_size"
                            },
                            byte_size=size,
                            entry_name=page.entry_name,
                            member=archive.qualify(page.entry_name),
                        )
                    )
        else:
            container = "rar"
            with source.open("rb") as stream:
                magic = stream.read(8)
            if format_name not in {"cbr", "rar"} or not (
                magic.startswith(b"Rar!\x1a\x07\x00")
                or magic == b"Rar!\x1a\x07\x01\x00"
            ):
                raise ComicImportError("content.invalid_archive")
            tool = _rar_tool()
            raw_pages = list_rar_pages(
                source,
                tool_command=tool.command,
                timeout_seconds=settings.COMIC_ARCHIVE_TIMEOUT_SECONDS,
                max_list_output_bytes=settings.COMIC_ARCHIVE_MAX_LIST_OUTPUT_BYTES,
                max_pages=settings.COMIC_ARCHIVE_MAX_PAGES,
            )
            manifest = build_comic_manifest_from_pages(
                archive_path=source, filename=filename, item_id=item_id, pages=raw_pages
            )
            for page in manifest.pages:
                if page.byte_size is not None and not (
                    0 < page.byte_size <= settings.COMIC_ARCHIVE_MAX_PAGE_BYTES
                ):
                    raise ComicImportError("content.archive_limit")
                pages.append(
                    ComicImportPage(
                        **{
                            name: getattr(page, name)
                            for name in ComicPageMetadata.model_fields
                        },
                        entry_name=page.entry_name,
                    )
                )
        cover_page = next(
            page for page in pages if page.asset_path == manifest.cover_asset_path
        )
        if container == "zip":
            with ZipFile(source) as archive:
                with archive.open(cover_page.entry_name) as image:
                    covers = build_cover_variants(image, output_dir)
        else:
            cover_bytes, _ = read_rar_page_bytes(
                source,
                cover_page.entry_name,
                tool_command=tool.command,
                timeout_seconds=settings.COMIC_ARCHIVE_TIMEOUT_SECONDS,
                max_page_bytes=settings.COMIC_ARCHIVE_MAX_PAGE_BYTES,
            )
            with BytesIO(cover_bytes) as image:
                covers = build_cover_variants(image, output_dir)
            del cover_bytes
        if (
            manifest.fingerprint.document_revision != f"sha256:{identity.sha256}"
            or fingerprint(source) != identity
        ):
            raise ComicImportError("content.source_changed")
        metadata = ComicDirectoryMetadata(
            item_id=item_id,
            filename=filename,
            title=(
                fallback_title
                if fallback_title and manifest.title == Path(filename).stem
                else manifest.title
            ),
            format=format_name,
            source_sha256=identity.sha256,
            source_size=identity.size_bytes,
            build_fingerprint=hashlib.sha256(
                canonical_json_bytes(
                    {
                        "source": identity.sha256,
                        "import_version": COMIC_IMPORT_BUILD_VERSION,
                        "cover_recipe": COVER_VARIANT_RECIPE,
                        "format": format_name,
                        "container": container,
                    }
                )
            ).hexdigest(),
            page_count=len(pages),
            cover_asset_path=manifest.cover_asset_path,
            comic_metadata=manifest.metadata,
            cover_variants=covers,
        )
        candidate = ComicImportCandidate(
            container=container, metadata=metadata, pages=tuple(pages)
        )
        encoded = _bounded_json(candidate)
        with (output_dir / COMIC_CANDIDATE_NAME).open("xb") as output:
            output.write(encoded)
        return ComicImportSummary(
            item_id,
            metadata.revision,
            metadata.page_count,
            hashlib.sha256(encoded).hexdigest(),
            len(encoded),
        )
    except BaseException:
        shutil.rmtree(output_dir)
        raise


def load_comic_import_candidate(output_dir, summary) -> ComicImportCandidate:
    if not 0 < summary.candidate_size <= COMIC_DIRECTORY_MAX_BYTES:
        raise ComicImportError()
    with (output_dir / COMIC_CANDIDATE_NAME).open("rb") as stream:
        encoded = stream.read(summary.candidate_size + 1)
    if (
        len(encoded) > COMIC_DIRECTORY_MAX_BYTES
        or len(encoded) != summary.candidate_size
        or hashlib.sha256(encoded).hexdigest() != summary.candidate_sha256
    ):
        raise ComicImportError()
    try:
        candidate = ComicImportCandidate.model_validate_json(encoded)
    except (ValidationError, ComicArchiveError):
        raise ComicImportError() from None
    metadata = candidate.metadata
    if (metadata.item_id, metadata.revision, metadata.page_count) != (
        summary.item_id,
        summary.revision,
        summary.page_count,
    ):
        raise ComicImportError()
    return candidate


def _prepare_page(source, output_dir, candidate, page) -> _PreparedPage:
    directory = Path(tempfile.mkdtemp(prefix="page-", dir=output_dir))
    path = directory / "original"
    try:
        if candidate.container == "zip":
            with ZipMemberArchive(source, limits=_zip_limits()) as archive:
                if archive.prepare(page.entry_name, fallback_path=path) is not None:
                    raise ComicImportError("content.source_changed")
        else:
            data, media_type = read_rar_page_bytes(
                source,
                page.entry_name,
                tool_command=_rar_tool().command,
                timeout_seconds=settings.COMIC_ARCHIVE_TIMEOUT_SECONDS,
                max_page_bytes=settings.COMIC_ARCHIVE_MAX_PAGE_BYTES,
            )
            if media_type != page.media_type:
                raise ComicImportError()
            with path.open("xb") as output:
                output.write(data)
            del data
        identity = fingerprint(path)
        if not 0 < identity.size_bytes <= settings.COMIC_ARCHIVE_MAX_PAGE_BYTES or (
            page.byte_size is not None and identity.size_bytes != page.byte_size
        ):
            raise ComicImportError("content.invalid_member")
        with path.open("rb") as stream:
            dimensions = read_image_dimensions_from_stream(stream)
        return _PreparedPage(
            directory,
            path,
            ComicPreparedImage(sha256=identity.sha256, size_bytes=identity.size_bytes),
            dimensions,
        )
    except BaseException:
        shutil.rmtree(directory)
        raise


@asynccontextmanager
async def _prepared_page(files, source, output_dir, candidate, page):
    # Native RAR stdout can coexist with the returned bytes. One page is owned
    # through publication/physical cleanup, including cancellation and failures.
    size = (
        page.byte_size
        if page.byte_size is not None
        else settings.COMIC_ARCHIVE_MAX_PAGE_BYTES
    )
    with files.read_cache.reserve(2 * size):
        try:
            prepared = await files.work.run(
                _prepare_page,
                source,
                output_dir,
                candidate,
                page,
                discard=lambda result: result.close(),
            )
            try:
                yield prepared
            finally:
                cleanup = asyncio.create_task(files.work.run(prepared.close))
                try:
                    await asyncio.shield(cleanup)
                except asyncio.CancelledError:
                    await drain_task(cleanup)
                    raise
        except BaseException as exc:
            discard_reader_failure_frames(exc)
            raise


def _write_directory(output_dir, manifest):
    encoded = _bounded_json(manifest)
    path = output_dir / COMIC_MANIFEST_NAME
    try:
        with path.open("xb") as stream:
            stream.write(encoded)
    except FileExistsError:
        with path.open("rb") as stream:
            if stream.read(len(encoded) + 1) != encoded:
                raise ComicImportError() from None
    return path, hashlib.sha256(encoded).hexdigest(), len(encoded)


@asynccontextmanager
async def publish_comic_candidate(
    files, session_factory, *, operation_key, source, output_dir, summary
):
    async with prepare_content_files(
        files, session_factory, kind="comic", operation_key=operation_key
    ) as publish:
        candidate = await files.work.run(
            load_comic_import_candidate, output_dir, summary
        )
        metadata = candidate.metadata
        original_type = {"zip": "application/zip", "rar": "application/vnd.rar"}[
            candidate.container
        ]
        if metadata.format == "epub":
            original_type = "application/epub+zip"
        original = await publish(
            "source",
            source,
            original_type,
            metadata.source_sha256,
            metadata.source_size,
        )
        resources = [
            ContentResourceSpec(
                key="source",
                role="source",
                object_id=original,
                media_type=original_type,
                delivery=WholeObjectDelivery(),
            )
        ]
        pages = []
        for page in candidate.pages:
            values = {
                name: getattr(page, name) for name in ComicPageMetadata.model_fields
            }
            if page.member is not None:
                delivery, object_id = page.member, original
                resolved = ComicDeliveryPage(**values, member=page.member)
            else:
                async with _prepared_page(
                    files, source, output_dir, candidate, page
                ) as prepared:
                    object_id = await publish(
                        page.asset_path,
                        prepared.path,
                        page.media_type,
                        prepared.image.sha256,
                        prepared.image.size_bytes,
                    )
                    values["byte_size"] = prepared.image.size_bytes
                    if prepared.dimensions:
                        values["width"], values["height"] = prepared.dimensions
                    resolved = ComicDeliveryPage(**values, prepared=prepared.image)
                    delivery = WholeObjectDelivery()
            pages.append(resolved)
            resources.append(
                ContentResourceSpec(
                    key=page.asset_path,
                    role="image",
                    object_id=object_id,
                    media_type=page.media_type,
                    delivery=delivery,
                )
            )
            if page.asset_path == metadata.cover_asset_path:
                resources.append(
                    ContentResourceSpec(
                        key="cover",
                        role="cover",
                        object_id=object_id,
                        media_type=page.media_type,
                        delivery=delivery,
                    )
                )
        # The caller's input lease spans preparation. Detect an accidental mutable
        # input replacement before making the complete directory eligible to activate.
        identity = await files.work.run(fingerprint, source)
        if (identity.sha256, identity.size_bytes) != (
            metadata.source_sha256,
            metadata.source_size,
        ):
            raise ComicImportError("content.source_changed")
        resources.extend(
            await publish_cover_variants(publish, output_dir, metadata.cover_variants)
        )
        manifest = ComicDeliveryManifest(metadata=metadata, pages=tuple(pages))
        path, digest, size = await files.work.run(
            _write_directory, output_dir, manifest
        )
        directory = await publish("resources", path, "application/json", digest, size)
        resources.append(
            ContentResourceSpec(
                key="resources",
                role="resource_manifest",
                object_id=directory,
                media_type="application/json",
                delivery=WholeObjectDelivery(),
            )
        )
        spec = ContentPublicationSpec(
            kind="comic",
            revision=metadata.revision,
            build_fingerprint=metadata.build_fingerprint,
            resources=tuple(resources),
            units=(
                ContentUnitSpec(
                    source_id=metadata.source_id, unit_index=0, resource_key="resources"
                ),
            ),
        )
        yield PublishedComicCandidate(manifest, spec)


async def activate_managed_comic_index(
    db,
    *,
    item_id: int,
    candidate: PublishedComicCandidate,
    expected_index_fingerprint: str | None,
) -> None:
    """Caller commits this, typed map activation and current intake inclusion together."""
    metadata = candidate.manifest.metadata
    await lock_imported_item(db, item_id)
    # The publication lock refreshes metadata only. This writer preserves fields
    # from the authoritative payload, so load it explicitly after that refresh.
    item = await get_source_item_content(db, item_id)
    if item is None:
        raise ContentPublicationError("content.revision_changed")
    detail = dict(item.detail_json or {})
    if (
        item.item_type != "comic_book"
        or item.status not in {"active", "processing"}
        or item.item_id != metadata.item_id
        or item.checksum != metadata.revision
        or detail.get("index_fingerprint") != expected_index_fingerprint
    ):
        raise ContentPublicationError("content.revision_changed")
    capabilities = build_comic_capabilities()
    unit_detail = {
        "filename": metadata.filename,
        "format": metadata.format,
        "page_count": metadata.page_count,
        **material_language(metadata.revision, tags=[metadata.comic_metadata.language]),
        "document_revision": metadata.revision,
        "cover_asset_path": metadata.cover_asset_path,
        "metadata": metadata.comic_metadata.to_dict(),
        "index_status": "indexed",
        "indexed_at": utc_now().isoformat(),
    }
    await upsert_source_item_unit(
        db,
        source_item_id=item.id,
        unit_index=0,
        generation=0,
        payload={
            "source_id": metadata.source_id,
            "source_type": "comic",
            "title": metadata.title,
            "preview": f"{metadata.page_count} pages",
            "progress_unit": "page",
            "progress_total": metadata.page_count,
            "content_profile": "image_pages",
            "capabilities_json": capabilities,
            "detail_json": unit_detail,
            "status": "active",
        },
    )
    await db.execute(
        update(SourceItemUnit)
        .where(
            SourceItemUnit.source_item_id == item.id,
            SourceItemUnit.unit_index != 0,
            SourceItemUnit.status != "inactive",
        )
        .values(status="inactive", updated_at=utc_now())
    )
    for obsolete in ("source_mtime_ns", "index_error", "problem_reason", "cover"):
        detail.pop(obsolete, None)
    detail.update(unit_detail)
    detail.update(index_fingerprint=metadata.build_fingerprint, indexed_units=1)
    if metadata.cover_variants is not None:
        detail["cover"] = metadata.cover_variants.shelf_metadata()
    item.detail_json = detail
    item.title = metadata.title
    item.summary = f"{metadata.page_count} pages"
    # The original cover aliases its page; small variants are separate receipts.
    item.cover_url = build_comic_cover_asset_url(
        item.item_id,
        "cover-large" if metadata.cover_variants else "cover",
        (detail.get("cover") or {}).get("version"),
    )
    item.capabilities_json = capabilities
    item.status = "active"
    item.size_bytes = metadata.source_size
    item.updated_at = utc_now()
    record_managed_build_policy(item, kind="comic")
    await db.flush()
