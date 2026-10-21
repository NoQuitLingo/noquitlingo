import pytest

from app.models.content.content_schemas import BlockType, ContentBlock
from app.services.content_providers.epub.logical_units import _LogicalUnitPlanner
from app.services.content_providers.epub.scratch import EpubScratch
from app.services.content_providers.epub.types import EpubPackage, EpubTocItem
from app.services.core.source_id import EPUB_UNIT_MODEL_VERSION

from app.services.content_providers.epub.document_parser import parse_epub_document
from app.services.content_providers.epub.logical_units import plan_logical_units
from app.services.content_providers.epub.projection import project_rich_blocks
from app.services.content_providers.epub_provider import EpubProvider


def test_logical_unit_planner_builds_heading_segments_without_provider_state():
    provider = EpubProvider()
    raw_html = """
    <html><body>
      <h1 id="one">Chapter One</h1>
      <p>First chapter sentence one. First chapter sentence two. First chapter sentence three.</p>
      <h1 id="two">Chapter Two</h1>
      <p>Second chapter sentence one. Second chapter sentence two. Second chapter sentence three.</p>
      <h1 id="three">Chapter Three</h1>
      <p>Third chapter sentence one. Third chapter sentence two. Third chapter sentence three.</p>
    </body></html>
    """
    document = parse_epub_document(
        raw_html.encode(),
        document_path="text/book.xhtml",
        spine_index=0,
    )
    blocks = project_rich_blocks(document.blocks)
    articles = [
        {
            "title": "book.xhtml",
            "full_text": document.text,
            "blocks": blocks,
            "document_path": "text/book.xhtml",
            "document_base_path": "text",
            "block_sentence_count": 9,
            "content_profile": "prose",
        }
    ]

    units, report = plan_logical_units(
        articles,
        None,
        extract_structured_blocks=provider._extract_structured_blocks,
        get_block_sentence_count=provider.get_block_sentence_count,
    )

    assert report["strategy"] == "heading_fallback"
    assert [unit["title"] for unit in units] == [
        "Chapter One",
        "Chapter Two",
        "Chapter Three",
    ]
    assert [unit["physical_sentence_start"] for unit in units] == [0, 3, 6]
    assert [unit["physical_sentence_end"] for unit in units] == [3, 6, 9]
    assert all(unit["unit_model_version"] == EPUB_UNIT_MODEL_VERSION for unit in units)
    source_block_ids = {id(block) for block in blocks}
    assert {
        id(block) for unit in units for block in unit.get("blocks") or []
    } <= source_block_ids


@pytest.mark.parametrize("strategy", ["headings", "toc_fragments"])
def test_split_offsets_keep_rejected_prefix_and_nonparagraph_weights(strategy):
    def unused_callback(*args, **kwargs):
        pytest.fail("split methods must use the supplied physical blocks")

    source_blocks = [
        ContentBlock(
            type=BlockType.PARAGRAPH, text="Leading context.", sentences=["L1.", "L2."]
        ),
        ContentBlock(
            type=BlockType.HEADING,
            text="Chapter One",
            source_fragment="one",
            sentences=["Not a paragraph."],
        ),
        ContentBlock(
            type=BlockType.PARAGRAPH, text="First body.", sentences=["A1.", "A2."]
        ),
        ContentBlock(
            type=BlockType.PARAGRAPH,
            text="Chapter Two",
            source_fragment="two",
            sentences=["Chapter Two."],
        ),
        ContentBlock(
            type=BlockType.PARAGRAPH, text="Second body.", sentences=["B1.", "B2."]
        ),
        ContentBlock(
            type=BlockType.HEADING,
            text="Chapter Three",
            source_fragment="three",
            sentences=["Not a paragraph either."],
        ),
        ContentBlock(
            type=BlockType.PARAGRAPH,
            text="Third body.",
            sentences=["C1.", "C2.", "C3."],
        ),
    ]
    scratch = EpubScratch()
    try:
        blocks = scratch.sequence(source_blocks)
        planner = _LogicalUnitPlanner(
            extract_structured_blocks=unused_callback,
            get_block_sentence_count=unused_callback,
            scratch=scratch,
        )
        article = {
            "document_path": "text/book.xhtml",
            "content_profile": "prose",
            "blocks": blocks,
            "document_spans": [{"document_path": "text/book.xhtml"}],
        }
        if strategy == "headings":
            units = planner._split_article_by_headings(article)
        else:
            package = EpubPackage(
                epub_path="unused.epub",
                opf_path="content.opf",
                opf_dir="",
                title="Fixture",
                layout=None,
                manifest={},
                resources_by_path={},
                spine=[],
                toc=[
                    EpubTocItem(
                        id=fragment, title=title, href=f"text/book.xhtml#{fragment}"
                    )
                    for fragment, title in [
                        ("one", "Chapter One"),
                        ("two", "Chapter Two"),
                        ("three", "Chapter Three"),
                    ]
                ],
            )
            units = planner._split_article_by_toc_fragments(article, package)
        # The two-sentence first split is rejected, not removed from physical offsets.
        assert [unit["title"] for unit in units] == ["Chapter Two", "Chapter Three"]
        assert [unit["physical_sentence_start"] for unit in units] == [4, 7]
        assert [unit["physical_sentence_end"] for unit in units] == [7, 10]
        assert [unit["physical_sentence_count"] for unit in units] == [10, 10]
        assert [
            (
                unit["document_spans"][0]["physical_start"],
                unit["document_spans"][0]["physical_end"],
            )
            for unit in units
        ] == [(4, 7), (7, 10)]
        assert [
            (unit["logical_sentence_start"], unit["logical_sentence_end"])
            for unit in units
        ] == [(0, 3), (0, 3)]
        assert list(blocks) == source_blocks
    finally:
        scratch.close()
