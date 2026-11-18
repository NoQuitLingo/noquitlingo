"""Targeted EPUB candidate construction for a bounded, fresh import worker.

The input is already received/validated (or the exact converted EPUB). There is
no discovery, provider cache, native seek index, DB or cloud work here. The caller
owns input/workspace admission and must keep them alive until the worker exits.
Only compact index/context files cross into the parent; chapter/rich bodies stay
in the one complete member-packed canonical object.
"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
import mimetypes
from pathlib import Path
import shutil
from types import SimpleNamespace
from zipfile import ZipFile

from app.content_contracts.cover_variant_schemas import PreparedCoverVariants
from app.services.content.core.cover_preparation import (
    build_cover_variants,
    prepare_cover_source,
)
from app.services.content.core.zip_members import (
    ZipMemberArchive,
    ZipMemberLimits,
    ZipMemberMissingError,
)
from app.services.content.reading.epub_parse_report_files import MAX_PARSE_REPORT_BYTES
from app.services.content.reading.epub_index_builder import (
    build_epub_artifact_index_candidate,
)
from app.services.content_providers.epub.artifact import (
    build_parsed_epub_artifact,
    compute_source_item_id,
)
from app.services.content_providers.epub.artifact_codec import canonical_json_bytes
from app.services.content_providers.epub.asset_service import select_cover_resource
from app.services.content_providers.epub.artifact_pack import write_packed_artifact
from app.services.content_providers.epub.delivery_manifest import (
    EpubDeliveryManifest,
    EpubImageResource,
    EpubPreparedImage,
    article_descriptor,
    image_aliases,
    image_resource_key,
    prepared_image_name,
)
from app.services.content_providers.epub.import_memory import (
    should_spill_import_documents,
)
from app.services.content_providers.epub.package_reader import (
    MAX_EPUB_COMPRESSION_RATIO,
    MAX_EPUB_ENTRY_BYTES,
    MAX_EPUB_ENTRY_COUNT,
    MAX_EPUB_EXPANDED_BYTES,
    read_epub_package,
)
from app.services.content_providers.epub.types import EpubPackage
from app.services.core.managed_storage import fingerprint

# Bump for changed managed resource/packing recipes, independently of parser IDs.
EPUB_IMPORT_BUILD_VERSION = 2
PACK_NAME = "canonical.json.gz"
MAP_NAME = "canonical.map.json"
RESOURCE_NAME = "resources.json"
INDEX_NAME = "index.json"
# Compact metadata only, not a new logical chapter/body size restriction. The
# existing index accepts at most 5,000 useful units. Large-unit transport remains
# a separate reader gate; do not put chapter bodies into this IPC manifest.
MAX_INDEX_BYTES = 64 * 1024 * 1024
MAX_RESOURCE_BYTES = 32 * 1024 * 1024
MAX_UNITS = 5000


class EpubImportError(ValueError):
    def __init__(self, code="content.invalid_candidate"):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class EpubImportSummary:
    artifact_key: str
    source_item_id: str
    unit_count: int


def _write_metadata(path, payload, *, max_bytes):
    encoded = canonical_json_bytes(payload)
    if len(encoded) > max_bytes:
        raise EpubImportError("content.candidate_metadata_limit")
    with path.open("xb") as output:
        output.write(encoded)
    return hashlib.sha256(encoded).hexdigest()


def prepare_epub_images(
    package: EpubPackage,
    render_path: Path,
    output_dir: Path,
    *,
    retain_missing_images: bool = False,
    prepare_embedded_cover: bool = True,
) -> tuple[tuple[EpubImageResource, ...], str | None, PreparedCoverVariants | None]:
    """Qualify canonical package images from an exact, caller-owned render input.

    The caller owns a new output directory and cleanup on failure. Qualified ZIP
    members leave no extracted original; alternate codecs and cover derivatives
    use the same preparation policy for fresh imports and retained relocations.
    Only relocation may retain an absent non-cover declaration as unavailable.
    It remains in canonical content but gets no byte mapping or delivery hint;
    never expose a new basename/OPF alias by removing its unavailable mapping.
    """
    images = []
    declared = []
    missing = False
    cover = select_cover_resource(package)
    limits = ZipMemberLimits(
        max_entries=MAX_EPUB_ENTRY_COUNT,
        max_entry_bytes=MAX_EPUB_ENTRY_BYTES,
        max_expanded_bytes=MAX_EPUB_EXPANDED_BYTES,
        max_ratio=MAX_EPUB_COMPRESSION_RATIO,
    )
    with ZipMemberArchive(render_path, limits=limits) as archive:
        for resource in package.resources_by_path.values():
            media_type = (
                resource.media_type
                or mimetypes.guess_type(resource.normalized_path)[0]
                or ""
            ).lower()
            if not media_type.startswith("image/"):
                continue
            key = image_resource_key(resource.normalized_path)
            declared.append(SimpleNamespace(path=resource.normalized_path, key=key))
            image_path = output_dir / prepared_image_name(key)
            try:
                member = archive.prepare(
                    resource.normalized_path, fallback_path=image_path
                )
            except ZipMemberMissingError:
                if not retain_missing_images or (
                    cover is not None
                    and cover.normalized_path == resource.normalized_path
                ):
                    raise
                missing = True
                continue
            prepared = None
            if member is None:
                prepared_identity = fingerprint(image_path)
                prepared = EpubPreparedImage(
                    sha256=prepared_identity.sha256,
                    size_bytes=prepared_identity.size_bytes,
                )
            images.append(
                EpubImageResource(
                    path=resource.normalized_path,
                    key=key,
                    media_type=media_type,
                    member=member,
                    prepared=prepared,
                )
            )
    if missing:
        surviving = {image.key for image in images}
        expected = {
            alias: key
            for alias, key in image_aliases(declared, package.opf_dir).items()
            if key in surviving
        }
        if image_aliases(images, package.opf_dir) != expected:
            raise EpubImportError("content.image_alias_changed")
    cover_key = image_resource_key(cover.normalized_path) if cover else None
    if cover_key not in {image.key for image in images}:
        cover_key = None
    cover_variants = None
    if cover_key is not None and prepare_embedded_cover:
        with ZipFile(render_path) as archive:
            with archive.open(cover.normalized_path) as image:
                cover_variants = build_cover_variants(image, output_dir)
    return tuple(images), cover_key, cover_variants


def build_epub_import_candidate(
    render_path: Path,
    output_dir: Path,
    *,
    filename: str,
    source_item_id: str | None = None,
    include_migration_texts: bool = False,
    cover_path: Path | None = None,
    report_path: Path | None = None,
) -> EpubImportSummary:
    """Parse once, pack once, qualify every image, then write complete metadata.

    ``filename`` is an existing logical alias, not the temporary worker path.
    A supplied source_item_id preserves an operator-approved existing identity;
    new items use the same source-byte identity as the current EPUB provider.
    The newly owned output directory is removed on any failed candidate.
    """
    output_dir = output_dir.resolve()
    render_path = render_path.resolve()
    if render_path.is_relative_to(output_dir):
        raise EpubImportError()
    output_dir.mkdir(exist_ok=False)
    try:
        identity = fingerprint(render_path)
        package = read_epub_package(render_path)
        artifact = build_parsed_epub_artifact(
            package,
            source_sha256=identity.sha256,
            source_item_id=source_item_id or compute_source_item_id(render_path),
            spill_documents=should_spill_import_documents(render_path),
        )
        index = build_epub_artifact_index_candidate(
            artifact, filename=filename, include_migration_texts=include_migration_texts
        )
        # This path belongs to the caller's admitted workspace, outside the
        # disposable candidate directory. Never send full diagnostics over IPC.
        if report_path is not None:
            _write_metadata(
                report_path, dict(index.parse_report), max_bytes=MAX_PARSE_REPORT_BYTES
            )
        if not index.entries or index.parse_quality_status == "failed":
            raise EpubImportError("content.no_readable_units")
        if len(index.entries) > MAX_UNITS:
            raise EpubImportError("content.too_many_units")
        packed = write_packed_artifact(
            artifact,
            packed_path=output_dir / PACK_NAME,
            map_path=output_dir / MAP_NAME,
        )
        images, cover_key, cover_variants = prepare_epub_images(
            package,
            render_path,
            output_dir,
            prepare_embedded_cover=cover_path is None,
        )
        source_cover = None
        if cover_path is not None:
            source_cover, cover_variants = prepare_cover_source(cover_path, output_dir)
        resources = EpubDeliveryManifest(
            artifact_key=artifact.artifact_key,
            source_item_id=artifact.source_item_id,
            opf_dir=package.opf_dir,
            articles=tuple(
                article_descriptor(
                    article, unit_model_version=artifact.unit_model_version
                )
                for article in artifact.articles
            ),
            images=tuple(images),
            cover_key=cover_key,
            cover_variants=cover_variants,
            source_cover=source_cover,
        )
        resources_sha256 = _write_metadata(
            output_dir / RESOURCE_NAME,
            resources.model_dump(mode="json"),
            max_bytes=MAX_RESOURCE_BYTES,
        )
        if fingerprint(render_path) != identity:
            raise EpubImportError("content.source_changed")
        _write_metadata(
            output_dir / INDEX_NAME,
            {
                "format": "epub-import-candidate",
                "format_version": 1,
                "artifact_key": artifact.artifact_key,
                "source_item_id": artifact.source_item_id,
                "render_sha256": identity.sha256,
                "render_size": identity.size_bytes,
                "filename": filename,
                "title": package.title,
                "article_count": index.article_count,
                "entries": list(index.entries),
                "parse_quality_status": index.parse_quality_status,
                "parse_report": dict(index.parse_report),
                "map_sha256": fingerprint(output_dir / MAP_NAME).sha256,
                "resources_sha256": resources_sha256,
                "packed_sha256": packed.gzip_sha256,
            },
            max_bytes=MAX_INDEX_BYTES,
        )
        return EpubImportSummary(
            artifact.artifact_key, artifact.source_item_id, len(index.entries)
        )
    except BaseException:
        shutil.rmtree(output_dir)
        raise
