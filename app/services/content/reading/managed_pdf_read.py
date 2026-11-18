"""Managed PDF metadata and file-only operations after live SQL admission.

Document GET/HEAD/Range uses managed_byte_response, not this materialization path.
Only explicit text-window/raster operations lease the full immutable input; they
reuse PDFium limits without taking another mutable-source snapshot or rehash.
"""

import re
from urllib.parse import urlencode

from pydantic import ValidationError

from app.services.content.core.content_publications import (
    ContentResourceRead,
    ContentPublicationError,
    resolve_content_resource,
)
from app.services.content.reading.pdf_import import PDF_MANIFEST_MAX_BYTES
from app.services.content_providers.pdf.delivery_manifest import PdfDeliveryManifest
from app.services.content_providers.pdf.provider import PdfProvider
from app.services.content_providers.pdf import runtime as pdf_runtime
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import StorageError
from app.services.core.observability import ApplicationError

_PAGE = re.compile(r"^(pages|page-thumbnails/v1)/([0-9]{1,5})$")


def managed_pdf_error(code="content.resource.unavailable", status=503):
    return ApplicationError(
        code=code,
        status_code=status,
        safe_message="This PDF is unavailable. Reopen it and try again.",
        retryable=status == 503,
        headers={"Cache-Control": "private, no-store"},
    )


def require_pdf_files(files) -> ManagedFiles:
    if not isinstance(files, ManagedFiles):
        raise managed_pdf_error()
    return files


async def resolve_pdf_resource(
    db, *, user_id: str, item_id: int, revision: str, key="document"
):
    try:
        return await resolve_content_resource(
            db,
            user_id=user_id,
            item_id=item_id,
            resource_key=key,
            expected_revision=revision,
        )
    except ContentPublicationError as exc:
        raise managed_pdf_error(
            exc.code, 409 if exc.code == "content.revision_changed" else 404
        ) from None


def _directory(encoded, directory, document):
    try:
        manifest = PdfDeliveryManifest.model_validate_json(encoded)
        if (
            directory.publication_id != document.publication_id
            or manifest.revision != document.revision
            or manifest.source_sha256 != document.object_sha256
            or manifest.source_size != document.object_size
        ):
            raise ValueError("revision changed")
        return manifest
    except (ValidationError, ValueError):
        raise managed_pdf_error("content.resource.integrity.failed", 502) from None


async def pdf_bundle(
    files: ManagedFiles,
    document: ContentResourceRead,
    directory: ContentResourceRead,
    *,
    include_text_layer=False,
    min_page=None,
    max_page=None,
):
    require_pdf_files(files)
    if (
        directory.resource.delivery.kind != "object"
        or not 0 < directory.object_size <= PDF_MANIFEST_MAX_BYTES
    ):
        raise managed_pdf_error("content.resource.integrity.failed", 502)
    try:
        async with files.cached_range(
            directory.resource.object_id, start=0, end=directory.object_size - 1
        ) as encoded:
            manifest = await files.work.run(_directory, encoded, directory, document)
        provider = PdfProvider()
        text = []
        if include_text_layer:
            # Resolve bounds BEFORE a potentially large materialization.
            await files.work.run(
                provider._text_layer_page_window,
                manifest.metadata.page_count,
                min_page=min_page,
                max_page=max_page,
            )
            async with files.materialize(document.resource.object_id) as path:
                text = await files.work.run(
                    provider._extract_text_layer,
                    path,
                    manifest.metadata,
                    min_page=min_page,
                    max_page=max_page,
                )
        bundle = await files.work.run(
            provider._build_bundle,
            manifest.metadata,
            text_layer_pages=text,
            document_revision=manifest.revision,
        )
        if manifest.pdf_load_policy is not None:
            bundle.metadata["pdf_load_policy"] = manifest.pdf_load_policy.as_dict()
        # Token-free logical hint only. The route always performs fresh account,
        # publication and revision admission and works with edge disabled.
        query = urlencode({"revision": document.revision})
        bundle.metadata["document_delivery_url"] = (
            f"/api/content/delivery/pdf/{document.item_id}?{query}"
        )
        return bundle
    except StorageError:
        raise managed_pdf_error() from None
    except (IndexError, ValueError):
        raise managed_pdf_error("pdf.invalid.request", 400) from None


async def pdf_page_image(
    files: ManagedFiles, document: ContentResourceRead, *, path: str, page_count: int
):
    require_pdf_files(files)
    match = _PAGE.fullmatch(path)
    if match is None or int(match[2]) >= page_count:
        raise managed_pdf_error("pdf.invalid.request", 400)
    thumbnail = match[1] != "pages"
    provider = PdfProvider()
    renderer = (
        provider._render_page_thumbnail_webp if thumbnail else provider._render_page_png
    )
    try:
        async with files.materialize(document.resource.object_id) as local:
            payload = await files.work.run(
                pdf_runtime.run_serialized_pdfium, renderer, local, int(match[2])
            )
        return payload, "image/webp" if thumbnail else "image/png"
    except StorageError:
        raise managed_pdf_error() from None
    except (IndexError, ValueError):
        raise managed_pdf_error("pdf.invalid.request", 400) from None
