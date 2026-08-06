from __future__ import annotations

from app.models.content.content_schemas import BlockType
from app.services.content_providers.epub.document_parser import (
    compare_image_projection,
    parse_epub_document,
)
from app.services.content_providers.epub.projection import project_rich_blocks


def _parse(body: str, *, path: str = "Text/chapter.xhtml"):
    return parse_epub_document(
        (
            '<?xml version="1.0" encoding="utf-8"?>'
            '<html xmlns="http://www.w3.org/1999/xhtml" '
            'xmlns:epub="http://www.idpf.org/2007/ops">'
            f"<head><title>Fixture</title></head><body>{body}</body></html>"
        ).encode(),
        document_path=path,
        spine_index=0,
    )


def _block(document, text: str):
    return next(block for block in document.blocks if block.text == text)


def test_parser_preserves_inline_semantics_hard_breaks_and_sentence_ownership():
    document = _parse(
        '<p id="lead">Acme Inc. announced x<sup>2</sup> and H<sub>2</sub>O.'
        "<br/>The <em>second</em> line has <strong>weight</strong>, "
        "<code>code()</code>, and "
        '<a epub:type="noteref" href="#note-1">a note</a>.</p>'
    )

    assert document.parser_mode == "xhtml"
    block = document.blocks[0]
    assert block.text == (
        "Acme Inc. announced x2 and H2O. The second line has weight, "
        "code(), and a note."
    )
    assert block.source_fragment == "lead"
    assert block.sentences == (
        "Acme Inc. announced x2 and H2O.",
        "The second line has weight, code(), and a note.",
    )
    spans = {
        (span.kind, block.text[span.start : span.end]) for span in block.inline_spans
    }
    assert ("superscript", "2") in spans
    assert ("subscript", "2") in spans
    assert ("hard_break", " ") in spans
    assert ("emphasis", "second") in spans
    assert ("strong", "weight") in spans
    assert ("code", "code()") in spans
    assert ("footnote_reference", "a note") in spans
    footnote = next(
        span for span in block.inline_spans if span.kind == "footnote_reference"
    )
    assert footnote.attributes["href"] == "#note-1"

    # Sentence spans own every non-whitespace character exactly once and never
    # create a visual block boundary.
    cursor = 0
    for sentence_span in block.sentence_spans:
        assert not block.text[cursor : sentence_span.start].strip()
        assert block.text[sentence_span.start : sentence_span.end]
        cursor = sentence_span.end
    assert not block.text[cursor:].strip()

    projected = project_rich_blocks(document.blocks)[0]
    assert projected.type == BlockType.PARAGRAPH
    assert projected.text == block.text
    assert projected.sentences == list(block.sentences)
    assert [span.kind for span in projected.inline_spans] == [
        span.kind for span in block.inline_spans
    ]


def test_parser_keeps_preformatted_content_and_block_roles():
    document = _parse(
        "<blockquote><p>Quoted text stays a paragraph.</p></blockquote>"
        "<pre>first  column\n  second\tcolumn</pre>"
        "<table><tr><th>Key</th><td>Value</td></tr></table>"
        "<math><mi>x</mi><mo>+</mo><mn>1</mn></math>"
        "<hr/>"
    )

    quote = _block(document, "Quoted text stays a paragraph.")
    pre = _block(document, "first  column\n  second\tcolumn")
    header = _block(document, "Key")
    cell = _block(document, "Value")
    math = _block(document, "x+1")

    assert quote.semantic_role == "blockquote"
    assert pre.semantic_role == "preformatted"
    assert pre.white_space == "pre"
    assert pre.sentence_spans == ()
    assert header.semantic_role == "table_header"
    assert cell.semantic_role == "table_cell"
    assert math.semantic_role == "math"
    assert any(block.kind == "horizontal_rule" for block in document.blocks)
    assert document.semantic_counts["blockquote"] == 1
    assert document.semantic_counts["preformatted"] == 1
    assert document.semantic_counts["table"] == 1
    assert document.semantic_counts["math"] == 1


def test_strict_xhtml_preserves_pre_indentation_and_source_order():
    document = _parse(
        "<pre><span>a:link</span> {\n  <span>color</span>: red;\n}</pre>"
        "<em><p>HTML-invalid but XML-valid nesting.</p></em>"
    )

    assert document.parser_mode == "xhtml"
    assert _block(document, "a:link {\n  color: red;\n}").white_space == "pre"
    assert _block(document, "HTML-invalid but XML-valid nesting.").kind == "p"


def test_sentence_splitter_keeps_examples_after_eg_and_ie_in_one_sentence():
    document = _parse(
        "<p>Use an HTTP verb (e.g. GET) here. The gown worn by a Senior "
        "(i.e. Queen's Counsel) differs.</p>"
    )

    paragraph = _block(
        document,
        "Use an HTTP verb (e.g. GET) here. The gown worn by a Senior "
        "(i.e. Queen's Counsel) differs.",
    )
    assert paragraph.sentences == (
        "Use an HTTP verb (e.g. GET) here.",
        "The gown worn by a Senior (i.e. Queen's Counsel) differs.",
    )


def test_sentence_splitter_handles_cjk_terminals_without_whitespace():
    document = _parse("<p>第一句。第二句！第三句？</p>")

    paragraph = _block(document, "第一句。第二句！第三句？")

    assert paragraph.sentences == ("第一句。", "第二句！", "第三句？")
    assert [
        paragraph.text[span.start : span.end] for span in paragraph.sentence_spans
    ] == list(paragraph.sentences)


def test_sentence_splitter_keeps_closing_quote_with_cjk_terminal():
    document = _parse("<p>他说：“第一句。”然后继续。Final sentence.</p>")

    paragraph = _block(document, "他说：“第一句。”然后继续。Final sentence.")

    assert paragraph.sentences == (
        "他说：“第一句。”",
        "然后继续。",
        "Final sentence.",
    )
    cursor = 0
    for span in paragraph.sentence_spans:
        assert not paragraph.text[cursor : span.start].strip()
        cursor = span.end
    assert not paragraph.text[cursor:].strip()


def test_parser_preserves_nested_list_metadata_without_duplicate_text():
    document = _parse(
        '<ol start="3"><li>Outer<ul><li>Inner one.</li><li>Inner two.</li></ul>'
        '</li><li value="8">Last item.</li></ol>'
    )

    assert [block.text for block in document.blocks] == [
        "Outer",
        "Inner one.",
        "Inner two.",
        "Last item.",
    ]
    assert [block.list_level for block in document.blocks] == [0, 1, 1, 0]
    assert [block.list_index for block in document.blocks] == [3, None, None, 8]
    assert [block.list_kind for block in document.blocks] == [
        "ordered",
        "unordered",
        "unordered",
        "ordered",
    ]


def test_parser_resolves_resources_and_explains_unsafe_or_hidden_content():
    document = _parse(
        "<p>Visible text.</p><script>secret()</script><style>.x{}</style>"
        '<p hidden="hidden">Hidden text.</p>'
        '<img src="../Images/panel.jpg" alt="Panel"/>'
        '<img src="javascript:alert(1)" alt="Unsafe"/>',
        path="Text/chapter.xhtml",
    )

    assert document.resources == ("Images/panel.jpg",)
    images = [block for block in document.blocks if block.kind == "image"]
    assert len(images) == 1
    assert images[0].resource == "Images/panel.jpg"
    reasons = {
        disposition.reason
        for disposition in document.dispositions
        if disposition.disposition == "excluded"
    }
    assert {"script", "style", "hidden_content", "unsafe_resource"} <= reasons
    assert "secret" not in document.text
    assert "Hidden" not in document.text


def test_parser_does_not_turn_standalone_image_alt_text_into_a_sentence():
    document = _parse('<img alt="diagram" src="../Images/diagram.jpg"/>')

    assert [block.kind for block in document.blocks] == ["image"]
    assert document.blocks[0].sentences == ()
    assert document.text == ""


def test_parser_does_not_project_processing_instructions_as_body_text():
    document = _parse(
        '<p>Every <?pagebreak number="3"?><a id="p3"/>author should remain.</p>'
    )

    assert document.text == "Every author should remain."
    assert [block.text for block in document.blocks] == ["Every author should remain."]
    assert "pagebreak" not in " ".join(block.text for block in document.blocks)


def test_parser_does_not_project_image_nested_under_hidden_ancestor():
    document = _parse(
        '<div aria-hidden="true"><span><img alt="hidden diagram" '
        'src="../Images/hidden.jpg"/></span></div><p>Visible text.</p>'
    )

    assert document.resources == ()
    assert not [event for event in document.events if event.semantic == "image"]
    assert not [block for block in document.blocks if block.kind == "image"]
    assert document.text == "Visible text."
    conservation = compare_image_projection(document)
    assert conservation.unprojected_events == ()
    assert conservation.unexpected_blocks == ()


def test_parser_preserves_wrapped_image_alt_as_presentation_metadata():
    document = _parse(
        '<div><div><img src="../Images/page.jpg" alt="Comic Book Images"/></div></div>'
    )

    image_events = [
        event
        for event in document.events
        if event.semantic == "image" and event.resource
    ]
    image_blocks = [block for block in document.blocks if block.kind == "image"]

    assert [(block.source_path, block.resource) for block in image_blocks] == [
        (event.source_path, event.resource) for event in image_events
    ]
    assert image_blocks[0].alt == "Comic Book Images"
    assert image_blocks[0].sentences == ()
    assert document.text == ""
    conservation = compare_image_projection(document)
    assert conservation.unprojected_events == ()
    assert conservation.unexpected_blocks == ()


def test_parser_preserves_mixed_wrapper_text_and_image_in_dom_order():
    document = _parse(
        "<div><div>Paragraph text.</div>"
        '<div><img src="../Images/figure.jpg" alt="Figure"/></div></div>'
    )

    text_blocks = [block for block in document.blocks if block.text]
    image = next(block for block in document.blocks if block.kind == "image")

    assert [block.text for block in text_blocks] == ["Paragraph text."]
    assert document.blocks.index(text_blocks[0]) < document.blocks.index(image)
    assert image.resource == "Images/figure.jpg"
    assert image.alt == "Figure"
    assert document.text == "Paragraph text."


def test_parser_orders_wrapped_image_before_following_wrapper_text():
    document = _parse(
        '<div><div><img src="../Images/figure.jpg" alt="Figure"/></div>'
        "<div>Following text.</div></div>"
    )

    image = next(block for block in document.blocks if block.kind == "image")
    text = next(block for block in document.blocks if block.text)

    assert document.blocks.index(image) < document.blocks.index(text)
    assert text.text == "Following text."


def test_parser_resolves_prefixed_svg_image_resources_as_presentation_blocks():
    document = _parse(
        '<div xmlns:svg="http://www.w3.org/2000/svg" '
        'xmlns:xlink="http://www.w3.org/1999/xlink">'
        '<svg:svg viewBox="0 0 1200 1600">'
        '<svg:image xlink:href="../Images/full-page.jpg"/>'
        "</svg:svg></div>",
    )

    assert document.semantic_counts["image"] == 1
    assert document.resources == ("Images/full-page.jpg",)
    image = next(block for block in document.blocks if block.kind == "image")
    assert image.resource == "Images/full-page.jpg"
    assert image.sentences == ()
    assert image.source_path.endswith("/svg:1/image:1")


def test_parser_recovers_malformed_html_and_reports_duplicate_fragments():
    content = b"<html><head><title>Broken</title></head><body><p id='same'>One<p id='same'>Two & three</body>"
    document = parse_epub_document(
        content,
        document_path="broken.html",
        spine_index=4,
    )

    assert document.parser_mode == "html5_recovery"
    assert any(
        warning.startswith("strict_xhtml_failed:") for warning in document.warnings
    )
    assert "duplicate_fragment:same" in document.warnings
    assert [block.text for block in document.blocks] == ["One", "Two & three"]


def test_parser_carries_empty_anchor_to_following_heading():
    document = _parse(
        '<a id="filepos100"></a><h6>Chapter label</h6><p>Body sentence.</p>'
    )

    heading = document.blocks[0]
    assert heading.kind == "h6"
    assert heading.heading_level == 6
    assert heading.source_fragment == "filepos100"


def test_source_ranges_are_monotonic_non_overlapping_and_match_block_text():
    document = _parse(
        "<h1>Title</h1><p>First sentence. Second sentence.</p><p>Last.</p>"
    )

    prior_end = 0
    for block in document.blocks:
        assert block.source_range.document == document.document_path
        assert block.source_range.start >= prior_end
        assert block.source_range.end - block.source_range.start == len(block.text)
        prior_end = block.source_range.end
    assert document.text == " ".join(
        block.text for block in document.blocks if block.text
    )
