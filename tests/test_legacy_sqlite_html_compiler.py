from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest

from lumoralingo_dictionary.artifacts import DictionarySourceRegistry
from lumoralingo_dictionary.compilers.legacy_sqlite import (
    LegacySQLiteHtmlArtifactCompiler,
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
    assert result.resource_count == 1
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

    resource = await registry.lookup_resource(
        "local_legacy_collins", "img/speaker.png"
    )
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


def _write_legacy_dictionary_db(path: Path) -> None:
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
    conn.execute(
        "INSERT INTO entries (word, word_lower, definition) VALUES (?, ?, ?)",
        (
            "run",
            "run",
            b"<div><span class='def'>move quickly</span></div>",
        ),
    )
    conn.execute(
        "INSERT INTO entries (word, word_lower, definition) VALUES (?, ?, ?)",
        (
            "work",
            "work",
            b"<div><span class='def'>do a job</span></div>",
        ),
    )
    conn.execute(
        "INSERT INTO resources (path, content) VALUES (?, ?)",
        ("\\img\\speaker.png", b"png"),
    )
    conn.commit()
    conn.close()
