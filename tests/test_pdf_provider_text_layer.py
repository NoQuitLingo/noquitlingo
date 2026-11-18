from pathlib import Path

import pytest

from app.services.content_providers.pdf import provider as pdf_provider_module
from app.services.content_providers.pdf.provider import PdfProvider
from app.services.content_providers.pdf.types import PdfMetadata, PdfPageRef


class _FakeDocument:
    def __init__(self):
        self.pages_requested: list[int] = []

    def __getitem__(self, index: int):
        self.pages_requested.append(index)
        return {"index": index}


class _FakePage:
    def __init__(self, width: int, height: int):
        self.width = width
        self.height = height
        self.closed = False

    def get_size(self):
        return self.width, self.height

    def close(self):
        self.closed = True


class _FakeDocumentWithPages:
    def __init__(self, pages):
        self.pages = pages
        self.closed = False

    def __len__(self):
        return len(self.pages)

    def __getitem__(self, index: int):
        return self.pages[index]

    def get_page_size(self, index: int):
        return self.pages[index].get_size()

    def close(self):
        self.closed = True


class _PartiallyBrokenDocument:
    def __init__(self):
        self.closed = False

    def __len__(self):
        return 3

    def __getitem__(self, index: int):
        if index == 1:
            raise RuntimeError("Failed to load page.")
        return _FakePage(500 + index, 700 + index)

    def get_page_size(self, index: int):
        if index == 1:
            raise RuntimeError("Failed to read page dimensions.")
        return 500 + index, 700 + index

    def close(self):
        self.closed = True


def test_extract_text_layer_respects_page_window(monkeypatch):
    provider = PdfProvider()
    document = _FakeDocument()
    metadata = PdfMetadata(
        item_id="book-one",
        filename="book.pdf",
        title="Book",
        page_count=5,
        pages=tuple(
            PdfPageRef(index=index, asset_path=f"pages/{index}", width=531, height=666)
            for index in range(5)
        ),
    )

    monkeypatch.setattr(provider, "_open_pdf_document", lambda _path: document)
    monkeypatch.setattr(provider, "_close_quietly", lambda _value: None)
    monkeypatch.setattr(
        provider,
        "_extract_page_text_layer",
        lambda _page, page_index, page_width, page_height: {
            "page_index": page_index,
            "coordinate_space": {"width": page_width, "height": page_height},
            "spans": [],
        },
    )

    pages = provider._extract_text_layer(
        Path("book.pdf"),
        metadata,
        min_page=1,
        max_page=3,
    )

    assert document.pages_requested == [1, 2, 3]
    assert [page["page_index"] for page in pages] == [1, 2, 3]


def test_extract_text_layer_rejects_oversized_page_windows(monkeypatch):
    provider = PdfProvider()
    metadata = PdfMetadata(
        item_id="book-one",
        filename="book.pdf",
        title="Book",
        page_count=20,
        pages=tuple(
            PdfPageRef(index=index, asset_path=f"pages/{index}", width=531, height=666)
            for index in range(20)
        ),
    )
    monkeypatch.setattr(
        pdf_provider_module,
        "_MAX_TEXT_LAYER_PAGES_PER_REQUEST",
        3,
    )

    with pytest.raises(ValueError, match="text layer page limit"):
        provider._extract_text_layer(
            Path("book.pdf"),
            metadata,
            min_page=2,
            max_page=5,
        )


def test_extract_text_layer_preserves_page_level_failures(monkeypatch):
    provider = PdfProvider()
    document = _PartiallyBrokenDocument()
    metadata = PdfMetadata(
        item_id="book-one",
        filename="book.pdf",
        title="Book",
        page_count=3,
        pages=tuple(
            PdfPageRef(index=index, asset_path=f"pages/{index}", width=500, height=700)
            for index in range(3)
        ),
    )

    monkeypatch.setattr(provider, "_open_pdf_document", lambda _path: document)
    monkeypatch.setattr(
        provider,
        "_extract_page_text_layer",
        lambda _page, page_index, page_width, page_height: {
            "page_index": page_index,
            "coordinate_space": {"width": page_width, "height": page_height},
            "spans": [],
        },
    )

    pages = provider._extract_text_layer(
        Path("book.pdf"),
        metadata,
        min_page=0,
        max_page=2,
    )

    assert [page["page_index"] for page in pages] == [0, 1, 2]
    assert pages[1] == {
        "page_index": 1,
        "status": "unavailable",
        "error_code": "pdf_text_extraction_failed",
    }
    assert document.closed is True


def test_read_metadata_preserves_physical_indexes_for_pages_that_fail_to_load(
    monkeypatch, tmp_path
):
    provider = PdfProvider()
    document = _PartiallyBrokenDocument()
    pdf_path = tmp_path / "book.pdf"

    monkeypatch.setattr(provider, "_resolve_pdf_path", lambda _filename: pdf_path)
    monkeypatch.setattr(provider, "_open_pdf_document", lambda _path: document)
    monkeypatch.setattr(provider, "_filename_for_path", lambda _path: "book.pdf")

    metadata = provider._read_metadata("book.pdf", item_id="book-one")

    assert metadata.page_count == 3
    assert [page.index for page in metadata.pages] == [0, 1, 2]
    assert [(page.width, page.height) for page in metadata.pages] == [
        (500, 700),
        (1, 1),
        (502, 702),
    ]
    assert [page.available for page in metadata.pages] == [True, False, True]
    assert metadata.pages[1].error_code == "pdf_page_metadata_unavailable"
    assert document.closed is True


def test_read_metadata_rejects_excessive_page_dimensions(monkeypatch, tmp_path):
    provider = PdfProvider()
    pdf_path = tmp_path / "book.pdf"
    document = _FakeDocumentWithPages([_FakePage(10_001, 700)])

    monkeypatch.setattr(pdf_provider_module, "_MAX_PDF_PAGE_DIMENSION", 10_000)
    monkeypatch.setattr(provider, "_resolve_pdf_path", lambda _filename: pdf_path)
    monkeypatch.setattr(provider, "_open_pdf_document", lambda _path: document)

    with pytest.raises(ValueError, match="page dimensions"):
        provider._read_metadata("book.pdf", item_id="book-one")

    assert document.closed is True


def test_read_metadata_rejects_excessive_page_count(monkeypatch, tmp_path):
    provider = PdfProvider()
    document = _PartiallyBrokenDocument()
    pdf_path = tmp_path / "book.pdf"

    monkeypatch.setattr(pdf_provider_module, "_MAX_PDF_PAGE_COUNT", 2)
    monkeypatch.setattr(provider, "_resolve_pdf_path", lambda _filename: pdf_path)
    monkeypatch.setattr(provider, "_open_pdf_document", lambda _path: document)

    with pytest.raises(ValueError, match="page count limit"):
        provider._read_metadata("book.pdf", item_id="book-one")

    assert document.closed is True
