from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from lumoralingo_dictionary.artifacts import DictionarySourceRegistry
from lumoralingo_dictionary.compilers.ecdict import (
    ECDICTRecord,
    ecdict_record_to_entry,
)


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
    conn.execute("CREATE INDEX stardict_3 ON stardict (sw, word collate nocase)")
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
                "rʌn",
                "n. the act of running\nv. move fast by using your feet",
                "n. 跑\nvi. 跑步",
                "n:15/v:85",
                5,
                1,
                "zk gk",
                208,
                202,
                "p:ran/i:running/d:run/3:runs/s:runs",
                None,
                "",
            ),
            (
                2,
                "give up",
                "giveup",
                "",
                "",
                "放弃, 停止",
                "",
                None,
                None,
                "",
                0,
                0,
                "",
                None,
                "",
            ),
        ],
    )
    conn.commit()
    conn.close()


def test_ecdict_record_to_entry_preserves_structured_fields():
    entry = ecdict_record_to_entry(
        ECDICTRecord(
            id=1,
            word="run",
            sw="run",
            phonetic="rʌn",
            definition="n. the act of running\nv. move fast by using your feet",
            translation="n. 跑\nvi. 跑步",
            pos="n:15/v:85",
            collins=5,
            oxford=1,
            tag="zk gk",
            bnc=208,
            frq=202,
            exchange="p:ran/i:running/d:run/3:runs/s:runs",
            detail=None,
            audio="",
        ),
        source_id="free_ecdict",
    )

    assert entry.source_id == "free_ecdict"
    assert entry.headword == "run"
    assert entry.pronunciations[0].value == "rʌn"
    assert entry.senses[0].part_of_speech == "noun"
    assert entry.senses[1].part_of_speech == "verb"
    assert entry.definitions[0].text == "the act of running"
    assert [t.model_dump() for t in entry.translations] == [
        {"text": "n. 跑", "language": "zh"},
        {"text": "vi. 跑步", "language": "zh"},
    ]
    assert {form.form for form in entry.forms} >= {"ran", "running", "runs"}
    assert entry.tags == ["zk", "gk"]
    assert entry.metadata["pos_weights"] == {"noun": 15, "verb": 85}


def test_ecdict_record_to_entry_strips_space_only_pos_prefixes():
    entry = ecdict_record_to_entry(
        ECDICTRecord(
            id=3,
            word="humanities",
            sw="humanities",
            definition=(
                "n studies intended to provide general knowledge and intellectual skills\n"
                "n the quality of being humane"
            ),
            translation="人文学科",
        ),
        source_id="free_ecdict",
    )

    assert [sense.part_of_speech for sense in entry.senses] == ["noun", "noun"]
    assert entry.senses[0].definitions[0].text == (
        "studies intended to provide general knowledge and intellectual skills"
    )
    assert entry.definitions[1].text == "the quality of being humane"


def test_ecdict_record_to_entry_does_not_strip_ambiguous_article_prefix():
    entry = ecdict_record_to_entry(
        ECDICTRecord(
            id=4,
            word="artist",
            sw="artist",
            definition="a person who creates art",
        ),
        source_id="free_ecdict",
    )

    assert entry.senses[0].part_of_speech is None
    assert entry.senses[0].definitions[0].text == "a person who creates art"


@pytest.mark.asyncio
async def test_ecdict_compiler_writes_materialized_artifact(tmp_path: Path):
    from lumoralingo_dictionary.compilers.ecdict import ECDICTCompiler

    source_db = tmp_path / "stardict.db"
    output_root = tmp_path / "artifacts"
    _write_ecdict_source(source_db)
    progress_events = []

    result = ECDICTCompiler(
        source_db_path=source_db,
        output_root=output_root,
        source_id="free_ecdict",
        batch_size=1,
    ).compile(progress_every=1, progress_callback=progress_events.append)

    registry = DictionarySourceRegistry(output_root)
    hit = await registry.lookup("free_ecdict", "run")
    alias = await registry.lookup("free_ecdict", "running")
    phrase = await registry.lookup("free_ecdict", "give up")
    miss = await registry.lookup("free_ecdict", "missing")

    assert result.entry_count == 2
    assert result.import_error_count == 0
    assert result.elapsed_seconds >= 0
    assert result.rows_per_second >= 0
    assert [event.entry_count for event in progress_events] == [1, 2]
    assert result.db_path.exists()
    assert result.manifest_path.exists()
    assert hit.found is True
    assert hit.entry is not None
    assert hit.entry.metadata["collins"] == 5
    assert hit.coverage is not None
    assert all(metric["passed"] for metric in hit.coverage["metrics"])
    assert alias.found is True
    assert alias.entry is not None
    assert alias.entry.headword == "run"
    assert phrase.found is True
    assert phrase.entry is not None
    assert [t.model_dump() for t in phrase.entry.translations] == [
        {"text": "放弃, 停止", "language": "zh"}
    ]
    assert miss.found is False


@pytest.mark.asyncio
async def test_ecdict_compiler_supports_word_subset(tmp_path: Path):
    from lumoralingo_dictionary.compilers.ecdict import ECDICTCompiler

    source_db = tmp_path / "stardict.db"
    output_root = tmp_path / "artifacts"
    _write_ecdict_source(source_db)

    result = ECDICTCompiler(
        source_db_path=source_db,
        output_root=output_root,
        source_id="free_ecdict",
    ).compile(words=["RUN", "missing"])

    registry = DictionarySourceRegistry(output_root)
    sources = await registry.list_sources()
    hit = await registry.lookup("free_ecdict", "run")
    missing_phrase = await registry.lookup("free_ecdict", "give up")

    assert result.entry_count == 1
    assert sources.items[0].entry_count == 1
    assert hit.found is True
    assert missing_phrase.found is False
