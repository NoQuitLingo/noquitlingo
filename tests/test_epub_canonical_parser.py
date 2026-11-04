from __future__ import annotations

import pytest

from app.models.content.content_schemas import BlockType
from app.services.content_providers.epub import document_parser as parser_module
from app.services.content_providers.epub.document_parser import (
    compare_image_projection,
    parse_epub_document,
)
from app.services.content_providers.epub.projection import project_rich_blocks


@pytest.fixture(autouse=True, params=["memory", "disk"])
def dom_storage(request, monkeypatch):
    if request.param == "disk":
        original = parser_module._parse_markup
        monkeypatch.setattr(
            parser_module,
            "_parse_markup",
            lambda content, **kwargs: original(content, disk_backed=True),
        )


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


def test_source_layout_preserves_zero_exceptions_alignment_and_text_offsets():
    document = _parse(
        "<style>body{text-align:justify}h1{text-align:center}"
        "p+p{text-indent:2em}p.first{text-indent:0}"
        "p.tight{text-indent:1.2em!important}</style>"
        "<h1>I</h1><p class='first'>First sentence.</p>"
        "<p>Second sentence. Another sentence.</p>"
        "<p class='tight' style='text-indent:3em'>Third sentence.</p>"
    )
    blocks = document.blocks
    assert [(block.first_line_indent_em, block.text_align) for block in blocks] == [
        (None, "center"),
        (0.0, "justify"),
        (2.0, "justify"),
        (1.2, "justify"),
    ]
    assert [block.text for block in blocks] == [
        "I",
        "First sentence.",
        "Second sentence. Another sentence.",
        "Third sentence.",
    ]
    assert [(span.start, span.end) for span in blocks[2].sentence_spans] == [
        (0, 16),
        (17, 34),
    ]
    projected = project_rich_blocks(blocks)
    assert [(block.first_line_indent_em, block.text_align) for block in projected] == [
        (None, "center"),
        (0.0, "justify"),
        (2.0, "justify"),
        (1.2, "justify"),
    ]


def test_source_layout_resets_and_unsupported_winners_do_not_expose_older_values():
    document = _parse(
        "<style>body{text-indent:1em;text-align:center}"
        "p{text-indent:2em;text-align:right}"
        ".unsupported{text-indent:20px;text-align:match-parent}"
        ".variable{text-indent:var(--indent)}.reset{all:initial}"
        ".inherit{all:unset}.invalid{text-indent:nonsense}</style>"
        "<p class='unsupported'>Unsupported length.</p>"
        "<p class='variable'>Unresolved variable.</p>"
        "<p class='reset'>Explicit initial.</p>"
        "<p class='inherit'>Inherited reset.</p>"
        "<p class='invalid'>Invalid declaration.</p>"
    )
    assert [
        (block.first_line_indent_em, block.text_align) for block in document.blocks
    ] == [
        (None, None),
        (None, "right"),
        (0.0, "start"),
        (1.0, "center"),
        (2.0, "right"),
    ]


@pytest.mark.parametrize("unit", ["svmin", "dvmax", "cqw", "rex"])
def test_source_layout_valid_unsupported_length_units_mask_older_indent(unit):
    document = _parse(
        f"<p style='text-indent:2em;text-indent:1{unit}'>Opening text.</p>"
    )
    assert document.blocks[0].text == "Opening text."
    assert document.blocks[0].first_line_indent_em is None


def test_partial_paragraph_continuation_does_not_repeat_first_line_indent():
    document = _parse(
        "<p style='text-indent:2em;text-align:justify'>Before."
        "<address>Nested.</address>After.</p>"
    )
    assert [(block.text, block.first_line_indent_em) for block in document.blocks] == [
        ("Before.", 2.0),
        ("Nested.", 2.0),
        ("After.", 0.0),
    ]
    assert all(block.text_align == "justify" for block in document.blocks)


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


def test_parser_uses_css_declarations_not_class_names_for_strikethrough():
    document = _parse(
        "<style>"
        ".crossed { text-decoration: line-through; }"
        "span { text-decoration: none; }"
        "@media print { .print-only { text-decoration: line-through; } }"
        "</style>"
        '<p><span class="strike">A literal class.</span> '
        '<span class="crossed">A cascaded thought.</span> '
        '<span class="print-only">A print thought.</span> '
        '<span style="text-decoration: line-through">A styled thought.</span> '
        "<span>~~literal tildes stay text~~</span></p>"
    )

    block = document.blocks[0]
    strike_texts = {
        block.text[span.start : span.end]
        for span in block.inline_spans
        if span.kind == "strikethrough"
    }

    assert strike_texts == {"A cascaded thought.", "A styled thought."}
    assert "~~literal tildes stay text~~" in block.text
    assert document.semantic_counts["strikethrough"] == 2


def test_parser_ignores_inactive_or_non_css_stylesheets():
    document = _parse(
        '<style type="text/x-oeb1-css">.legacy { font-weight: bold; }</style>'
        '<link rel="stylesheet" href="disabled.css" disabled="disabled"/>'
        '<style type="text/css">.standard { font-style: italic; }</style>'
        '<p><span class="legacy">legacy styling</span> '
        '<span class="disabled">disabled styling</span> '
        '<span class="standard">standard styling</span></p>'
    )

    block = document.blocks[0]
    assert [
        (span.kind, block.text[span.start : span.end]) for span in block.inline_spans
    ] == [("emphasis", "standard styling")]
    assert [
        (
            disposition.category,
            disposition.property_name,
            disposition.declaration_count,
        )
        for disposition in document.css_property_dispositions
        if disposition.property_name.startswith("@stylesheet-mime:")
    ] == [
        (
            "unsupported_reported",
            "@stylesheet-mime:text/x-oeb1-css",
            1,
        )
    ]
    assert any(
        disposition.category == "non_screen"
        and disposition.property_name == "@stylesheet-disabled"
        and disposition.declaration_count == 1
        for disposition in document.css_property_dispositions
    )


def test_parser_evaluates_screen_media_against_the_canonical_viewport():
    document = _parse(
        "<style>"
        "@media screen and (device-height: 800px) and (device-width: 600px) {"
        ".device-only { font-weight: bold !important; }"
        "}"
        "@media screen and (min-width: 1200px) and (orientation: landscape) {"
        ".wide { font-style: italic; }"
        "}"
        "@media screen and (max-width: 600px) {"
        ".narrow { text-decoration: underline; }"
        "}"
        "@media screen and (min-aspect-ratio: 16/10) "
        "and (max-aspect-ratio: 2/1) {"
        ".ratio { font-weight: bold; }"
        "}"
        "</style>"
        '<p><span class="device-only">not device bold</span> '
        '<span class="wide">wide emphasis</span> '
        '<span class="narrow">not narrow underlined</span> '
        '<span class="ratio">ratio strong</span></p>'
    )

    block = document.blocks[0]
    semantic_texts = {
        (span.kind, block.text[span.start : span.end]) for span in block.inline_spans
    }
    assert semantic_texts == {
        ("emphasis", "wide emphasis"),
        ("strong", "ratio strong"),
    }
    dispositions = {
        (item.category, item.property_name): item.declaration_count
        for item in document.css_property_dispositions
    }
    assert dispositions[("supported", "font-style")] == 1
    assert dispositions[("non_screen", "font-weight")] == 1
    assert dispositions[("non_screen", "text-decoration")] == 1


def test_parser_resolves_inherited_css_emphasis_with_local_reset():
    document = _parse(
        "<style>"
        ".thought { font-style: italic; }"
        ".plain { font-style: normal; }"
        "</style>"
        '<p class="thought">A quiet <span class="plain">plain fact</span> '
        "remains.</p>"
    )

    block = document.blocks[0]
    emphasis_texts = [
        block.text[span.start : span.end]
        for span in block.inline_spans
        if span.kind == "emphasis"
    ]

    assert emphasis_texts == ["A quiet ", " remains."]


def test_parser_inherits_green_css_from_the_html_element():
    document = _parse(
        "<style>html { font-style: italic; }</style>"
        "<p>Root inheritance remains visible.</p>"
    )

    block = document.blocks[0]
    assert [
        block.text[span.start : span.end]
        for span in block.inline_spans
        if span.kind == "emphasis"
    ] == [block.text]


def test_parser_honors_css_specificity_important_and_semantic_resets():
    document = _parse(
        "<style>"
        ".semantic { font: italic 700 1em serif; text-decoration: underline; }"
        "#target { font-style: normal; }"
        ".semantic .light { font-weight: 400 !important; "
        "text-decoration: none !important; }"
        "</style>"
        '<p id="target" class="semantic">strong outer '
        '<span class="light">plain inner</span> strong tail</p>'
    )

    block = document.blocks[0]
    ranges = {
        span.kind: [
            block.text[item.start : item.end]
            for item in block.inline_spans
            if item.kind == span.kind
        ]
        for span in block.inline_spans
    }

    assert "emphasis" not in ranges
    assert ranges["strong"] == ["strong outer ", " strong tail"]
    assert ranges["underline"] == [block.text]


def test_parser_resolves_relative_weights_and_system_font_resets():
    document = _parse(
        "<style>"
        ".light { font-weight: 100; }"
        ".light .bolder { font-weight: bolder; }"
        ".regular { font-weight: 400; }"
        ".regular .bolder { font-weight: bolder; }"
        ".semantic { font: italic 700 1em serif; }"
        ".semantic .system { font: caption; }"
        "</style>"
        '<p><span class="light"><span class="bolder">not bold</span></span> '
        '<span class="regular"><span class="bolder">bold</span></span> '
        '<span class="semantic">semantic <span class="system">reset</span> tail</span>'
        "</p>"
    )

    block = document.blocks[0]
    semantic_texts = {
        (span.kind, block.text[span.start : span.end]) for span in block.inline_spans
    }
    assert ("strong", "bold") in semantic_texts
    assert ("strong", "not bold") not in semantic_texts
    assert ("strong", "semantic ") in semantic_texts
    assert ("emphasis", "semantic ") in semantic_texts
    assert ("strong", " tail") in semantic_texts
    assert ("emphasis", " tail") in semantic_texts
    assert not any(
        block.text[span.start : span.end] == "reset" for span in block.inline_spans
    )


def test_parser_deduplicates_native_and_css_semantics():
    document = _parse(
        "<style>em { font-style: italic; }</style><p><em>one emphasis</em></p>"
    )

    assert [span.kind for span in document.blocks[0].inline_spans] == ["emphasis"]


def test_parser_maps_green_css_to_existing_cross_platform_semantics():
    document = _parse(
        "<style>"
        ".strong { font-weight: 700; }"
        ".under { text-decoration: underline; }"
        ".deleted { text-decoration: line-through; }"
        ".super { vertical-align: super; }"
        ".sub { vertical-align: sub; }"
        "</style>"
        '<p><span class="strong">bold evidence</span>, '
        '<span class="under">underlined clue</span>, '
        '<span class="deleted">discarded draft</span>, '
        'x<span class="super">2<em>nd</em></span>, and H'
        '<span class="sub">2</span>O.</p>'
    )

    block = document.blocks[0]
    semantic_texts = {
        (span.kind, block.text[span.start : span.end]) for span in block.inline_spans
    }

    assert ("strong", "bold evidence") in semantic_texts
    assert ("underline", "underlined clue") in semantic_texts
    assert ("strikethrough", "discarded draft") in semantic_texts
    assert ("superscript", "2nd") in semantic_texts
    assert ("emphasis", "nd") in semantic_texts
    assert ("subscript", "2") in semantic_texts


def test_parser_excludes_css_hidden_text_but_keeps_visible_descendants():
    document = _parse(
        "<style>"
        ".gone { display: none; }"
        ".invisible { visibility: hidden; }"
        ".collapsed { visibility: collapse; }"
        ".shown { visibility: visible; }"
        "</style>"
        '<p>Visible before <span class="gone">display secret</span> middle '
        '<span class="invisible">visibility secret '
        '<span class="shown">restored text</span> hidden tail</span> '
        '<span class="collapsed">collapsed secret</span> after.</p>'
        '<section class="gone"><p>hidden nested block.</p>'
        '<img src="hidden-display.png"/><hr/></section>'
        '<div class="invisible"><img src="hidden-visibility.png"/><hr/>'
        '<img class="shown" src="restored-image.png"/></div>'
    )

    assert document.blocks[0].text == "Visible before middle restored text after."
    assert "display secret" not in document.text
    assert "visibility secret" not in document.text
    assert "collapsed secret" not in document.text
    assert "hidden nested block" not in document.text
    assert [block.resource for block in document.blocks if block.kind == "image"] == [
        "Text/restored-image.png"
    ]
    assert not any(block.kind == "horizontal_rule" for block in document.blocks)
    assert document.resources == ("Text/restored-image.png",)
    assert document.semantic_counts["image"] == 1
    assert document.semantic_counts.get("horizontal_rule", 0) == 0
    assert {item.reason for item in document.dispositions if item.reason} >= {
        "css_display_none",
        "css_visibility_hidden",
    }


def test_parser_reports_non_green_css_without_applying_it():
    document = _parse(
        "<style>"
        ".sample { font-variant: small-caps; color: red; speak-as: spell-out; }"
        ".unused { font-weight: bold; }"
        ".broken:unsupported-pseudo { font-style: italic; }"
        "@media print { .print { font-style: italic; color: black; } }"
        "@supports (display: grid) { .sample { hyphenate-limit-chars: 5; } }"
        ".invalid { broken declaration; }"
        "</style>"
        '<p class="sample">Reported but unchanged.</p>'
    )

    dispositions = {
        (item.category, item.property_name): item.declaration_count
        for item in document.css_property_dispositions
    }

    assert dispositions[("deferred", "font-variant")] == 1
    assert dispositions[("reader_owned", "color")] == 1
    assert dispositions[("unsupported_reported", "speak-as")] == 1
    assert dispositions[("non_screen", "font-style")] == 1
    assert dispositions[("non_screen", "color")] == 1
    assert dispositions[("unmatched", "font-weight")] == 1
    assert dispositions[("invalid", "font-style")] == 1
    assert dispositions[("deferred", "hyphenate-limit-chars")] == 1
    assert dispositions[("invalid", "<declaration>")] == 1
    assert document.blocks[0].text == "Reported but unchanged."
    assert document.blocks[0].inline_spans == ()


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


def test_parser_compacts_per_character_and_data_wrappers_into_one_text_event():
    document = _parse(
        "<p>"
        "<span>H</span><span>e</span><span>l</span><span>l</span><span>o</span>"
        ' <span data-wr-id="word-2" data-wr-co="0">world</span>. '
        "<span><span>Another</span></span> sentence."
        "</p>"
    )

    assert [block.text for block in document.blocks] == [
        "Hello world. Another sentence."
    ]
    assert document.blocks[0].sentences == ("Hello world.", "Another sentence.")
    assert document.semantic_counts == {}
    assert document.resources == ()
    assert [event.kind for event in document.events] == ["TEXT"]
    assert [disposition.tag for disposition in document.dispositions] == [
        "body",
        "p",
        "#text",
    ]
    # The v7 migration projection runs before compaction but retains exact text.
    assert document.previous_sentence_count == 2
    assert document.previous_sentence_anchor_pairs == ((0, 0), (1, 1))
    assert "v7_sentence_map_partial" not in document.warnings


@pytest.mark.parametrize(
    "attributes",
    [
        'class="marked"',
        'style="font-variant: small-caps"',
        'id="fragment"',
        'xml:lang="fr"',
        'dir="rtl"',
        'hidden="hidden"',
        'title="producer note"',
        'role="doc-footnote"',
        'aria-label="annotation"',
        'epub:type="footnote"',
        'data-noteref="producer-metadata"',
        'data-wr-id="word" class="marked"',
    ],
)
def test_parser_retains_spans_with_non_transparent_attributes(attributes: str):
    document = _parse(f"<p><span {attributes}>Marked text.</span></p>")

    assert any(disposition.tag == "span" for disposition in document.dispositions)


@pytest.mark.parametrize(
    "descendant",
    [
        '<a href="#note">link</a>',
        '<img src="../Images/figure.jpg" alt="Figure"/>',
        "<ruby>base<rt>annotation</rt></ruby>",
        "<math><mi>x</mi></math>",
        '<audio src="../Audio/chapter.mp3">audio</audio>',
        '<form><label>Name<input name="name"/></label></form>',
        '<span epub:type="footnote">footnote</span>',
    ],
)
def test_parser_retains_neutral_span_around_identity_bearing_descendant(
    descendant: str,
):
    document = _parse(f"<div><span>{descendant}</span></div>")

    assert any(disposition.tag == "span" for disposition in document.dispositions)


def test_parser_retains_fragment_spans_in_structural_semantic_contexts():
    document = _parse(
        '<table><tr><td><span id="cell">Cell</span></td></tr></table>'
        '<ul><li><span id="item">Item</span></li></ul>'
        '<p><code><span id="code">value()</span></code></p>'
        '<pre><span id="pre">first\n  second</span></pre>'
    )

    retained_spans = [
        disposition
        for disposition in document.dispositions
        if disposition.tag == "span" and disposition.disposition == "retained"
    ]
    assert len(retained_spans) == 4
    assert _block(document, "Cell").source_fragment == "cell"
    assert _block(document, "Item").source_fragment == "item"
    assert _block(document, "first\n  second").white_space == "pre"


@pytest.mark.parametrize(
    "markup, strong, fragment",
    [
        ("<p>Kept source text.</p>", False, None),
        ('<p><span id="verse">Kept source text.</span></p>', False, "verse"),
        (
            "<style>span { font-weight: 700; }</style>"
            "<p><span>Kept source text.</span></p>",
            True,
            None,
        ),
    ],
    ids=["plain", "identity-span", "css-protected-span"],
)
def test_parser_skips_only_current_noop_compaction(
    monkeypatch, markup, strong, fragment
):
    original_extract = parser_module._extract_v8_sentence_stream
    original_compact = parser_module._compact_neutral_spans
    replaying_legacy = False
    legacy_compactions = 0

    def tracked_extract(*args, **kwargs):
        nonlocal replaying_legacy
        assert not replaying_legacy
        replaying_legacy = True
        try:
            return original_extract(*args, **kwargs)
        finally:
            replaying_legacy = False

    def legacy_only_compact(root, *, protected_tag_ids=frozenset()):
        nonlocal legacy_compactions
        assert replaying_legacy, "current no-op compaction must not run"
        legacy_compactions += 1
        return original_compact(root, protected_tag_ids=protected_tag_ids)

    def unexpected_invariants(*args, **kwargs):
        raise AssertionError("a skipped mutation needs no invariant traversal")

    monkeypatch.setattr(parser_module, "_extract_v8_sentence_stream", tracked_extract)
    monkeypatch.setattr(parser_module, "_compact_neutral_spans", legacy_only_compact)
    monkeypatch.setattr(parser_module, "_compaction_invariants", unexpected_invariants)

    document = _parse(markup)

    assert legacy_compactions == 1
    assert document.text == "Kept source text."
    assert document.previous_sentence_count == 1
    assert document.previous_sentence_anchor_pairs == ((0, 0),)
    assert document.blocks[0].source_fragment == fragment
    assert (
        any(span.kind == "strong" for span in document.blocks[0].inline_spans) is strong
    )


def test_parser_captures_v8_evidence_before_current_tree(monkeypatch):
    calls: list[str] = []
    original_extract = parser_module._extract_v8_sentence_stream
    original_compact = parser_module._compact_neutral_spans

    def tracked_extract(content, *, document_path, stylesheet_loader, scratch):
        calls.append("legacy")
        assert b"<span>" in content
        return original_extract(
            content,
            document_path=document_path,
            stylesheet_loader=stylesheet_loader,
            scratch=scratch,
        )

    def tracked_compact(root, *, protected_tag_ids=frozenset()):
        calls.append("compact")
        assert root.find("span") is not None
        return original_compact(root, protected_tag_ids=protected_tag_ids)

    monkeypatch.setattr(parser_module, "_extract_v8_sentence_stream", tracked_extract)
    monkeypatch.setattr(parser_module, "_compact_neutral_spans", tracked_compact)

    document = _parse(
        "<style>.gone { display: none; }</style>"
        "<p><span>First sentence.</span> Second sentence.</p>"
        '<p class="gone">Removed sentence.</p>'
    )

    assert calls == ["legacy", "compact", "compact"]
    assert document.previous_sentence_count == 2
    assert document.previous_sentence_anchor_pairs == ((0, 0), (1, 1))


def test_parser_fails_closed_when_compaction_changes_visible_content(monkeypatch):
    def corrupt_content(root, *, protected_tag_ids=frozenset()):
        del protected_tag_ids
        paragraph = root.find("p")
        assert paragraph is not None
        paragraph.clear()
        paragraph.append("Changed content.")
        return 0

    monkeypatch.setattr(parser_module, "_compact_neutral_spans", corrupt_content)

    with pytest.raises(
        parser_module.EpubDocumentCompactionError,
        match="visible text changed",
    ):
        _parse("<p><span>Original content.</span></p>")
