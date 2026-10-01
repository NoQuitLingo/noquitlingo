"""Candidate metadata decoding must use measured bytes, not format ceilings."""

from functools import partial
import tracemalloc

import pytest

from app.services.content.comic.comic_import import (
    build_comic_import_candidate,
    load_comic_import_candidate,
)
from app.services.content.reading.epub_import_builder import build_epub_import_candidate
from app.services.content.reading.epub_import_publication import (
    load_epub_import_candidate,
)
from app.services.content.reading.pdf_import import (
    build_pdf_import_candidate,
    load_pdf_import_candidate,
)
from tests.test_comic_import import comic_input
from tests.test_epub_import_builder import image_book
from tests.test_pdf_import import pdf_input


@pytest.mark.parametrize("kind", ["epub", "pdf", "comic"])
def test_small_candidate_load_does_not_allocate_maximum_envelope(tmp_path, kind):
    output = tmp_path / "candidate"
    if kind == "epub":
        source, _ = image_book(tmp_path / "retained.epub")
        build_epub_import_candidate(source, output, filename="retained.epub")
        load = partial(load_epub_import_candidate, output)
    elif kind == "comic":
        source, _ = comic_input(tmp_path / "retained.cbz")
        summary = build_comic_import_candidate(
            source, output, item_id="retained", filename="retained.cbz"
        )
        load = partial(load_comic_import_candidate, output, summary)
    else:
        source = pdf_input(tmp_path / "retained.pdf")
        summary = build_pdf_import_candidate(
            source,
            output,
            item_id="retained",
            filename="retained.pdf",
            title="Retained",
        )
        load = partial(load_pdf_import_candidate, output, summary)
    tracemalloc.start()
    try:
        candidate = load()
        _, peak = tracemalloc.get_traced_memory()
        assert candidate is not None
        assert peak < 4 * 1024 * 1024
    finally:
        tracemalloc.stop()
