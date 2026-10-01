"""Ordinary server media delivery for immutable managed audiobook packages.

Resolve fresh SQL admission on every request, then close that session before any
storage work. The typed unit/resource map is sufficient for GET/HEAD/Range; only
capability creation decodes the bounded directory. Neither path probes, hashes,
materializes or caches audio. Legacy fallback requires no managed evidence.
"""

from contextlib import AsyncExitStack
from dataclasses import dataclass
import hashlib
import re

from pydantic import ValidationError
from sqlalchemy import select

from app.models.content.content_orm import SourceItem, SourceItemUnit
from app.models.content.content_publication_orm import (
    ContentPublication,
    ContentPublicationResource,
)
from app.services.content.audiobook.audiobook_access import (
    require_local_audiobook_access,
)
from app.services.content.audiobook.audiobook_identity import build_audiobook_source_id
from app.services.content.audiobook.audiobook_import import AUDIOBOOK_MANIFEST_MAX_BYTES
from app.services.content.audiobook.audiobook_playback_token_service import (
    AudiobookPlaybackClaims,
)
from app.services.content.audiobook.delivery_manifest import (
    AudiobookDeliveryManifest,
    decode_delivery_manifest,
)
from app.services.content.core.content_publications import (
    ContentPublicationError,
    ContentResourceRead,
    resolve_content_resource,
)
from app.services.content.core.managed_resource_read import write_resource
from app.services.content.core.reader_sql_snapshot import discard_reader_failure_frames
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import StorageError
from app.services.core.observability import ApplicationError


def audiobook_media_error(code="content.resource.unavailable", status=503):
    return ApplicationError(
        code=code,
        status_code=status,
        safe_message="This audiobook is unavailable. Reopen it and try again.",
        retryable=status == 503,
        headers={"Cache-Control": "private, no-store"},
    )


def require_audiobook_files(files) -> ManagedFiles:
    if not isinstance(files, ManagedFiles):
        raise audiobook_media_error()
    return files


@dataclass(frozen=True)
class AudiobookMediaRead:
    book_id: str
    track_index: int | None
    directory: ContentResourceRead
    media: ContentResourceRead
    cover: ContentResourceRead | None = None


def _validate_resource(resource, directory, role):
    if (
        resource.kind != "audiobook"
        or (resource.item_id, resource.publication_id, resource.revision)
        != (directory.item_id, directory.publication_id, directory.revision)
        or resource.resource.delivery.kind != "object"
        or resource.resource.role != role
        or not 0 < resource.object_size <= 2 * 1024**3
    ):
        raise audiobook_media_error("content.resource.integrity.failed", 502)
    if role == "resource_manifest":
        valid = (
            resource.resource.key == "resources"
            and resource.resource.media_type == "application/json"
            and resource.object_size <= AUDIOBOOK_MANIFEST_MAX_BYTES
            and re.fullmatch(r"[0-9a-f]{64}", resource.revision)
        )
    else:
        match = re.fullmatch(
            r"media/[0-9]{6}\.(mp3|m4a|m4b|wav|ogg)"
            if role == "audio"
            else r"cover/cover\.(jpg|png|webp)",
            resource.resource.key,
        )
        types = {
            "mp3": "audio/mpeg",
            "m4a": "audio/mp4",
            "m4b": "audio/mp4",
            "wav": "audio/wav",
            "ogg": "audio/ogg",
            "jpg": "image/jpeg",
            "png": "image/png",
            "webp": "image/webp",
        }
        valid = (
            match is not None
            and resource.resource.media_type == types[match[1]]
            and (role != "cover" or resource.object_size <= 20 * 1024**2)
        )
    if not valid:
        raise audiobook_media_error("content.resource.integrity.failed", 502)


async def resolve_audiobook_media(
    db,
    *,
    user_id,
    book_id,
    purpose,
    track_index=None,
    claims: AudiobookPlaybackClaims | None = None,
    include_cover=False,
) -> AudiobookMediaRead | None:
    """SQL only. None means genuinely legacy, never a managed read failure.

    Tokens without package evidence are accepted only on those legacy records.
    A missing/retired publication must not resurrect a scanner path. Cover
    selection uses the publication's unique cover role, not a client path.
    """
    item_id = await require_local_audiobook_access(
        db,
        user_id=user_id,
        book_id=book_id,
        track_index=track_index if purpose == "audio" else None,
    )
    mode, published, indexed = (
        await db.execute(
            select(
                SourceItem.detail_json["storage_mode"].as_string(),
                select(ContentPublication.id)
                .where(ContentPublication.source_item_id == SourceItem.id)
                .correlate(SourceItem)
                .exists(),
                select(SourceItemUnit.id)
                .where(
                    SourceItemUnit.source_item_id == SourceItem.id,
                    SourceItemUnit.detail_json["package_fingerprint"]
                    .as_string()
                    .is_not(None),
                )
                .correlate(SourceItem)
                .exists(),
            ).where(SourceItem.id == item_id)
        )
    ).one()
    # An unknown explicit storage mode is not a legacy filesystem grant either.
    managed = bool(mode or published or indexed)
    if not managed:
        if claims is not None and claims.package_revision is not None:
            raise FileNotFoundError("Audiobook not found")
        return None
    if claims is not None and claims.package_revision is None:
        raise FileNotFoundError("Audiobook not found")
    try:
        directory = await resolve_content_resource(
            db,
            user_id=user_id,
            item_id=item_id,
            resource_key="resources",
            expected_revision=claims.package_revision if claims else None,
        )
        _validate_resource(directory, directory, "resource_manifest")
        cover = None
        if include_cover or purpose == "cover":
            keys = list(
                await db.scalars(
                    select(ContentPublicationResource.resource_key)
                    .where(
                        ContentPublicationResource.publication_id
                        == directory.publication_id,
                        ContentPublicationResource.role == "cover",
                    )
                    .limit(2)
                )
            )
            if len(keys) > 1:
                raise audiobook_media_error("content.resource.integrity.failed", 502)
            if keys:
                cover = await resolve_content_resource(
                    db,
                    user_id=user_id,
                    item_id=item_id,
                    resource_key=keys[0],
                    expected_revision=directory.revision,
                )
                _validate_resource(cover, directory, "cover")
        if purpose == "cover":
            if cover is None:
                raise FileNotFoundError("Audiobook not found")
            media = cover
        else:
            media = await resolve_content_resource(
                db,
                user_id=user_id,
                item_id=item_id,
                source_id=build_audiobook_source_id(book_id, track_index),
                expected_revision=directory.revision,
            )
            _validate_resource(media, directory, "audio")
    except ContentPublicationError as exc:
        if exc.code in {"content.not_found", "content.revision_changed"}:
            raise FileNotFoundError("Audiobook not found") from None
        raise audiobook_media_error("content.resource.integrity.failed", 502) from None
    return AudiobookMediaRead(book_id, track_index, directory, media, cover)


DIRECTORY_MODEL_RAM = 48 * 1024**2


def directory_memory_charge(size: int) -> int:
    # Bounded V1/V2 controls only: at most 4096 tracks / 2048 recordings,
    # plus original and retained generated defaults inside the 8 MiB envelope.
    # Large-directory decode/project regressions cover both profiles; include
    # scanner/model/encode headroom, with smaller charges for small books.
    return min(DIRECTORY_MODEL_RAM, 4 * 1024**2 + 24 * size)


def load_audiobook_directory(path, read) -> AudiobookDeliveryManifest:
    """Blocking, separately admitted control-model decode from a verified spool."""
    size = read.directory.object_size
    if not 0 < size <= AUDIOBOOK_MANIFEST_MAX_BYTES:
        raise StorageError("storage.integrity_failed")
    with path.open("rb") as source:
        encoded = source.read(size + 1)
    if len(encoded) != size:
        raise StorageError("storage.integrity_failed")
    return decode_audiobook_directory(encoded, read)


def _validate_directory_file(path, read) -> None:
    # Do not retain the complete model in the worker Future beyond its charge.
    load_audiobook_directory(path, read)


def decode_audiobook_directory(encoded, read) -> AudiobookDeliveryManifest:
    try:
        if hashlib.sha256(encoded).hexdigest() != read.directory.object_sha256:
            raise ValueError("Invalid directory receipt")
        manifest = decode_delivery_manifest(encoded)
        if (manifest.book_id, manifest.fingerprint) != (
            read.book_id,
            read.directory.revision,
        ) or manifest.tracks[read.track_index].media_path != read.media.resource.key:
            raise ValueError("Invalid package binding")
        if manifest.cover_path != (read.cover.resource.key if read.cover else None):
            raise ValueError("Invalid cover binding")
        components = {component.key: component for component in manifest.components}
        for resource in (read.media, read.cover):
            if resource is None:
                continue
            component = components[resource.resource.key]
            if (component.sha256, component.size_bytes, component.media_type) != (
                resource.object_sha256,
                resource.object_size,
                resource.resource.media_type,
            ):
                raise ValueError("Invalid component binding")
    except (ValidationError, ValueError, KeyError, IndexError, TypeError):
        raise audiobook_media_error("content.resource.integrity.failed", 502) from None
    return manifest


async def validate_media_access(
    files: ManagedFiles, read: AudiobookMediaRead, stack: AsyncExitStack
) -> None:
    """Check capability availability from immutable metadata, not audio paths.

    Spool only bounded controls; the largest supported directory must not exceed
    RAM admission merely because encoded bytes and models overlap. No model
    survives this phase, and no audio or cover bytes are opened. ``stack`` remains
    the existing route lifetime seam but there is no decoded payload to retain.
    """
    require_audiobook_files(files)
    try:
        if files.workspaces is None:
            raise StorageError("storage.workspace_unconfigured")
        async with files.workspaces.acquire(read.directory.object_size) as raw:
            path = raw.root / "directory.json"
            await write_resource(
                files, read.directory, path, maximum=AUDIOBOOK_MANIFEST_MAX_BYTES
            )
            with files.read_cache.reserve(
                directory_memory_charge(read.directory.object_size)
            ):
                try:
                    await files.work.run(_validate_directory_file, path, read)
                except BaseException as exc:
                    discard_reader_failure_frames(exc)
                    raise
    except ApplicationError:
        raise
    except Exception as exc:
        # Unexpected adapter failures must not reach the generic error logger
        # with provider references/secrets, or lose the private error headers.
        integrity = isinstance(exc, StorageError) and exc.code in {
            "storage.integrity_failed",
            "storage.object_changed",
            "storage.invalid_reference",
            "storage.location_mismatch",
        }
        raise audiobook_media_error(
            "content.resource.integrity.failed"
            if integrity
            else "content.resource.unavailable",
            502 if integrity else 503,
        ) from None
