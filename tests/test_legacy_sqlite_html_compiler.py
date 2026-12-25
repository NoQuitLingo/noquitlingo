from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest

from noquitlingo_dictionary.artifacts import (
    DictionarySourceCapabilityError,
    DictionarySourceRegistry,
    export_runtime_artifact,
)
from noquitlingo_dictionary.compilers.legacy_sqlite import (
    LegacySQLiteHtmlArtifactCompiler,
    LegacySQLiteStructuredArtifactCompiler,
)


@pytest.mark.asyncio
async def test_legacy_sqlite_html_compiler_writes_html_artifact(tmp_path: Path) -> None:
    source_db = tmp_path / "legacy.db"
    _write_legacy_dictionary_db(source_db)

    result = LegacySQLiteHtmlArtifactCompiler(
        source_db_path=source_db,
        output_root=tmp_path / "artifacts",
        source_id="local_legacy_collins",
        display_name="Legacy Collins",
    ).compile(words=["run"], include_resources=True)

    assert result.entry_count == 1
    assert result.resource_count == 2
    assert result.import_error_count == 0

    manifest = json.loads(result.manifest_path.read_text(encoding="utf-8"))
    assert manifest["source_id"] == "local_legacy_collins"
    assert manifest["format"] == "legacy-sqlite-html"
    assert manifest["capabilities"] == ["html"]
    assert manifest["license"]["redistributable"] is False
    assert manifest["metadata"]["source_entries_table"] == "entries"

    registry = DictionarySourceRegistry(tmp_path / "artifacts")
    html = await registry.lookup_html("local_legacy_collins", "RUN")
    assert html.found is True
    assert html.html == "<div><span class='def'>move quickly</span></div>"
    assert html.coverage is not None
    assert (
        html.coverage["metadata"]["html_text_completeness"]["retained_text_ratio"]
        == 1.0
    )

    miss = await registry.lookup_html("local_legacy_collins", "work")
    assert miss.found is False

    resource = await registry.lookup_resource("local_legacy_collins", "img/speaker.png")
    assert resource.found is True
    assert resource.content == b"png"
    assert resource.media_type == "image/png"


def test_legacy_sqlite_html_compiler_can_skip_resources(tmp_path: Path) -> None:
    source_db = tmp_path / "legacy.db"
    _write_legacy_dictionary_db(source_db)

    result = LegacySQLiteHtmlArtifactCompiler(
        source_db_path=source_db,
        output_root=tmp_path / "artifacts",
        source_id="local_legacy_no_resources",
    ).compile(words=["run"], include_resources=False)

    assert result.entry_count == 1
    assert result.resource_count == 0


def test_legacy_sqlite_html_compiler_rejects_unknown_schema(tmp_path: Path) -> None:
    source_db = tmp_path / "bad.db"
    conn = sqlite3.connect(source_db)
    conn.execute("CREATE TABLE entries (word TEXT)")
    conn.commit()
    conn.close()

    compiler = LegacySQLiteHtmlArtifactCompiler(
        source_db_path=source_db,
        output_root=tmp_path / "artifacts",
        source_id="local_bad",
    )

    with pytest.raises(ValueError, match="definition"):
        compiler.compile()


@pytest.mark.asyncio
async def test_legacy_sqlite_structured_compiler_writes_collins_entry_artifact(
    tmp_path: Path,
) -> None:
    source_db = tmp_path / "legacy-collins.db"
    _write_legacy_dictionary_db(
        source_db,
        entries=[
            ("run", _collins_html()),
            ("running", "@@@LINK=run"),
        ],
    )

    result = LegacySQLiteStructuredArtifactCompiler(
        source_db_path=source_db,
        output_root=tmp_path / "artifacts",
        source_id="local_collins",
        display_name="Local Collins",
        parser="collins",
    ).compile(words=["run", "running"], include_resources=True)

    assert result.entry_count == 2
    assert result.structured_entry_count == 1
    assert result.redirect_count == 1
    assert result.resource_count == 2
    assert result.import_error_count == 0

    manifest = json.loads(result.manifest_path.read_text(encoding="utf-8"))
    assert manifest["capabilities"] == ["entry", "html"]
    assert manifest["format"] == "legacy-sqlite-structured"
    assert manifest["parser_version"] == "collins.unlimited.v2"
    assert manifest["metadata"]["source_parser"] == "collins"
    assert manifest["metadata"]["html_retained"] is True

    registry = DictionarySourceRegistry(tmp_path / "artifacts")
    entry = await registry.lookup("local_collins", "RUN")
    redirect = await registry.lookup("local_collins", "running")
    html = await registry.lookup_html("local_collins", "run")
    resource = await registry.lookup_resource("local_collins", "img/speaker.png")

    assert entry.found is True
    assert entry.entry is not None
    assert entry.entry.senses[0].definitions[0].text == "to move quickly on foot"
    assert entry.coverage is not None
    assert all(metric["passed"] for metric in entry.coverage["metrics"])
    assert "html_semantic_supplement" in entry.entry.metadata
    image_asset = next(asset for asset in entry.entry.assets if asset.type == "image")
    audio_asset = next(asset for asset in entry.entry.assets if asset.type == "audio")
    assert image_asset.original_path == "img/speaker.png"
    assert image_asset.api_url == (
        "/api/dictionary/sources/local_collins/assets/img/speaker.png"
    )
    assert audio_asset.original_path == "sound/run.mp3"
    assert audio_asset.api_url == (
        "/api/dictionary/sources/local_collins/assets/sound/run.mp3"
    )
    assert any(link.target == "running" for link in entry.entry.links)
    assert all(
        link.href != "/dict/resource?path=sound/run.mp3" for link in entry.entry.links
    )
    assert redirect.found is True
    assert redirect.entry is not None
    assert redirect.entry.headword == "run"
    assert html.found is True
    assert "to move quickly on foot" in (html.html or "")
    assert resource.found is True


@pytest.mark.asyncio
async def test_legacy_sqlite_structured_compiler_preserves_file_url_host_resource_paths(
    tmp_path: Path,
) -> None:
    source_db = tmp_path / "legacy-collins.db"
    _write_legacy_dictionary_db(
        source_db,
        entries=[
            (
                "sodium",
                """
                <html><body>
                  <div class="word_entry"><span class="word_key">sodium</span></div>
                  <div class="collins_content">
                    <div class="collins_en_cn example">
                      <div class="caption">
                        <span class="num">1</span>
                        <span class="st">noun</span>
                        <span class="def_en">a chemical element</span>
                        <span class="def_cn"><span class="chinese-text">钠</span></span>
                      </div>
                    </div>
                    <img src="file://COLImg/sodium_173884070.jpg" alt="Image of sodium">
                  </div>
                </body></html>
                """,
            ),
        ],
    )
    with sqlite3.connect(source_db) as conn:
        conn.execute(
            "INSERT INTO resources (path, content) VALUES (?, ?)",
            ("\\COLImg\\sodium_173884070.jpg", b"jpg"),
        )

    result = LegacySQLiteStructuredArtifactCompiler(
        source_db_path=source_db,
        output_root=tmp_path / "artifacts",
        source_id="local_collins",
        parser="collins",
    ).compile(words=["sodium"], include_resources=True)
    runtime_result = export_runtime_artifact(
        source_dir=result.output_dir,
        output_root=tmp_path / "runtime-artifacts",
        resource_policy="referenced",
    )

    registry = DictionarySourceRegistry(tmp_path / "runtime-artifacts")
    lookup = await registry.lookup("local_collins", "sodium")
    resource = await registry.lookup_resource(
        "local_collins", "COLImg/sodium_173884070.jpg"
    )

    assert runtime_result.resource_count == 1
    assert lookup.found is True
    assert lookup.entry is not None
    image_asset = next(asset for asset in lookup.entry.assets if asset.type == "image")
    assert image_asset.original_path == "COLImg/sodium_173884070.jpg"
    assert image_asset.api_url == (
        "/api/dictionary/sources/local_collins/assets/COLImg/sodium_173884070.jpg"
    )
    assert resource.found is True
    assert resource.content == b"jpg"


@pytest.mark.asyncio
async def test_legacy_sqlite_structured_compiler_writes_ldoce_entry_artifact(
    tmp_path: Path,
) -> None:
    source_db = tmp_path / "legacy-ldoce.db"
    _write_legacy_dictionary_db(
        source_db,
        entries=[
            ("run", _ldoce_html()),
        ],
    )

    result = LegacySQLiteStructuredArtifactCompiler(
        source_db_path=source_db,
        output_root=tmp_path / "artifacts",
        source_id="local_ldoce",
        parser="ldoce",
        include_html=False,
    ).compile(words=["run"], include_resources=False)

    assert result.entry_count == 1
    assert result.structured_entry_count == 1
    assert result.resource_count == 0

    manifest = json.loads(result.manifest_path.read_text(encoding="utf-8"))
    assert manifest["capabilities"] == ["entry"]
    assert manifest["metadata"]["source_parser"] == "ldoce"
    assert manifest["metadata"]["html_retained"] is False

    registry = DictionarySourceRegistry(tmp_path / "artifacts")
    entry = await registry.lookup("local_ldoce", "run")

    assert entry.found is True
    assert entry.entry is not None
    assert entry.entry.senses[0].definitions[0].translations[0].model_dump() == {
        "text": "跑",
        "language": "zh",
    }


@pytest.mark.asyncio
async def test_legacy_sqlite_structured_compiler_filters_ldoce_audio_icons(
    tmp_path: Path,
) -> None:
    source_db = tmp_path / "legacy-ldoce.db"
    _write_legacy_dictionary_db(
        source_db,
        entries=[
            ("humanity", _ldoce_audio_icon_html()),
        ],
    )

    result = LegacySQLiteStructuredArtifactCompiler(
        source_db_path=source_db,
        output_root=tmp_path / "artifacts",
        source_id="local_ldoce",
        parser="ldoce",
        include_html=False,
    ).compile(words=["humanity"], include_resources=False)

    assert result.entry_count == 1
    assert result.structured_entry_count == 1

    registry = DictionarySourceRegistry(tmp_path / "artifacts")
    entry = await registry.lookup("local_ldoce", "humanity")

    assert entry.found is True
    assert entry.entry is not None
    assert all(asset.original_path != "img/spkr_r.png" for asset in entry.entry.assets)
    assert all(asset.original_path != "img/spkr_g.png" for asset in entry.entry.assets)
    assert [
        (asset.original_path, asset.role)
        for asset in entry.entry.assets
        if asset.type == "audio"
    ] == [
        ("hwd/bre/4/humanity0205.mp3", "pronunciation"),
        ("exa/bre/0/p008-001823562.mp3", "example"),
    ]


@pytest.mark.asyncio
async def test_legacy_sqlite_structured_compiler_keeps_unparsed_rows_as_fallback(
    tmp_path: Path,
) -> None:
    source_db = tmp_path / "legacy-fallback.db"
    _write_legacy_dictionary_db(
        source_db,
        entries=[
            ("testdebug", "<html><body><p>debug fixture</p></body></html>"),
        ],
    )

    result = LegacySQLiteStructuredArtifactCompiler(
        source_db_path=source_db,
        output_root=tmp_path / "artifacts",
        source_id="local_collins",
        parser="collins",
    ).compile(words=["testdebug"], include_resources=False)

    assert result.entry_count == 1
    assert result.structured_entry_count == 1
    assert result.import_error_count == 0

    registry = DictionarySourceRegistry(tmp_path / "artifacts")
    entry = await registry.lookup("local_collins", "testdebug")
    html = await registry.lookup_html("local_collins", "testdebug")

    assert entry.found is True
    assert entry.entry is not None
    assert entry.entry.metadata["parser_fallback"] is True
    assert html.found is True
    assert "debug fixture" in (html.html or "")


@pytest.mark.asyncio
async def test_runtime_artifact_export_strips_audit_payload_but_keeps_lookup(
    tmp_path: Path,
) -> None:
    source_db = tmp_path / "legacy-collins.db"
    _write_legacy_dictionary_db(
        source_db,
        entries=[
            ("run", _collins_html()),
        ],
    )
    result = LegacySQLiteStructuredArtifactCompiler(
        source_db_path=source_db,
        output_root=tmp_path / "artifacts",
        source_id="local_collins",
        parser="collins",
    ).compile(words=["run"], include_resources=True)

    runtime_result = export_runtime_artifact(
        source_dir=result.output_dir,
        output_root=tmp_path / "runtime-artifacts",
        resource_policy="referenced",
    )

    assert runtime_result.entry_count == 1
    assert runtime_result.removed_html_rows == 1
    assert runtime_result.stripped_coverage_rows == 1
    assert runtime_result.stripped_supplement_rows == 1
    assert runtime_result.resource_count == 2

    manifest = json.loads(runtime_result.manifest_path.read_text(encoding="utf-8"))
    assert manifest["capabilities"] == ["entry", "assets"]
    assert manifest["metadata"]["runtime_profile"] == "lean"
    assert manifest["metadata"]["html_retained"] is False
    assert manifest["metadata"]["coverage_retained"] is False
    assert manifest["metadata"]["semantic_supplement"] is False

    registry = DictionarySourceRegistry(tmp_path / "runtime-artifacts")
    entry = await registry.lookup("local_collins", "run")
    resource = await registry.lookup_resource("local_collins", "img/speaker.png")
    audio_resource = await registry.lookup_resource("local_collins", "sound/run.mp3")

    assert entry.found is True
    assert entry.coverage is None
    assert entry.entry is not None
    assert "html_semantic_supplement" not in entry.entry.metadata
    assert any(asset.original_path == "img/speaker.png" for asset in entry.entry.assets)
    assert any(asset.original_path == "sound/run.mp3" for asset in entry.entry.assets)
    assert resource.found is True
    assert resource.content == b"png"
    assert audio_resource.found is True
    assert audio_resource.content == b"mp3"
    with pytest.raises(DictionarySourceCapabilityError):
        await registry.lookup_html("local_collins", "run")


@pytest.mark.asyncio
async def test_runtime_artifact_export_rewrites_structured_audio_refs(
    tmp_path: Path,
) -> None:
    source_db = tmp_path / "legacy-ldoce.db"
    _write_legacy_dictionary_db(
        source_db,
        entries=[
            ("humanity", _ldoce_audio_icon_html()),
        ],
    )
    with sqlite3.connect(source_db) as conn:
        conn.executemany(
            "INSERT INTO resources (path, content) VALUES (?, ?)",
            [
                ("hwd/bre/4/humanity0205.mp3", b"headword-audio"),
                ("exa/bre/0/p008-001823562.mp3", b"example-audio"),
            ],
        )
    result = LegacySQLiteStructuredArtifactCompiler(
        source_db_path=source_db,
        output_root=tmp_path / "artifacts",
        source_id="local_ldoce",
        display_name="Local LDOCE",
        parser="ldoce",
    ).compile(words=["humanity"], include_resources=True)

    export_runtime_artifact(
        source_dir=result.output_dir,
        output_root=tmp_path / "runtime-artifacts",
        resource_policy="referenced",
    )

    registry = DictionarySourceRegistry(tmp_path / "runtime-artifacts")
    lookup = await registry.lookup("local_ldoce", "humanity")

    assert lookup.found is True
    assert lookup.entry is not None
    assert lookup.entry.pronunciations[0].audio is not None
    assert lookup.entry.pronunciations[0].audio.api_url == (
        "/api/dictionary/sources/local_ldoce/assets/hwd/bre/4/humanity0205.mp3"
    )
    assert lookup.entry.audio[0].api_url == (
        "/api/dictionary/sources/local_ldoce/assets/hwd/bre/4/humanity0205.mp3"
    )
    assert lookup.entry.senses[0].examples[0].audio is not None
    assert lookup.entry.senses[0].examples[0].audio.api_url == (
        "/api/dictionary/sources/local_ldoce/assets/exa/bre/0/p008-001823562.mp3"
    )


def _write_legacy_dictionary_db(
    path: Path,
    entries: list[tuple[str, str | bytes]] | None = None,
) -> None:
    conn = sqlite3.connect(path)
    conn.execute(
        """
        CREATE TABLE entries (
          word TEXT NOT NULL,
          word_lower TEXT NOT NULL,
          definition BLOB NOT NULL,
          PRIMARY KEY(word)
        )
        """
    )
    conn.execute("CREATE INDEX idx_word_lower ON entries(word_lower)")
    conn.execute(
        """
        CREATE TABLE resources (
          path TEXT NOT NULL PRIMARY KEY,
          content BLOB NOT NULL
        )
        """
    )
    for word, definition in entries or [
        ("run", b"<div><span class='def'>move quickly</span></div>"),
        ("work", b"<div><span class='def'>do a job</span></div>"),
    ]:
        conn.execute(
            "INSERT INTO entries (word, word_lower, definition) VALUES (?, ?, ?)",
            (word, word.lower(), definition),
        )
    conn.execute(
        "INSERT INTO resources (path, content) VALUES (?, ?)",
        ("\\img\\speaker.png", b"png"),
    )
    conn.execute(
        "INSERT INTO resources (path, content) VALUES (?, ?)",
        ("sound/run.mp3", b"mp3"),
    )
    conn.commit()
    conn.close()


def _collins_html() -> str:
    return """
    <html><body>
      <div class="word_entry">
        <span class="word_key">run</span>
      </div>
      <div class="collins_content">
        <div class="collins_en_cn example">
          <div class="caption">
            <span class="num">1</span>
            <span class="st">verb</span>
            <span class="def_en">to move quickly on foot</span>
            <span class="def_cn"><span class="chinese-text">跑</span></span>
          </div>
          <ul>
            <li>
              <p>I run every day.</p>
              <p><span class="chinese-text">我每天跑。</span></p>
            </li>
          </ul>
        </div>
        <span class="collocation">run a test</span>
        <img src="/dict/resource?path=img/speaker.png" alt="speaker">
        <a href="/dict/resource?path=sound/run.mp3" title="pronunciation">audio</a>
        <a href="entry://running">running</a>
      </div>
    </body></html>
    """


def _ldoce_html() -> str:
    return """
    <html><body>
      <span class="entry">
        <span class="entryhead">
          <span class="hwd">run</span>
          <span class="pos">verb</span>
        </span>
        <span class="sense">
          <span class="sensenum">1</span>
          <span class="def"><en>to move quickly on foot</en><tran>跑</tran></span>
          <span class="example">
            <exaen>Run fast.</exaen>
            <example>快跑。</example>
          </span>
        </span>
      </span>
    </body></html>
    """


def _ldoce_audio_icon_html() -> str:
    return """
    <html><body>
      <span class="entry">
        <span class="entryhead">
          <span class="hwd">humanity</span>
          <span class="pos">noun</span>
          <span class="pron">hjuːˈmænəti</span>
          <a href="sound://hwd/bre/4/humanity0205.mp3">
            <img src="img/spkr_r.png">
          </a>
        </span>
        <span class="sense">
          <span class="sensenum">1</span>
          <span class="def"><en>people in general</en><tran>人类</tran></span>
          <span class="example">
            <exaen>
              <a href="sound://exa/bre/0/p008-001823562.mp3">
                <img src="img/spkr_g.png">
              </a>
              crimes against humanity
            </exaen>
            <example>反人类罪</example>
          </span>
        </span>
      </span>
    </body></html>
    """
