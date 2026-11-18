"""Publish a validated accepted audiobook package without a library scan.

The existing bounded validator owns codec/timing/protection/package semantics.
This owner binds its small output summary to a durable, path-free delivery map.
Audio stays server-delivered; a logical chapter is not a new copy of its audio.
"""

from contextlib import asynccontextmanager
from dataclasses import dataclass
import hashlib
import json
from pathlib import Path

from pydantic import ValidationError
from sqlalchemy import select, update

from app.core.datetime_utils import utc_now
from app.models.content.content_orm import SourceItemUnit
from app.models.content.content_publication_schemas import (
    ContentPublicationSpec,
    ContentResourceSpec,
    ContentUnitSpec,
    WholeObjectDelivery,
)
from app.services.content.audiobook.audiobook_content_indexer import (
    _audiobook_mode_capabilities,
)
from app.services.content.audiobook.audiobook_identity import (
    build_audiobook_source_id,
    build_local_audiobook_track_id,
)
from app.services.content.audiobook.normalized_transcripts import (
    TranscriptDocumentReference,
    TranscriptIdentity,
    get_normalized_transcript_publication,
    publish_normalized_transcript,
)
from app.services.content.audiobook.transcript_import import publish_imported_transcript
from app.services.content.audiobook.delivery_manifest import (
    AudiobookDeliveryComponent,
    AudiobookDeliveryManifest,
    AudiobookDeliveryTrack,
    RetainedAudiobookManifest,
    decode_delivery_manifest,
)
from app.services.content.core.content_publications import ContentPublicationError
from app.services.content.core.content_payloads import (
    get_source_item_content,
    source_unit_content_options,
)
from app.services.content.core.file_preparation import prepare_content_files
from app.services.content.core.library_entries import lock_imported_item
from app.services.content.index.content_index_repository import upsert_source_item_unit
from app.services.content.index.managed_build_policy import record_managed_build_policy
from app.services.content.upload.audiobook_validation import ValidatedAudiobookPackage
from app.services.content_providers.audiobook_provider import (
    build_audiobook_capabilities,
)
from app.services.content_providers.epub.artifact_codec import canonical_json_bytes

AUDIOBOOK_IMPORT_BUILD_VERSION = 2
AUDIOBOOK_MANIFEST_NAME = "resources.json"
AUDIOBOOK_MANIFEST_MAX_BYTES = 8 * 1024 * 1024


class AudiobookImportError(ValueError):
    def __init__(self, code="content.invalid_candidate"):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class AudiobookImportSummary:
    book_id: str
    fingerprint: str
    track_count: int
    manifest_sha256: str
    manifest_size: int


@dataclass(frozen=True)
class PublishedAudiobookCandidate:
    manifest: AudiobookDeliveryManifest
    spec: ContentPublicationSpec
    transcripts: tuple[tuple[str, TranscriptDocumentReference], ...] = ()


def audiobook_import_build_fingerprint(package_fingerprint: str) -> str:
    return hashlib.sha256(
        canonical_json_bytes(
            {
                "package": package_fingerprint,
                "import_version": AUDIOBOOK_IMPORT_BUILD_VERSION,
            }
        )
    ).hexdigest()


def audiobook_delivery_build_fingerprint(manifest: AudiobookDeliveryManifest) -> str:
    if not isinstance(manifest, RetainedAudiobookManifest):
        return audiobook_import_build_fingerprint(manifest.fingerprint)
    return hashlib.sha256(
        canonical_json_bytes(
            {
                "import_version": AUDIOBOOK_IMPORT_BUILD_VERSION,
                "retained": manifest.model_dump(
                    mode="json", exclude={"build_fingerprint"}
                ),
            }
        )
    ).hexdigest()


def _read_directory(path, digest, size):
    if not 0 < size <= AUDIOBOOK_MANIFEST_MAX_BYTES:
        raise AudiobookImportError()
    with path.open("rb") as stream:
        encoded = stream.read(size + 1)
    if (
        len(encoded) > AUDIOBOOK_MANIFEST_MAX_BYTES
        or len(encoded) != size
        or hashlib.sha256(encoded).hexdigest() != digest
    ):
        raise AudiobookImportError()
    return encoded


def build_audiobook_import_candidate(
    work_dir: Path, *, book_id: str, package: ValidatedAudiobookPackage
) -> AudiobookImportSummary:
    """Use the completed validator workspace after resolving the stable book ID.

    Validation runs once, before package-identity deduplication. This small
    metadata-only step must not re-probe media or invent another package hash.
    The validator's received input and this workspace remain caller-owned leases.
    """
    if package.manifest_sha256 is None or package.manifest_size is None:
        raise AudiobookImportError("content.incomplete_publication")
    encoded = _read_directory(
        work_dir / "manifest.json", package.manifest_sha256, package.manifest_size
    )
    try:
        raw = json.loads(encoded)
        if (
            raw.get("version") != 1
            or raw.get("kind") != "managed_audiobook"
            or raw.get("fingerprint_version") != 1
            or raw.get("fingerprint") != package.fingerprint
            or raw.get("accepted_size_bytes") != package.size_bytes
            or raw.get("physical_audio_count") != package.physical_audio_count
            or len(raw.get("tracks", ())) != package.track_count
            or any(
                raw.get(name) != getattr(package, name)
                for name in ("title", "author", "narrator", "description")
            )
        ):
            raise AudiobookImportError()
        components = tuple(
            AudiobookDeliveryComponent(key=key, **value)
            for key, value in sorted(raw["components"].items())
        )
        tracks = tuple(
            AudiobookDeliveryTrack(
                **{
                    name: track.get(name)
                    for name in AudiobookDeliveryTrack.model_fields
                }
            )
            for track in raw["tracks"]
        )
        manifest = AudiobookDeliveryManifest(
            book_id=book_id,
            fingerprint=package.fingerprint,
            build_fingerprint=audiobook_import_build_fingerprint(package.fingerprint),
            title=package.title,
            author=package.author,
            narrator=package.narrator,
            description=package.description,
            accepted_size_bytes=package.size_bytes,
            physical_audio_count=package.physical_audio_count,
            cover_path=raw["cover_path"],
            components=components,
            tracks=tracks,
        )
    except (ValidationError, AttributeError, TypeError, KeyError, ValueError):
        raise AudiobookImportError() from None
    encoded = canonical_json_bytes(manifest.model_dump(mode="json"))
    if len(encoded) > AUDIOBOOK_MANIFEST_MAX_BYTES:
        raise AudiobookImportError("content.candidate_metadata_limit")
    path = work_dir / AUDIOBOOK_MANIFEST_NAME
    try:
        with path.open("xb") as stream:
            stream.write(encoded)
    except FileExistsError:
        if (
            _read_directory(path, hashlib.sha256(encoded).hexdigest(), len(encoded))
            != encoded
        ):
            raise AudiobookImportError() from None
    return AudiobookImportSummary(
        book_id,
        package.fingerprint,
        len(tracks),
        hashlib.sha256(encoded).hexdigest(),
        len(encoded),
    )


def load_audiobook_import_candidate(work_dir, summary) -> AudiobookDeliveryManifest:
    encoded = _read_directory(
        work_dir / AUDIOBOOK_MANIFEST_NAME,
        summary.manifest_sha256,
        summary.manifest_size,
    )
    try:
        manifest = decode_delivery_manifest(encoded)
    except ValidationError:
        raise AudiobookImportError() from None
    if (manifest.book_id, manifest.fingerprint, len(manifest.tracks)) != (
        summary.book_id,
        summary.fingerprint,
        summary.track_count,
    ):
        raise AudiobookImportError()
    return manifest


def _component_path(work_dir, key):
    root = work_dir.resolve()
    path = (root / key).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise AudiobookImportError("content.incomplete_publication")
    return path


def _retained_component_path(root, relative):
    # The offline caller supplies an explicitly reviewed root-relative map. Keep
    # the fresh-intake module outside normal publisher import initialization.
    from app.services.content.upload.bulk_import import input_path

    path = input_path(root, relative)
    if path.stat().st_nlink != 1:
        raise AudiobookImportError("content.incomplete_publication")
    return path


@asynccontextmanager
async def publish_audiobook_candidate(
    files,
    session_factory,
    *,
    operation_key,
    work_dir,
    summary,
    source_root: Path | None = None,
    component_paths: dict[str, str] | None = None,
):
    async with prepare_content_files(
        files, session_factory, kind="audiobook", operation_key=operation_key
    ) as publish:
        manifest = await files.work.run(
            load_audiobook_import_candidate, work_dir, summary
        )
        if (source_root is None) != (component_paths is None) or (
            component_paths is not None
            and (
                not isinstance(manifest, RetainedAudiobookManifest)
                or set(component_paths)
                != {component.key for component in manifest.components}
            )
        ):
            raise AudiobookImportError("content.incomplete_publication")
        resources = []
        transcripts = []
        for component in manifest.components:
            path = (
                await files.work.run(
                    _retained_component_path,
                    source_root,
                    component_paths[component.key],
                )
                if component_paths is not None
                else await files.work.run(_component_path, work_dir, component.key)
            )
            object_id = await publish(
                component.key,
                path,
                component.media_type,
                component.sha256,
                component.size_bytes,
            )
            if component.kind in {"subtitle", "generated_subtitle"}:
                document = await publish_imported_transcript(
                    files,
                    session_factory,
                    operation_key=operation_key,
                    source=path,
                    component=component,
                )
                transcripts.append((component.key, document))
            role = {
                "audio": "audio",
                "subtitle": "subtitle",
                "generated_subtitle": "subtitle",
                "cover": "cover",
                "metadata": "source",
            }[component.kind]
            resources.append(
                ContentResourceSpec(
                    key=component.key,
                    role=role,
                    object_id=object_id,
                    media_type=component.media_type,
                    delivery=WholeObjectDelivery(),
                )
            )
            if component.kind == "audio":
                # The original accepted audio *is* the playback representation.
                # This role alias creates no second object or per-chapter copy.
                resources.append(
                    ContentResourceSpec(
                        key="source/" + component.key,
                        role="source",
                        object_id=object_id,
                        media_type=component.media_type,
                        delivery=WholeObjectDelivery(),
                    )
                )
        directory = await publish(
            "resources",
            work_dir / AUDIOBOOK_MANIFEST_NAME,
            "application/json",
            summary.manifest_sha256,
            summary.manifest_size,
        )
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
            kind="audiobook",
            revision=manifest.fingerprint,
            build_fingerprint=manifest.build_fingerprint,
            resources=tuple(resources),
            units=tuple(
                ContentUnitSpec(
                    source_id=build_audiobook_source_id(manifest.book_id, track.index),
                    unit_index=track.index,
                    resource_key=track.media_path,
                )
                for track in manifest.tracks
            ),
        )
        yield PublishedAudiobookCandidate(manifest, spec, tuple(transcripts))


async def activate_managed_audiobook_index(
    db,
    *,
    item_id: int,
    candidate: PublishedAudiobookCandidate,
    expected_index_fingerprint: str | None,
) -> None:
    """Activate with typed publication/current inclusion; never probe in this phase."""
    manifest = candidate.manifest
    item = await lock_imported_item(db, item_id)
    # The refreshed publication lock deliberately returns metadata only. Load
    # authoritative state here for the merge and retained-identity checks.
    item = await get_source_item_content(db, item.id)
    detail = dict(item.detail_json or {})
    if (
        item.item_type != "audiobook_book"
        or item.status not in {"active", "processing"}
        or item.item_id != manifest.book_id
        or item.checksum != manifest.fingerprint
        or detail.get("index_fingerprint") != expected_index_fingerprint
    ):
        raise ContentPublicationError("content.revision_changed")
    existing = list(
        await db.scalars(
            select(SourceItemUnit)
            .options(source_unit_content_options())
            .where(SourceItemUnit.source_item_id == item.id)
        )
    )
    if isinstance(manifest, RetainedAudiobookManifest):
        await _activate_retained_rebuild(db, item, candidate, existing)
        return
    active = {unit.unit_index: unit for unit in existing if unit.status == "active"}
    # A parser upgrade cannot silently reassign a retained ordinal's recording or
    # clipping interval. Historical/operator conversion needs its explicit frozen
    # identity adapter, not a fresh import's natural-sort policy.
    if active and set(active) != {track.index for track in manifest.tracks}:
        raise ContentPublicationError("content.unit_identity_changed")
    components = {component.key: component for component in manifest.components}
    transcripts = dict(candidate.transcripts)
    if len(transcripts) != len(candidate.transcripts) or set(transcripts) != {
        component.key
        for component in manifest.components
        if component.kind == "subtitle"
    }:
        raise ContentPublicationError("content.incomplete_publication")
    capabilities = build_audiobook_capabilities()
    previous_units = {unit.unit_index: unit for unit in existing}
    for track in manifest.tracks:
        source_id = build_audiobook_source_id(manifest.book_id, track.index)
        media = components[track.media_path]
        previous = previous_units.get(track.index)
        if previous is not None and (
            previous.source_id != source_id
            or any(
                (previous.detail_json or {}).get(key) != value
                for key, value in {
                    "media_sha256": media.sha256,
                    "start_time": track.start_time,
                    "end_time": track.end_time,
                }.items()
            )
        ):
            raise ContentPublicationError("content.unit_identity_changed")
        imported_transcript = (
            await publish_normalized_transcript(
                db,
                identity=TranscriptIdentity(
                    manifest.book_id,
                    build_local_audiobook_track_id(manifest.book_id, track.index),
                    manifest.fingerprint,
                ),
                language="und",
                document=transcripts[track.subtitle_path],
            )
            if track.subtitle_path is not None
            else None
        )
        end = track.end_time if track.end_time is not None else media.duration
        await upsert_source_item_unit(
            db,
            source_item_id=item.id,
            unit_index=track.index,
            generation=0,
            payload={
                "source_id": source_id,
                "source_type": "audiobook",
                "title": track.title,
                "progress_unit": "time",
                "progress_total": max(0, round(end - track.start_time)),
                "content_profile": "audio_timeline",
                "capabilities_json": capabilities,
                "status": "active",
                "detail_json": {
                    "book_id": manifest.book_id,
                    "track_id": build_local_audiobook_track_id(
                        manifest.book_id, track.index
                    ),
                    "track_index": track.index,
                    "display_order": track.index,
                    "title": track.title,
                    "start_time": track.start_time,
                    "end_time": track.end_time,
                    "has_subtitles": track.subtitle_path is not None,
                    "normalized_transcript_version": 1,
                    "imported_transcript_publication_id": (
                        imported_transcript.id
                        if imported_transcript is not None
                        else None
                    ),
                    "availability": "available",
                    "package_fingerprint": manifest.fingerprint,
                    "media_sha256": media.sha256,
                    "media_size_bytes": media.size_bytes,
                    "media_duration": media.duration,
                },
            },
        )
    await db.execute(
        update(SourceItemUnit)
        .where(
            SourceItemUnit.source_item_id == item.id,
            SourceItemUnit.unit_index.not_in(
                [track.index for track in manifest.tracks]
            ),
            SourceItemUnit.status != "inactive",
        )
        .values(status="inactive", updated_at=utc_now())
    )
    detail.update(
        {
            "book_id": manifest.book_id,
            "author": manifest.author,
            "narrator": manifest.narrator,
            "description": manifest.description,
            "has_subtitles": any(track.subtitle_path for track in manifest.tracks),
            "track_count": len(manifest.tracks),
            "physical_audio_count": manifest.physical_audio_count,
            "index_status": "indexed",
            "index_fingerprint": manifest.build_fingerprint,
            "indexed_at": utc_now().isoformat(),
            "manifest_version": 1,
        }
    )
    detail.pop("index_error", None)
    item.detail_json = detail
    item.title = manifest.title
    item.summary = manifest.description
    item.cover_url = None
    item.capabilities_json = _audiobook_mode_capabilities()
    item.size_bytes = manifest.accepted_size_bytes
    item.status = "active"
    item.updated_at = utc_now()
    record_managed_build_policy(item, kind="audiobook")
    await db.flush()


async def _activate_retained_rebuild(db, item, candidate, existing):
    """Rebuild bytes/text without re-projecting an already-relocated legacy index."""
    manifest = candidate.manifest
    active = [unit for unit in existing if unit.status == "active"]
    units = {unit.unit_index: unit for unit in active}
    components = {component.key: component for component in manifest.components}
    transcripts = dict(candidate.transcripts)
    if (
        len(units) != len(active)
        or set(units) != {track.index for track in manifest.tracks}
        or len(transcripts) != len(candidate.transcripts)
        or set(transcripts)
        != {
            c.key
            for c in manifest.components
            if c.kind in {"subtitle", "generated_subtitle"}
        }
    ):
        raise ContentPublicationError("content.unit_identity_changed")
    for track in manifest.tracks:
        unit = units[track.index]
        detail = unit.detail_json or {}
        media = components[track.media_path]
        expected = {
            "book_id": manifest.book_id,
            "track_id": build_local_audiobook_track_id(manifest.book_id, track.index),
            "track_index": track.index,
            "display_order": track.index,
            "start_time": track.start_time,
            "end_time": track.end_time,
            "has_subtitles": track.subtitle_path is not None,
            "package_fingerprint": manifest.fingerprint,
            "media_sha256": media.sha256,
            "media_size_bytes": media.size_bytes,
            "media_duration": media.duration,
            "normalized_transcript_version": 1,
            "imported_transcript_status": track.subtitle_status,
        }
        if (
            unit.source_id != build_audiobook_source_id(manifest.book_id, track.index)
            or unit.title != track.title
            or any(detail.get(key) != value for key, value in expected.items())
        ):
            raise ContentPublicationError("content.unit_identity_changed")
        default_id = detail.get("imported_transcript_publication_id")
        if track.subtitle_path is None:
            if default_id is not None:
                raise ContentPublicationError("content.unit_identity_changed")
        else:
            default = await get_normalized_transcript_publication(
                db,
                publication_id=default_id,
                identity=TranscriptIdentity(
                    manifest.book_id, expected["track_id"], manifest.fingerprint
                ),
            )
            if (
                default.document != transcripts[track.subtitle_path]
                or default.transcript_revision != track.subtitle_revision
                or default.language != track.subtitle_language
            ):
                raise ContentPublicationError("content.unit_identity_changed")
    item.detail_json = {
        **item.detail_json,
        "index_fingerprint": manifest.build_fingerprint,
    }
    record_managed_build_policy(item, kind="audiobook")
    await db.flush()
