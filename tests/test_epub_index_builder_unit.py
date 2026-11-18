import pytest

from app.services.content.core.content_catalog_service import (
    _build_valid_epub_articles,
    build_article_capabilities,
)
from app.services.content.reading.epub_index_builder import (
    EpubIndexSourceIdentityError,
    build_epub_index_candidate,
    build_epub_unit_index_entries,
)


from app.services.core.source_id import EPUB_UNIT_MODEL_VERSION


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
                "blocks": [
                    {"type": "paragraph", "sentences": ["One.", "Two.", "Three."]}
                ],
                "sentence_anchor_digest": "digest",
                "previous_unit_model_version": 4,
                "previous_sentence_anchor_map": [0, 1, 2],
                "document_spans": [
                    {
                        "document_path": "Text/chapter.xhtml",
                        "physical_start": 0,
                        "physical_end": 3,
                        "logical_start": 0,
                        "logical_end": 3,
                        "sentence_anchor_digest": "digest",
                        "previous_unit_model_version": 4,
                        "previous_sentence_anchor_map": [0, 1, 2],
                    }
                ],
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


class FakeZeroIndexableEpubProvider:
    parse_report = {
        "quality_status": "degraded",
        "metrics": {"unit_count": 1, "useful_unit_count": 0},
    }

    def get_book_id(self, filename):
        assert filename == "book.epub"
        return "stable-book"

    def get_articles(self, filename):
        assert filename == "book.epub"
        return [
            {
                "title": "Short Chapter",
                "source_item_id": "stable-book",
                "full_text": "Only one sentence.",
                "blocks": [
                    {
                        "type": "paragraph",
                        "sentences": ["Only one sentence."],
                    }
                ],
                "parse_report": self.parse_report,
                "parse_quality_status": "degraded",
            }
        ]

    def get_block_sentence_count(self, article):
        return 1

    def split_sentences(self, full_text):
        return [full_text]

    def get_parse_report(self, filename):
        assert filename == "book.epub"
        return self.parse_report


def test_build_epub_index_candidate_retains_identity_when_no_units_are_indexable():
    candidate = build_epub_index_candidate(FakeZeroIndexableEpubProvider(), "book.epub")

    assert candidate.source_item_id == "stable-book"
    assert candidate.article_count == 1
    assert candidate.entries == ()
    assert candidate.parse_quality_status == "degraded"
    assert candidate.parse_report == FakeZeroIndexableEpubProvider.parse_report


def test_build_epub_index_candidate_projects_one_coherent_article_snapshot():
    class OneShotProvider(FakeEpubProvider):
        def __init__(self):
            self.article_calls = 0

        def get_articles(self, filename):
            self.article_calls += 1
            if self.article_calls > 1:
                raise AssertionError("candidate loaded the EPUB artifact twice")
            return super().get_articles(filename)

    provider = OneShotProvider()

    candidate = build_epub_index_candidate(provider, "book.epub")

    assert candidate.entries
    assert provider.article_calls == 1


def test_build_epub_index_candidate_rejects_multiple_artifact_source_identities():
    class MultipleSourceProvider(FakeEpubProvider):
        def get_articles(self, filename):
            articles = super().get_articles(filename)
            articles[1]["source_item_id"] = "first-book"
            articles[2]["source_item_id"] = "second-book"
            return articles

    with pytest.raises(
        EpubIndexSourceIdentityError,
        match="multiple artifact source items",
    ):
        build_epub_index_candidate(MultipleSourceProvider(), "book.epub")


def test_build_epub_unit_index_entries_skips_toc_and_preserves_source_ids():
    entries = build_epub_unit_index_entries(FakeEpubProvider(), "book.epub")

    assert [entry["unit_index"] for entry in entries] == [1, 2, 3]
    assert [entry["title"] for entry in entries] == [
        "Prose Chapter",
        "Image Chapter",
        "Fixed Layout",
    ]
    assert [entry["source_id"] for entry in entries] == [
        f"epub:stable-book@u{EPUB_UNIT_MODEL_VERSION}:1",
        f"epub:stable-book@u{EPUB_UNIT_MODEL_VERSION}:2",
        f"epub:stable-book@u{EPUB_UNIT_MODEL_VERSION}:3",
    ]


def test_build_epub_unit_index_entries_sets_progress_units_and_capabilities():
    entries = build_epub_unit_index_entries(FakeEpubProvider(), "book.epub")
    by_title = {entry["title"]: entry for entry in entries}

    prose = by_title["Prose Chapter"]
    assert prose["progress_unit"] == "sentence"
    assert prose["progress_total"] == 3
    assert prose["content_profile"] == "prose"
    assert prose["capabilities_json"] == build_article_capabilities("prose")
    assert prose["_migration_sentence_texts"] == ["One.", "Two.", "Three."]
    assert "_migration_sentence_texts" not in prose["detail_json"]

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


def test_build_epub_unit_index_entries_precomputes_word_count():
    entries = build_epub_unit_index_entries(FakeEpubProvider(), "book.epub")
    by_title = {entry["title"]: entry for entry in entries}

    assert by_title["Prose Chapter"]["word_count"] == 3
    assert by_title["Prose Chapter"]["detail_json"]["word_count"] == 3
    assert by_title["Image Chapter"]["word_count"] == 2
    assert by_title["Fixed Layout"]["word_count"] == 0


def test_index_entries_persist_anchor_metadata_without_exposing_it_in_catalog():
    provider = FakeEpubProvider()

    entries = build_epub_unit_index_entries(provider, "book.epub")
    catalog_articles = _build_valid_epub_articles(provider, "book.epub")

    detail = entries[0]["detail_json"]
    assert detail["sentence_anchor_digest"] == "digest"
    assert detail["previous_sentence_anchor_map"] == [0, 1, 2]
    assert detail["document_spans"][0]["sentence_anchor_digest"] == "digest"
    catalog = catalog_articles[0]
    assert "sentence_anchor_digest" not in catalog
    assert "previous_sentence_anchor_map" not in catalog
    assert "sentence_anchor_digest" not in catalog["document_spans"][0]
    assert "previous_sentence_anchor_map" not in catalog["document_spans"][0]


class FakeV2EpubProvider:
    def get_book_id(self, filename):
        assert filename == "book.epub"
        return "stable-book"

    def get_articles(self, filename):
        assert filename == "book.epub"
        return [
            {
                "title": "Logical Chapter",
                "full_text": "One. Two. Three. Four.",
                "blocks": [
                    {
                        "type": "paragraph",
                        "sentences": ["One.", "Two.", "Three.", "Four."],
                    }
                ],
                "unit_model_version": 2,
                "href": "index_split_000.html#filepos100",
                "document_path": "index_split_000.html",
                "spine_index": 1,
                "physical_article_index": 1,
                "toc_href": "index_split_000.html#filepos100",
                "start_fragment": "filepos100",
                "end_fragment": "filepos200",
                "split_strategy": "toc_fragment",
                "physical_sentence_start": 0,
                "physical_sentence_end": 4,
                "physical_sentence_count": 9,
                "logical_sentence_start": 0,
                "logical_sentence_end": 4,
            }
        ]

    def get_block_sentence_count(self, article):
        return 4

    def split_sentences(self, full_text):
        return [part.strip() + "." for part in full_text.split(".") if part.strip()]


def test_build_epub_unit_index_entries_persists_logical_unit_metadata_and_v2_source_id():
    entries = build_epub_unit_index_entries(FakeV2EpubProvider(), "book.epub")

    entry = entries[0]
    assert entry["source_id"] == "epub:stable-book@u2:0"
    assert entry["unit_index"] == 0
    assert entry["detail_json"] == {
        "filename": "book.epub",
        "article_index": 0,
        "sentence_count": 4,
        "word_count": 4,
        "unit_model_version": 2,
        "href": "index_split_000.html#filepos100",
        "document_path": "index_split_000.html",
        "spine_index": 1,
        "physical_article_index": 1,
        "toc_href": "index_split_000.html#filepos100",
        "start_fragment": "filepos100",
        "end_fragment": "filepos200",
        "split_strategy": "toc_fragment",
        "physical_sentence_start": 0,
        "physical_sentence_end": 4,
        "physical_sentence_count": 9,
        "logical_sentence_start": 0,
        "logical_sentence_end": 4,
    }


class FakeParseReportEpubProvider(FakeV2EpubProvider):
    parse_report = {
        "quality_status": "ready_with_warnings",
        "strategy": "heading_fallback",
        "warnings": ["heading_fallback_used"],
        "metrics": {"unit_count": 1, "max_sentence_count": 4},
        "sample_titles": {"first": ["Logical Chapter"], "last": []},
    }

    def get_articles(self, filename):
        articles = super().get_articles(filename)
        articles[0]["parse_quality_status"] = "ready_with_warnings"
        articles[0]["parse_report"] = self.parse_report
        articles[0]["fallback_strategy"] = "heading_fallback"
        articles[0]["source_file_title"] = "text/part0000.html"
        return articles

    def get_parse_report(self, filename):
        assert filename == "book.epub"
        return self.parse_report


def test_build_epub_index_candidate_stores_parse_report_once_outside_unit_details():
    candidate = build_epub_index_candidate(FakeParseReportEpubProvider(), "book.epub")

    detail = candidate.entries[0]["detail_json"]
    assert candidate.parse_report == FakeParseReportEpubProvider.parse_report
    assert detail["epub_parse_quality_status"] == "ready_with_warnings"
    assert "epub_parse_report" not in detail
    assert detail["fallback_strategy"] == "heading_fallback"
    assert detail["source_file_title"] == "text/part0000.html"
