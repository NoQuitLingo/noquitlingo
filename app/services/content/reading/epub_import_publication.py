"""Managed bytes for one complete, already-built EPUB import candidate.

Prepare outside DB transactions; the caller commits the exact index, typed map
and current intake inclusion together. This owner never scans a content tree,
activates a partial candidate, deletes originals, or retries a failed provider PUT.
"""

from __future__ import annotations

from contextlib import asynccontextmanager
from dataclasses import dataclass
import hashlib
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError
from app.models.content.content_publication_schemas import (
    SHA256,
    ContentPublicationSpec,
    ContentResourceSpec,
    ContentUnitSpec,
    GzipMemberDelivery,
    WholeObjectDelivery,
)
from app.models.content.cover_variant_schemas import PreparedCoverVariants
from app.services.content.core.cover_preparation import (
    publish_cover_source,
    publish_cover_variants,
)
from app.services.content.core.file_preparation import prepare_content_files
from app.services.content.reading.epub_import_builder import (
    EpubImportError,
    INDEX_NAME,
    MAP_NAME,
    MAX_INDEX_BYTES,
    MAX_RESOURCE_BYTES,
    MAX_UNITS,
    PACK_NAME,
    RESOURCE_NAME,
)
from app.services.content_providers.epub.artifact_pack import EpubPackedArtifactMap
from app.services.content_providers.epub.delivery_manifest import (
    EpubDeliveryManifest,
    image_aliases,
    image_resource_key,
    prepared_image_name,
)
from app.services.core.managed_files import ManagedFiles
from app.services.core.managed_storage import FileIdentity
from app.services.core.source_id import parse_source_id


class EpubImportIndex(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True, strict=True)

    format: Literal["epub-import-candidate"]
    format_version: Literal[1]
    artifact_key: SHA256
    source_item_id: str = Field(min_length=1, max_length=512)
    render_sha256: SHA256
    render_size: int = Field(gt=0)
    filename: str = Field(min_length=1)
    title: str | None
    article_count: int = Field(ge=1)
    entries: tuple[dict[str, Any], ...] = Field(min_length=1, max_length=MAX_UNITS)
    parse_quality_status: str | None
    parse_report: dict[str, Any]
    map_sha256: SHA256
    resources_sha256: SHA256
    packed_sha256: SHA256


@dataclass(frozen=True)
class PreparedEpubCandidate:
    index: EpubImportIndex
    packed: EpubPackedArtifactMap
    resources: EpubDeliveryManifest


@dataclass(frozen=True)
class PublishedEpubCandidate:
    index: EpubImportIndex
    spec: ContentPublicationSpec
    cover_variants: PreparedCoverVariants | None = None
    has_cover: bool = False


def _read_metadata(path, maximum):
    size = path.stat().st_size
    if size > maximum:
        raise EpubImportError("content.candidate_metadata_limit")
    with path.open("rb") as source:
        # The caller admits measured metadata. Do not allocate the entire format
        # ceiling (64 MiB for index controls) for a tiny candidate.
        value = source.read(size + 1)
    if len(value) != size:
        raise EpubImportError("content.source_changed")
    return value


def load_epub_import_candidate(output_dir: Path) -> PreparedEpubCandidate:
    """Bounded worker-only metadata, never unpickle chapter bodies into the App."""
    try:
        index = EpubImportIndex.model_validate_json(
            _read_metadata(output_dir / INDEX_NAME, MAX_INDEX_BYTES)
        )
        packed_bytes = _read_metadata(output_dir / MAP_NAME, MAX_RESOURCE_BYTES)
        resource_bytes = _read_metadata(output_dir / RESOURCE_NAME, MAX_RESOURCE_BYTES)
        packed = EpubPackedArtifactMap.model_validate_json(packed_bytes)
        resources = EpubDeliveryManifest.model_validate_json(resource_bytes)
        if (
            hashlib.sha256(packed_bytes).hexdigest() != index.map_sha256
            or hashlib.sha256(resource_bytes).hexdigest() != index.resources_sha256
            or packed.artifact_key != index.artifact_key
            or resources.artifact_key != index.artifact_key
            or packed.source_item_id != index.source_item_id
            or resources.source_item_id != index.source_item_id
            or packed.source_sha256 != index.render_sha256
            or packed.gzip_sha256 != index.packed_sha256
            or index.parse_quality_status == "failed"
        ):
            raise EpubImportError()
        articles = {m.ordinal for m in packed.members if m.kind == "article"}
        if len(resources.articles) != len(articles):
            raise EpubImportError()
        seen = set()
        for entry in index.entries:
            ordinal = entry.get("unit_index")
            parsed = parse_source_id(entry.get("source_id", ""))
            if (
                type(ordinal) is not int
                or ordinal not in articles
                or ordinal in seen
                or entry.get("source_type") != "epub"
                or parsed is None
                or parsed.source_type != "epub"
                or parsed.item_id != index.source_item_id
                or parsed.unit_index != ordinal
                or parsed.unit_model_version != packed.unit_model_version
                or (entry.get("detail_json") or {}).get("artifact_key")
                != index.artifact_key
            ):
                raise EpubImportError()
            seen.add(ordinal)
        for image in resources.images:
            if (
                image.member
                and image.member.offset + image.member.length > index.render_size
            ):
                raise EpubImportError()
        return PreparedEpubCandidate(index, packed, resources)
    except (ValidationError, TypeError, KeyError, AttributeError):
        raise EpubImportError() from None


@asynccontextmanager
async def publish_epub_candidate(
    files: ManagedFiles,
    session_factory,
    *,
    operation_key: str,
    original_path: Path,
    original_identity: FileIdentity,
    original_media_type: str,
    render_path: Path,
    output_dir: Path,
):
    """Publish all required bytes; yield a complete typed map for atomic activation.

    The durable import owner supplies an immutable operation identity, serialized
    across completion/recovery. It retains workspace/input leases for this scope.
    Typed publication must acquire liveness before the caller exits; every file
    preparation is released on success/failure/cancel after owned work drains.
    A process crash leaves the deterministic component intents for reconciliation.
    """
    async with prepare_content_files(
        files, session_factory, kind="epub", operation_key=operation_key
    ) as publish:
        candidate = await files.work.run(load_epub_import_candidate, output_dir)
        index, packed, context = candidate.index, candidate.packed, candidate.resources
        source = await publish(
            "source",
            original_path,
            original_media_type,
            original_identity.sha256,
            original_identity.size_bytes,
        )
        render = (
            source
            if (
                original_identity.sha256 == index.render_sha256
                and original_identity.size_bytes == index.render_size
            )
            else await publish(
                "render",
                render_path,
                "application/epub+zip",
                index.render_sha256,
                index.render_size,
            )
        )
        canonical = await publish(
            "canonical",
            output_dir / PACK_NAME,
            "application/gzip",
            packed.gzip_sha256,
            packed.gzip_size,
        )
        mapping = await publish(
            "map", output_dir / MAP_NAME, "application/json", index.map_sha256
        )
        manifest = await publish(
            "resources",
            output_dir / RESOURCE_NAME,
            "application/json",
            index.resources_sha256,
        )
        resources = [
            ContentResourceSpec(
                key=key,
                role=role,
                object_id=obj,
                media_type=media,
                delivery=WholeObjectDelivery(),
            )
            for key, role, obj, media in (
                ("source", "source", source, original_media_type),
                ("render", "render_input", render, "application/epub+zip"),
                ("canonical", "canonical", canonical, "application/gzip"),
                ("map", "member_map", mapping, "application/json"),
                ("resources", "resource_manifest", manifest, "application/json"),
            )
        ]
        selected = {entry["unit_index"] for entry in index.entries}
        for member in packed.members:
            if member.kind in {"package", "parse_report"} or (
                member.kind == "article" and member.ordinal in selected
            ):
                role = "chapter" if member.kind == "article" else member.kind
                key = f"chapters/{member.ordinal}" if role == "chapter" else role
                resources.append(
                    ContentResourceSpec(
                        key=key,
                        role=role,
                        object_id=canonical,
                        media_type="application/json",
                        delivery=GzipMemberDelivery(
                            offset=member.offset,
                            length=member.length,
                            decoded_length=member.decoded_length,
                            sha256=member.sha256,
                        ),
                    )
                )
        for image in context.images:
            obj = render
            if image.prepared is not None:
                obj = await publish(
                    image.key,
                    output_dir / prepared_image_name(image.key),
                    image.media_type,
                    image.prepared.sha256,
                    image.prepared.size_bytes,
                )
            resource = ContentResourceSpec(
                key=image.key,
                role="image",
                object_id=obj,
                media_type=image.media_type,
                delivery=image.member or WholeObjectDelivery(),
            )
            resources.append(resource)
            if image.key == context.cover_key and context.source_cover is None:
                resources.append(
                    resource.model_copy(update={"key": "cover", "role": "cover"})
                )
        by_key = {resource.key: resource for resource in resources}
        for path, target_key in image_aliases(context.images, context.opf_dir).items():
            alias_key = image_resource_key(path)
            if alias_key not in by_key:
                resources.append(
                    by_key[target_key].model_copy(update={"key": alias_key})
                )
        resources.extend(
            await publish_cover_variants(publish, output_dir, context.cover_variants)
        )
        if context.source_cover is not None:
            source_covers = await publish_cover_source(
                publish, output_dir, context.source_cover
            )
            resources.extend(source_covers)
            if context.cover_variants is None:
                resources.extend(
                    source_covers[-1].model_copy(update={"key": key})
                    for key in ("cover-thumb", "cover-large")
                )
        spec = ContentPublicationSpec(
            kind="epub",
            revision=index.artifact_key,
            build_fingerprint=hashlib.sha256(
                f"{packed.build_fingerprint}:{index.resources_sha256}".encode()
            ).hexdigest(),
            resources=tuple(resources),
            units=tuple(
                ContentUnitSpec(
                    source_id=entry["source_id"],
                    unit_index=entry["unit_index"],
                    resource_key=f"chapters/{entry['unit_index']}",
                )
                for entry in index.entries
            ),
        )
        yield PublishedEpubCandidate(
            index,
            spec,
            context.cover_variants,
            context.cover_key is not None or context.source_cover is not None,
        )
