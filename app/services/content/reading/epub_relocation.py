"""Prepare ordinary managed EPUB files from retained canonical/render bytes.

Offline preparation only: the caller admits the input roots, disk workspace and
fresh process, and owns later publication/SQL activation. No parser, converter,
index projector, provider discovery or artifact-store load belongs on this path.
"""

from __future__ import annotations

import json
from pathlib import Path
import shutil

from app.models.content.content_publication_schemas import GzipMemberDelivery
from app.services.content.core.managed_resource_read import _Decoder
from app.services.content.core.cover_preparation import prepare_cover_source
from app.services.content.reading.epub_import_builder import (
    EpubImportError,
    EpubImportSummary,
    INDEX_NAME,
    MAP_NAME,
    MAX_INDEX_BYTES,
    MAX_RESOURCE_BYTES,
    MAX_UNITS,
    PACK_NAME,
    RESOURCE_NAME,
    _write_metadata,
    prepare_epub_images,
)
from app.services.content.reading.epub_import_publication import (
    load_epub_import_candidate,
)
from app.services.content_providers.epub.access_scan import scan_access_metadata
from app.services.content_providers.epub.artifact_codec import epub_package_from_payload
from app.services.content_providers.epub.artifact_pack import repack_canonical_artifact
from app.services.content_providers.epub.delivery_manifest import EpubDeliveryManifest
from app.services.core.managed_storage import fingerprint
from app.services.core.source_id import build_epub_source_id, parse_strict_source_id

# Only package metadata is hydrated, never an article or rich document. Refuse
# before allocating the decoded buffer/model; this is worker capacity, not a new
# supported chapter size or semantic format. The caller also admits SQL metadata.
MAX_PACKAGE_BYTES = 8 * 1024 * 1024
_CHUNK = 64 * 1024


def _read_package(packed_path, member, render_path):
    if member.decoded_length > MAX_PACKAGE_BYTES:
        raise EpubImportError("content.candidate_metadata_limit")
    delivery = GzipMemberDelivery(
        offset=member.offset,
        length=member.length,
        decoded_length=member.decoded_length,
        sha256=member.sha256,
    )
    decoded = bytearray()
    decoder = _Decoder(delivery, member.decoded_length, decoded.extend)
    with packed_path.open("rb") as source:
        source.seek(member.offset)
        remaining = member.length
        while remaining:
            chunk = source.read(min(_CHUNK, remaining))
            if not chunk:
                raise EpubImportError()
            decoder.feed(chunk)
            remaining -= len(chunk)
    decoder.finish()  # Exact mapped gzip EOF, sizes and canonical fragment digest.
    payload = json.loads(decoded)
    if not isinstance(payload, dict):
        raise EpubImportError()
    return epub_package_from_payload(payload, source_path=render_path)


def build_epub_relocation_candidate(
    canonical_path: Path,
    render_path: Path,
    output_dir: Path,
    *,
    artifact_key: str,
    filename: str,
    entries: tuple[dict, ...],
    parse_quality_status: str | None,
    parse_report: dict,
    cover_path: Path | None = None,
) -> EpubImportSummary:
    """Repack retained content, preserving approved detached SQL entries exactly.

    Writes only a newly created directory. Failure removes that owned partial
    candidate, never either input or a preexisting destination. Only the small
    identity/count summary crosses IPC; the existing publisher consumes these
    same packed/map/resource/index files and the caller-retained exact render.
    """
    canonical_path = canonical_path.resolve()
    render_path = render_path.resolve()
    output_dir = output_dir.resolve()
    if any(path.is_relative_to(output_dir) for path in (canonical_path, render_path)):
        raise EpubImportError()
    output_dir.mkdir(exist_ok=False)
    try:
        canonical_identity = fingerprint(canonical_path)
        render_identity = fingerprint(render_path)
        if not entries or parse_quality_status == "failed":
            raise EpubImportError("content.no_readable_units")
        if len(entries) > MAX_UNITS:
            raise EpubImportError("content.too_many_units")
        packed = repack_canonical_artifact(
            canonical_path,
            artifact_key=artifact_key,
            packed_path=output_dir / PACK_NAME,
            map_path=output_dir / MAP_NAME,
        )
        if packed.source_sha256 != render_identity.sha256:
            raise EpubImportError("content.source_changed")
        if (output_dir / MAP_NAME).stat().st_size > MAX_RESOURCE_BYTES:
            raise EpubImportError("content.candidate_metadata_limit")
        # A bounded extra pass retains navigation descriptors, not body models.
        # Scan our exact verified pack, never a current/rebuilt EPUB package.
        metadata, _, digest = scan_access_metadata(output_dir / PACK_NAME, artifact_key)
        if digest.hex() != packed.envelope_sha256:
            raise EpubImportError()
        ordinals = {m.ordinal for m in packed.members if m.kind == "article"}
        if len(metadata.articles) != len(ordinals):
            raise EpubImportError()
        seen = set()
        for entry in entries:
            if not isinstance(entry, dict):
                raise EpubImportError()
            source_id = entry.get("source_id")
            parsed = (
                parse_strict_source_id(source_id)
                if isinstance(source_id, str)
                else None
            )
            ordinal = entry.get("unit_index")
            detail = entry.get("detail_json")
            if (
                parsed is None
                or parsed.source_type != "epub"
                or parsed.item_id != packed.source_item_id
                or parsed.unit_model_version != packed.unit_model_version
                or type(ordinal) is not int
                or parsed.unit_index != ordinal
                or source_id
                != build_epub_source_id(
                    packed.source_item_id,
                    ordinal,
                    unit_model_version=packed.unit_model_version,
                )
                or ordinal not in ordinals
                or ordinal in seen
                or metadata.articles[ordinal]["unit_model_version"]
                != packed.unit_model_version
                or entry.get("source_type") != "epub"
                or not isinstance(detail, dict)
                or detail.get("artifact_key") != artifact_key
            ):
                raise EpubImportError()
            seen.add(ordinal)
        package = _read_package(
            output_dir / PACK_NAME,
            next(member for member in packed.members if member.kind == "package"),
            render_path,
        )
        images, cover_key, cover_variants = prepare_epub_images(
            package,
            render_path,
            output_dir,
            retain_missing_images=True,
            prepare_embedded_cover=cover_path is None,
        )
        source_cover = None
        if cover_path is not None:
            source_cover, cover_variants = prepare_cover_source(cover_path, output_dir)
        resources = EpubDeliveryManifest(
            artifact_key=artifact_key,
            source_item_id=packed.source_item_id,
            opf_dir=package.opf_dir,
            articles=metadata.articles,
            images=images,
            cover_key=cover_key,
            cover_variants=cover_variants,
            source_cover=source_cover,
        )
        resources_sha256 = _write_metadata(
            output_dir / RESOURCE_NAME,
            resources.model_dump(mode="json"),
            max_bytes=MAX_RESOURCE_BYTES,
        )
        _write_metadata(
            output_dir / INDEX_NAME,
            {
                "format": "epub-import-candidate",
                "format_version": 1,
                "artifact_key": artifact_key,
                "source_item_id": packed.source_item_id,
                "render_sha256": render_identity.sha256,
                "render_size": render_identity.size_bytes,
                "filename": filename,
                "title": package.title,
                "article_count": sum(
                    1 for article in metadata.articles if not article.get("is_toc")
                ),
                "entries": entries,
                "parse_quality_status": parse_quality_status,
                "parse_report": parse_report,
                "map_sha256": fingerprint(output_dir / MAP_NAME).sha256,
                "resources_sha256": resources_sha256,
                "packed_sha256": packed.gzip_sha256,
            },
            max_bytes=MAX_INDEX_BYTES,
        )
        load_epub_import_candidate(output_dir)
        final_canonical_identity = fingerprint(canonical_path)
        final_render_identity = fingerprint(render_path)
        if (
            final_canonical_identity != canonical_identity
            or final_render_identity != render_identity
        ):
            raise EpubImportError("content.source_changed")
        return EpubImportSummary(artifact_key, packed.source_item_id, len(entries))
    except BaseException:
        shutil.rmtree(output_dir)
        raise
