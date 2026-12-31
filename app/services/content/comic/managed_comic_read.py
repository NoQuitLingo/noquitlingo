"""SQL-admitted Comic metadata and exact selected originals, without archives.

Resolve a fresh ComicRead in a short session, close it, then pass that snapshot
and the response-lifetime AsyncExitStack to these readers. Never cache admission.
Only immutable resource bytes use the shared cache. OCR leases the exact page
file; display uses the existing pure image transforms, not mutable path caches.
File transfer uses bounded buffers, not a complete image RAM reservation. Native
inference memory remains provider-owned; resource exhaustion is retryable.
"""

from contextlib import AsyncExitStack
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
import re

from PIL import Image
from pydantic import ValidationError
from starlette.responses import Response

from app.config import settings
from app.models.content.cover_variant_schemas import COVER_VARIANT_MAX_BYTES
from app.services.content.comic.comic_import import COMIC_DIRECTORY_MAX_BYTES
from app.services.content.comic.comic_page_variant_service import (
    _build_optimized_page_bytes,
    _current_config,
)
from app.services.content.core.content_publications import (
    ContentPublicationError,
    ContentResourceRead,
    resolve_content_resource,
)
from app.services.content.core.local_retention import retained_image_response
from app.services.content.core.managed_resource_read import (
    decoded_size,
    read_resource_bytes,
    write_resource,
)
from app.services.content.core.managed_resource_response import (
    managed_resource_response,
)
from app.services.content_providers.comic.delivery_manifest import ComicDeliveryManifest
from app.services.content_providers.comic.manifest_builder import (
    build_comic_bundle_from_manifest,
)
from app.services.core.managed_byte_response import ManagedStreamingResponse
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import StorageError
from app.services.core.observability import ApplicationError
from app.services.core.source_id import parse_strict_source_id

_PAGE = re.compile(r"^pages/(0|[1-9][0-9]{0,3})$")
# Durable directory schema bound, not a new request-time logical page limit.
_MAX_ORIGINAL_BYTES = 2 * 1024**3
_COVER_VARIANTS = {"cover-thumb", "cover-large"}
# Match the desktop helper's input limits without tightening display-page policy.
_DEVICE_PAGE_BYTES = 50 * 1024**2
_DEVICE_PAGE_PIXELS = 40_000_000
_DEVICE_PAGE_FORMATS = {
    "image/jpeg": "JPEG",
    "image/png": "PNG",
    "image/webp": "WEBP",
    "image/gif": "GIF",
    "image/bmp": "BMP",
}


def comic_error(code="content.resource.unavailable", status=503, *, retryable=False):
    return ApplicationError(
        code=code,
        status_code=status,
        safe_message="This comic is unavailable. Reopen it and try again.",
        retryable=retryable,
        headers={
            "Cache-Control": "private, no-store",
            **({"Retry-After": "1"} if retryable else {}),
        },
    )


def _storage_error(exc):
    if isinstance(exc, MemoryError):
        return comic_error("content.resource.busy", retryable=True)
    if exc.code == "storage.integrity_failed":
        return comic_error("content.resource.integrity.failed", 502)
    busy = exc.code == "storage.busy"
    return comic_error(
        "content.resource.busy" if busy else "content.resource.unavailable",
        retryable=busy or exc.retryable,
    )


def _image_key(path):
    if path in {"cover", *_COVER_VARIANTS}:
        return path
    if isinstance(path, str) and _PAGE.fullmatch(path):
        return path
    raise comic_error("comic.invalid.request", 400)


@dataclass(frozen=True)
class ComicRead:
    source_id: str
    source: ContentResourceRead
    directory: ContentResourceRead
    image: ContentResourceRead | None = None
    path: str | None = None


def _validate_read(read: ComicRead):
    resources = [read.source, read.directory]
    if read.image is not None:
        resources.append(read.image)
    if any(resource.kind != "comic" for resource in resources):
        raise comic_error("content.resource.integrity.failed", 502)
    if len({(r.item_id, r.publication_id, r.revision) for r in resources}) != 1:
        raise comic_error("content.revision_changed", 409)
    if (
        read.source.resource.key != "source"
        or read.source.resource.role != "source"
        or read.source.resource.delivery.kind != "object"
        or read.directory.resource.key != "resources"
        or read.directory.resource.role != "resource_manifest"
        or read.directory.resource.delivery.kind != "object"
        or read.directory.resource.media_type != "application/json"
        or not 0 < read.directory.object_size <= COMIC_DIRECTORY_MAX_BYTES
        or read.source.revision != "sha256:" + read.source.object_sha256
    ):
        raise comic_error("content.resource.integrity.failed", 502)
    if (read.image is None) != (read.path is None):
        raise comic_error("comic.invalid.request", 400)
    if read.image is not None:
        key = _image_key(read.path)
        if read.image.resource.key != key or read.image.resource.role != (
            "cover" if key == "cover" or key in _COVER_VARIANTS else "image"
        ):
            raise comic_error("content.resource.integrity.failed", 502)
        if key in _COVER_VARIANTS and (
            read.image.resource.delivery.kind != "object"
            or read.image.resource.media_type != "image/webp"
            or not 0 < read.image.object_size <= COVER_VARIANT_MAX_BYTES
        ):
            raise comic_error("content.resource.integrity.failed", 502)


async def resolve_comic_read(
    db, *, user_id, item_id, source_id, revision=None, path=None
) -> ComicRead:
    """SQL only; resolve the indexed unit even for pages/covers, before any cache.

    path=None selects metadata. Images accept only pages/{index}, cover (original
    alias), or the imported cover-thumb/cover-large variants. A supplied revision is
    exact, never rebound. The caller must close its session before byte work.
    """
    parsed = parse_strict_source_id(source_id)
    if (
        parsed is None
        or parsed.source_type != "comic"
        or parsed.unit_index != 0
        or source_id != f"comic:{parsed.item_id}:0"
    ):
        raise comic_error("comic.invalid.request", 400)
    key = _image_key(path) if path is not None else None
    try:
        directory = await resolve_content_resource(
            db,
            user_id=user_id,
            item_id=item_id,
            source_id=source_id,
            expected_revision=revision,
        )
        source = await resolve_content_resource(
            db,
            user_id=user_id,
            item_id=item_id,
            resource_key="source",
            expected_revision=directory.revision,
        )
        image = (
            await resolve_content_resource(
                db,
                user_id=user_id,
                item_id=item_id,
                resource_key=key,
                expected_revision=directory.revision,
            )
            if key is not None
            else None
        )
    except ContentPublicationError as exc:
        if exc.code == "content.revision_changed":
            raise comic_error(exc.code, 409) from None
        if exc.code == "content.not_found":
            raise comic_error(exc.code, 404) from None
        raise comic_error("content.resource.integrity.failed", 502) from None
    result = ComicRead(source_id, source, directory, image, path)
    _validate_read(result)
    return result


def _parse_directory(encoded, read):
    try:
        manifest = ComicDeliveryManifest.model_validate_json(encoded)
        metadata = manifest.metadata
        if (
            metadata.source_id != read.source_id
            or metadata.revision != read.source.revision
            or metadata.source_size != read.source.object_size
            or metadata.source_sha256 != read.source.object_sha256
        ):
            raise ValueError("Invalid binding")
        if read.image is not None:
            key = _image_key(read.path)
            if key in _COVER_VARIANTS:
                covers = metadata.cover_variants
                if covers is None:
                    raise ValueError("Missing prepared cover")
                expected = dict(covers.images())[key]
                if (read.image.object_sha256, read.image.object_size) != (
                    expected.sha256,
                    expected.size_bytes,
                ):
                    raise ValueError("Invalid cover binding")
                return manifest
            asset = metadata.cover_asset_path if key == "cover" else key
            page = manifest.pages[int(asset.removeprefix("pages/"))]
            resource = read.image
            if resource.resource.media_type != page.media_type:
                raise ValueError("Invalid media type")
            if page.member is not None:
                if (
                    resource.resource.object_id != read.source.resource.object_id
                    or resource.object_sha256 != metadata.source_sha256
                    or resource.object_size != metadata.source_size
                    or resource.resource.delivery != page.member
                ):
                    raise ValueError("Invalid member binding")
            elif (
                resource.resource.delivery.kind != "object"
                or resource.object_sha256 != page.prepared.sha256
                or resource.object_size != page.prepared.size_bytes
            ):
                raise ValueError("Invalid prepared binding")
        return manifest
    except (ValidationError, ValueError, IndexError):
        raise comic_error("content.resource.integrity.failed", 502) from None


async def _manifest(files, read, stack):
    if not isinstance(files, ManagedFiles):
        raise comic_error()
    _validate_read(read)
    # Includes parsed directory, public bundle projection and serialization. Keep
    # this response's charge, not its permission, through the caller's stack.
    stack.enter_context(
        files.read_cache.reserve(12 * read.directory.object_size + 128 * 1024)
    )
    async with read_resource_bytes(
        files, read.directory, maximum=COMIC_DIRECTORY_MAX_BYTES
    ) as encoded:
        return await files.work.run(_parse_directory, encoded, read)


async def comic_manifest(files: ManagedFiles, read: ComicRead, stack: AsyncExitStack):
    """Internal metadata for owners such as OCR; never serialize delivery maps."""
    try:
        async with AsyncExitStack() as owned:
            result = await _manifest(files, read, owned)
            stack.push_async_callback(owned.pop_all().aclose)
            return result
    except (StorageError, MemoryError) as exc:
        raise _storage_error(exc) from None


async def comic_bundle(files: ManagedFiles, read: ComicRead, stack: AsyncExitStack):
    try:
        async with AsyncExitStack() as owned:
            manifest = await _manifest(files, read, owned)
            result = await files.work.run(
                build_comic_bundle_from_manifest,
                manifest,
                managed_item_id=read.directory.item_id,
            )
            stack.push_async_callback(owned.pop_all().aclose)
            return result
    except (StorageError, MemoryError) as exc:
        raise _storage_error(exc) from None


def _image_working_bytes(payload):
    # Probe only the selected decoded image header; do not load pixels yet.
    with Image.open(BytesIO(payload)) as image:
        return 32 * image.width * image.height + 3 * len(payload) + 128 * 1024


def _display_image(payload, media_type, *, config):
    try:
        optimized = _build_optimized_page_bytes(payload, config)
        if len(optimized) < len(payload):
            return optimized, config.media_type
    except MemoryError:
        raise StorageError("storage.busy", retryable=True) from None
    except Exception:
        # Display optimization is optional; originals remain intact for OCR.
        pass
    return payload, media_type


async def comic_image_response(
    files: ManagedFiles,
    read: ComicRead,
    stack: AsyncExitStack,
    *,
    is_head: bool = False,
    if_none_match: str | None = None,
    retained_content_key: str | None = None,
):
    """Keep optional small display transforms; stream originals on RAM pressure.

    No corruption/provider error selects another representation. A retryable RAM
    refusal exits the bytes/model lease before bounded original delivery begins.
    Admission and immutable source/directory/image binding remain request-owned.
    """
    _validate_read(read)
    if read.image is None:
        raise comic_error("comic.invalid.request", 400)
    try:
        payload, media_type = await comic_image(files, read, stack)
    except ApplicationError as exc:
        if exc.code != "content.resource.busy":
            raise
    else:
        if retained_content_key is not None:
            return await retained_image_response(
                payload,
                media_type,
                key=retained_content_key,
                is_head=is_head,
                if_none_match=if_none_match,
            )
        return Response(
            content=b"" if is_head else payload,
            media_type=media_type,
            headers={
                "Cache-Control": "private, no-store",
                "Content-Length": str(len(payload)),
                "X-Content-Type-Options": "nosniff",
            },
        )
    return await managed_resource_response(
        read.image,
        files,
        method="HEAD" if is_head else "GET",
        maximum=_MAX_ORIGINAL_BYTES,
        if_none_match=if_none_match,
    )


def validate_original_request(path: str, revision: str | None) -> None:
    if not _PAGE.fullmatch(path):
        raise comic_error("comic.invalid.request", 400)
    if not revision or not re.fullmatch(r"sha256:[0-9a-f]{64}", revision):
        raise comic_error("comic.invalid.request", 422)


def _check_device_image(path: Path, image_format: str):
    # EPUB and older imports can lack dimensions. Check the actual header
    # before sending any bytes, even when imported dimensions are present.
    try:
        with Image.open(path, formats=[image_format]) as image:
            width, height = image.size
    except Image.DecompressionBombError:
        raise comic_error("comic.page.too_large", 413) from None
    except (OSError, ValueError, SyntaxError):
        raise comic_error("comic.page.unsupported", 415) from None
    if max(width, height) > 65_535 or width * height > _DEVICE_PAGE_PIXELS:
        raise comic_error("comic.page.too_large", 413)


async def comic_original_response(
    files: ManagedFiles, read: ComicRead, *, is_head: bool
):
    """Serve one admitted full original with no display cache key or Range mode."""
    _validate_read(read)
    if read.image is None or not _PAGE.fullmatch(read.path or ""):
        raise comic_error("comic.invalid.request", 400)
    size = decoded_size(read.image)
    if not 0 < size <= min(_DEVICE_PAGE_BYTES, settings.COMIC_ARCHIVE_MAX_PAGE_BYTES):
        raise comic_error("comic.page.too_large", 413)
    media_type = read.image.resource.media_type
    image_format = _DEVICE_PAGE_FORMATS.get(media_type)
    if image_format is None:
        raise comic_error("comic.page.unsupported", 415)
    headers = {
        "Cache-Control": "private, no-store",
        "Content-Encoding": "identity",
        "Content-Length": str(size),
        "X-Content-Type-Options": "nosniff",
        "X-Content-Original-Revision": read.source.revision,
    }
    if is_head:
        return Response(media_type=media_type, headers=headers)

    async def body():
        # First read (including the manifest and image checks) precedes headers.
        # Keep the same verified file through final transfer and disconnect.
        async with AsyncExitStack() as owned:
            path, _ = await comic_original_file(files, read, owned)
            try:
                # Pillow's WebP plugin reads the encoded file at open time.
                with files.read_cache.reserve(size if image_format == "WEBP" else 0):
                    await files.work.run(_check_device_image, path, image_format)
                async with files.work.resource(
                    path.open, "rb", buffering=0, close=lambda handle: handle.close()
                ) as source:
                    while chunk := await files.work.run(source.read, 64 * 1024):
                        yield chunk
            except (MemoryError, StorageError) as exc:
                raise _storage_error(exc) from None

    return ManagedStreamingResponse(body(), media_type=media_type, headers=headers)


async def comic_original_file(
    files: ManagedFiles, read: ComicRead, stack: AsyncExitStack
) -> tuple[Path, str]:
    """Lease one verified original page through the caller's native/provider work.

    Decode only its admitted member/object into a private budgeted workspace.
    The image must not be copied into a complete Python bytes object, optimized,
    or reopened from the archive. The caller drains its consumer before closing
    stack; the existing workspace owner handles cancellation-safe deletion.
    """
    if read.image is None or read.path in _COVER_VARIANTS:
        raise comic_error("comic.invalid.request", 400)
    try:
        async with AsyncExitStack() as owned:
            await _manifest(files, read, owned)
            if files.workspaces is None:
                raise StorageError("storage.invalid_configuration")
            # Bounded multipart transport buffers, held through the provider call.
            # This does not claim to budget the OCR model's native pixel memory.
            owned.enter_context(files.read_cache.reserve(4 * 64 * 1024))
            size = decoded_size(read.image)
            if not 0 < size <= _MAX_ORIGINAL_BYTES:
                raise comic_error("content.resource.integrity.failed", 502)
            workspace = await owned.enter_async_context(files.workspaces.acquire(size))
            media_type = read.image.resource.media_type
            suffix = {
                "image/jpeg": ".jpg",
                "image/png": ".png",
                "image/webp": ".webp",
                "image/gif": ".gif",
                "image/bmp": ".bmp",
            }.get(media_type, ".img")
            destination = workspace.root / f"page{suffix}"
            await write_resource(
                files, read.image, destination, maximum=_MAX_ORIGINAL_BYTES
            )
            stack.push_async_callback(owned.pop_all().aclose)
            return destination, media_type
    except (StorageError, MemoryError) as exc:
        raise _storage_error(exc) from None


async def comic_image(
    files: ManagedFiles,
    read: ComicRead,
    stack: AsyncExitStack,
    *,
    original: bool = False,
) -> tuple[bytes, str]:
    """Return exact OCR bytes, optional display optimization, or cover thumbnail.

    Pixel allocations and response bytes use the same global admission as member
    decoding. No derived disk cache, source materialization or archive open occurs.
    """
    if read.image is None or (original and read.path in _COVER_VARIANTS):
        raise comic_error("comic.invalid.request", 400)
    try:
        async with AsyncExitStack() as owned:
            await _manifest(files, read, owned)
            payload = await owned.enter_async_context(
                read_resource_bytes(files, read.image, maximum=_MAX_ORIGINAL_BYTES)
            )
            result = payload, read.image.resource.media_type
            if (
                not original
                and read.path not in _COVER_VARIANTS
                and settings.COMIC_PAGE_OPTIMIZATION_ENABLED
            ):
                try:
                    working = await files.work.run(_image_working_bytes, payload)
                except MemoryError:
                    raise StorageError("storage.busy", retryable=True) from None
                except StorageError:
                    raise
                except Exception:
                    pass
                else:
                    # Ordinary display optimization is optional: an already
                    # admitted original must not become unreadable merely because
                    # its pixels need more memory than the shared API budget.
                    # Cover variants are already prepared and never enter here.
                    try:
                        owned.enter_context(files.read_cache.reserve(working))
                    except StorageError as exc:
                        if exc.code != "storage.busy":
                            raise
                    else:
                        result = await files.work.run(
                            _display_image,
                            *result,
                            config=_current_config(),
                        )
            stack.push_async_callback(owned.pop_all().aclose)
            return result
    except (StorageError, MemoryError) as exc:
        raise _storage_error(exc) from None
