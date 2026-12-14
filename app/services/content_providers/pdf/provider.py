from __future__ import annotations

import hashlib
import ctypes
from app.language_core import RULES, normalize_tag, resolve_content_language
from app.language_core.material import material_language
import math
import re
from pathlib import Path
from typing import Any

from fastapi.concurrency import run_in_threadpool
from PIL import Image

from app.models.content.content_schemas import (
    BlockType,
    ContentBlock,
    ContentBundle,
    SourceType,
)
from app.models.content.cover_variant_schemas import COVER_VARIANT_SIZES
from app.services.content.core.resource_paths import content_paths
from app.services.content.ocr.capabilities import describe_content_ocr_capability
from app.services.content_providers.base import BaseContentProvider
from app.services.content_providers.pdf import runtime as pdf_runtime
from app.services.content_providers.pdf.page_tree_policy import (
    inspect_verified_pdf_page_tree,
)
from app.services.content_providers.pdf.source_identity import (
    PdfDocumentRevisionMismatchError as PdfDocumentRevisionMismatchError,
    acquire_verified_pdf_snapshot,
    validate_pdf_source_identity,
)
from app.services.content_providers.pdf.types import PdfMetadata, PdfPageRef


_PAGE_ASSET_RE = re.compile(r"^pages/(?P<index>\d+)$")
_PAGE_THUMBNAIL_ASSET_PREFIX = "page-thumbnails/v1"
_PAGE_THUMBNAIL_ASSET_RE = re.compile(
    rf"^{_PAGE_THUMBNAIL_ASSET_PREFIX}/(?P<index>\d+)$"
)
_DEFAULT_RENDER_SCALE = 2.5
_PAGE_THUMBNAIL_MAX_SIZE = (192, 256)
_PAGE_THUMBNAIL_WEBP_QUALITY = 78
_MAX_RENDERED_PIXELS = 20_000_000
_MAX_PAGE_THUMBNAIL_RENDERED_PIXELS = 256 * 256
_MAX_OUTPUT_BYTES = 25 * 1024 * 1024
_MAX_PAGE_THUMBNAIL_OUTPUT_BYTES = 512 * 1024
_MAX_PDF_PAGE_COUNT = 10_000
_MAX_PDF_PAGE_DIMENSION = 100_000
_MAX_TEXT_LAYER_PAGES_PER_REQUEST = 8
_MAX_TEXT_CHARS_PER_PAGE = 100_000
_MAX_PDF_SOURCE_BYTES = 2 * 1024 * 1024 * 1024


def _pdf_capabilities() -> dict[str, bool]:
    return {
        "has_catalog": True,
        "has_units": True,
        "has_text": False,
        "has_segments": False,
        "has_audio": False,
        "has_images": True,
        "has_timeline": False,
        "has_region_alignment": False,
        "supports_tts_fallback": False,
        "supports_highlight": True,
        "supports_sentence_study": False,
    }


def _catalog_tag(document) -> str | None:
    """Read the PDF catalog /Lang string, not editor or UI locale metadata."""
    import pypdfium2 as pdfium

    if not isinstance(document, pdfium.PdfDocument):
        return None
    get_language = pdfium.raw.FPDFCatalog_GetLanguage
    size = get_language(document, None, 0)
    if not 2 < size <= 130 or size % 2:
        return None
    buffer = (ctypes.c_ushort * (size // 2))()
    if get_language(document, buffer, size) != size:
        return None
    return bytes(buffer)[:-2].decode("utf-16le", errors="replace") or None


def pdf_language(metadata: PdfMetadata, revision: str | None) -> dict[str, Any]:
    detected = metadata.detected_language
    return material_language(
        revision,
        tags=[metadata.raw_language_tag],
        weights={detected: 1} if detected and detected != "und" else None,
    )


class PdfProvider(BaseContentProvider):
    def __init__(
        self,
        main_dir: Path | None = None,
        local_dir: Path | None = None,
        library_dir: Path | None = None,
    ):
        self.main_dir = Path(main_dir or content_paths.local_books).resolve()
        self.local_dir = Path(
            local_dir or content_paths.local_books / "local-cache"
        ).resolve()
        self.library_dir = Path(library_dir or content_paths.library).resolve()

    @property
    def source_type(self) -> SourceType:
        return SourceType.PDF

    def get_capabilities(self) -> dict[str, bool]:
        return _pdf_capabilities()

    def list_books(self) -> list[dict[str, Any]]:
        books: list[dict[str, Any]] = []
        for root in (self.main_dir, self.local_dir, self.library_dir):
            if not root.exists():
                continue
            for path in sorted(root.glob("*.pdf")):
                filename = self._filename_for_path(path)
                metadata = self._read_metadata(filename)
                books.append(
                    {
                        "id": metadata.item_id,
                        "filename": metadata.filename,
                        "title": metadata.title,
                        "page_count": metadata.page_count,
                        "source_format": "pdf",
                    }
                )
        return books

    def resolve_item_reference(self, item_reference: str) -> str | None:
        candidate = str(item_reference or "").strip()
        if not candidate:
            return None
        for path in self._candidate_paths(candidate):
            if path.exists() and path.suffix.lower() == ".pdf":
                return self._filename_for_path(path)
        for item in self.list_books():
            if candidate in {item["id"], item["filename"]}:
                return str(item["filename"])
        return None

    def get_book_id(self, filename: str) -> str:
        path = self._resolve_pdf_path(filename)
        digest = hashlib.sha1()
        with path.open("rb") as file:
            for chunk in iter(lambda: file.read(1024 * 1024), b""):
                digest.update(chunk)
        return digest.hexdigest()[:16]

    def get_units(
        self,
        filename: str,
        *,
        item_id: str | None = None,
        expected_document_revision: str | None = None,
        expected_source_size_bytes: int | None = None,
        expected_source_mtime_ns: int | None = None,
    ) -> dict[str, Any]:
        pdf_path = self._resolve_pdf_path(filename)
        pdf_load_policy = None
        if expected_document_revision is not None:
            with acquire_verified_pdf_snapshot(
                pdf_path,
                expected_document_revision=expected_document_revision,
                expected_size_bytes=expected_source_size_bytes,
                expected_mtime_ns=expected_source_mtime_ns,
                max_bytes=_MAX_PDF_SOURCE_BYTES,
            ) as snapshot:
                metadata = self._read_metadata(
                    filename,
                    item_id=item_id,
                    inspection_path=snapshot.path,
                )
                pdf_load_policy = inspect_verified_pdf_page_tree(
                    snapshot.path,
                    expected_page_count=metadata.page_count,
                )
        else:
            self._validate_expected_source_identity(
                pdf_path,
                expected_size_bytes=expected_source_size_bytes,
                expected_mtime_ns=expected_source_mtime_ns,
            )
            metadata = self._read_metadata(filename, item_id=item_id)
            self._validate_expected_source_identity(
                pdf_path,
                expected_size_bytes=expected_source_size_bytes,
                expected_mtime_ns=expected_source_mtime_ns,
            )
        source_id = f"pdf:{metadata.item_id}:0"
        return {
            "source_type": SourceType.PDF.value,
            "item_id": metadata.item_id,
            "title": metadata.title,
            "total_units": 1,
            "toc": [],
            "units": [
                {
                    "index": 0,
                    "title": metadata.title,
                    "preview": f"{metadata.page_count} pages",
                    **pdf_language(metadata, expected_document_revision),
                    "source_id": source_id,
                    "sentence_count": 0,
                    "progress_total": metadata.page_count,
                    "content_profile": "fixed_layout",
                    "progress_unit": "page",
                    "capabilities": self.get_capabilities(),
                    **(
                        {"pdf_load_policy": pdf_load_policy.as_dict()}
                        if pdf_load_policy is not None
                        else {}
                    ),
                }
            ],
        }

    async def fetch(self, *args: Any, **kwargs: Any) -> ContentBundle:
        filename = kwargs.get("filename")
        item_id = kwargs.get("item_id")
        unit_index = int(kwargs.get("unit_index") or kwargs.get("chapter_index") or 0)
        if not filename:
            raise ValueError("PDF filename is required")
        if unit_index != 0:
            raise IndexError("PDF v1 supports only unit index 0")

        return await run_in_threadpool(
            self._fetch_sync,
            filename=str(filename),
            item_id=str(item_id) if item_id else None,
            include_text_layer=bool(kwargs.get("include_text_layer")),
            text_layer_min_page=(
                int(kwargs["text_layer_min_page"])
                if kwargs.get("text_layer_min_page") is not None
                else None
            ),
            text_layer_max_page=(
                int(kwargs["text_layer_max_page"])
                if kwargs.get("text_layer_max_page") is not None
                else None
            ),
            document_revision=(
                str(kwargs["document_revision"])
                if kwargs.get("document_revision") is not None
                else None
            ),
            expected_source_size_bytes=(
                int(kwargs["expected_source_size_bytes"])
                if kwargs.get("expected_source_size_bytes") is not None
                else None
            ),
            expected_source_mtime_ns=(
                int(kwargs["expected_source_mtime_ns"])
                if kwargs.get("expected_source_mtime_ns") is not None
                else None
            ),
        )

    def _fetch_sync(
        self,
        *,
        filename: str,
        item_id: str | None,
        include_text_layer: bool,
        text_layer_min_page: int | None,
        text_layer_max_page: int | None,
        document_revision: str | None,
        expected_source_size_bytes: int | None,
        expected_source_mtime_ns: int | None,
    ) -> ContentBundle:
        pdf_path = self._resolve_pdf_path(filename)
        if document_revision is not None:
            with acquire_verified_pdf_snapshot(
                pdf_path,
                expected_document_revision=document_revision,
                expected_size_bytes=expected_source_size_bytes,
                expected_mtime_ns=expected_source_mtime_ns,
                max_bytes=_MAX_PDF_SOURCE_BYTES,
            ) as snapshot:
                metadata = self._read_metadata(
                    filename,
                    item_id=item_id,
                    inspection_path=snapshot.path,
                )
                text_layer_pages = []
                if include_text_layer:
                    text_layer_pages = self._extract_text_layer(
                        snapshot.path,
                        metadata,
                        min_page=text_layer_min_page,
                        max_page=text_layer_max_page,
                    )
        else:
            self._validate_expected_source_identity(
                pdf_path,
                expected_size_bytes=expected_source_size_bytes,
                expected_mtime_ns=expected_source_mtime_ns,
            )
            metadata = self._read_metadata(filename, item_id=item_id)
            text_layer_pages = []
            if include_text_layer:
                text_layer_pages = self._extract_text_layer(
                    pdf_path,
                    metadata,
                    min_page=text_layer_min_page,
                    max_page=text_layer_max_page,
                )
            self._validate_expected_source_identity(
                pdf_path,
                expected_size_bytes=expected_source_size_bytes,
                expected_mtime_ns=expected_source_mtime_ns,
            )
        return self._build_bundle(
            metadata,
            text_layer_pages=text_layer_pages,
            document_revision=document_revision,
        )

    def get_page_image(
        self,
        filename: str,
        asset_path: str,
        *,
        item_id: str | None = None,
        expected_document_revision: str | None = None,
        expected_source_size_bytes: int | None = None,
        expected_source_mtime_ns: int | None = None,
    ) -> tuple[bytes, str]:
        _ = item_id
        page_match = _PAGE_ASSET_RE.fullmatch(asset_path or "")
        thumbnail_match = _PAGE_THUMBNAIL_ASSET_RE.fullmatch(asset_path or "")
        if page_match:
            page_index = int(page_match.group("index"))
            renderer = self._render_page_png
            media_type = "image/png"
        elif thumbnail_match:
            page_index = int(thumbnail_match.group("index"))
            renderer = self._render_page_thumbnail_webp
            media_type = "image/webp"
        else:
            raise ValueError("Invalid PDF page asset path")

        pdf_path = self._resolve_pdf_path(filename)
        if expected_document_revision is not None:
            with acquire_verified_pdf_snapshot(
                pdf_path,
                expected_document_revision=expected_document_revision,
                expected_size_bytes=expected_source_size_bytes,
                expected_mtime_ns=expected_source_mtime_ns,
                max_bytes=_MAX_PDF_SOURCE_BYTES,
            ) as snapshot:
                data = pdf_runtime.run_serialized_pdfium(
                    renderer,
                    snapshot.path,
                    page_index,
                )
        else:
            self._validate_expected_source_identity(
                pdf_path,
                expected_size_bytes=expected_source_size_bytes,
                expected_mtime_ns=expected_source_mtime_ns,
            )
            data = pdf_runtime.run_serialized_pdfium(
                renderer,
                pdf_path,
                page_index,
            )
            self._validate_expected_source_identity(
                pdf_path,
                expected_size_bytes=expected_source_size_bytes,
                expected_mtime_ns=expected_source_mtime_ns,
            )
        return data, media_type

    def _render_page_png(self, pdf_path: Path, page_index: int) -> bytes:
        return self._render_page_image(pdf_path, page_index, thumbnail=False)

    def _render_page_thumbnail_webp(
        self,
        pdf_path: Path,
        page_index: int,
    ) -> bytes:
        return self._render_page_image(pdf_path, page_index, thumbnail=True)

    def _render_page_image(
        self,
        pdf_path: Path,
        page_index: int,
        *,
        thumbnail: bool,
        cover: bool = False,
    ) -> bytes:
        try:
            document = self._open_pdf_document(pdf_path)
        except Exception as exc:
            if exc.__class__.__name__ != "PdfiumError" and "PDFium" not in str(exc):
                raise
            raise ValueError(
                "PDF page image unavailable: failed to load PDF document"
            ) from exc
        try:
            page_count = len(document)
            self._validate_page_count(page_count)
            if page_index < 0 or page_index >= page_count:
                raise IndexError("PDF page index out of range")
            page = document[page_index]
            try:
                width, height = self._page_size(page)
                target_size = (
                    COVER_VARIANT_SIZES["cover-large"]
                    if cover
                    else _PAGE_THUMBNAIL_MAX_SIZE
                )
                render_scale = (
                    min(
                        1.5 if cover else 1.0,
                        target_size[0] / width,
                        target_size[1] / height,
                    )
                    if thumbnail or cover
                    else _DEFAULT_RENDER_SCALE
                )
                rendered_width = math.ceil(width * render_scale)
                rendered_height = math.ceil(height * render_scale)
                max_pixels = (
                    (target_size[0] + 1) * (target_size[1] + 1)
                    if cover
                    else _MAX_PAGE_THUMBNAIL_RENDERED_PIXELS
                    if thumbnail
                    else _MAX_RENDERED_PIXELS
                )
                if rendered_width * rendered_height > max_pixels:
                    raise ValueError("PDF page render exceeds pixel limit")
                bitmap = page.render(scale=render_scale)
                try:
                    image = bitmap.to_pil()
                    try:
                        if thumbnail:
                            image.thumbnail(
                                _PAGE_THUMBNAIL_MAX_SIZE,
                                Image.Resampling.LANCZOS,
                            )
                            normalized = (
                                image
                                if image.mode in {"RGB", "RGBA"}
                                else image.convert("RGB")
                            )
                            try:
                                output = pdf_runtime.LimitedBytesIO(
                                    _MAX_PAGE_THUMBNAIL_OUTPUT_BYTES
                                )
                                normalized.save(
                                    output,
                                    format="WEBP",
                                    quality=_PAGE_THUMBNAIL_WEBP_QUALITY,
                                    method=4,
                                )
                                return output.getvalue()
                            finally:
                                if normalized is not image:
                                    self._close_quietly(normalized)

                        output = pdf_runtime.LimitedBytesIO(_MAX_OUTPUT_BYTES)
                        image.save(output, format="PNG")
                        return output.getvalue()
                    finally:
                        self._close_quietly(image)
                finally:
                    self._close_quietly(bitmap)
            finally:
                self._close_quietly(page)
        finally:
            self._close_quietly(document)

    def get_document_file(self, filename: str, *, item_id: str | None = None) -> Path:
        _ = item_id
        return self._resolve_pdf_path(filename)

    def _build_bundle(
        self,
        metadata: PdfMetadata,
        *,
        text_layer_pages: list[dict[str, Any]] | None = None,
        document_revision: str | None = None,
    ) -> ContentBundle:
        source_id = f"pdf:{metadata.item_id}:0"
        text_layer_pages = text_layer_pages or []
        has_text_layer = any(page.get("spans") for page in text_layer_pages)
        capabilities = {
            **self.get_capabilities(),
            "pdf_text_layer": {"available": has_text_layer},
            "ocr": describe_content_ocr_capability(),
        }
        content_profile = "mixed" if text_layer_pages else "fixed_layout"
        page_refs = [
            {
                "page_id": f"{source_id}#p{page.index}",
                "index": page.index,
                "source_id": source_id,
                "kind": "pdf_page_render",
                "media_type": "image/png",
                "asset_path": page.asset_path,
                "thumbnail_asset_path": (
                    f"{_PAGE_THUMBNAIL_ASSET_PREFIX}/{page.index}"
                ),
                "thumbnail_media_type": "image/webp",
                "width": page.width,
                "height": page.height,
                "status": "available" if page.available else "unavailable",
                "error_code": page.error_code,
            }
            for page in metadata.pages
        ]
        blocks = [
            ContentBlock(
                type=BlockType.IMAGE,
                block_id=f"p{page.index}",
                anchor_id=f"{source_id}#p{page.index}",
                page_index=page.index,
                image_width=page.width,
                image_height=page.height,
                image_path=page.asset_path,
                alt=f"Page {page.index + 1}",
            )
            for page in metadata.pages
        ]
        evidence = pdf_language(metadata, document_revision)
        return ContentBundle(
            id=source_id,
            language=evidence["content_language"],
            source_type=SourceType.PDF,
            title=metadata.title,
            blocks=blocks,
            sentences=[],
            full_text="",
            metadata={
                **evidence,
                "filename": metadata.filename,
                "content_profile": content_profile,
                "progress_unit": "page",
                "page_count": metadata.page_count,
                "document_revision": document_revision,
                "document_asset_path": "document",
                "capabilities": capabilities,
                "page_refs": page_refs,
                **(
                    {"text_layer": {"pages": text_layer_pages}}
                    if text_layer_pages
                    else {}
                ),
            },
        )

    def _extract_text_layer(
        self,
        pdf_path: Path,
        metadata: PdfMetadata,
        *,
        min_page: int | None = None,
        max_page: int | None = None,
    ) -> list[dict[str, Any]]:
        first_page, last_page = self._text_layer_page_window(
            metadata.page_count,
            min_page=min_page,
            max_page=max_page,
        )
        return pdf_runtime.run_serialized_pdfium(
            self._extract_text_layer_serialized,
            pdf_path,
            metadata,
            first_page,
            last_page,
        )

    def _extract_text_layer_serialized(
        self,
        pdf_path: Path,
        metadata: PdfMetadata,
        first_page: int,
        last_page: int,
    ) -> list[dict[str, Any]]:
        try:
            document = self._open_pdf_document(pdf_path)
        except Exception as exc:
            raise ValueError(
                "PDF text layer unavailable: failed to load PDF document"
            ) from exc
        try:
            pages: list[dict[str, Any]] = []
            for page_ref in metadata.pages:
                if page_ref.index < first_page or page_ref.index > last_page:
                    continue
                if not page_ref.available:
                    pages.append(self._text_layer_page_error(page_ref.index))
                    continue
                page = None
                try:
                    page = document[page_ref.index]
                    text_page = self._extract_page_text_layer(
                        page,
                        page_index=page_ref.index,
                        page_width=page_ref.width,
                        page_height=page_ref.height,
                    )
                except Exception:
                    pages.append(self._text_layer_page_error(page_ref.index))
                    continue
                finally:
                    if page is not None:
                        self._close_quietly(page)
                if text_page:
                    pages.append(text_page)
            return pages
        finally:
            self._close_quietly(document)

    def _text_layer_page_window(
        self,
        page_count: int,
        *,
        min_page: int | None,
        max_page: int | None,
    ) -> tuple[int, int]:
        self._validate_page_count(page_count)
        first_page = 0 if min_page is None else min_page
        last_page = (
            first_page + _MAX_TEXT_LAYER_PAGES_PER_REQUEST - 1
            if max_page is None
            else max_page
        )
        if first_page < 0 or last_page < first_page or first_page >= page_count:
            raise ValueError("Invalid PDF text layer page window")
        if last_page - first_page + 1 > _MAX_TEXT_LAYER_PAGES_PER_REQUEST:
            raise ValueError("PDF text layer page limit exceeded")
        return first_page, min(last_page, page_count - 1)

    def _text_layer_page_error(self, page_index: int) -> dict[str, Any]:
        return {
            "page_index": page_index,
            "status": "unavailable",
            "error_code": "pdf_text_extraction_failed",
        }

    def _extract_page_text_layer(
        self,
        page,
        *,
        page_index: int,
        page_width: int,
        page_height: int,
    ) -> dict[str, Any] | None:
        get_textpage = getattr(page, "get_textpage", None)
        if not callable(get_textpage):
            return None
        text_page = get_textpage()
        try:
            text = self._extract_text_page_text(text_page).strip()
            if not text:
                return None

            tokens = self._extract_text_page_tokens(
                text_page,
                text,
                page_width=page_width,
                page_height=page_height,
            )
            if tokens is None:
                return self._build_estimated_text_page(
                    PdfPageRef(
                        index=page_index,
                        asset_path=f"pages/{page_index}",
                        width=page_width,
                        height=page_height,
                    ),
                    text,
                )

            span_bbox = self._merge_bboxes([token["bbox"] for token in tokens]) or {
                "x": 0,
                "y": 0,
                "width": page_width,
                "height": page_height,
            }
            return {
                "page_index": page_index,
                "coordinate_space": {
                    "width": page_width,
                    "height": page_height,
                    "unit": "pixel",
                    "origin": "top_left",
                },
                "spans": [
                    {
                        "id": f"p{page_index}-s0",
                        "text": text,
                        "reading_order": 0,
                        "bbox": span_bbox,
                        "tokens": [
                            {**token, "id": f"p{page_index}-s0-t{index}"}
                            for index, token in enumerate(tokens)
                        ],
                    }
                ],
            }
        finally:
            self._close_quietly(text_page)

    def _extract_text_page_text(self, text_page) -> str:
        count_chars = getattr(text_page, "count_chars", None)
        get_text_range = getattr(text_page, "get_text_range", None)
        if callable(count_chars) and callable(get_text_range):
            character_count = int(count_chars())
            if character_count < 0 or character_count > _MAX_TEXT_CHARS_PER_PAGE:
                raise ValueError("PDF page text exceeds character limit")
            return str(get_text_range(0, character_count))
        get_text = getattr(text_page, "get_text", None)
        if callable(get_text):
            text = str(get_text())
            if len(text) > _MAX_TEXT_CHARS_PER_PAGE:
                raise ValueError("PDF page text exceeds character limit")
            return text
        return ""

    def _extract_text_page_tokens(
        self,
        text_page,
        text: str,
        *,
        page_width: int,
        page_height: int,
    ) -> list[dict[str, Any]] | None:
        get_charbox = getattr(text_page, "get_charbox", None)
        if not callable(get_charbox):
            return None

        tokens: list[dict[str, Any]] = []
        for match in re.finditer(r"\b[\w'-]+\b", text):
            boxes = []
            for char_index in range(match.start(), match.end()):
                try:
                    bbox = self._pdf_charbox_to_bbox(
                        get_charbox(char_index),
                        page_width=page_width,
                        page_height=page_height,
                    )
                except Exception:
                    return None
                if bbox:
                    boxes.append(bbox)
            bbox = self._merge_bboxes(boxes)
            if not bbox:
                continue
            text_value = match.group(0)
            tokens.append(
                {
                    "text": text_value,
                    "normalized": text_value.lower(),
                    "bbox": bbox,
                }
            )
        return tokens

    def _pdf_charbox_to_bbox(
        self,
        box,
        *,
        page_width: int,
        page_height: int,
    ) -> dict[str, float] | None:
        left, bottom, right, top = [float(value) for value in box]
        x0 = max(0.0, min(left, right))
        x1 = min(float(page_width), max(left, right))
        pdf_y0 = max(0.0, min(bottom, top))
        pdf_y1 = min(float(page_height), max(bottom, top))
        if x1 <= x0 or pdf_y1 <= pdf_y0:
            return None
        return {
            "x": round(x0, 3),
            "y": round(float(page_height) - pdf_y1, 3),
            "width": round(x1 - x0, 3),
            "height": round(pdf_y1 - pdf_y0, 3),
        }

    def _merge_bboxes(self, boxes: list[dict[str, float]]) -> dict[str, float] | None:
        if not boxes:
            return None
        left = min(box["x"] for box in boxes)
        top = min(box["y"] for box in boxes)
        right = max(box["x"] + box["width"] for box in boxes)
        bottom = max(box["y"] + box["height"] for box in boxes)
        return {
            "x": round(left, 3),
            "y": round(top, 3),
            "width": round(right - left, 3),
            "height": round(bottom - top, 3),
        }

    def _build_estimated_text_page(
        self,
        page: PdfPageRef,
        text: str,
    ) -> dict[str, Any]:
        tokens = []
        words = list(re.finditer(r"\b[\w'-]+\b", text))
        token_width = max(page.width / max(len(words), 1), 1)
        for index, match in enumerate(words):
            tokens.append(
                {
                    "id": f"p{page.index}-s0-t{index}",
                    "text": match.group(0),
                    "normalized": match.group(0).lower(),
                    "bbox": {
                        "x": round(index * token_width, 3),
                        "y": 0,
                        "width": round(token_width, 3),
                        "height": min(page.height, 24),
                    },
                }
            )
        return {
            "page_index": page.index,
            "coordinate_space": {
                "width": page.width,
                "height": page.height,
                "unit": "pixel",
                "origin": "top_left",
            },
            "spans": [
                {
                    "id": f"p{page.index}-s0",
                    "text": text,
                    "reading_order": 0,
                    "bbox": {
                        "x": 0,
                        "y": 0,
                        "width": page.width,
                        "height": page.height,
                    },
                    "tokens": tokens,
                }
            ],
        }

    def _read_metadata(
        self,
        filename: str,
        *,
        item_id: str | None = None,
        inspection_path: Path | None = None,
    ) -> PdfMetadata:
        source_path = self._resolve_pdf_path(filename)
        pdf_path = inspection_path or source_path
        page_count, pages, tag, _ = pdf_runtime.run_serialized_pdfium(
            self._read_page_manifest,
            pdf_path,
        )
        if item_id is None:
            digest = hashlib.sha1()
            with pdf_path.open("rb") as file:
                for chunk in iter(lambda: file.read(1024 * 1024), b""):
                    digest.update(chunk)
            item_id = digest.hexdigest()[:16]
        return PdfMetadata(
            item_id=item_id,
            filename=self._filename_for_path(source_path),
            title=source_path.stem,
            raw_language_tag=tag,
            page_count=page_count,
            pages=pages,
        )

    def render_input_cover(self, pdf_path: Path) -> bytes:
        """Rasterize only page zero at cover size from a worker-owned input.

        This is import preparation, never a request-time source resolver/cache.
        Native rendering is bounded before allocating pixels, even for giant
        valid page geometry. The input owner supplies admission and identity.
        """
        return pdf_runtime.run_serialized_pdfium(
            self._render_page_image, pdf_path, 0, thumbnail=False, cover=True
        )

    def inspect_input(
        self, pdf_path: Path, *, item_id: str, filename: str, title: str
    ) -> PdfMetadata:
        """Inspect an explicit worker/lease-owned input, without discovery or copying.

        Import validates/hashes before activation. A serving caller must instead
        hold its already-admitted immutable materialization lease. This helper is
        not a public path API and does not establish permission or byte identity.
        """
        page_count, pages, tag, detected = pdf_runtime.run_serialized_pdfium(
            self._read_page_manifest, pdf_path, True
        )
        return PdfMetadata(
            item_id=item_id,
            filename=filename,
            title=title,
            raw_language_tag=tag,
            detected_language=detected,
            page_count=page_count,
            pages=pages,
        )

    def _read_page_manifest(
        self,
        pdf_path: Path,
        sample: bool = False,
    ) -> tuple[int, tuple[PdfPageRef, ...], str | None, str | None]:
        document = self._open_pdf_document(pdf_path)
        try:
            page_count = len(document)
            self._validate_page_count(page_count)
            pages: list[PdfPageRef] = []
            for index in range(page_count):
                try:
                    # FPDF_GetPageSizeByIndexF reads page geometry without loading
                    # its content/resources. A directory must not parse every page
                    # just to obtain the dimensions needed by the first canvas.
                    width, height = self._validated_page_size(
                        document.get_page_size(index)
                    )
                    page_ref = PdfPageRef(
                        index=index,
                        asset_path=f"pages/{index}",
                        width=width,
                        height=height,
                    )
                except ValueError:
                    raise
                except Exception:
                    page_ref = PdfPageRef(
                        index=index,
                        asset_path=f"pages/{index}",
                        width=1,
                        height=1,
                        available=False,
                        error_code="pdf_page_metadata_unavailable",
                    )
                pages.append(page_ref)
            tag = _catalog_tag(document)
            detected = None
            # Page content may be opened only by the isolated import worker.
            # Listing a directory (including old path-backed sources) stays geometry-only.
            if sample and normalize_tag(tag) == "und":
                samples = []
                count = min(5, page_count)
                width = RULES["detector"]["budget"] // count
                for i in range(count):
                    page = layer = None
                    try:
                        page = document[i * (page_count - 1) // max(1, count - 1)]
                        layer = page.get_textpage()
                        length = min(layer.count_chars(), width)
                        if length:
                            samples.append(layer.get_text_range(0, length))
                    except Exception:
                        # Broken or missing native text must not prevent playback.
                        continue
                    finally:
                        self._close_quietly(layer)
                        self._close_quietly(page)
                detected = resolve_content_language(
                    text="\n".join(samples)
                ).content_language
            return page_count, tuple(pages), tag, detected
        finally:
            self._close_quietly(document)

    def _validate_expected_source_identity(
        self,
        pdf_path: Path,
        *,
        expected_document_revision: str | None = None,
        expected_size_bytes: int | None,
        expected_mtime_ns: int | None,
    ) -> None:
        validate_pdf_source_identity(
            pdf_path,
            expected_document_revision=expected_document_revision,
            expected_size_bytes=expected_size_bytes,
            expected_mtime_ns=expected_mtime_ns,
        )

    def _resolve_pdf_path(self, filename: str) -> Path:
        for candidate in self._candidate_paths(filename):
            if candidate.exists() and candidate.suffix.lower() == ".pdf":
                return candidate
        raise FileNotFoundError(f"PDF not found: {filename}")

    def _candidate_paths(self, filename: str) -> list[Path]:
        raw = Path(str(filename or ""))
        if raw.is_absolute() or any(part == ".." for part in raw.parts):
            raise ValueError("Unsafe PDF path")
        return [
            (self.main_dir / raw).resolve(),
            (self.local_dir / raw).resolve(),
            (self.library_dir / raw).resolve(),
        ]

    def _filename_for_path(self, path: Path) -> str:
        resolved = path.resolve()
        for root in (self.main_dir, self.local_dir, self.library_dir):
            try:
                relative = resolved.relative_to(root)
            except ValueError:
                continue
            return relative.as_posix()
        raise ValueError("PDF path is outside provider roots")

    def _open_pdf_document(self, path: Path):
        import pypdfium2 as pdfium

        return pdfium.PdfDocument(str(path))

    def _validate_page_count(self, page_count: int) -> None:
        if page_count <= 0:
            raise ValueError("PDF has no pages")
        if page_count > _MAX_PDF_PAGE_COUNT:
            raise ValueError("PDF page count limit exceeded")

    def _page_size(self, page) -> tuple[int, int]:
        return self._validated_page_size(page.get_size())

    def _validated_page_size(self, raw_size: tuple[float, float]) -> tuple[int, int]:
        raw_width, raw_height = raw_size
        width = float(raw_width)
        height = float(raw_height)
        if (
            not math.isfinite(width)
            or not math.isfinite(height)
            or width <= 0
            or height <= 0
            or width > _MAX_PDF_PAGE_DIMENSION
            or height > _MAX_PDF_PAGE_DIMENSION
        ):
            raise ValueError("PDF page dimensions are invalid or exceed limits")
        return math.ceil(width), math.ceil(height)

    def _close_quietly(self, value) -> None:
        close = getattr(value, "close", None)
        if callable(close):
            try:
                close()
            except Exception:
                pass
