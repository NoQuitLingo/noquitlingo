from __future__ import annotations

import pytest

from noquitlingo_dictionary.artifacts.registry import DictionarySourceRegistry
from noquitlingo_dictionary.compilers.structured_html import (
    StructuredHtmlArtifactCompiler,
)
from noquitlingo_dictionary.compilers.html_artifact import HtmlDictionaryRecord
from noquitlingo_dictionary.parsers.generic_html import parse_generic_html_entry


def test_generic_html_parser_extracts_new_oxford_style_senses() -> None:
    html = """
    <div class="cont-list">
      <div class="cont-list-pos sense-pos">adjective</div>
      <dl>
        <dt>
          <div class="sense-dt-def-ex">very pleasing aesthetically</div>
          <div class="sense-dt-def-trans">\u7f8e\u7684\uff1a</div>
        </dt>
        <dd>
          <div class="cont-exam">
            <p class="cont-exam-ex">beautiful poetry</p>
            <p class="cont-exam-trans">\u4f18\u7f8e\u7684\u8bd7\u6b4c</p>
          </div>
        </dd>
      </dl>
    </div>
    """

    entry = parse_generic_html_entry(
        html=html,
        word="beautiful",
        source_id="local_oxford",
    )

    assert entry is not None
    assert entry.senses[0].part_of_speech == "adjective"
    assert entry.senses[0].definitions[0].text == "very pleasing aesthetically"
    assert entry.senses[0].definitions[0].translations[0].text == "\u7f8e\u7684\uff1a"
    assert entry.senses[0].examples[0].text == "beautiful poetry"
    assert (
        entry.senses[0].examples[0].translations[0].text
        == "\u4f18\u7f8e\u7684\u8bd7\u6b4c"
    )


def test_generic_html_parser_extracts_webster_style_senses() -> None:
    html = """
    <div class="entry">
      <h2>beautiful / \u02c8 bju\u02d0t\u026af\u0259l/ adjective</h2>
      <div class="sense">
        <span class="bc">:</span>
        <span class="def_text">
          having beauty <span class="mw_zh">\u7f8e\u7684</span>
        </span>
        <ul class="vis">
          <li class="vi"><div class="vi_content">
            a beautiful garden <span class="mw_zh">\u7f8e\u4e3d\u7684\u82b1\u56ed</span>
          </div></li>
        </ul>
      </div>
    </div>
    """

    entry = parse_generic_html_entry(
        html=html,
        word="beautiful",
        source_id="local_webster",
    )

    assert entry is not None
    assert entry.pronunciations[0].value == "\u02c8 bju\u02d0t\u026af\u0259l"
    assert entry.senses[0].definitions[0].text == "having beauty"
    assert entry.senses[0].definitions[0].translations[0].text == "\u7f8e\u7684"
    assert entry.senses[0].examples[0].text == "a beautiful garden"
    assert (
        entry.senses[0].examples[0].translations[0].text
        == "\u7f8e\u4e3d\u7684\u82b1\u56ed"
    )


def test_generic_html_parser_extracts_oald_style_senses_and_collocations() -> None:
    html = """
    <div class="entry">
      <h1>run verb /r\u028cn/</h1>
      <ol>
        <li class="sense">
          <span class="def">to move faster than walking</span>
          <ul class="examples">
            <li><span class="x">Can you run fast?</span></li>
          </ul>
          <ul class="collocs_list"><li>run quickly</li></ul>
        </li>
      </ol>
    </div>
    """

    entry = parse_generic_html_entry(
        html=html,
        word="run",
        source_id="local_oald",
    )

    assert entry is not None
    assert entry.pronunciations[0].value == "r\u028cn"
    assert entry.senses[0].definitions[0].text == "to move faster than walking"
    assert entry.senses[0].examples[0].text == "Can you run fast?"
    assert entry.senses[0].collocations[0].phrase == "run quickly"


def test_generic_html_parser_extracts_olcc_numbered_senses() -> None:
    html = """
    <div class="olcc"><span class="dh">beautiful</span></div>
    <font color="#0069b9"><b>beautiful</b></font> /
    <font face="Kingsoft Phonetic Plain">5bju:tifl</font> /
    <span style="display:block"><span>adjective</span></span>
    <b>1.</b> having beauty; pleasing to the senses or to the mind<br>
    <font color="navy">&nbsp;\u7f8e\u4e3d\u7684\uff1b\u7f8e\u597d\u7684</font>:<br>
    <span style="color:#008080">a beautiful woman</span><br>
    <font style="color:grey;">\u6f02\u4eae\u7684\u5973\u4eba</font><br>
    <b>2.</b> very good or skilful<br>
    <font color="navy">&nbsp;\u5f88\u597d\u7684\uff1b\u51fa\u8272\u7684</font>:<br>
    <span style="color:#008080">What beautiful timing!</span><br>
    <font style="color:grey;">\u65f6\u95f4\u628a\u63e1\u5f97\u6b63\u597d\uff01</font>
    """

    entry = parse_generic_html_entry(
        html=html,
        word="beautiful",
        source_id="local_olcc",
    )

    assert entry is not None
    assert len(entry.senses) == 2
    assert entry.senses[0].definitions[0].text == (
        "having beauty; pleasing to the senses or to the mind"
    )
    assert (
        entry.senses[0].definitions[0].translations[0].text
        == "\u7f8e\u4e3d\u7684\uff1b\u7f8e\u597d\u7684"
    )
    assert entry.senses[0].examples[0].text == "a beautiful woman"
    assert (
        entry.senses[0].examples[0].translations[0].text
        == "\u6f02\u4eae\u7684\u5973\u4eba"
    )
    assert entry.senses[1].definitions[0].text == "very good or skilful"


def test_generic_html_parser_extracts_olcc_collins_blocks() -> None:
    html = """
    <link href="olcc.css" rel="stylesheet" />
    <div class="tab_content">
      <div class="collins_en_cn">
        <div style="display:block;background-color:#f5f7fc;">
          <span style="color:#666666;font-weight:bold;">1.</span>
          <span style="color:#666666;font-weight:bold;">PHRASAL VERB</span>
          <span style="color:#0077cf"> \u653e\u5f03\uff1b\u6212\u9664</span>
          If you <b style="color:#0077cf;">give up</b> something, you stop doing it.
          <span><div id="word_gram_1"><div>\u3010\u8bed\u6cd5\u4fe1\u606f\u3011\uff1aV P n/-ing</div></div></span>
        </div>
        <ol>
          <li>
            <font style="color:#008080;">Coastguards had given up hope.</font><br>
            <font style="color:grey;">\u6d77\u5cb8\u8b66\u536b\u961f\u5df2\u7ecf\u4e0d\u62b1\u5e0c\u671b\u3002</font>
          </li>
        </ol>
      </div>
    </div>
    """

    entry = parse_generic_html_entry(
        html=html,
        word="give up",
        source_id="local_olcc",
    )

    assert entry is not None
    assert entry.senses[0].definitions[0].text == (
        "If you give up something, you stop doing it."
    )
    assert (
        entry.senses[0].definitions[0].translations[0].text
        == "\u653e\u5f03\uff1b\u6212\u9664"
    )
    assert (
        entry.senses[0].grammar
        == "\u3010\u8bed\u6cd5\u4fe1\u606f\u3011\uff1aV P n/-ing"
    )
    assert entry.senses[0].examples[0].text == "Coastguards had given up hope."
    assert entry.senses[0].examples[0].translations[0].text == (
        "\u6d77\u5cb8\u8b66\u536b\u961f\u5df2\u7ecf\u4e0d\u62b1\u5e0c\u671b\u3002"
    )


@pytest.mark.asyncio
async def test_structured_html_compiler_writes_entry_and_audit_html(
    tmp_path,
) -> None:
    result = StructuredHtmlArtifactCompiler(
        records=[
            HtmlDictionaryRecord(
                word="run",
                html="""
                <div class="entry">
                  <h1>run verb /r\u028cn/</h1>
                  <li class="sense">
                    <span class="def">to move faster than walking</span>
                    <ul class="examples">
                      <li><span class="x">Can you run fast?</span></li>
                    </ul>
                  </li>
                </div>
                """,
            )
        ],
        output_root=tmp_path / "artifacts",
        source_id="local_oald",
        display_name="Local OALD",
        parser="generic",
    ).compile()

    assert result.entry_count == 1
    assert result.parsed_entry_count == 1
    assert result.fallback_entry_count == 0

    registry = DictionarySourceRegistry(tmp_path / "artifacts")
    lookup = await registry.lookup("local_oald", "run")
    html_lookup = await registry.lookup_html("local_oald", "run")

    assert lookup.found is True
    assert lookup.entry is not None
    assert lookup.entry.senses[0].definitions[0].text == "to move faster than walking"
    assert lookup.coverage is not None
    assert html_lookup.found is True
    assert "Can you run fast?" in (html_lookup.html or "")
