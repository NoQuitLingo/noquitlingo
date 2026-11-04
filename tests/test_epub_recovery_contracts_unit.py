"""Focused contracts for the retained P42 planner foundation and path frames."""

from copy import deepcopy
from dataclasses import replace

import pytest

from app.models.content.content_schemas import BlockType
from app.services.content_providers.epub.artifact import (
    _article_sentence_count,
    _document_article,
    _package_document_path,
)
from app.services.content_providers.epub.document_parser import parse_epub_document
from app.services.content_providers.epub.logical_units import (
    _LogicalUnitPlanner,
    plan_logical_units,
)
from app.services.content_providers.epub.projection import project_rich_blocks
from app.services.content_providers.epub.types import (
    EpubManifestResource,
    EpubPackage,
    EpubSpineItem,
    EpubTocItem,
)


def _no_reparse(*args, **kwargs):
    pytest.fail("Planning must consume the supplied canonical blocks")


def _physical_articles(package, bodies):
    return [
        _document_article(
            parse_epub_document(
                f"<html><body>{body}</body></html>".encode(),
                document_path=_package_document_path(package, member.normalized_path),
                spine_index=index,
            ),
            package=package,
            toc_titles={},
            physical_index=index,
        )
        for index, (member, body) in enumerate(zip(package.spine, bodies))
    ]


def _internal_prefix_plan(opf_dir):
    paths = ["text/a.xhtml", "text/b.xhtml"]
    resources = [
        EpubManifestResource(str(index), path, f"{opf_dir}/{path}" if opf_dir else path)
        for index, path in enumerate(paths)
    ]
    child = EpubTocItem("child", "Section One", resources[1].normalized_path + "#child")
    package = EpubPackage(
        "unused.epub",
        f"{opf_dir}/content.opf" if opf_dir else "content.opf",
        opf_dir,
        "A Novel",
        None,
        {item.item_id: item for item in resources},
        {item.normalized_path: item for item in resources},
        [
            EpubSpineItem(item.item_id, item.href, item.normalized_path)
            for item in resources
        ],
        toc=[
            EpubTocItem(
                "parent",
                "Chapter One",
                resources[0].normalized_path + "#parent",
                (child,),
            )
        ],
    )
    articles = _physical_articles(
        package,
        [
            '<h1 id="parent">Chapter One</h1><p>Alice arrived. Ben waited. They talked.</p>',
            "<p>The road curved. The rain stopped. The sun returned.</p>"
            '<h2 id="child">Section One</h2><p>Alice slept. Ben cooked. They ate.</p>',
        ],
    )
    planner = _LogicalUnitPlanner(
        extract_structured_blocks=_no_reparse,
        get_block_sentence_count=_article_sentence_count,
    )
    planner._eligible_document_paths = set(paths)
    planner._eligible_sentence_count = 9
    selected = planner._build_toc_fragment_candidate(articles, package)
    assert selected is not None and not selected["warnings"]
    return planner, articles, package, selected


@pytest.mark.parametrize("opf_dir", ["", "OEBPS"])
def test_internal_prefix_binds_reader_frame_and_preserves_complete_owners(opf_dir):
    planner, articles, package, selected = _internal_prefix_plan(opf_dir)
    before = deepcopy(selected)
    recovered = planner._recover_toc_internal_prefixes(articles, package, selected)

    assert recovered is not None
    assert [article["document_path"] for article in articles] == [
        "text/a.xhtml",
        "text/b.xhtml",
    ]
    assert [block for unit in recovered["units"] for block in unit["blocks"]] == [
        block for article in articles for block in article["blocks"]
    ]
    assert (
        recovered["units"][0]["document_spans"][0]
        == before["units"][0]["document_spans"][0]
    )
    assert recovered["units"][1] == before["units"][1]
    appended = recovered["units"][0]["document_spans"][1]
    assert (appended["physical_start"], appended["physical_end"]) == (0, 3)
    assert (appended["logical_start"], appended["logical_end"]) == (3, 6)
    source_span = articles[1]["document_spans"][0]
    for field in (
        "previous_unit_model_version",
        "previous_sentence_count",
        "previous_sentence_anchor_map",
        "previous_sentence_anchor_pairs",
    ):
        assert appended[field] == source_span[field]
    assert "toc_internal_prefixes_recovered" in recovered["warnings"]
    assert selected == before


@pytest.mark.parametrize("unsafe", ["reader_alias", "duplicate_target"])
def test_internal_prefix_refuses_ambiguous_members_or_reports_unresolved_toc(unsafe):
    planner, articles, package, selected = _internal_prefix_plan("OEBPS")
    before = deepcopy(selected)
    if unsafe == "reader_alias":
        extra = EpubManifestResource("alias", "../text/a.xhtml", "text/a.xhtml")
        package = replace(
            package,
            manifest={**package.manifest, extra.item_id: extra},
            resources_by_path={
                **package.resources_by_path,
                extra.normalized_path: extra,
            },
            spine=[
                *package.spine,
                EpubSpineItem(extra.item_id, extra.href, extra.normalized_path),
            ],
        )
    else:
        parent = package.toc[0]
        package = replace(package, toc=[replace(parent, children=parent.children * 2)])
    recovered = planner._recover_toc_internal_prefixes(articles, package, selected)
    if unsafe == "reader_alias":
        assert recovered is None
    else:
        assert recovered["units"] == before["units"]
        assert "unresolved_internal_toc_prefix" in recovered["warnings"]
    assert selected == before


def test_incomplete_heading_cohort_keeps_full_spine_instead_of_losing_prefix():
    package = EpubPackage(
        "unused.epub",
        "content.opf",
        "",
        "A Novel",
        None,
        {},
        {},
        [EpubSpineItem(str(i), f"{i}.xhtml", f"{i}.xhtml") for i in range(2)],
    )
    articles = _physical_articles(
        package,
        [
            "<h1>Chapter One</h1><p>Alice arrived. Ben waited. They talked.</p>"
            "<h1>Chapter Two</h1><p>Ben left. Alice stayed. She waited.</p>",
            "<p>The road curved. The rain stopped. The sun returned.</p>"
            "<h1>Chapter Three</h1><p>Alice slept. Ben cooked. They ate.</p>"
            "<h1>Chapter Four</h1><p>Birds sang. Bells rang. Dawn broke.</p>",
        ],
    )
    units, report = plan_logical_units(
        articles,
        package,
        extract_structured_blocks=_no_reparse,
        get_block_sentence_count=_article_sentence_count,
    )
    assert report["strategy"] == "spine_fallback"
    assert [block for unit in units for block in unit["blocks"]] == [
        block for article in articles for block in article["blocks"]
    ]
    assert sum(_article_sentence_count(unit) for unit in units) == 15
    assert report["metrics"]["sentence_coverage_ratio"] == 1


@pytest.mark.parametrize("narrative", [False, True])
def test_also_by_catalogue_requires_substantive_single_paragraph(narrative):
    body = (
        "<p>Alice left the village. She crossed the river. The lantern went dark.</p>"
        if narrative
        else "<div>An Earlier Adventure by Ada.</div><div>Another Old Tale by Ada.</div>"
        "<div>The Last Journey by Ada.</div>"
    )
    package = EpubPackage("unused.epub", "content.opf", "", "A Novel", None, {}, {}, [])
    article = _document_article(
        parse_epub_document(
            f"<html><body><h1>Also by Ada</h1>{body}</body></html>".encode(),
            document_path="main.xhtml",
            spine_index=0,
        ),
        package=package,
        toc_titles={},
        physical_index=0,
    )
    planner = _LogicalUnitPlanner(
        extract_structured_blocks=_no_reparse,
        get_block_sentence_count=_article_sentence_count,
    )
    assert planner._is_front_matter_unit(article) is (not narrative)


def test_default_div_flow_keeps_direct_text_and_break_only_split_owner():
    document = parse_epub_document(
        b"<html><body><div>Before.<div><br/></div><div>Inside.</div>After.</div></body></html>",
        document_path="main.xhtml",
        spine_index=0,
    )
    blocks = project_rich_blocks(document.blocks)
    # Normalized canonical text is empty; the retained hard-break span still
    # owns this separator without inventing a learning sentence.
    assert [block.text for block in blocks] == ["Before.", "", "Inside.", "After."]
    assert blocks[1].type == BlockType.PARAGRAPH
    assert any(span.kind == "hard_break" for span in blocks[1].inline_spans)
    assert not blocks[1].sentences


@pytest.mark.parametrize("display", ["inline", "flex"])
def test_authored_nonblock_div_does_not_invent_paragraph_boundary(display):
    document = parse_epub_document(
        f'<html><body><div>Before <div style="display:{display}">inside</div> after.</div></body></html>'.encode(),
        document_path="main.xhtml",
        spine_index=0,
    )
    assert [block.text for block in project_rich_blocks(document.blocks)] == [
        "Before inside after."
    ]


def _single_document(body, title, *, path="main.xhtml", toc=()):
    package = EpubPackage(
        "unused.epub",
        "content.opf",
        "",
        "A Novel",
        None,
        {},
        {},
        [EpubSpineItem("body", path, path)],
        toc=list(toc),
    )
    # Retained physical metadata can carry a converter or official TOC label.
    article = {**_physical_articles(package, [body])[0], "title": title}
    planner = _LogicalUnitPlanner(
        extract_structured_blocks=_no_reparse,
        get_block_sentence_count=_article_sentence_count,
    )
    return planner, article, package


@pytest.mark.parametrize("kind", ["plain", "linked", "list", "pre"])
def test_converter_prose_admission_and_title_rescue_require_ordinary_unlinked_body(
    kind,
):
    story = "Alice arrived. Ben waited. They talked."
    body = {
        "plain": f"<p>{story}</p>",
        "linked": f'<p><a href="next.xhtml">{story}</a></p>',
        "list": f"<ul><li>{story}</li></ul>",
        "pre": f"<pre>{story}</pre>",
    }[kind]
    planner, article, _ = _single_document(
        f"<p>The Hidden Lake</p>{body}", "part000", path="part000.xhtml"
    )
    before = deepcopy(article)
    assert planner._is_front_matter_unit(article) is (kind != "plain")
    recovered = planner._recover_converter_title_article(article)
    if kind == "plain":
        assert recovered == {
            **before,
            "title": "The Hidden Lake",
            "source_file_title": "part000",
        }
    else:
        assert recovered is None
    assert article == before


@pytest.mark.parametrize("corroborated", [False, True])
def test_copyright_whole_document_alias_rescue_needs_visible_distinct_toc_label(
    corroborated,
):
    toc = [EpubTocItem("copyright", "Copyright", "main.xhtml")]
    if corroborated:
        toc.append(EpubTocItem("story", "The Hidden Lake", "main.xhtml#story"))
    planner, article, package = _single_document(
        '<h1 id="story">The Hidden Lake</h1>'
        "<p>Alice arrived. Ben waited. They talked.</p>",
        "Copyright",
        toc=toc,
    )
    before = deepcopy(article)
    recovered = planner._recover_copyright_alias_article(article, package)
    if corroborated:
        assert recovered == {
            **before,
            "title": "A Novel",
            "source_file_title": "Copyright",
        }
    else:
        assert recovered is None
    assert article == before


@pytest.mark.parametrize("tail_text,tail_count", [("", 0), ("The wind paused.", 1)])
def test_short_toc_tails_are_private_merge_pieces_not_standalone_chapters(
    tail_text, tail_count
):
    planner, article, package = _single_document(
        '<h1 id="one">Chapter One</h1><p>Alice arrived. Ben waited. They talked.</p>'
        f'<h2 id="tail">Last Words</h2><p>{tail_text}</p>',
        "A Novel",
        toc=[
            EpubTocItem("one", "Chapter One", "main.xhtml#one"),
            EpubTocItem("tail", "Last Words", "main.xhtml#tail"),
        ],
    )
    before = deepcopy(article)
    admitted = planner._split_article_by_toc_fragments(article, package)
    provisional = planner._split_article_by_toc_fragments(
        article, package, retain_short_for_recovery=True
    )
    assert [unit["title"] for unit in admitted] == ["Chapter One"]
    assert [unit["title"] for unit in provisional] == ["Chapter One", "Last Words"]
    assert [block for unit in provisional for block in unit["blocks"]] == article[
        "blocks"
    ]
    tail = provisional[-1]
    assert (tail["physical_sentence_start"], tail["physical_sentence_end"]) == (
        3,
        3 + tail_count,
    )
    assert tail["logical_sentence_end"] == tail_count
    assert article == before


def test_linked_chapter_table_and_spaced_cohort_keeps_full_spine_when_heading_plan_is_incomplete():
    navigation = "".join(
        f'<p><a href="#chapter{number}">Chapter {number}</a></p>'
        for number in range(1, 21)
    )
    story = "<p>Alice arrived. Ben waited. They talked.</p>" * 8
    sections = "".join(
        f'<p id="chapter{number}">{str(number) if number < 10 or number == 20 else " ".join(str(number))}</p>'
        f"<p>{'Ada' if number % 2 else 'Bea'}</p>{story}"
        for number in range(1, 21)
    )
    _, article, package = _single_document(
        f"<h1>A Novel</h1>{navigation}{sections}", "A Novel"
    )
    units, report = plan_logical_units(
        [article],
        package,
        extract_structured_blocks=_no_reparse,
        get_block_sentence_count=_article_sentence_count,
    )
    assert report["strategy"] == "spine_fallback"
    assert [block for unit in units for block in unit["blocks"]] == article["blocks"]
    assert sum(_article_sentence_count(unit) for unit in units) == 540
    assert "spaced_numbered_sections_recovered" not in report["warnings"]
