from app.services.content.content_catalog_service import build_article_capabilities
from app.services.content.epub_index_builder import build_epub_unit_index_entries


class FakeEpubProvider:
    def get_book_id(self, filename):
        assert filename == "book.epub"
        return "stable-book"

    def get_articles(self, filename):
        assert filename == "book.epub"
        return [
            {"title": "Contents", "is_toc": True, "full_text": "Table of contents"},
            {
                "title": "Prose Chapter",
                "full_text": "One. Two. Three.",
                "blocks": [{"type": "paragraph", "sentences": ["One.", "Two.", "Three."]}],
            },
            {
                "title": "Image Chapter",
                "full_text": "A caption.",
                "raw_images": [{"src": "a.png"}, {"src": "b.png"}],
                "blocks": [{"type": "image", "page_index": 1}],
            },
            {
                "title": "Fixed Layout",
                "full_text": "",
                "content_profile": "fixed_layout",
                "blocks": [],
            },
        ]

    def get_block_sentence_count(self, article):
        return {
            "Contents": 1,
            "Prose Chapter": 3,
            "Image Chapter": 1,
            "Fixed Layout": 0,
        }[article["title"]]

    def split_sentences(self, full_text):
        return [part.strip() + "." for part in full_text.split(".") if part.strip()]


def test_build_epub_unit_index_entries_skips_toc_and_preserves_source_ids():
    entries = build_epub_unit_index_entries(FakeEpubProvider(), "book.epub")

    assert [entry["unit_index"] for entry in entries] == [1, 2, 3]
    assert [entry["title"] for entry in entries] == [
        "Prose Chapter",
        "Image Chapter",
        "Fixed Layout",
    ]
    assert [entry["source_id"] for entry in entries] == [
        "epub:stable-book:1",
        "epub:stable-book:2",
        "epub:stable-book:3",
    ]


def test_build_epub_unit_index_entries_sets_progress_units_and_capabilities():
    entries = build_epub_unit_index_entries(FakeEpubProvider(), "book.epub")
    by_title = {entry["title"]: entry for entry in entries}

    prose = by_title["Prose Chapter"]
    assert prose["progress_unit"] == "sentence"
    assert prose["progress_total"] == 3
    assert prose["content_profile"] == "prose"
    assert prose["capabilities_json"] == build_article_capabilities("prose")

    image = by_title["Image Chapter"]
    assert image["progress_unit"] == "page"
    assert image["progress_total"] == 2
    assert image["content_profile"] == "image_pages"
    assert image["capabilities_json"] == build_article_capabilities("image_pages")

    fixed = by_title["Fixed Layout"]
    assert fixed["progress_unit"] == "page"
    assert fixed["progress_total"] == 1
    assert fixed["content_profile"] == "fixed_layout"
    assert fixed["detail_json"]["filename"] == "book.epub"
