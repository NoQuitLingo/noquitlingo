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


def _continuation_plan(scratch=None, *, short_target=False, migration_alias=False):
    from app.services.content_providers.epub.artifact import _document_article
    from app.services.content_providers.epub.types import EpubSpineItem

    paths = [".a.xhtml", "a.xhtml"] if migration_alias else ["a.xhtml", "b.xhtml"]
    package = EpubPackage(
        epub_path="unused.epub",
        opf_path="content.opf",
        opf_dir="",
        title="Novel",
        layout=None,
        manifest={},
        resources_by_path={},
        spine=[EpubSpineItem(path, path, path) for path in paths],
        toc=[
            EpubTocItem("one", "Chapter One", f"{paths[0]}#one"),
            EpubTocItem("two", "Chapter Two", f"{paths[0]}#two"),
        ],
    )
    markup = [
        '<h1 id="one">Chapter One</h1><p>Alice arrived. She found Ben. They talked.</p>'
        '<h1 id="two">Chapter Two</h1><p>Ben departed. Alice stayed. She waited.</p>',
        "<p>Later Ben returned. They rejoiced. The story ended.</p>",
    ]
    if short_target:
        fragment = "x%20y" if isinstance(short_target, str) else "aside"
        uri_fragment = "x%2520y" if short_target == "encoded" else fragment
        markup[0] += f'<p id="{fragment}">An aside.</p>'
        package.toc.append(EpubTocItem("aside", "Aside", f"{paths[0]}#{uri_fragment}"))
    articles = [
        _document_article(
            parse_epub_document(
                f"<html><body>{body}</body></html>".encode(),
                document_path=path,
                spine_index=index,
            ),
            package=package,
            toc_titles={},
            physical_index=index,
        )
        for index, (path, body) in enumerate(zip(paths, markup))
    ]
    if scratch is not None:
        for article in articles:
            article["blocks"] = scratch.sequence(article["blocks"])
    provider = EpubProvider()
    planner = _LogicalUnitPlanner(
        extract_structured_blocks=provider._extract_structured_blocks,
        get_block_sentence_count=provider.get_block_sentence_count,
        scratch=scratch,
    )
    planner._eligible_document_paths = set(paths)
    planner._eligible_sentence_count = 10 if short_target else 9
    selected = planner._build_toc_fragment_candidate(articles, package)
    assert len(selected["units"]) == 2
    return planner, articles, package, selected


@pytest.mark.parametrize("disk_backed", [False, True])
def test_fragment_continuation_keeps_old_owners_and_exact_physical_blocks(disk_backed):
    from itertools import chain

    scratch = EpubScratch() if disk_backed else None
    try:
        planner, articles, package, old = _continuation_plan(scratch)
        expected = [block for article in articles for block in article["blocks"]]
        recovered = planner._recover_toc_continuations(articles, package, old)
        assert recovered is not None
        assert [unit["title"] for unit in recovered["units"]] == [
            "Chapter One",
            "Chapter Two",
        ]
        assert (
            list(chain.from_iterable(unit["blocks"] for unit in recovered["units"]))
            == expected
        )
        assert [
            planner.get_block_sentence_count(unit) for unit in recovered["units"]
        ] == [3, 6]
        for before, after in zip(old["units"], recovered["units"]):
            assert list(after["blocks"])[: len(before["blocks"])] == list(
                before["blocks"]
            )
            old_span = before["document_spans"][0]
            assert (
                sum(
                    all(
                        span.get(key) == old_span.get(key)
                        for key in (
                            "document_path",
                            "physical_start",
                            "physical_end",
                            "sentence_anchor_digest",
                            "logical_start",
                            "logical_end",
                        )
                    )
                    for span in after["document_spans"]
                )
                == 1
            )
        assert recovered["metrics"]["document_coverage_ratio"] == 1
        assert recovered["metrics"]["total_sentence_count"] == 9
        assert "toc_continuations_recovered" in recovered["warnings"]
    finally:
        if scratch is not None:
            scratch.close()


@pytest.mark.parametrize(
    "unsafe",
    [
        "targeted",
        "heading",
        "paragraph_chapter",
        "short_target",
        "encoded_boundary",
        "literal_percent_boundary",
        "migration_path_alias",
        "digest",
        "owner_order",
        "path_alias",
        "navigation",
    ],
)
def test_fragment_continuation_refuses_unsafe_source_or_ownership(unsafe):
    from dataclasses import replace

    target = {"encoded_boundary": "encoded", "literal_percent_boundary": "literal"}.get(
        unsafe, unsafe == "short_target"
    )
    planner, articles, package, selected = _continuation_plan(
        short_target=target, migration_alias=unsafe == "migration_path_alias"
    )
    if unsafe == "targeted":
        package = replace(
            package, toc=[*package.toc, EpubTocItem("tail", "Epilogue", "b.xhtml")]
        )
    elif unsafe in {"heading", "paragraph_chapter"}:
        block = ContentBlock(
            type=BlockType.HEADING if unsafe == "heading" else BlockType.PARAGRAPH,
            text="Epilogue" if unsafe == "heading" else "CHAPTER THREE",
        )
        articles[1]["blocks"] = [block, *articles[1]["blocks"]]
    elif unsafe == "digest":
        selected["units"][0]["document_spans"][0]["sentence_anchor_digest"] = "0" * 64
    elif unsafe == "owner_order":
        selected["units"].reverse()
    elif unsafe == "path_alias":
        articles[1] = {**articles[1], "document_path": "A.XHTML"}
    elif unsafe in {"short_target", "encoded_boundary", "literal_percent_boundary"}:
        expected = "aside" if unsafe == "short_target" else "x%20y"
        assert articles[0]["blocks"][-1].source_fragment == expected
        assert len(articles[0]["blocks"][-1].sentences) == 1
    elif unsafe == "migration_path_alias":
        assert {article["document_path"] for article in articles} == {
            ".a.xhtml",
            "a.xhtml",
        }
    else:
        articles[1]["is_toc"] = True
    assert planner._recover_toc_continuations(articles, package, selected) is None


@pytest.mark.parametrize("disk_backed", [False, True])
def test_content_label_keeps_the_actual_story_and_coverage_universe(disk_backed):
    from app.services.content_providers.epub import artifact
    from app.services.content_providers.epub.types import EpubSpineItem

    paths = ["title.xhtml", "main.xhtml", "notice.xhtml"]
    labels = ["Title", "Content", "Disclaimer"]
    package = EpubPackage(
        epub_path="unused.epub",
        opf_path="content.opf",
        opf_dir="",
        title="A Story",
        layout=None,
        manifest={},
        resources_by_path={},
        spine=[EpubSpineItem(path, path, path) for path in paths],
        toc=[EpubTocItem(path, title, path) for path, title in zip(paths, labels)],
    )
    bodies = [
        "<h1>Title</h1><p>The author is Alice. The publisher is Ben. This is their edition.</p>",
        "<h1>A Story</h1><p>Alice left the village. She crossed the river. The lantern went dark.</p>",
        "<h1>Disclaimer</h1><p>This is fiction. No real events are portrayed. No endorsement is implied.</p>",
    ]
    scratch = EpubScratch() if disk_backed else None
    try:
        articles = [
            artifact._document_article(
                parse_epub_document(
                    f"<html><body>{body}</body></html>".encode(),
                    document_path=path,
                    spine_index=index,
                ),
                package=package,
                toc_titles=dict(zip(paths, labels)),
                document_toc_titles=dict(zip(paths, labels)),
                physical_index=index,
                scratch=scratch,
            )
            for index, (path, body) in enumerate(zip(paths, bodies))
        ]
        expected_blocks = [list(article["blocks"]) for article in articles]

        def no_reparse(*args, **kwargs):
            pytest.fail("Planning must consume canonical blocks, not reparse markup")

        units, report = plan_logical_units(
            articles,
            package,
            extract_structured_blocks=no_reparse,
            get_block_sentence_count=artifact._article_sentence_count,
            scratch=scratch,
        )
        assert [unit["document_path"] for unit in units] == paths
        assert [list(unit["blocks"]) for unit in units] == expected_blocks
        assert all(
            unit["unit_model_version"] == EPUB_UNIT_MODEL_VERSION for unit in units
        )
        assert report["quality_status"] == "ready"
        assert report["metrics"]["eligible_sentence_count"] == 9
        assert report["metrics"]["total_sentence_count"] == 9
        assert report["metrics"]["document_coverage_ratio"] == 1
        assert report["metrics"]["selected_document_count"] == 3
    finally:
        if scratch is not None:
            scratch.close()


@pytest.mark.parametrize("navigation", ["relative", "external_heading", "explicit"])
def test_content_body_evidence_does_not_admit_canonical_navigation(navigation):
    from app.services.content_providers.epub import artifact

    path = "toc.xhtml" if navigation == "explicit" else "main.xhtml"
    suffix = {
        "relative": '<p><a href="end.xhtml">Read the epilogue.</a></p>',
        "external_heading": '<h2><a href="https://example.invalid/one">Chapter One</a></h2>',
        "explicit": "",
    }[navigation]
    document = parse_epub_document(
        (
            "<html><body><h1>Menu</h1><p>This page lists the chapters. "
            "Choose a link below. Return here to navigate.</p>"
            f"{suffix}</body></html>"
        ).encode(),
        document_path=path,
        spine_index=0,
    )
    package = EpubPackage(
        epub_path="unused.epub",
        opf_path="content.opf",
        opf_dir="",
        title="Fixture",
        layout=None,
        manifest={},
        resources_by_path={},
        spine=[],
        toc=[],
    )
    # Explicit TOC classification is title-driven, not inferred from toc.xhtml.
    physical_label = "Contents" if navigation == "explicit" else "Content"
    article = artifact._document_article(
        document,
        package=package,
        toc_titles={path: physical_label},
        document_toc_titles={path: physical_label},
        physical_index=0,
    )
    planner = _LogicalUnitPlanner(
        extract_structured_blocks=lambda *args: pytest.fail("No reparsing"),
        get_block_sentence_count=artifact._article_sentence_count,
    )
    if navigation == "explicit":
        assert article["is_toc"] is True
    merged = planner._merge_article_units(
        [article], EpubTocItem("content", "Content", path), None
    )
    assert planner._is_front_matter_unit(article)
    assert planner._is_front_matter_unit(merged)
    if navigation == "explicit":
        assert merged["is_toc"] is True
