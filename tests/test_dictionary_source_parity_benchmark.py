from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from types import SimpleNamespace

import pytest

from lumoralingo_dictionary.compilers.ecdict import ECDICTCompiler
from lumoralingo_dictionary.compilers.wiktextract import WiktextractCompiler
from lumoralingo_dictionary.schemas.entry import DictionaryEntry


def _write_ecdict_source(path: Path) -> None:
    conn = sqlite3.connect(path)
    conn.execute(
        """
        CREATE TABLE stardict (
            id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL UNIQUE,
            word VARCHAR(64) COLLATE NOCASE NOT NULL UNIQUE,
            sw VARCHAR(64) COLLATE NOCASE NOT NULL,
            phonetic VARCHAR(64),
            definition TEXT,
            translation TEXT,
            pos VARCHAR(16),
            collins INTEGER DEFAULT(0),
            oxford INTEGER DEFAULT(0),
            tag VARCHAR(64),
            bnc INTEGER DEFAULT(NULL),
            frq INTEGER DEFAULT(NULL),
            exchange TEXT,
            detail TEXT,
            audio TEXT
        )
        """
    )
    conn.execute("CREATE INDEX sd_1 ON stardict (word collate nocase)")
    conn.executemany(
        """
        INSERT INTO stardict
        (id, word, sw, phonetic, definition, translation, pos, collins, oxford,
         tag, bnc, frq, exchange, detail, audio)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        [
            (
                1,
                "run",
                "run",
                "run",
                "n. running act\nv. move fast",
                "run-cn",
                "n:15/v:85",
                5,
                1,
                "core verb",
                208,
                202,
                "p:ran/i:running/3:runs",
                None,
                "",
            ),
            (
                2,
                "work",
                "work",
                "",
                "n. activity",
                "work-cn",
                "n:90",
                4,
                1,
                "core",
                110,
                100,
                "s:works",
                None,
                "",
            ),
        ],
    )
    conn.commit()
    conn.close()


def test_source_parity_treats_joint_missing_word_as_passed():
    from scripts.benchmark_dictionary_source_parity import _compare_word

    report = _compare_word(
        source_id="local_fixture",
        word="nonexistentwordzz",
        runtime_found=False,
        runtime_entry=None,
        snapshot=None,
    )

    assert report["passed"] is True
    assert report["failures"] == []


def test_source_parity_flags_runtime_hit_without_source_snapshot():
    from scripts.benchmark_dictionary_source_parity import _compare_word

    report = _compare_word(
        source_id="local_fixture",
        word="unexpected",
        runtime_found=True,
        runtime_entry=DictionaryEntry(
            source_id="local_fixture",
            word="unexpected",
            headword="unexpected",
        ),
        snapshot=None,
    )

    assert report["passed"] is False
    assert report["failures"][0]["type"] == "runtime_entry_found_without_source"


def test_source_parity_allows_redirect_snapshot_without_runtime_entry():
    from scripts.benchmark_dictionary_source_parity import _compare_word

    report = _compare_word(
        source_id="local_fixture",
        word="close",
        runtime_found=False,
        runtime_entry=None,
        snapshot={
            "source_found": True,
            "source_counts": {"definitions": 0},
            "metadata": {"redirect_to": "close_1"},
        },
    )

    assert report["passed"] is True
    assert report["failures"] == []


@pytest.mark.asyncio
async def test_source_parity_benchmark_passes_for_ecdict(tmp_path: Path):
    from scripts.benchmark_dictionary_source_parity import run_benchmark

    source_db = tmp_path / "stardict.db"
    artifact_dir = tmp_path / "artifacts"
    _write_ecdict_source(source_db)
    ECDICTCompiler(
        source_db_path=source_db,
        output_root=artifact_dir,
        source_id="free_ecdict",
    ).compile()

    report = await run_benchmark(
        SimpleNamespace(
            artifact_dir=artifact_dir,
            source="free_ecdict",
            word=["run", "work"],
            sample_size=2,
            seed=1,
            ecdict_source_db=source_db,
            wiktextract_jsonl=None,
            translation_lang_code=None,
            max_jsonl_records=None,
            html_from_artifact=False,
        )
    )

    source_report = report["sources"]["free_ecdict"]
    assert report["parity_failed"] is False
    assert source_report["parity_score"] == 1.0
    assert source_report["failed_required_metric_count"] == 0
    assert [item["word"] for item in source_report["words"]] == ["run", "work"]


@pytest.mark.asyncio
async def test_source_parity_benchmark_passes_for_wiktextract_links_and_relations(
    tmp_path: Path,
):
    from scripts.benchmark_dictionary_source_parity import run_benchmark

    jsonl = tmp_path / "wiktextract.jsonl"
    artifact_dir = tmp_path / "artifacts"
    records = [
        {
            "word": "humanities",
            "lang_code": "en",
            "pos": "noun",
            "senses": [
                {
                    "glosses": ["Academic disciplines studying human culture."],
                    "examples": [
                        {
                            "text": "Humanities include history.",
                            "bold_text_offsets": [[20, 27]],
                        }
                    ],
                    "form_of": [{"word": "humanity"}],
                    "alt_of": [{"word": "the humanities"}],
                    "meronyms": [
                        {"word": "history"},
                        {"word": "philosophy"},
                    ],
                }
            ],
        }
    ]
    jsonl.write_text(
        "\n".join(json.dumps(record) for record in records),
        encoding="utf-8",
    )
    WiktextractCompiler(
        jsonl_path=jsonl,
        output_root=artifact_dir,
        source_id="free_wiktextract_en",
    ).compile()

    report = await run_benchmark(
        SimpleNamespace(
            artifact_dir=artifact_dir,
            source="free_wiktextract_en",
            word=["humanities"],
            sample_size=1,
            seed=1,
            ecdict_source_db=None,
            wiktextract_jsonl=jsonl,
            translation_lang_code=None,
            max_jsonl_records=None,
            jsonl_full_scan=False,
            html_from_artifact=False,
        )
    )

    word_report = report["sources"]["free_wiktextract_en"]["words"][0]
    metrics = {metric["name"]: metric for metric in word_report["metrics"]}
    assert report["parity_failed"] is False
    assert metrics["relation_terms.meronym"]["runtime_count"] == 2
    assert metrics["form_of_links"]["runtime_count"] == 1
    assert metrics["alt_of_links"]["runtime_count"] == 1
    assert metrics["examples_with_offsets"]["runtime_count"] == 1
