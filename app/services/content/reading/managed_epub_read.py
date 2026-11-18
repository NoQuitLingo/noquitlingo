"""Exact admitted EPUB chapters/images, independent of permanent local files.

SQL supplies one immutable revision's maps. Only its shared context and selected
chapter are decoded; admitted forward neighbors may share a bounded compressed
read. No canonical/source scan, parser, native seek index, repair or personal
overlay cache lives here. Large-unit transport qualification remains separate
from this byte-bounded in-process projection lane.
"""

from contextlib import AsyncExitStack
from dataclasses import dataclass
import json

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.content.core.content_publications import (
    ContentPublicationError,
    ContentResourceRead,
    resolve_content_resource,
)
from app.services.content.core.managed_resource_read import (
    decoded_size,
    read_resource_bytes,
)
from app.services.content.core.managed_resource_response import (
    managed_resource_response,
)
from app.services.content.index.content_index_query_service import (
    IndexedEpubUnitIdentity,
    resolve_indexed_epub_asset_resource,
    resolve_indexed_epub_unit_identity,
)
from app.services.content.reading.epub_import_builder import MAX_RESOURCE_BYTES
from app.services.content_providers.epub.artifact_codec import (
    EpubArtifactCodecError,
    artifact_article_from_payload,
    canonical_json_bytes,
    epub_package_from_payload,
)
from app.services.content_providers.epub.delivery_manifest import (
    EpubDeliveryManifest,
    article_descriptor,
)
from app.services.content_providers.epub.image_projection import project_image_urls
from app.services.content_providers.epub_provider import EpubLoadResult, EpubProvider
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import StorageError
from app.services.core.observability import ApplicationError

MAX_FRAGMENT_BYTES = 256 * 1024 * 1024  # Existing canonical fragment bound.


def epub_error(code="content.resource.unavailable", status=503):
    return ApplicationError(
        code=code,
        status_code=status,
        safe_message="This book is unavailable. Reopen it and try again.",
        retryable=status == 503,
        headers={"Cache-Control": "private, no-store"},
    )


@dataclass(frozen=True)
class EpubRead:
    indexed: IndexedEpubUnitIdentity
    source_id: str
    chapter: ContentResourceRead
    package: ContentResourceRead
    directory: ContentResourceRead
    chapter_batch_end: int | None = None


async def resolve_epub_resource(db, *, user_id, indexed, key=None, source_id=None):
    try:
        resource = await resolve_content_resource(
            db,
            user_id=user_id,
            item_id=indexed.managed_item_id,
            resource_key=key,
            source_id=source_id,
            expected_revision=indexed.artifact_key,
        )
        if resource.kind != "epub":
            raise ContentPublicationError("content.invalid_publication")
        return resource
    except ContentPublicationError as exc:
        raise epub_error(
            exc.code, 409 if exc.code == "content.revision_changed" else 404
        ) from None


async def resolve_epub_read(db, *, user_id, indexed, source_id):
    chapter = await resolve_epub_resource(
        db, user_id=user_id, indexed=indexed, source_id=source_id
    )
    package = await resolve_epub_resource(
        db, user_id=user_id, indexed=indexed, key="package"
    )
    directory = await resolve_epub_resource(
        db, user_id=user_id, indexed=indexed, key="resources"
    )
    if (
        len({chapter.publication_id, package.publication_id, directory.publication_id})
        != 1
    ):
        raise epub_error("content.revision_changed", 409)
    return EpubRead(indexed, source_id, chapter, package, directory)


async def resolve_managed_epub_read(
    db: AsyncSession,
    *,
    user_id: str,
    source_id: str,
) -> EpubRead | None:
    """Resolve live managed maps, preserving requested vs canonical unit identity.

    Only absent/non-managed identities return None. A known managed book cannot
    fall through to legacy files when its unit or publication is unavailable.
    """
    resource = await resolve_indexed_epub_asset_resource(db, source_id, user_id=user_id)
    if resource is None or resource.managed_item_id is None:
        return None
    if isinstance(resource, IndexedEpubUnitIdentity):
        return await resolve_epub_read(
            db, user_id=user_id, indexed=resource, source_id=source_id
        )

    from app.services.content.core import content_progress_service

    try:
        metadata = (
            await content_progress_service.resolve_content_unit_progress_metadata(
                db,
                user_id=user_id,
                source_type="epub",
                source_id=source_id,
                indexed_only=True,
            )
        )
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        raise epub_error("content.not_found", 404) from None
    canonical_source_id = metadata.canonical_source_id
    indexed = await resolve_indexed_epub_unit_identity(
        db, canonical_source_id, user_id=user_id
    )
    if indexed is None or indexed.managed_item_id != resource.managed_item_id:
        raise epub_error("content.not_found", 404)
    if indexed.artifact_key != resource.artifact_key:
        raise epub_error("content.revision_changed", 409)
    return await resolve_epub_read(
        db, user_id=user_id, indexed=indexed, source_id=canonical_source_id
    )


async def recheck_managed_epub_read(
    db: AsyncSession,
    *,
    user_id: str,
    read: EpubRead,
) -> None:
    """Re-admit the exact canonical read after file work, never a shelf scan.

    The caller owns this short SQL phase. Do not resolve the requested alias
    again: it may now point to a different item or unit.
    """
    with db.no_autoflush:
        indexed = await resolve_indexed_epub_unit_identity(
            db, read.source_id, user_id=user_id
        )
        if (
            indexed is None
            or indexed.managed_item_id is None
            or indexed.managed_item_id != read.indexed.managed_item_id
        ):
            raise epub_error("content.not_found", 404)
        if (
            indexed.artifact_key != read.indexed.artifact_key
            or indexed.chapter_index != read.indexed.chapter_index
        ):
            raise epub_error("content.revision_changed", 409)
        current = await resolve_epub_read(
            db, user_id=user_id, indexed=indexed, source_id=read.source_id
        )
        if (
            current.chapter,
            current.package,
            current.directory,
            indexed.classification_sentence_count,
        ) != (
            read.chapter,
            read.package,
            read.directory,
            read.indexed.classification_sentence_count,
        ):
            raise epub_error("content.revision_changed", 409)


def _json_fragment(encoded):
    value = json.loads(encoded)
    if not isinstance(value, dict) or canonical_json_bytes(value) != encoded:
        raise ValueError("Invalid canonical fragment")
    return value


def _project(read, directory_bytes, package_bytes, article_bytes):
    try:
        directory = EpubDeliveryManifest.model_validate_json(directory_bytes)
        if directory.artifact_key != read.chapter.revision:
            raise ValueError("Revision changed")
        package = epub_package_from_payload(_json_fragment(package_bytes))
        article = artifact_article_from_payload(
            _json_fragment(article_bytes), artifact_key=read.chapter.revision
        )
        index = read.indexed.chapter_index
        expected = directory.articles[index]
        if (
            article_descriptor(
                article, unit_model_version=expected["unit_model_version"]
            )
            != expected
        ):
            raise ValueError("Chapter identity changed")
        article["source_item_id"] = directory.source_item_id
        articles = tuple(
            article if ordinal == index else descriptor
            for ordinal, descriptor in enumerate(directory.articles)
        )
        result = EpubProvider().project_admitted_article(
            EpubLoadResult(read.indexed.filename, package, articles, {}),
            chapter_index=index,
        )
        if result.id != read.source_id:
            raise ValueError("Unit identity changed")
        image_urls = project_image_urls(
            directory, result.blocks, item_id=read.chapter.item_id
        )
        if image_urls:
            result.metadata["image_delivery_urls"] = image_urls
        return result
    except (
        ValidationError,
        EpubArtifactCodecError,
        ValueError,
        TypeError,
        KeyError,
        IndexError,
    ):
        raise epub_error("content.resource.integrity.failed", 502) from None


async def epub_bundle(files: ManagedFiles, read: EpubRead, stack: AsyncExitStack):
    if not isinstance(files, ManagedFiles):
        raise epub_error()
    if (
        read.chapter.resource.delivery.kind != "gzip_member"
        or read.package.resource.delivery.kind != "gzip_member"
        or read.directory.resource.delivery.kind != "object"
    ):
        raise epub_error("content.resource.integrity.failed", 502)
    try:
        # Charge decoded model/projection/serialization working memory to the same
        # App budget. The request stack retains it through HTTP response teardown.
        # This is admission, not an unbounded per-book decoded cache.
        size = sum(
            decoded_size(resource)
            for resource in (read.chapter, read.package, read.directory)
        )
        stack.enter_context(files.read_cache.reserve(12 * size + 128 * 1024))
        async with AsyncExitStack() as raw:
            directory = await raw.enter_async_context(
                read_resource_bytes(files, read.directory, maximum=MAX_RESOURCE_BYTES)
            )
            package = await raw.enter_async_context(
                read_resource_bytes(files, read.package, maximum=MAX_FRAGMENT_BYTES)
            )
            article = await raw.enter_async_context(
                read_resource_bytes(
                    files,
                    read.chapter,
                    maximum=MAX_FRAGMENT_BYTES,
                    batch_end=read.chapter_batch_end,
                )
            )
            return await files.work.run(_project, read, directory, package, article)
    except StorageError as exc:
        integrity = exc.code == "storage.integrity_failed"
        raise epub_error(
            "content.resource.integrity.failed"
            if integrity
            else "content.resource.unavailable",
            502 if integrity else 503,
        ) from None


async def epub_image_response(files, resource, *, is_head=False, if_none_match=None):
    """Own small cached or bounded streamed originals through the final HTTP send."""
    if not isinstance(files, ManagedFiles):
        raise epub_error()
    if resource.resource.role not in {"image", "cover"}:
        raise epub_error("content.not_found", 404)
    return await managed_resource_response(
        resource,
        files,
        method="HEAD" if is_head else "GET",
        maximum=64 * 1024 * 1024,  # Existing expanded EPUB entry boundary.
        if_none_match=if_none_match,
        cache_small=True,
    )


async def epub_image(files, resource, stack):
    if not isinstance(files, ManagedFiles):
        raise epub_error()
    if resource.resource.role not in {"image", "cover"}:
        raise epub_error("content.not_found", 404)
    try:
        return await stack.enter_async_context(
            read_resource_bytes(files, resource, maximum=64 * 1024 * 1024)
        )
    except StorageError as exc:
        integrity = exc.code == "storage.integrity_failed"
        raise epub_error(
            "content.resource.integrity.failed"
            if integrity
            else "content.resource.unavailable",
            502 if integrity else 503,
        ) from None
