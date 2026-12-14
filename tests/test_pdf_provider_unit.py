from io import BytesIO
from concurrent.futures import ThreadPoolExecutor
import hashlib
import threading
import time
import math

import pypdfium2 as pdfium
import pytest
from PIL import Image
from pypdf import PdfWriter
from pypdf.generic import NameObject, NumberObject, RectangleObject

from app.models.content.content_schemas import SourceType
from app.services.content.core.content_service import ContentService
from app.services.content_providers.pdf.provider import PdfProvider
from app.services.content_providers.pdf.types import PdfMetadata, PdfPageRef


class _FakeBitmap:
    def __init__(self):
        self.closed = False

    def to_pil(self):
        return Image.new("RGB", (240, 320), "white")

    def close(self):
        self.closed = True


class _FakePage:
    def __init__(self, width=240, height=320):
        self._width = width
        self._height = height
        self.closed = False

    def get_size(self):
        return self._width, self._height

    def render(self, *, scale):
        assert scale > 0
        return _FakeBitmap()

    def close(self):
        self.closed = True


class _FakePdfDocument:
    def __init__(self, page_count=2):
        self.pages = [_FakePage() for _ in range(page_count)]
        self.closed = False

    def __len__(self):
        return len(self.pages)

    def __getitem__(self, index):
        return self.pages[index]

    def get_page_size(self, index):
        return self.pages[index].get_size()

    def close(self):
        self.closed = True


class _FakeTextPage:
    def __init__(self, text, boxes):
        self.text = text
        self.boxes = boxes

    def count_chars(self):
        return len(self.text)

    def get_text_range(self, start, count):
        return self.text[start : start + count]

    def get_charbox(self, index):
        return self.boxes[index]

    def close(self):
        pass


class _FakeTextPageSource:
    def __init__(self):
        self.text_page = _FakeTextPage(
            "Hello world",
            [
                (10, 180, 18, 194),
                (18, 180, 26, 194),
                (26, 180, 34, 194),
                (34, 180, 42, 194),
                (42, 180, 50, 194),
                (50, 180, 56, 194),
                (60, 150, 68, 164),
                (68, 150, 76, 164),
                (76, 150, 84, 164),
                (84, 150, 92, 164),
                (92, 150, 100, 164),
            ],
        )

    def get_textpage(self):
        return self.text_page


def _write_pdf(path):
    path.write_bytes(b"%PDF-1.4\n% fake fixture\n")


def test_pdf_provider_rejects_oversized_page_text_before_extraction():
    class _OversizedTextPage:
        def count_chars(self):
            return 100_001

        def get_text_range(self, _start, _count):
            raise AssertionError("oversized text must not be extracted")

    with pytest.raises(ValueError, match="character limit"):
        PdfProvider()._extract_text_page_text(_OversizedTextPage())


def test_pdf_provider_source_type():
    assert PdfProvider().source_type == SourceType.PDF


def test_content_service_registers_pdf_provider():
    service = ContentService()

    assert service.get_provider(SourceType.PDF).source_type == SourceType.PDF


def test_pdf_provider_get_units_returns_page_progress_unit(monkeypatch, tmp_path):
    _write_pdf(tmp_path / "sample.pdf")
    monkeypatch.setattr(
        PdfProvider,
        "_open_pdf_document",
        lambda self, _path: _FakePdfDocument(page_count=3),
    )
    provider = PdfProvider(main_dir=tmp_path, local_dir=tmp_path / "local")

    units = provider.get_units("sample.pdf", item_id="pdf-item")

    assert units["source_type"] == "pdf"
    assert units["item_id"] == "pdf-item"
    assert units["units"] == [
        {
            "index": 0,
            "title": "sample",
            "preview": "3 pages",
            "content_language": "und",
            "language_source": "unknown",
            "language_revision": None,
            "language_rule_version": 1,
            "raw_language_tag": None,
            "processor_version": 1,
            "source_id": "pdf:pdf-item:0",
            "sentence_count": 0,
            "progress_total": 3,
            "content_profile": "fixed_layout",
            "progress_unit": "page",
            "capabilities": provider.get_capabilities(),
        }
    ]


def test_pdf_provider_get_units_attests_revision_bound_flat_page_tree(tmp_path):
    pdf_path = tmp_path / "flat.pdf"
    writer = PdfWriter()
    for _ in range(3):
        writer.add_blank_page(width=240, height=320)
    writer.write(pdf_path)
    pdf_bytes = pdf_path.read_bytes()
    revision = f"sha256:{hashlib.sha256(pdf_bytes).hexdigest()}"
    provider = PdfProvider(main_dir=tmp_path, local_dir=tmp_path / "local")

    units = provider.get_units(
        "flat.pdf",
        item_id="pdf-item",
        expected_document_revision=revision,
        expected_source_size_bytes=len(pdf_bytes),
    )

    assert units["units"][0]["pdf_load_policy"] == {
        "version": 1,
        "mode": "verified_flat_direct",
        "page_count": 3,
    }


def test_pdf_directory_reads_geometry_without_loading_page_content(
    monkeypatch, tmp_path
):
    pdf_path = tmp_path / "geometry.pdf"
    writer = PdfWriter()
    writer.add_blank_page(width=240.25, height=320.75)
    cropped = writer.add_blank_page(width=600, height=800)
    cropped.cropbox = RectangleObject([10.25, 20.5, 500.75, 700.25])
    cropped.rotate(90)
    writer.add_blank_page(width=300, height=500).rotate(270)
    inherited = writer.add_blank_page(width=400, height=600)
    inherited[NameObject("/UserUnit")] = NumberObject(2)
    parent = inherited["/Parent"]
    parent[NameObject("/MediaBox")] = RectangleObject([0, 0, 410.25, 610.5])
    parent[NameObject("/Rotate")] = NumberObject(180)
    del inherited["/MediaBox"]
    writer.write(pdf_path)

    # Real PDFium comparison preserves crop/rotation/inheritance semantics, not
    # merely the unrotated MediaBox stored by the fixture author.
    document = pdfium.PdfDocument(pdf_path)
    try:
        expected = []
        for index in range(len(document)):
            page = document[index]
            try:
                expected.append(tuple(math.ceil(value) for value in page.get_size()))
            finally:
                page.close()
    finally:
        document.close()

    def reject_page_load(_self, _index):
        raise AssertionError("Directory preparation must not load page content")

    monkeypatch.setattr(pdfium.PdfDocument, "__getitem__", reject_page_load)
    provider = PdfProvider(main_dir=tmp_path, local_dir=tmp_path / "local")
    metadata = provider._read_metadata("geometry.pdf", item_id="pdf-item")

    assert [(page.width, page.height) for page in metadata.pages] == expected
    assert all(page.available and page.error_code is None for page in metadata.pages)
    assert [page.asset_path for page in metadata.pages] == [
        f"pages/{i}" for i in range(4)
    ]


@pytest.mark.parametrize("dimension", [0, -1, float("nan"), float("inf"), 100_001])
def test_pdf_directory_rejects_invalid_geometry_and_closes_document(
    monkeypatch, tmp_path, dimension
):
    _write_pdf(tmp_path / "invalid.pdf")
    document = _FakePdfDocument(page_count=1)
    document.pages[0] = _FakePage(width=dimension)
    monkeypatch.setattr(PdfProvider, "_open_pdf_document", lambda self, _path: document)
    provider = PdfProvider(main_dir=tmp_path, local_dir=tmp_path / "local")

    with pytest.raises(ValueError, match="page dimensions"):
        provider._read_metadata("invalid.pdf", item_id="pdf-item")
    assert document.closed


def test_pdf_provider_resolves_library_prefixed_pdf_path(monkeypatch, tmp_path):
    library_dir = tmp_path / "library"
    pdf_path = library_dir / "books-custom" / "English" / "sample.pdf"
    pdf_path.parent.mkdir(parents=True)
    _write_pdf(pdf_path)
    monkeypatch.setattr(
        PdfProvider,
        "_open_pdf_document",
        lambda self, _path: _FakePdfDocument(page_count=4),
    )
    provider = PdfProvider(
        main_dir=library_dir / "books",
        local_dir=library_dir / "books" / "local-cache",
        library_dir=library_dir,
    )

    units = provider.get_units("books-custom/English/sample.pdf", item_id="pdf-item")

    assert units["units"][0]["progress_total"] == 4


def test_pdf_provider_text_layer_uses_real_character_boxes():
    provider = PdfProvider()
    text_page = provider._extract_page_text_layer(
        _FakeTextPageSource(),
        page_index=0,
        page_width=200,
        page_height=200,
    )

    tokens = text_page["spans"][0]["tokens"]
    assert tokens[0]["text"] == "Hello"
    assert tokens[0]["bbox"] == {"x": 10, "y": 6, "width": 40, "height": 14}
    assert tokens[1]["text"] == "world"
    assert tokens[1]["bbox"] == {"x": 60, "y": 36, "width": 40, "height": 14}


@pytest.mark.asyncio
async def test_pdf_provider_fetch_returns_page_refs_without_sentence_study(
    monkeypatch,
    tmp_path,
):
    _write_pdf(tmp_path / "sample.pdf")
    monkeypatch.setattr(
        PdfProvider,
        "_open_pdf_document",
        lambda self, _path: _FakePdfDocument(page_count=2),
    )
    monkeypatch.setattr(
        "app.services.content_providers.pdf.provider.describe_content_ocr_capability",
        lambda: {
            "available": False,
            "provider": "disabled",
            "triggers": [],
            "reason": "OCR is disabled on this server.",
        },
    )
    provider = PdfProvider(main_dir=tmp_path, local_dir=tmp_path / "local")

    bundle = await provider.fetch(
        filename="sample.pdf", unit_index=0, item_id="pdf-item"
    )

    assert bundle.id == "pdf:pdf-item:0"
    assert bundle.source_type == SourceType.PDF
    assert bundle.full_text == ""
    assert bundle.metadata["content_profile"] == "fixed_layout"
    assert bundle.metadata["progress_unit"] == "page"
    assert bundle.metadata["page_count"] == 2
    assert bundle.metadata["document_asset_path"] == "document"
    assert bundle.metadata["capabilities"]["supports_sentence_study"] is False
    assert bundle.metadata["capabilities"]["ocr"] == {
        "available": False,
        "provider": "disabled",
        "triggers": [],
        "reason": "OCR is disabled on this server.",
    }
    assert bundle.metadata["page_refs"][0]["asset_path"] == "pages/0"
    assert bundle.metadata["page_refs"][0]["thumbnail_asset_path"] == (
        "page-thumbnails/v1/0"
    )
    assert bundle.metadata["page_refs"][0]["thumbnail_media_type"] == "image/webp"
    assert bundle.blocks[0].image_path == "pages/0"


@pytest.mark.asyncio
async def test_pdf_provider_fetch_moves_pdf_work_off_the_event_loop(
    monkeypatch, tmp_path
):
    _write_pdf(tmp_path / "sample.pdf")
    event_loop_thread = threading.get_ident()
    metadata_threads: list[int] = []

    def _read_metadata(self, _filename, *, item_id=None):
        metadata_threads.append(threading.get_ident())
        return PdfMetadata(
            item_id=item_id or "pdf-item",
            filename="sample.pdf",
            title="sample",
            page_count=1,
            pages=(
                PdfPageRef(
                    index=0,
                    asset_path="pages/0",
                    width=240,
                    height=320,
                ),
            ),
        )

    monkeypatch.setattr(PdfProvider, "_read_metadata", _read_metadata)
    provider = PdfProvider(main_dir=tmp_path, local_dir=tmp_path / "local")

    bundle = await provider.fetch(
        filename="sample.pdf", unit_index=0, item_id="pdf-item"
    )

    assert bundle.metadata["page_count"] == 1
    assert metadata_threads
    assert metadata_threads[0] != event_loop_thread


@pytest.mark.asyncio
async def test_pdf_provider_fetch_does_not_extract_full_text_layer(
    monkeypatch, tmp_path
):
    _write_pdf(tmp_path / "sample.pdf")
    monkeypatch.setattr(
        PdfProvider,
        "_open_pdf_document",
        lambda self, _path: _FakePdfDocument(page_count=2),
    )

    def _extract_text_layer(self, _path, metadata):
        raise AssertionError("PDF bundle should not extract every page text layer")

    monkeypatch.setattr(PdfProvider, "_extract_text_layer", _extract_text_layer)
    provider = PdfProvider(main_dir=tmp_path, local_dir=tmp_path / "local")

    bundle = await provider.fetch(
        filename="sample.pdf", unit_index=0, item_id="pdf-item"
    )

    assert bundle.metadata["capabilities"]["pdf_text_layer"] == {"available": False}
    assert "text_layer" not in bundle.metadata


@pytest.mark.asyncio
async def test_pdf_provider_fetch_exposes_text_layer_geometry(monkeypatch, tmp_path):
    _write_pdf(tmp_path / "text.pdf")
    monkeypatch.setattr(
        PdfProvider,
        "_open_pdf_document",
        lambda self, _path: _FakePdfDocument(page_count=1),
    )

    def _extract_text_layer(self, _path, metadata, **_kwargs):
        assert metadata.page_count == 1
        return [
            {
                "page_index": 0,
                "coordinate_space": {
                    "width": 240,
                    "height": 320,
                    "unit": "pixel",
                    "origin": "top_left",
                },
                "spans": [
                    {
                        "id": "p0-s0",
                        "text": "Original words",
                        "reading_order": 0,
                        "bbox": {"x": 10, "y": 20, "width": 120, "height": 18},
                        "tokens": [
                            {
                                "id": "p0-s0-t0",
                                "text": "Original",
                                "normalized": "original",
                                "bbox": {"x": 10, "y": 20, "width": 64, "height": 18},
                            }
                        ],
                    }
                ],
            }
        ]

    monkeypatch.setattr(PdfProvider, "_extract_text_layer", _extract_text_layer)
    provider = PdfProvider(main_dir=tmp_path, local_dir=tmp_path / "local")

    bundle = await provider.fetch(
        filename="text.pdf",
        unit_index=0,
        item_id="pdf-item",
        include_text_layer=True,
    )

    assert bundle.metadata["capabilities"]["pdf_text_layer"] == {"available": True}
    assert bundle.metadata["text_layer"]["pages"][0]["spans"][0]["text"] == (
        "Original words"
    )
    token = bundle.metadata["text_layer"]["pages"][0]["spans"][0]["tokens"][0]
    assert token["normalized"] == "original"
    assert bundle.metadata["progress_unit"] == "page"


def test_pdf_provider_serves_page_asset(monkeypatch, tmp_path):
    _write_pdf(tmp_path / "sample.pdf")
    monkeypatch.setattr(
        PdfProvider,
        "_open_pdf_document",
        lambda self, _path: _FakePdfDocument(page_count=1),
    )
    provider = PdfProvider(main_dir=tmp_path, local_dir=tmp_path / "local")

    data, media_type = provider.get_page_image(
        "sample.pdf", "pages/0", item_id="pdf-item"
    )

    assert media_type == "image/png"
    with Image.open(BytesIO(data)) as image:
        assert image.size == (240, 320)


def test_pdf_provider_serves_small_page_thumbnail(monkeypatch, tmp_path):
    _write_pdf(tmp_path / "sample.pdf")
    scales = []

    class _ScaleCapturingPage(_FakePage):
        def render(self, *, scale):
            scales.append(scale)
            return _FakeBitmap()

    class _ScaleCapturingDocument(_FakePdfDocument):
        def __init__(self):
            self.pages = [_ScaleCapturingPage()]
            self.closed = False

    monkeypatch.setattr(
        PdfProvider,
        "_open_pdf_document",
        lambda self, _path: _ScaleCapturingDocument(),
    )
    provider = PdfProvider(main_dir=tmp_path, local_dir=tmp_path / "local")

    data, media_type = provider.get_page_image(
        "sample.pdf", "page-thumbnails/v1/0", item_id="pdf-item"
    )

    assert media_type == "image/webp"
    assert scales == [0.8]
    with Image.open(BytesIO(data)) as image:
        assert image.format == "WEBP"
        assert image.size == (192, 256)


def test_pdf_provider_renders_revision_bound_page_from_verified_snapshot(
    monkeypatch, tmp_path
):
    pdf_path = tmp_path / "sample.pdf"
    _write_pdf(pdf_path)
    pdf_bytes = pdf_path.read_bytes()
    revision = f"sha256:{hashlib.sha256(pdf_bytes).hexdigest()}"
    opened_paths = []

    def _open_document(self, path):
        opened_paths.append(path)
        pdf_path.write_bytes(b"replacement after verification")
        assert path.resolve() != pdf_path.resolve()
        assert path.read_bytes() == pdf_bytes
        return _FakePdfDocument(page_count=1)

    monkeypatch.setattr(PdfProvider, "_open_pdf_document", _open_document)
    provider = PdfProvider(main_dir=tmp_path, local_dir=tmp_path / "local")

    provider.get_page_image(
        "sample.pdf",
        "pages/0",
        item_id="pdf-item",
        expected_document_revision=revision,
    )

    assert len(opened_paths) == 1


def test_pdf_provider_renders_page_assets_at_reading_resolution(monkeypatch, tmp_path):
    _write_pdf(tmp_path / "sample.pdf")
    scales = []

    class _ScaleCapturingPage(_FakePage):
        def render(self, *, scale):
            scales.append(scale)
            return _FakeBitmap()

    class _ScaleCapturingDocument(_FakePdfDocument):
        def __init__(self):
            self.pages = [_ScaleCapturingPage()]
            self.closed = False

    monkeypatch.setattr(
        PdfProvider,
        "_open_pdf_document",
        lambda self, _path: _ScaleCapturingDocument(),
    )
    provider = PdfProvider(main_dir=tmp_path, local_dir=tmp_path / "local")

    provider.get_page_image("sample.pdf", "pages/0", item_id="pdf-item")

    assert scales == [2.5]


def test_pdf_provider_serializes_metadata_and_page_rendering(monkeypatch, tmp_path):
    _write_pdf(tmp_path / "sample.pdf")
    active_opens = 0
    max_active_opens = 0
    counter_lock = threading.Lock()

    def _open_document(self, _path):
        nonlocal active_opens, max_active_opens
        with counter_lock:
            active_opens += 1
            max_active_opens = max(max_active_opens, active_opens)
        time.sleep(0.03)
        with counter_lock:
            active_opens -= 1
        return _FakePdfDocument(page_count=1)

    monkeypatch.setattr(PdfProvider, "_open_pdf_document", _open_document)
    provider = PdfProvider(main_dir=tmp_path, local_dir=tmp_path / "local")

    with ThreadPoolExecutor(max_workers=2) as executor:
        metadata_future = executor.submit(
            provider._read_metadata, "sample.pdf", item_id="pdf-item"
        )
        render_future = executor.submit(
            provider.get_page_image,
            "sample.pdf",
            "pages/0",
            item_id="pdf-item",
        )
        metadata_future.result()
        render_future.result()

    assert max_active_opens == 1


def test_pdf_provider_serializes_pdfium_page_asset_rendering(monkeypatch, tmp_path):
    _write_pdf(tmp_path / "sample.pdf")
    active_opens = 0
    max_active_opens = 0

    def _open_document(self, _path):
        nonlocal active_opens, max_active_opens
        active_opens += 1
        max_active_opens = max(max_active_opens, active_opens)
        time.sleep(0.02)
        active_opens -= 1
        return _FakePdfDocument(page_count=2)

    monkeypatch.setattr(PdfProvider, "_open_pdf_document", _open_document)
    provider = PdfProvider(main_dir=tmp_path, local_dir=tmp_path / "local")

    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(
            executor.map(
                lambda path: provider.get_page_image(
                    "sample.pdf", path, item_id="pdf-item"
                ),
                ["pages/0", "pages/1"],
            )
        )

    assert [media_type for _data, media_type in results] == ["image/png", "image/png"]
    assert max_active_opens == 1


def test_pdf_provider_closes_rendered_bitmap(monkeypatch, tmp_path):
    _write_pdf(tmp_path / "sample.pdf")
    bitmap = _FakeBitmap()

    class _BitmapPage(_FakePage):
        def render(self, *, scale):
            assert scale > 0
            return bitmap

    class _BitmapDocument(_FakePdfDocument):
        def __init__(self):
            self.pages = [_BitmapPage()]
            self.closed = False

    monkeypatch.setattr(
        PdfProvider,
        "_open_pdf_document",
        lambda self, _path: _BitmapDocument(),
    )
    provider = PdfProvider(main_dir=tmp_path, local_dir=tmp_path / "local")

    provider.get_page_image("sample.pdf", "pages/0", item_id="pdf-item")

    assert bitmap.closed is True


def test_pdf_provider_rejects_unsafe_raw_paths(tmp_path):
    provider = PdfProvider(main_dir=tmp_path, local_dir=tmp_path / "local")

    with pytest.raises(ValueError):
        provider.get_units("../outside.pdf")


def test_pdf_provider_rejects_out_of_range_page_asset(monkeypatch, tmp_path):
    _write_pdf(tmp_path / "sample.pdf")
    monkeypatch.setattr(
        PdfProvider,
        "_open_pdf_document",
        lambda self, _path: _FakePdfDocument(page_count=1),
    )
    provider = PdfProvider(main_dir=tmp_path, local_dir=tmp_path / "local")

    with pytest.raises(IndexError):
        provider.get_page_image("sample.pdf", "pages/1", item_id="pdf-item")


def test_pdf_provider_converts_pdfium_open_failures_for_page_assets(
    monkeypatch, tmp_path
):
    _write_pdf(tmp_path / "sample.pdf")

    class _PdfiumOpenError(Exception):
        pass

    def _raise_open_error(self, _path):
        raise _PdfiumOpenError("Failed to load document (PDFium: Data format error).")

    monkeypatch.setattr(PdfProvider, "_open_pdf_document", _raise_open_error)
    provider = PdfProvider(main_dir=tmp_path, local_dir=tmp_path / "local")

    with pytest.raises(ValueError, match="PDF page image unavailable"):
        provider.get_page_image("sample.pdf", "pages/0", item_id="pdf-item")


def test_pdf_provider_rejects_non_page_asset_path(monkeypatch, tmp_path):
    _write_pdf(tmp_path / "sample.pdf")
    monkeypatch.setattr(
        PdfProvider,
        "_open_pdf_document",
        lambda self, _path: _FakePdfDocument(page_count=1),
    )
    provider = PdfProvider(main_dir=tmp_path, local_dir=tmp_path / "local")

    with pytest.raises(ValueError):
        provider.get_page_image("sample.pdf", "sample.pdf", item_id="pdf-item")
