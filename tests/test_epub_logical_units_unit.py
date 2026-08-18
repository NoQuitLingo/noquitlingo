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
    assert all(unit["unit_model_version"] == 7 for unit in units)
    source_block_ids = {id(block) for block in blocks}
    assert {
        id(block) for unit in units for block in unit.get("blocks") or []
    } <= source_block_ids
