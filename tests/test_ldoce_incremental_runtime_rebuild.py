from __future__ import annotations

import json
import os
import shutil
import sqlite3
from pathlib import Path

import pytest

from lumoralingo_dictionary.artifacts import (
    DictionarySourceRegistry,
    export_runtime_artifact,
)
from lumoralingo_dictionary.compilers.ldoce_incremental import (
    LDOCE_RUNTIME_PARSER_VERSION,
    rebuild_ldoce_runtime_artifact,
)
from lumoralingo_dictionary.compilers.legacy_sqlite import (
    LegacySQLiteStructuredArtifactCompiler,
)


@pytest.mark.asyncio
async def test_incremental_rebuild_matches_full_runtime_artifact(
    tmp_path: Path,
) -> None:
    source_db = tmp_path / "legacy-ldoce.db"
    _write_source_db(source_db)

    audit = LegacySQLiteStructuredArtifactCompiler(
        source_db_path=source_db,
        output_root=tmp_path / "audit",
        source_id="local_ldoce",
        display_name="Local LDOCE",
        parser="ldoce",
    ).compile(include_resources=True)
    audit_manifest = json.loads(audit.manifest_path.read_text(encoding="utf-8"))
    assert audit_manifest["parser_version"] == LDOCE_RUNTIME_PARSER_VERSION
    reference = export_runtime_artifact(
        source_dir=audit.output_dir,
        output_root=tmp_path / "reference",
        resource_policy="referenced",
    )

    base_artifact_dir = tmp_path / "base" / "local_ldoce"
    base_artifact_dir.parent.mkdir()
    shutil.copytree(reference.output_dir, base_artifact_dir)
    _make_contend_payload_stale(base_artifact_dir)

    result = rebuild_ldoce_runtime_artifact(
        source_db_path=source_db,
        base_artifact_dir=base_artifact_dir,
        output_root=tmp_path / "release",
        workers=2,
        build_revision="test-revision",
    )

    assert result.scanned_entry_count == 2
    assert result.changed_entry_count == 1
    assert result.redirect_count == 1
    assert result.resource_count == 2
    assert result.registry_path == tmp_path / "release" / "registry.json"

    manifest = json.loads(result.manifest_path.read_text(encoding="utf-8"))
    assert manifest["parser_version"] == LDOCE_RUNTIME_PARSER_VERSION
    assert manifest["metadata"]["incremental_rebuild"] == {
        "schema_version": "ldoce-runtime-incremental.v1",
        "build_mode": "full-differential-incremental",
        "base_parser_version": "ldoce.unlimited.v1",
        "build_revision": "test-revision",
        "scanned_entry_count": 2,
        "changed_entry_count": 1,
        "unchanged_entry_count": 1,
        "source_sha256": result.source_sha256,
        "base_artifact_sha256": result.base_artifact_sha256,
        "changed_payload_sha256": result.changed_payload_sha256,
        "generated_at": result.generated_at,
    }

    registry = DictionarySourceRegistry(tmp_path / "release", require_registry=True)
    lookup = await registry.lookup("local_ldoce", "contend")
    redirect = await registry.lookup("local_ldoce", "contending")
    resource = await registry.lookup_resource(
        "local_ldoce", "exa/bre/contend-example.mp3"
    )

    assert lookup.found is True
    assert lookup.entry is not None
    assert [example.text for example in lookup.entry.senses[0].examples] == [
        "Three armed groups are contending for power.",
        "The fictional team had another challenge to contend with.",
    ]
    assert lookup.entry.senses[0].examples[0].audio is not None
    assert lookup.entry.senses[0].examples[1].audio is None
    assert [phrase.phrase for phrase in lookup.entry.phrases] == [
        "contend with something"
    ]
    assert redirect.found is True
    assert redirect.entry == lookup.entry
    assert resource.found is True
    assert resource.content == b"example-audio"

    assert _runtime_rows(result.db_path) == _runtime_rows(reference.db_path)

    repeated = rebuild_ldoce_runtime_artifact(
        source_db_path=source_db,
        base_artifact_dir=result.output_dir,
        output_root=tmp_path / "repeated-release",
        workers=1,
        build_revision="test-revision",
    )
    assert repeated.scanned_entry_count == 2
    assert repeated.changed_entry_count == 0
    assert _runtime_rows(repeated.db_path) == _runtime_rows(result.db_path)


def test_incremental_rebuild_rejects_changed_source_before_publish(
    tmp_path: Path,
) -> None:
    source_db = tmp_path / "legacy-ldoce.db"
    _write_source_db(source_db)
    audit = LegacySQLiteStructuredArtifactCompiler(
        source_db_path=source_db,
        output_root=tmp_path / "audit",
        source_id="local_ldoce",
        parser="ldoce",
    ).compile(include_resources=True)
    base = export_runtime_artifact(
        source_dir=audit.output_dir,
        output_root=tmp_path / "base",
        resource_policy="referenced",
    )

    with sqlite3.connect(source_db) as conn:
        conn.execute(
            "UPDATE entries SET definition = definition || ? WHERE word = ?",
            ("<!-- changed -->", "steady"),
        )

    output_root = tmp_path / "release"
    with pytest.raises(ValueError, match="fingerprint differs"):
        rebuild_ldoce_runtime_artifact(
            source_db_path=source_db,
            base_artifact_dir=base.output_dir,
            output_root=output_root,
            workers=1,
        )

    assert not output_root.exists()


def test_incremental_rebuild_attests_source_timestamp_drift(tmp_path: Path) -> None:
    source_db = tmp_path / "legacy-ldoce.db"
    _write_source_db(source_db)
    audit = LegacySQLiteStructuredArtifactCompiler(
        source_db_path=source_db,
        output_root=tmp_path / "audit",
        source_id="local_ldoce",
        parser="ldoce",
    ).compile(include_resources=True)
    base = export_runtime_artifact(
        source_dir=audit.output_dir,
        output_root=tmp_path / "base",
        resource_policy="referenced",
    )
    old_source_hash = json.loads(
        base.manifest_path.read_text(encoding="utf-8")
    )["source_hash"]
    stat = source_db.stat()
    os.utime(
        source_db,
        ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000),
    )

    result = rebuild_ldoce_runtime_artifact(
        source_db_path=source_db,
        base_artifact_dir=base.output_dir,
        output_root=tmp_path / "release",
        workers=1,
        allow_source_timestamp_drift=True,
    )

    manifest = json.loads(result.manifest_path.read_text(encoding="utf-8"))
    drift = manifest["metadata"]["incremental_rebuild"][
        "source_fingerprint_drift"
    ]
    assert drift["base_source_hash"] == old_source_hash
    assert drift["current_source_hash"] == manifest["source_hash"]
    assert drift["attested_redirect_count"] == 1
    assert drift["attested_runtime_resource_count"] == 2
    assert drift["source_resource_count"] == 2


def _write_source_db(path: Path) -> None:
    with sqlite3.connect(path) as conn:
        conn.executescript(
            """
            CREATE TABLE entries (
              word TEXT NOT NULL PRIMARY KEY,
              word_lower TEXT NOT NULL,
              definition BLOB NOT NULL
            );
            CREATE INDEX idx_entries_word_lower ON entries(word_lower);
            CREATE TABLE resources (
              path TEXT NOT NULL PRIMARY KEY,
              content BLOB NOT NULL
            );
            """
        )
        conn.executemany(
            "INSERT INTO entries (word, word_lower, definition) VALUES (?, ?, ?)",
            [
                ("contend", "contend", _contend_html()),
                ("contending", "contending", "@@@LINK=contend"),
                ("steady", "steady", _steady_html()),
            ],
        )
        conn.executemany(
            "INSERT INTO resources (path, content) VALUES (?, ?)",
            [
                ("exa/bre/contend-example.mp3", b"example-audio"),
                ("hwd/bre/contend.mp3", b"headword-audio"),
            ],
        )


def _make_contend_payload_stale(artifact_dir: Path) -> None:
    db_path = artifact_dir / "dictionary.db"
    with sqlite3.connect(db_path) as conn:
        entry_id, payload = conn.execute(
            """
            SELECT entries.id, materialized_entries.payload_json
            FROM entries
            JOIN materialized_entries ON materialized_entries.entry_id = entries.id
            WHERE entries.word = 'contend'
            """
        ).fetchone()
        data = json.loads(payload)
        data["senses"][0]["examples"].append(data["senses"][0]["examples"][0])
        data["phrases"][0]["phrase"] = "contend withsomething"
        stale_payload = json.dumps(
            data,
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
        conn.execute(
            """
            UPDATE materialized_entries
            SET payload_json = ?, payload_size_bytes = ?
            WHERE entry_id = ?
            """,
            (stale_payload, len(stale_payload), entry_id),
        )

    manifest_path = artifact_dir / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["parser_version"] = "ldoce.unlimited.v1"
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")


def _runtime_rows(db_path: Path) -> dict[str, list[tuple]]:
    with sqlite3.connect(db_path) as conn:
        return {
            "entries": conn.execute(
                """
                SELECT id, word, word_lower, entry_key, redirect_to,
                       source_record_hash, source_ref
                FROM entries
                ORDER BY id
                """
            ).fetchall(),
            "lookup_keys": conn.execute(
                """
                SELECT key, key_lower, entry_id, relation
                FROM lookup_keys
                ORDER BY entry_id, relation, key_lower, key
                """
            ).fetchall(),
            "payloads": conn.execute(
                """
                SELECT entry_id, payload_json, payload_size_bytes,
                       schema_version, compiler_version, source_record_hash,
                       coverage_json
                FROM materialized_entries
                ORDER BY entry_id
                """
            ).fetchall(),
            "resources": conn.execute(
                """
                SELECT path, media_type, content, content_hash
                FROM resources
                ORDER BY path
                """
            ).fetchall(),
        }


def _contend_html() -> str:
    return """
    <span class="entry">
      <span class="entryhead">
        <span class="hwd">contend</span>
        <span class="pos">verb</span>
        <a href="sound://hwd/bre/contend.mp3"><img src="img/spkr_r.png"></a>
      </span>
      <span class="sense">
        <span class="def"><en>to compete in order to gain something</en></span>
        <span class="gramexa">
          <span class="propformprep">contend for</span>
          <span class="example">
            <exaen>
              <a href="sound://exa/bre/contend-example.mp3"><img src="img/spkr_g.png"></a>
              Three armed groups are contending for power.
            </exaen>
          </span>
        </span>
        <span class="example">
          <exaen>
            <a href="sound://exa/bre/missing-example.mp3"><img src="img/spkr_g.png"></a>
            The fictional team had another challenge to contend with.
          </exaen>
        </span>
      </span>
      <span class="phrvbentry">
        <span class="phrvbhwd">contend with <span class="object">something</span></span>
        <span class="sense">
          <span class="def"><en>to deal with something difficult</en></span>
        </span>
      </span>
    </span>
    """


def _steady_html() -> str:
    return """
    <span class="entry">
      <span class="entryhead">
        <span class="hwd">steady</span>
        <span class="pos">adjective</span>
      </span>
      <span class="sense">
        <span class="def"><en>continuing in the same way</en></span>
      </span>
    </span>
    """
