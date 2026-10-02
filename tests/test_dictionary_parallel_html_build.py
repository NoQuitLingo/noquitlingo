from __future__ import annotations

import sqlite3

import pytest

from lumoralingo_dictionary.artifacts.reader import DictionaryArtifactReader
from lumoralingo_dictionary.schemas.artifact import DictionaryArtifactManifest
from lumoralingo_dictionary.compilers.html_artifact import HtmlDictionaryRecord
from lumoralingo_dictionary.compilers.structured_html import (
    StructuredHtmlArtifactCompiler,
)


HTML = {
    "generic": '<h1>run</h1><div class="def">move quickly</div><div class="example">Run fast.</div>',
    "collins": """<div class="word_entry"><span class="word_key">run</span></div>
        <div class="collins_content"><div class="collins_en_cn example"><div class="caption">
        <span class="num">1</span><span class="st">verb</span><span class="def_en">move quickly</span>
        <span class="def_cn"><span class="chinese-text">跑</span></span></div></div></div>""",
    "ldoce": """<span class="entry"><span class="entryhead"><span class="hwd">run</span><span class="pos">verb</span></span>
        <span class="sense"><span class="sensenum">1</span><span class="def"><en>move quickly</en><tran>跑</tran></span>
        <span class="example"><exaen>Run fast.</exaen><example>快跑。</example></span></span></span>""",
}


@pytest.mark.parametrize("parser", list(HTML))
def test_bounded_parallel_html_build_matches_ordered_single_writer_output(
    tmp_path, parser
):
    snapshots = []
    for workers in [1, 2]:
        records = [
            HtmlDictionaryRecord(word="run", html=HTML[parser]),
            HtmlDictionaryRecord(
                word="RUN",
                html=HTML[parser].replace("move quickly", "uppercase meaning"),
            ),
            HtmlDictionaryRecord(word="running", html="@@@LINK=run"),
            HtmlDictionaryRecord(word="walk", html=HTML[parser].replace("run", "walk")),
        ]
        result = StructuredHtmlArtifactCompiler(
            records=records,
            source_id="local_fixture",
            display_name="Fixture",
            output_root=tmp_path / str(workers),
            parser=parser,
            workers=workers,
        ).compile()
        assert result.import_error_count == 0
        assert result.entry_count == 4
        assert result.redirect_count == 1
        assert result.structured_entry_count == 3
        with sqlite3.connect(result.db_path) as conn:
            snapshots.append(
                {
                    "entries": conn.execute(
                        "SELECT id,word,redirect_to,source_record_hash FROM entries ORDER BY id"
                    ).fetchall(),
                    "payloads": conn.execute(
                        "SELECT entry_id,payload_json,coverage_json FROM materialized_entries ORDER BY entry_id"
                    ).fetchall(),
                    "keys": conn.execute(
                        "SELECT key,key_lower,entry_id,relation FROM lookup_keys ORDER BY rowid"
                    ).fetchall(),
                }
            )
    assert snapshots[0] == snapshots[1]


@pytest.mark.asyncio
@pytest.mark.parametrize("workers", [1, 2])
async def test_private_records_preserve_case_variants_duplicate_redirects_and_chains(
    tmp_path, workers
):
    import json

    def html(word, definition):
        return HTML["ldoce"].replace("run", word).replace("move quickly", definition)

    records = [
        HtmlDictionaryRecord(word="a", html="@@@LINK=A"),
        HtmlDictionaryRecord(word="A", html=html("A", "uppercase letter")),
        HtmlDictionaryRecord(word="a", html=html("a", "indefinite article")),
        HtmlDictionaryRecord(word="alias", html="@@@LINK=hop"),
        HtmlDictionaryRecord(word="alias", html="@@@LINK=A"),
        HtmlDictionaryRecord(word="hop", html="@@@LINK=a"),
        HtmlDictionaryRecord(word="cycle-one", html="@@@LINK=cycle-two"),
        HtmlDictionaryRecord(word="cycle-two", html="@@@LINK=cycle-one"),
        HtmlDictionaryRecord(word="missing-target", html="@@@LINK=absent"),
    ]
    result = StructuredHtmlArtifactCompiler(
        records=records,
        source_id="local_fixture",
        display_name="Fixture",
        output_root=tmp_path,
        parser="ldoce",
        workers=workers,
    ).compile(words=["a", "alias", "hop", "cycle-one", "cycle-two", "missing-target"])
    assert result.entry_count == len(records)
    assert result.structured_entry_count == 2
    assert result.redirect_count == 7
    manifest = DictionaryArtifactManifest.model_validate_json(
        result.manifest_path.read_text("utf8")
    )
    reader = DictionaryArtifactReader(manifest, result.db_path)
    for word, definition in [
        ("A", "uppercase letter"),
        ("a", "indefinite article"),
        ("alias", "indefinite article"),
    ]:
        response = await reader.lookup(word)
        assert response.found
        assert response.entry.senses[0].definitions[0].text == definition
        fast = json.loads(await reader.lookup_response_json_bytes(word))
        assert fast["entry"]["senses"][0]["definitions"][0]["text"] == definition
        assert definition in (await reader.lookup_html(word)).html
    for word in ["cycle-one", "missing-target"]:
        assert not (await reader.lookup(word)).found
        assert not json.loads(await reader.lookup_response_json_bytes(word))["found"]
        assert not (await reader.lookup_html(word)).found
    with sqlite3.connect(result.db_path) as conn:
        assert conn.execute(
            "SELECT redirect_to FROM entries WHERE word='alias' ORDER BY id"
        ).fetchall() == [("hop",), ("A",)]
