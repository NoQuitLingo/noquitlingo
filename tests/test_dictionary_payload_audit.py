from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

from noquitlingo_dictionary.artifacts.payload_audit import audit_artifact_payloads
from noquitlingo_dictionary.artifacts.schema import initialize_artifact_schema
from noquitlingo_dictionary.artifacts.serialization import dump_entry_payload_json
from noquitlingo_dictionary.schemas.entry import DictionaryEntry


def _write_payload_audit_fixture(root: Path) -> None:
    source_id = "free_wiktextract_en"
    source_dir = root / source_id
    source_dir.mkdir(parents=True)
    manifest = {
        "source_id": source_id,
        "display_name": "Wiktextract Fixture",
        "kind": "free",
        "format": "fixture",
        "artifact_version": 1,
        "artifact_file": "dictionary.db",
        "compiler_version": "test",
        "parser_version": "test",
        "entry_count": 2,
        "capabilities": ["entry"],
        "metadata": {"entry_schema_version": "entry.v2"},
        "license": {"name": "Fixture", "redistributable": True},
    }
    (source_dir / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

    entries = [
        DictionaryEntry(
            source_id=source_id,
            word="take",
            headword="take",
            senses=[
                {
                    "part_of_speech": "verb",
                    "definitions": [{"text": "to get into your possession"}],
                    "examples": [{"text": "Take the book from the shelf."}],
                    "related_terms": [{"term": "get", "relation": "synonym"}],
                }
            ],
            definitions=[{"text": "to get into your possession"}],
            examples=[{"text": "Take the book from the shelf."}],
            related_terms=[{"term": "get", "relation": "synonym"}],
            tags=["English lemmas"],
        ),
        DictionaryEntry(
            source_id=source_id,
            word="go",
            headword="go",
            definitions=[{"text": "to move from one place to another"}],
        ),
    ]

    conn = sqlite3.connect(source_dir / "dictionary.db")
    initialize_artifact_schema(conn)
    for entry_id, entry in enumerate(entries, start=1):
        payload = dump_entry_payload_json(entry)
        conn.execute(
            """
            INSERT INTO entries
            (id, word, word_lower, entry_key, redirect_to, source_record_hash, source_ref)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                entry_id,
                entry.word,
                entry.word.lower(),
                entry.headword,
                None,
                f"hash-{entry.word}",
                f"fixture:{entry.word}",
            ),
        )
        conn.execute(
            """
            INSERT INTO lookup_keys (key, key_lower, entry_id, relation)
            VALUES (?, ?, ?, ?)
            """,
            (entry.word, entry.word.lower(), entry_id, "exact"),
        )
        conn.execute(
            """
            INSERT INTO materialized_entries
            (entry_id, payload_json, payload_size_bytes, schema_version,
             compiler_version, source_record_hash, coverage_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                entry_id,
                payload,
                len(payload),
                "entry.v2",
                "test",
                f"hash-{entry.word}",
                None,
                datetime.now(timezone.utc).isoformat(),
            ),
        )
    conn.commit()
    conn.close()


def test_dictionary_payload_audit_reports_field_sizes_and_duplicate_hints(
    tmp_path: Path,
) -> None:
    _write_payload_audit_fixture(tmp_path)

    report = audit_artifact_payloads(
        artifact_dir=tmp_path,
        source="free_wiktextract_en",
        words=["take", "missing"],
        top=1,
        warn_payload_bytes=100,
        max_payload_bytes=120,
    )

    source = report["sources"]["free_wiktextract_en"]
    take = source["requested_words"][0]
    missing = source["requested_words"][1]
    largest = source["largest_payloads"][0]
    duplicate_by_field = {
        item["field"]: item for item in take["potential_duplicate_fields"]
    }

    assert source["payload_summary"]["materialized_entry_count"] == 2
    assert source["payload_summary"]["largest_word"] == "take"
    assert source["payload_summary"]["warning_payload_count"] >= 1
    assert largest["word"] == "take"
    assert take["found"] is True
    assert missing == {"word": "missing", "found": False}
    assert take["entry_counts"]["senses"] == 1
    assert take["top_level_field_sizes"][0]["size_bytes"] > 0
    assert duplicate_by_field["definitions"]["overlap_count"] == 1
    assert duplicate_by_field["examples"]["overlap_count"] == 1
    assert duplicate_by_field["related_terms"]["overlap_count"] == 1


def test_dictionary_payload_audit_collects_policy_failures(tmp_path: Path) -> None:
    _write_payload_audit_fixture(tmp_path)

    report = audit_artifact_payloads(
        artifact_dir=tmp_path,
        source="free_wiktextract_en",
        top=1,
        warn_payload_bytes=0,
        max_payload_bytes=1,
    )

    assert report["payload_size_failed"] is True
    assert report["payload_size_failures"] == [
        {
            "source_id": "free_wiktextract_en",
            "type": "max_payload_size_exceeded",
            "max_payload_size_bytes": report["sources"]["free_wiktextract_en"][
                "payload_summary"
            ]["max_payload_size_bytes"],
            "max_payload_bytes": 1,
            "largest_word": "take",
        }
    ]
