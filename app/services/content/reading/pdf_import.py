"""Targeted PDF import: one retained original plus a small attested directory.

No raster-per-page copy, full-file read cache, discovery or request-time identity
hash. Build in an admitted fresh worker; publish outside DB transactions; activate
index/private inclusion with the typed map in one short transaction.
"""

from contextlib import asynccontextmanager
from dataclasses import dataclass
import hashlib
from io import BytesIO
from pathlib import Path
import shutil

from pydantic import ValidationError
from sqlalchemy import update

from app.core.datetime_utils import utc_now
from app.models.content.cover_variant_schemas import COVER_VARIANT_RECIPE
from app.services.content.core.cover_preparation import (
    build_cover_variants,
    prepare_cover_source,
    publish_cover_source,
    publish_cover_variants,
)
from app.services.content.core.cover_resource_service import (
    build_local_book_cover_asset_url,
)
from app.services.content.core.file_preparation import prepare_content_files
from app.services.content.core.library_entries import lock_imported_item
from app.models.content.content_orm import SourceItemUnit
from app.models.content.content_publication_schemas import (
    ContentPublicationSpec,
    ContentResourceSpec,
    ContentUnitSpec,
    WholeObjectDelivery,
)
from app.services.content.core.content_publications import ContentPublicationError
from app.services.content.core.content_payloads import get_source_item_content
from app.services.content.index.content_index_repository import upsert_source_item_unit
from app.services.content.index.managed_build_policy import record_managed_build_policy
from app.services.content.reading.pdf_import_summary import PdfImportSummary
from app.services.content.reading.reading_content_indexer import PDF_UNIT_MODEL_VERSION
from app.services.content_providers.epub.artifact_codec import canonical_json_bytes
from app.services.content_providers.pdf.delivery_manifest import PdfDeliveryManifest
from app.services.content_providers.pdf.provider import pdf_language
from app.services.content_providers.pdf.page_tree_policy import (
    inspect_verified_pdf_page_tree,
)
from app.services.content_providers.pdf.provider import PdfProvider, _pdf_capabilities
from app.services.core.managed_storage import fingerprint

PDF_MANIFEST_NAME = "resources.json"
PDF_MANIFEST_MAX_BYTES = 8 * 1024 * 1024
# Bump for changes to directory/attestation semantics; source identity is separate.
PDF_IMPORT_BUILD_VERSION = 3


class PdfImportError(ValueError):
    def __init__(self, code="content.invalid_candidate"):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class PublishedPdfCandidate:
    manifest: PdfDeliveryManifest
    spec: ContentPublicationSpec


def build_pdf_import_candidate(
    source: Path,
    output_dir: Path,
    *,
    item_id: str,
    filename: str,
    title: str,
    cover_path: Path | None = None,
) -> PdfImportSummary:
    """Inspect one received/validated PDF without a second local snapshot copy."""
    source, output_dir = source.resolve(), output_dir.resolve()
    if (
        source.is_relative_to(output_dir)
        or not 0 < source.stat().st_size <= 2 * 1024 * 1024 * 1024
    ):
        raise PdfImportError()
    output_dir.mkdir(exist_ok=False)
    try:
        identity = fingerprint(source)
        provider = PdfProvider(
            main_dir=source.parent, local_dir=source.parent, library_dir=source.parent
        )
        metadata = provider.inspect_input(
            source, item_id=item_id, filename=filename, title=title
        )
        policy = inspect_verified_pdf_page_tree(
            source, expected_page_count=metadata.page_count
        )
        # Raster presentation is optional; unavailable cover pixels must not
        # reject an otherwise valid document. Writing prepared files is outside
        # this fallback: disk/publication failures cannot leave dangling aliases.
        covers = None
        source_cover = None
        if cover_path is not None:
            source_cover, covers = prepare_cover_source(cover_path, output_dir)
        else:
            try:
                cover_bytes = provider.render_input_cover(source)
            except Exception:
                cover_bytes = None
            if cover_bytes is not None:
                with BytesIO(cover_bytes) as image:
                    covers = build_cover_variants(image, output_dir)
                del cover_bytes
        build_fingerprint = hashlib.sha256(
            canonical_json_bytes(
                {
                    "source": identity.sha256,
                    "import_version": PDF_IMPORT_BUILD_VERSION,
                    "cover_recipe": COVER_VARIANT_RECIPE,
                    "source_cover": source_cover.model_dump(mode="json")
                    if source_cover is not None
                    else None,
                    "unit_model_version": PDF_UNIT_MODEL_VERSION,
                }
            )
        ).hexdigest()
        manifest = PdfDeliveryManifest(
            source_sha256=identity.sha256,
            source_size=identity.size_bytes,
            build_fingerprint=build_fingerprint,
            metadata=metadata,
            pdf_load_policy=policy,
            cover_variants=covers,
            source_cover=source_cover,
        )
        encoded = canonical_json_bytes(manifest.model_dump(mode="json"))
        if len(encoded) > PDF_MANIFEST_MAX_BYTES:
            raise PdfImportError("content.candidate_metadata_limit")
        if fingerprint(source) != identity:
            raise PdfImportError("content.source_changed")
        with (output_dir / PDF_MANIFEST_NAME).open("xb") as output:
            output.write(encoded)
        return PdfImportSummary(
            manifest.revision,
            item_id,
            metadata.page_count,
            hashlib.sha256(encoded).hexdigest(),
            len(encoded),
        )
    except BaseException:
        shutil.rmtree(output_dir)
        raise


def load_pdf_import_candidate(
    output_dir: Path, summary: PdfImportSummary
) -> PdfDeliveryManifest:
    if not 0 < summary.manifest_size <= PDF_MANIFEST_MAX_BYTES:
        raise PdfImportError()
    with (output_dir / PDF_MANIFEST_NAME).open("rb") as source:
        encoded = source.read(summary.manifest_size + 1)
    if (
        len(encoded) > PDF_MANIFEST_MAX_BYTES
        or len(encoded) != summary.manifest_size
        or hashlib.sha256(encoded).hexdigest() != summary.manifest_sha256
    ):
        raise PdfImportError()
    try:
        manifest = PdfDeliveryManifest.model_validate_json(encoded)
    except ValidationError:
        raise PdfImportError() from None
    if (manifest.revision, manifest.metadata.item_id, manifest.metadata.page_count) != (
        summary.revision,
        summary.item_id,
        summary.page_count,
    ):
        raise PdfImportError()
    return manifest


@asynccontextmanager
async def publish_pdf_candidate(
    files, session_factory, *, operation_key, source, output_dir, summary
):
    async with prepare_content_files(
        files, session_factory, kind="pdf", operation_key=operation_key
    ) as publish:
        manifest = await files.work.run(load_pdf_import_candidate, output_dir, summary)
        original = await publish(
            "source",
            source,
            "application/pdf",
            manifest.source_sha256,
            manifest.source_size,
        )
        directory = await publish(
            "resources",
            output_dir / PDF_MANIFEST_NAME,
            "application/json",
            summary.manifest_sha256,
            summary.manifest_size,
        )
        covers = await publish_cover_variants(
            publish, output_dir, manifest.cover_variants
        )
        if manifest.source_cover is not None:
            source_covers = await publish_cover_source(
                publish, output_dir, manifest.source_cover
            )
            if not covers:
                covers = tuple(
                    source_covers[-1].model_copy(update={"key": key})
                    for key in ("cover-thumb", "cover-large")
                )
            covers += source_covers
        elif covers:
            covers += (covers[-1].model_copy(update={"key": "cover"}),)
        spec = ContentPublicationSpec(
            kind="pdf",
            revision=manifest.revision,
            build_fingerprint=manifest.build_fingerprint,
            resources=(
                ContentResourceSpec(
                    key="document",
                    role="source",
                    object_id=original,
                    media_type="application/pdf",
                    delivery=WholeObjectDelivery(),
                ),
                ContentResourceSpec(
                    key="resources",
                    role="resource_manifest",
                    object_id=directory,
                    media_type="application/json",
                    delivery=WholeObjectDelivery(),
                ),
                *covers,
            ),
            units=(
                ContentUnitSpec(
                    source_id=manifest.source_id, unit_index=0, resource_key="document"
                ),
            ),
        )
        yield PublishedPdfCandidate(manifest, spec)


async def activate_managed_pdf_index(
    db,
    *,
    item_id: int,
    candidate: PublishedPdfCandidate,
    expected_index_fingerprint: str | None,
) -> None:
    """Commit with typed activation/current inclusion; never re-inspect PDF here."""
    manifest = candidate.manifest
    await lock_imported_item(db, item_id)
    # The publication lock refreshes metadata only. This writer preserves fields
    # from the authoritative payload, so load it explicitly after that refresh.
    item = await get_source_item_content(db, item_id)
    if item is None:
        raise ContentPublicationError("content.revision_changed")
    detail = dict(item.detail_json or {})
    if (
        item.item_type != "book"
        or item.status not in {"active", "processing"}
        or detail.get("source_format") != "pdf"
        or item.item_id != manifest.metadata.item_id
        or item.checksum != manifest.revision
        or detail.get("index_fingerprint") != expected_index_fingerprint
    ):
        raise ContentPublicationError("content.revision_changed")
    metadata = manifest.metadata
    policy = manifest.pdf_load_policy.as_dict() if manifest.pdf_load_policy else None
    evidence = pdf_language(metadata, manifest.revision)
    unit_detail = {
        **evidence,
        "filename": metadata.filename,
        "page_count": metadata.page_count,
        "pdf_unit_model_version": PDF_UNIT_MODEL_VERSION,
        "document_revision": manifest.revision,
        "source_size_bytes": manifest.source_size,
        **({"pdf_load_policy": policy} if policy is not None else {}),
    }
    await upsert_source_item_unit(
        db,
        source_item_id=item.id,
        unit_index=0,
        generation=0,
        payload={
            "source_id": manifest.source_id,
            "source_type": "pdf",
            "title": metadata.title,
            "preview": f"{metadata.page_count} pages",
            "progress_unit": "page",
            "progress_total": metadata.page_count,
            "word_count": 0,
            "content_profile": "fixed_layout",
            "capabilities_json": _pdf_capabilities(),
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
    # Managed receipts replace mutable path/stat serving attestations. Do not
    # transplant this removal to the remaining legacy mutable-path runtime.
    detail.pop("source_mtime_ns", None)
    detail.pop("index_error", None)
    detail.pop("cover", None)
    item.cover_url = None
    if manifest.cover_variants is not None:
        detail["cover"] = manifest.cover_variants.shelf_metadata()
    if manifest.cover_variants is not None or manifest.source_cover is not None:
        item.cover_url = build_local_book_cover_asset_url(item.item_id)
    detail.update(
        {
            "filename": metadata.filename,
            "index_status": "indexed",
            "indexed_at": utc_now().isoformat(),
            **evidence,
            "indexed_pdf_item_id": metadata.item_id,
            "indexed_pdf_revision": manifest.revision,
            "page_count": metadata.page_count,
            "pdf_unit_model_version": PDF_UNIT_MODEL_VERSION,
            "indexed_units": 1,
            "index_fingerprint": manifest.build_fingerprint,
        }
    )
    item.detail_json = detail
    item.status = "active"
    item.size_bytes = manifest.source_size
    item.updated_at = utc_now()
    record_managed_build_policy(item, kind="pdf")
    await db.flush()
