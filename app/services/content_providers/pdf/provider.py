from __future__ import annotations

import hashlib
import re
from threading import Lock
from io import BytesIO
from pathlib import Path
from typing import Any

from app.models.content.content_schemas import (
    BlockType,
    ContentBlock,
    ContentBundle,
    SourceType,
)
from app.services.content.core.resource_paths import content_paths
from app.services.content_providers.base import BaseContentProvider
from app.services.content_providers.pdf.types import PdfMetadata, PdfPageRef


_PAGE_ASSET_RE = re.compile(r"^pages/(?P<index>\d+)$")
_DEFAULT_RENDER_SCALE = 2.5
_MAX_RENDERED_PIXELS = 20_000_000
_MAX_OUTPUT_BYTES = 25 * 1024 * 1024
_PDFIUM_PAGE_RENDER_LOCK = Lock()


class PdfDocumentRevisionMismatchError(ValueError):
    pass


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
        expected_source_size_bytes: int | None = None,
        expected_source_mtime_ns: int | None = None,
    ) -> dict[str, Any]:
        pdf_path = self._resolve_pdf_path(filename)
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
                    "source_id": source_id,
                    "sentence_count": 0,
                    "progress_total": metadata.page_count,
                    "content_profile": "fixed_layout",
                    "progress_unit": "page",
                    "capabilities": self.get_capabilities(),
                }
            ],
        }

    async def fetch(self, *args: Any, **kwargs: Any) -> ContentBundle:
        filename = kwargs.get("filename")
        item_id = kwargs.get("item_id")
        unit_index = int(kwargs.get("unit_index") or kwargs.get("chapter_index") or 0)
        include_text_layer = bool(kwargs.get("include_text_layer"))
        text_layer_min_page = kwargs.get("text_layer_min_page")
        text_layer_max_page = kwargs.get("text_layer_max_page")
        document_revision = kwargs.get("document_revision")
        expected_source_size_bytes = kwargs.get("expected_source_size_bytes")
        expected_source_mtime_ns = kwargs.get("expected_source_mtime_ns")
        if not filename:
            raise ValueError("PDF filename is required")
        if unit_index != 0:
            raise IndexError("PDF v1 supports only unit index 0")
        pdf_path = self._resolve_pdf_path(str(filename))
        self._validate_expected_source_identity(
            pdf_path,
            expected_size_bytes=(
                int(expected_source_size_bytes)
                if expected_source_size_bytes is not None
                else None
            ),
            expected_mtime_ns=(
                int(expected_source_mtime_ns)
                if expected_source_mtime_ns is not None
                else None
            ),
        )
        metadata = self._read_metadata(
            str(filename), item_id=str(item_id) if item_id else None
        )
        text_layer_pages = []
        if include_text_layer:
            text_layer_pages = self._extract_text_layer(
                pdf_path,
                metadata,
                min_page=int(text_layer_min_page)
                if text_layer_min_page is not None
                else None,
                max_page=int(text_layer_max_page)
                if text_layer_max_page is not None
                else None,
            )
        self._validate_expected_source_identity(
            pdf_path,
            expected_size_bytes=(
                int(expected_source_size_bytes)
                if expected_source_size_bytes is not None
                else None
            ),
            expected_mtime_ns=(
                int(expected_source_mtime_ns)
                if expected_source_mtime_ns is not None
                else None
            ),
        )
        return self._build_bundle(
            metadata,
            text_layer_pages=text_layer_pages,
            document_revision=(
                str(document_revision) if document_revision is not None else None
            ),
        )

    def get_page_image(
        self,
        filename: str,
        asset_path: str,
        *,
        item_id: str | None = None,
    ) -> tuple[bytes, str]:
        match = _PAGE_ASSET_RE.match(asset_path or "")
        if not match:
            raise ValueError("Invalid PDF page asset path")
        page_index = int(match.group("index"))
        pdf_path = self._resolve_pdf_path(filename)
        with _PDFIUM_PAGE_RENDER_LOCK:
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
                if page_index < 0 or page_index >= page_count:
                    raise IndexError("PDF page index out of range")
                page = document[page_index]
                try:
                    width, height = self._page_size(page)
                    rendered_pixels = int(width * _DEFAULT_RENDER_SCALE) * int(
                        height * _DEFAULT_RENDER_SCALE
                    )
                    if rendered_pixels > _MAX_RENDERED_PIXELS:
                        raise ValueError("PDF page render exceeds pixel limit")
                    bitmap = page.render(scale=_DEFAULT_RENDER_SCALE)
                    image = bitmap.to_pil()
                finally:
                    self._close_quietly(page)
            finally:
                self._close_quietly(document)
        output = BytesIO()
        image.save(output, format="PNG")
        data = output.getvalue()
        if len(data) > _MAX_OUTPUT_BYTES:
            raise ValueError("PDF page render exceeds byte limit")
        return data, "image/png"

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
        capabilities = {
            **self.get_capabilities(),
            "pdf_text_layer": {"available": bool(text_layer_pages)},
            "ocr": {"available": True, "triggers": ["manual_current_target"]},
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
                "width": page.width,
                "height": page.height,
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
        return ContentBundle(
            id=source_id,
            source_type=SourceType.PDF,
            title=metadata.title,
            blocks=blocks,
            sentences=[],
            full_text="",
            metadata={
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
        document = self._open_pdf_document(pdf_path)
        try:
            pages: list[dict[str, Any]] = []
            for page_ref in metadata.pages:
                if min_page is not None and page_ref.index < min_page:
                    continue
                if max_page is not None and page_ref.index > max_page:
                    continue
                page = document[page_ref.index]
                try:
                    text_page = self._extract_page_text_layer(
                        page,
                        page_index=page_ref.index,
                        page_width=page_ref.width,
                        page_height=page_ref.height,
                    )
                finally:
                    self._close_quietly(page)
                if not text_page:
                    continue
                pages.append(text_page)
            return pages
        except Exception:
            return []
        finally:
            self._close_quietly(document)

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
            return str(get_text_range(0, int(count_chars())))
        get_text = getattr(text_page, "get_text", None)
        if callable(get_text):
            return str(get_text())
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
        self, filename: str, *, item_id: str | None = None
    ) -> PdfMetadata:
        pdf_path = self._resolve_pdf_path(filename)
        document = self._open_pdf_document(pdf_path)
        try:
            page_count = len(document)
            if page_count <= 0:
                raise ValueError("PDF has no pages")
            pages = []
            for index in range(page_count):
                page = None
                try:
                    page = document[index]
                    width, height = self._page_size(page)
                    pages.append(
                        PdfPageRef(
                            index=index,
                            asset_path=f"pages/{index}",
                            width=width,
                            height=height,
                        )
                    )
                except Exception:
                    continue
                finally:
                    if page is not None:
                        self._close_quietly(page)
        finally:
            self._close_quietly(document)
        return PdfMetadata(
            item_id=item_id or self.get_book_id(filename),
            filename=self._filename_for_path(pdf_path),
            title=pdf_path.stem,
            page_count=page_count,
            pages=tuple(pages),
        )

    def _validate_expected_source_identity(
        self,
        pdf_path: Path,
        *,
        expected_size_bytes: int | None,
        expected_mtime_ns: int | None,
    ) -> None:
        stat = pdf_path.stat()
        if (
            expected_size_bytes is not None and stat.st_size != expected_size_bytes
        ) or (expected_mtime_ns is not None and stat.st_mtime_ns != expected_mtime_ns):
            raise PdfDocumentRevisionMismatchError(
                "PDF document changed after it was indexed"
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

    def _page_size(self, page) -> tuple[int, int]:
        width, height = page.get_size()
        return max(int(width), 1), max(int(height), 1)

    def _close_quietly(self, value) -> None:
        close = getattr(value, "close", None)
        if callable(close):
            close()
