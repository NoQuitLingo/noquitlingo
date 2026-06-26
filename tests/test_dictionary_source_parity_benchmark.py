from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from types import SimpleNamespace

import pytest

from lumoralingo_dictionary.compilers.ecdict import ECDICTCompiler
from lumoralingo_dictionary.compilers.wiktextract import WiktextractCompiler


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
async def test_source_parity_benchmark_detects_unmapped_wiktextract_relations(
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
            html_from_artifact=False,
        )
    )

    failures = report["sources"]["free_wiktextract_en"]["parity_failures"]
    failed_metrics = {failure["metric"] for failure in failures}
    assert report["parity_failed"] is True
    assert "relation_terms" in failed_metrics
    assert "relation_terms.meronym" in failed_metrics
