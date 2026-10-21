from __future__ import annotations

import copy
import hashlib
import posixpath
from collections import Counter
from contextlib import ExitStack
from pathlib import Path
from io import BytesIO
from collections.abc import Callable, Sequence
from typing import Any, Mapping

from app.models.content.content_schemas import BlockType, ContentBlock
from app.services.content.core.zip_members import (
    ZipMemberArchive,
    ZipMemberError,
    ZipMemberLimits,
)
from app.services.content_providers.epub.math_images import (
    MathImages,
    MathImageRefusal,
    MATH_IMAGE_MEDIA_TYPES,
)
from app.services.content_providers.epub.package_reader import (
    MAX_EPUB_ENTRY_COUNT,
    MAX_EPUB_ENTRY_BYTES,
    MAX_EPUB_EXPANDED_BYTES,
    MAX_EPUB_COMPRESSION_RATIO,
)
from app.services.content.core.content_catalog_service import get_article_progress_unit
from app.services.content_providers.epub.artifact_codec import (
    build_artifact_fingerprint as _build_artifact_fingerprint,
    compute_artifact_key,
    _json_value,
)
from app.services.content_providers.epub.asset_service import read_resource_bytes
from app.services.content_providers.epub.document_parser import (
    failed_document,
    parse_epub_document,
)
from app.services.content_providers.epub.document_spool import EpubDocumentSpool
from app.services.content_providers.epub.fixed_layout_images import FixedLayoutImages
from app.services.content_providers.epub.logical_units import (
    classify_content_profile,
    is_generated_title,
    is_generated_file_stem,
    is_filename_like_title,
    plan_logical_units,
    sentence_anchor_digest,
    toc_path_aliases,
)
from app.services.content_providers.epub.projection import (
    project_rich_block,
    project_rich_blocks,
)
from app.services.content_providers.epub.scratch import EpubScratch
from app.services.content_providers.epub.disk_dom import EPUB_DISK_DOM_THRESHOLD_BYTES
from app.services.content_providers.epub.rich_content import (
    EPUB_RICH_DOCUMENT_SCHEMA_VERSION,
    ParsedEpubArtifact,
    RichDocument,
)
from app.services.content_providers.epub.types import EpubPackage, EpubTocItem
from app.services.core.source_id import (
    EPUB_INDEX_SCHEMA_VERSION,
    EPUB_UNIT_MODEL_VERSION,
)


# The format controls persisted envelope/codec compatibility. The parser schema
# controls semantic output and must change whenever normalization, provenance,
# rich-tree, or compatibility projection semantics change.
EPUB_ARTIFACT_SCHEMA_VERSION = 4
EPUB_PARSER_SCHEMA_VERSION = 26


def compute_source_sha256(path: str | Path) -> str:
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def compute_source_item_id(path: str | Path) -> str:
    digest = hashlib.sha1()
    with Path(path).open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()[:16]


def current_epub_schema_identity() -> dict[str, int]:
    """Return the schema tuple that invalidates every EPUB-derived projection."""

    return {
        "unit_model_version": EPUB_UNIT_MODEL_VERSION,
        "artifact_schema_version": EPUB_ARTIFACT_SCHEMA_VERSION,
        "parser_schema_version": EPUB_PARSER_SCHEMA_VERSION,
        "document_schema_version": EPUB_RICH_DOCUMENT_SCHEMA_VERSION,
        "index_schema_version": EPUB_INDEX_SCHEMA_VERSION,
    }


def build_artifact_fingerprint(source_sha256: str) -> str:
    return _build_artifact_fingerprint(
        source_sha256,
        artifact_format_version=EPUB_ARTIFACT_SCHEMA_VERSION,
        parser_schema_version=EPUB_PARSER_SCHEMA_VERSION,
        document_schema_version=EPUB_RICH_DOCUMENT_SCHEMA_VERSION,
        unit_model_version=EPUB_UNIT_MODEL_VERSION,
        index_schema_version=EPUB_INDEX_SCHEMA_VERSION,
    )


def build_artifact_key(artifact: ParsedEpubArtifact) -> str:
    """Compute the content address of an already-built semantic payload."""

    return compute_artifact_key(artifact)


def build_parsed_epub_artifact(
    package: EpubPackage,
    *,
    source_sha256: str | None = None,
    source_item_id: str | None = None,
    read_resource: Callable[[str | Path, str], bytes] | None = None,
    spill_documents: bool = False,
) -> ParsedEpubArtifact:
    """Build a whole-book artifact with current text and previous-anchor evidence."""

    checksum = source_sha256 or compute_source_sha256(package.epub_path)
    resolved_source_item_id = source_item_id
    if not resolved_source_item_id:
        source_path = Path(package.epub_path)
        resolved_source_item_id = (
            compute_source_item_id(source_path)
            if source_path.is_file()
            else checksum[:16]
        )
    build_fingerprint = build_artifact_fingerprint(checksum)
    documents = _parse_documents(
        package,
        read_resource=read_resource or read_resource_bytes,
        spill_documents=spill_documents,
    )
    scratch = documents.scratch if isinstance(documents, EpubDocumentSpool) else None
    toc_titles = _build_toc_title_map(package)
    document_toc_titles = _build_toc_title_map(package, document_only=True)
    physical_articles = [
        _document_article(
            document,
            package=package,
            toc_titles=toc_titles,
            document_toc_titles=document_toc_titles,
            physical_index=index,
            scratch=scratch,
        )
        for index, document in enumerate(documents)
        if document.retained
    ]

    def no_reparse(_soup: Any, _document_base_path: str = "") -> list[ContentBlock]:
        raise AssertionError(
            "artifact projection attempted to reparse serialized markup"
        )

    logical_articles, planner_report = plan_logical_units(
        physical_articles,
        package,
        extract_structured_blocks=no_reparse,
        get_block_sentence_count=_article_sentence_count,
        scratch=scratch,
    )
    # Logical plans own the selected block references now. Release the complete
    # physical article wrappers before artifact hashing and publication.
    del physical_articles
    semantic_counts: Counter[str] = Counter()
    css_declaration_counts: Counter[tuple[str, str]] = Counter()
    css_matched_element_counts: Counter[tuple[str, str]] = Counter()
    for document in documents:
        semantic_counts.update(document.semantic_counts)
        for disposition in document.css_property_dispositions:
            key = (disposition.category, disposition.property_name)
            css_declaration_counts[key] += disposition.declaration_count
            css_matched_element_counts[key] += disposition.matched_element_count

    failed_documents = [document for document in documents if not document.retained]
    selected_documents = {
        str(span.get("document_path") or "")
        for article in logical_articles
        for span in article.get("document_spans") or []
        if isinstance(span, dict) and span.get("document_path")
    }
    if not selected_documents:
        selected_documents = {
            str(article.get("document_path") or "")
            for article in logical_articles
            if article.get("document_path")
        }
    parsed_paths = {
        document.document_path for document in documents if document.retained
    }
    document_dispositions = [
        {
            "document": document.document_path,
            "spine_index": document.spine_index,
            "disposition": (
                "failed"
                if not document.retained
                else "selected"
                if document.document_path in selected_documents
                else "retained_not_selected"
            ),
            "reason": (
                "parse_error"
                if not document.retained
                else None
                if document.document_path in selected_documents
                else "logical_unit_policy"
            ),
            "parser_mode": document.parser_mode,
            "warnings": list(document.warnings),
            "error": document.error,
        }
        for document in documents
    ]
    parse_report = copy.deepcopy(planner_report)
    parse_report.update(
        {
            "artifact_schema_version": EPUB_ARTIFACT_SCHEMA_VERSION,
            "parser_schema_version": EPUB_PARSER_SCHEMA_VERSION,
            "document_schema_version": EPUB_RICH_DOCUMENT_SCHEMA_VERSION,
            "build_fingerprint": build_fingerprint,
            "source_sha256": checksum,
            "source_item_id": resolved_source_item_id,
            "physical_document_count": len(documents),
            "parsed_document_count": len(parsed_paths),
            "failed_document_count": len(failed_documents),
            "selected_document_count": len(selected_documents),
            "unselected_document_count": len(parsed_paths - selected_documents),
            "document_dispositions": document_dispositions,
            "semantic_counts": dict(sorted(semantic_counts.items())),
            "css_property_dispositions": [
                {
                    "category": category,
                    "property_name": property_name,
                    "declaration_count": css_declaration_counts[
                        (category, property_name)
                    ],
                    "matched_element_count": css_matched_element_counts[
                        (category, property_name)
                    ],
                }
                for category, property_name in sorted(css_declaration_counts)
            ],
        }
    )
    if failed_documents:
        parse_report["quality_status"] = "failed"
        parse_report["warnings"] = sorted(
            {*parse_report.get("warnings", []), "linear_document_parse_failed"}
        )

    def freeze_articles(
        report: Mapping[str, Any], artifact_key: str | None
    ) -> tuple[Mapping[str, Any], ...]:
        frozen: list[Mapping[str, Any]] = []
        for article in logical_articles:
            # Logical planning only shares block references and never mutates
            # them. Transfer those blocks into the immutable artifact instead
            # of cloning the whole selected book for draft and final payloads.
            # Caller-facing projection still returns deep block copies.
            copied = {
                key: copy.deepcopy(value)
                for key, value in article.items()
                if key not in {"blocks", "parse_report"}
            }
            if artifact_key:
                copied["artifact_key"] = artifact_key
            copied["source_item_id"] = resolved_source_item_id
            copied["artifact_schema_version"] = EPUB_ARTIFACT_SCHEMA_VERSION
            copied["parser_schema_version"] = EPUB_PARSER_SCHEMA_VERSION
            copied["document_schema_version"] = EPUB_RICH_DOCUMENT_SCHEMA_VERSION
            copied["index_schema_version"] = EPUB_INDEX_SCHEMA_VERSION
            copied["parse_report"] = report
            copied["parse_quality_status"] = report.get("quality_status")
            copied["blocks"] = (
                (article.get("blocks") or ())
                if scratch
                else tuple(article.get("blocks") or ())
            )
            frozen.append(copied)
        return tuple(frozen)

    draft = ParsedEpubArtifact(
        artifact_format_version=EPUB_ARTIFACT_SCHEMA_VERSION,
        artifact_key="",
        build_fingerprint=build_fingerprint,
        source_sha256=checksum,
        source_item_id=resolved_source_item_id,
        parser_schema_version=EPUB_PARSER_SCHEMA_VERSION,
        unit_model_version=EPUB_UNIT_MODEL_VERSION,
        index_schema_version=EPUB_INDEX_SCHEMA_VERSION,
        package=package,
        documents=documents if spill_documents else tuple(documents),
        articles=freeze_articles(parse_report, None),
        parse_report=parse_report,
    )
    artifact_key = build_artifact_key(draft)
    # The draft only exists to calculate the content address. Release its
    # article tuple before constructing the final keyed copy so a large book
    # does not retain two complete projections during the peak.
    del draft
    final_report = copy.deepcopy(parse_report)
    final_report["artifact_key"] = artifact_key
    return ParsedEpubArtifact(
        artifact_format_version=EPUB_ARTIFACT_SCHEMA_VERSION,
        artifact_key=artifact_key,
        build_fingerprint=build_fingerprint,
        source_sha256=checksum,
        source_item_id=resolved_source_item_id,
        parser_schema_version=EPUB_PARSER_SCHEMA_VERSION,
        unit_model_version=EPUB_UNIT_MODEL_VERSION,
        index_schema_version=EPUB_INDEX_SCHEMA_VERSION,
        package=package,
        documents=documents if spill_documents else tuple(documents),
        articles=freeze_articles(final_report, artifact_key),
        parse_report=final_report,
    )


def project_artifact_articles(
    artifact: ParsedEpubArtifact,
    *,
    for_indexing: bool = False,
) -> tuple[dict[str, Any], ...]:
    """Return caller-owned article projections from an immutable artifact."""

    articles: list[dict[str, Any]] = []
    # Parse diagnostics are immutable compatibility metadata for this artifact.
    # Copy the whole-book mapping once instead of copying a large report once
    # per logical unit (which is quadratic in memory for large books).
    shared_parse_report = copy.deepcopy(dict(artifact.parse_report))
    for frozen in artifact.articles:
        payload: dict[str, Any] = {}
        for key, value in frozen.items():
            if key == "parse_report":
                payload[key] = shared_parse_report
            elif key == "blocks":
                # Indexing only reads blocks; disk-backed sequences decode a fresh
                # block per access. Public projections remain caller-owned lists.
                payload[key] = (
                    value
                    if for_indexing
                    else [block.model_copy(deep=True) for block in value]
                )
            else:
                payload[key] = (
                    copy.deepcopy(value) if for_indexing else _json_value(value)
                )
        articles.append(payload)
    return tuple(articles)


def _parse_documents(
    package: EpubPackage,
    *,
    read_resource: Callable[[str | Path, str], bytes],
    spill_documents: bool = False,
) -> Sequence[RichDocument]:
    documents: list[RichDocument] | EpubDocumentSpool = (
        EpubDocumentSpool() if spill_documents else []
    )
    seen_paths: set[str] = set()
    stylesheet_cache: dict[str, bytes | None] = {}
    page_images = None
    if (package.layout or "").strip().lower() == "pre-paginated":
        path_counts = Counter(
            resource.normalized_path for resource in package.manifest.values()
        )
        page_resources = {
            resource.normalized_path
            for resource in package.manifest.values()
            if path_counts[resource.normalized_path] == 1
            and str(resource.media_type or "").split(";", 1)[0].strip().lower()
            in {"image/jpeg", "image/png", "image/webp"}
        }

        def image_dimensions(resource_path: str) -> tuple[int, int] | None:
            from PIL import Image

            try:
                # The normal archive reader retains its path/CRC/entry bounds.
                # Pillow reads header geometry only; no pixel decode or retained
                # byte/image cache is introduced beside the current DOM.
                content = read_resource(package.epub_path, resource_path)
                with Image.open(BytesIO(content)) as image:
                    if image.format not in {"JPEG", "PNG", "WEBP"} or getattr(
                        image, "is_animated", False
                    ):
                        return None
                    return image.size
            except (OSError, ValueError, Image.DecompressionBombError):
                return None

        page_images = FixedLayoutImages(page_resources, image_dimensions)

    def load_stylesheet(
        resource_path: str,
        *,
        require_manifest: bool = False,
        zip_rooted: bool = False,
    ) -> bytes | None:
        package_path = (
            posixpath.normpath(posixpath.join(package.opf_dir, resource_path))
            if package.opf_dir and not zip_rooted
            else resource_path
        )
        resource = package.resources_by_path.get(package_path)
        # Previous-version evidence must not see sheets the old parser ignored,
        # even when the current loader already cached that archive member.
        if require_manifest and resource is None:
            return None
        media_type = str(resource.media_type or "").lower() if resource else ""
        resource_path = resource.normalized_path if resource else package_path
        if media_type.split(";", 1)[
            0
        ].strip() != "text/css" and not resource_path.lower().endswith(".css"):
            return None
        if package_path in stylesheet_cache:
            return stylesheet_cache[package_path]
        try:
            # Some books link a local CSS member omitted from their manifest.
            # read_resource still enforces the archive-only safe-path boundary.
            content = read_resource(package.epub_path, resource_path)
        except (FileNotFoundError, KeyError, OSError, ValueError):
            content = None
        stylesheet_cache[package_path] = content
        return content

    def load_previous_stylesheet(resource_path: str) -> bytes | None:
        return load_stylesheet(resource_path, require_manifest=True)

    # Alternative images must be inspected from the same immutable archive
    # that delivery will serve, not a potentially transformed chapter callback.
    image_stack = ExitStack()
    image_archive = None
    archive_error = None
    archive_missing = False
    resource_counts = Counter(
        item.normalized_path for item in package.manifest.values()
    )
    math_resources = {
        item.normalized_path: str(item.media_type or "")
        .split(";", 1)[0]
        .strip()
        .lower()
        for item in package.manifest.values()
        if resource_counts[item.normalized_path] == 1
        and str(item.media_type or "").split(";", 1)[0].strip().lower()
        in MATH_IMAGE_MEDIA_TYPES
    }

    def load_math_image(path: str, max_bytes: int) -> bytes | None:
        nonlocal image_archive, archive_error, archive_missing
        if archive_missing:
            raise MathImageRefusal("image_inspection_unavailable")
        if archive_error is not None:
            raise ZipMemberError(archive_error)
        if image_archive is None:
            try:
                image_archive = image_stack.enter_context(
                    ZipMemberArchive(
                        Path(package.epub_path),
                        limits=ZipMemberLimits(
                            MAX_EPUB_ENTRY_COUNT,
                            MAX_EPUB_ENTRY_BYTES,
                            MAX_EPUB_EXPANDED_BYTES,
                            MAX_EPUB_COMPRESSION_RATIO,
                        ),
                    )
                )
            except FileNotFoundError:
                archive_missing = True
                raise MathImageRefusal("image_inspection_unavailable") from None
            except ZipMemberError as exc:
                # Retain a safe code, not a traceback holding an earlier DOM.
                archive_error = exc.code
                raise
        return image_archive.read_bounded(path, max_bytes=max_bytes)

    math_images = MathImages(math_resources, load_math_image)
    try:
        for spine_index, spine_item in enumerate(package.spine):
            if not spine_item.linear or spine_item.normalized_path in seen_paths:
                continue
            if not _is_html_media_type(
                spine_item.media_type, spine_item.normalized_path
            ):
                continue
            seen_paths.add(spine_item.normalized_path)
            document_path = _package_document_path(package, spine_item.normalized_path)
            resource = package.manifest.get(
                spine_item.item_id
            ) or package.resources_by_path.get(spine_item.normalized_path)
            if resource is None:
                documents.append(
                    failed_document(
                        document_path=document_path,
                        spine_index=spine_index,
                        linear=True,
                        error=KeyError(
                            f"missing manifest resource {spine_item.item_id}"
                        ),
                    )
                )
                continue
            try:
                content = read_resource(package.epub_path, resource.normalized_path)
                if len(content) >= EPUB_DISK_DOM_THRESHOLD_BYTES and not isinstance(
                    documents, EpubDocumentSpool
                ):
                    previous_documents = documents
                    documents = EpubDocumentSpool()
                    for previous in previous_documents:
                        documents.append(previous)
                    del previous_documents
                documents.append(
                    parse_epub_document(
                        content,
                        document_path=document_path,
                        spine_index=spine_index,
                        linear=True,
                        stylesheet_loader=lambda path: load_stylesheet(
                            path, zip_rooted=True
                        ),
                        stylesheet_document_path=spine_item.normalized_path,
                        previous_stylesheet_loader=load_previous_stylesheet,
                        fixed_layout_images=page_images,
                        math_images=math_images,
                        scratch=documents.scratch
                        if isinstance(documents, EpubDocumentSpool)
                        else None,
                    )
                )
            except Exception as exc:
                documents.append(
                    failed_document(
                        document_path=document_path,
                        spine_index=spine_index,
                        linear=True,
                        error=exc,
                    )
                )
        return documents
    finally:
        image_stack.close()


def _document_article(
    document: RichDocument,
    *,
    package: EpubPackage,
    toc_titles: dict[str, str],
    physical_index: int,
    document_toc_titles: dict[str, str] | None = None,
    scratch: EpubScratch | None = None,
) -> dict[str, Any]:
    blocks = (
        scratch.sequence(project_rich_block(block) for block in document.blocks)
        if scratch
        else project_rich_blocks(document.blocks)
    )
    sentence_count = _blocks_sentence_count(blocks)
    image_blocks = [block for block in blocks if block.type == BlockType.IMAGE]
    content_profile = classify_content_profile(
        sentence_count=sentence_count,
        image_count=len(image_blocks),
        fixed_layout=(package.layout or "").strip().lower() == "pre-paginated",
    )
    title = (
        toc_titles.get(document.document_path)
        or document.title
        or document.document_path
    )
    if document_toc_titles is not None:
        physical_title = str(document.title or "").strip()
        descriptive_title = physical_title and not (
            is_generated_title(physical_title)
            or is_generated_file_stem(physical_title)
            or is_filename_like_title(physical_title)
        )
        # A generated fragment label such as Title Page describes a range, not
        # an entire shared story file. Descriptive chapter TOC labels (including
        # subtitles) and whole-document labels keep their precedence.
        title = document_toc_titles.get(document.document_path) or (
            physical_title if descriptive_title and is_generated_title(title) else title
        )
    title = " ".join(str(title).split()) or document.document_path
    raw_images = [
        {
            "path": block.image_path,
            "alt": block.alt or "",
            "caption": block.caption,
        }
        for block in image_blocks
        if block.image_path
    ]
    preview_sentence = next(
        (
            sentence
            for block in blocks
            if block.type == BlockType.PARAGRAPH
            for sentence in block.sentences
            if sentence
        ),
        None,
    )
    pairs = (
        [old_index, new_index]
        for old_index, new_index in document.previous_sentence_anchor_pairs
    )
    previous_pairs = scratch.sequence(pairs) if scratch else list(pairs)
    mapped = (new_index for _old_index, new_index in previous_pairs)
    previous_map = scratch.sequence(mapped) if scratch else list(mapped)
    span = {
        "document_path": document.document_path,
        "spine_index": document.spine_index,
        "physical_start": 0,
        "physical_end": sentence_count,
        "logical_start": 0,
        "logical_end": sentence_count,
        "sentence_count": sentence_count,
        "sentence_anchor_digest": sentence_anchor_digest(blocks),
        "previous_unit_model_version": document.previous_unit_model_version,
        "previous_sentence_count": document.previous_sentence_count,
        "previous_sentence_anchor_map": previous_map,
        "previous_sentence_anchor_pairs": previous_pairs,
    }
    return {
        "title": title,
        "full_text": document.text,
        "source_id": document.document_path,
        "raw_images": raw_images,
        "blocks": blocks,
        "is_toc": _is_toc_document(document, title),
        "block_sentence_count": sentence_count,
        "sentence_anchor_digest": sentence_anchor_digest(blocks),
        "previous_unit_model_version": document.previous_unit_model_version,
        "previous_sentence_anchor_map": previous_map,
        "previous_sentence_anchor_pairs": previous_pairs,
        "preview_sentence": preview_sentence,
        "document_path": document.document_path,
        "document_base_path": posixpath.dirname(document.document_path),
        "document_spans": [span],
        "spine_index": document.spine_index,
        "physical_article_index": physical_index,
        "content_profile": content_profile,
        "progress_unit": get_article_progress_unit(content_profile),
        "parser_mode": document.parser_mode,
        "document_warnings": list(document.warnings),
    }


def _article_sentence_count(article: dict[str, Any]) -> int:
    if "block_sentence_count" in article:
        return int(article["block_sentence_count"] or 0)
    return _blocks_sentence_count(list(article.get("blocks") or []))


def _blocks_sentence_count(blocks: list[ContentBlock]) -> int:
    return sum(
        len(block.sentences or [])
        for block in blocks
        if block.type == BlockType.PARAGRAPH
    )


def _package_document_path(package: EpubPackage, normalized_path: str) -> str:
    prefix = f"{package.opf_dir}/" if package.opf_dir else ""
    if prefix and normalized_path.startswith(prefix):
        return normalized_path[len(prefix) :]
    return normalized_path


def _is_html_media_type(media_type: str | None, path: str) -> bool:
    if media_type:
        normalized = media_type.lower().split(";", 1)[0].strip()
        if normalized in {"application/xhtml+xml", "text/html", "application/html"}:
            return True
    return path.lower().endswith((".xhtml", ".html", ".htm"))


def _iter_toc(items: tuple[EpubTocItem, ...] | list[EpubTocItem]):
    for item in items:
        yield item
        yield from _iter_toc(item.children)


def _build_toc_title_map(
    package: EpubPackage, *, document_only: bool = False
) -> dict[str, str]:
    titles: dict[str, str] = {}
    for item in _iter_toc(package.toc):
        path, _separator, fragment = str(item.href or "").partition("#")
        if document_only and fragment:
            continue
        title = " ".join(str(item.title or "").split())
        if not path or not title:
            continue
        for alias in toc_path_aliases(path, package):
            titles.setdefault(alias, title)
    return titles


def _is_toc_document(document: RichDocument, title: str) -> bool:
    normalized = " ".join(title.lower().split())
    if normalized not in {"contents", "table of contents", "toc", "目录", "目錄"}:
        return False
    return int(document.semantic_counts.get("link", 0)) >= 2 or is_generated_title(
        title
    )
