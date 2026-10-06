from __future__ import annotations

import json
from pathlib import Path

import pytest

from lumoralingo_dictionary.artifacts import DictionarySourceRegistry
from lumoralingo_dictionary.artifacts.payload_audit import audit_artifact_payloads
from lumoralingo_dictionary.compilers.wiktextract import (
    WiktextractCompiler,
    wiktextract_records_to_entry,
)


def _write_wiktextract_jsonl(path: Path) -> None:
    records = [
        {
            "word": "run",
            "lang": "English",
            "lang_code": "en",
            "pos": "verb",
            "forms": [
                {"form": "runs", "tags": ["present", "singular", "third-person"]},
                {"form": "running", "tags": ["participle", "present"]},
            ],
            "sounds": [
                {"ipa": "/rʌn/", "tags": ["General-American"]},
                {
                    "audio": "En-us-run.ogg",
                    "mp3_url": "https://example.test/run.mp3",
                    "tags": ["General-American"],
                },
            ],
            "senses": [
                {
                    "glosses": ["To move swiftly.", "To move on foot quickly."],
                    "examples": [{"text": "Run, and you might catch the train."}],
                    "tags": ["intransitive"],
                    "categories": ["English terms with usage examples"],
                    "synonyms": [{"word": "sprint"}],
                }
            ],
            "translations": [
                {"lang_code": "cmn", "word": "跑", "sense": "move swiftly"},
                {"lang_code": "fr", "word": "courir", "sense": "move swiftly"},
            ],
            "synonyms": [{"word": "operate"}],
            "derived": [{"word": "run off"}],
        },
        {
            "word": "run",
            "lang": "English",
            "lang_code": "en",
            "pos": "noun",
            "forms": [{"form": "runs", "tags": ["plural"]}],
            "senses": [
                {
                    "glosses": ["Act or instance of running."],
                    "examples": [{"text": "I just got back from a run."}],
                }
            ],
            "translations": [{"lang_code": "cmn", "word": "跑步"}],
        },
        {
            "word": "run",
            "lang": "Dutch",
            "lang_code": "nl",
            "pos": "verb",
            "senses": [{"glosses": ["Dutch run"]}],
        },
        {
            "word": "beautiful",
            "lang": "English",
            "lang_code": "en",
            "pos": "adj",
            "forms": [{"form": "more beautiful", "tags": ["comparative"]}],
            "senses": [{"glosses": ["Possessing beauty."]}],
        },
    ]
    path.write_text(
        "\n".join(json.dumps(record, ensure_ascii=False) for record in records),
        encoding="utf-8",
    )


def test_wiktextract_records_to_entry_aggregates_pos_and_filters_translations():
    records = [
        {
            "word": "run",
            "lang_code": "en",
            "pos": "verb",
            "forms": [{"form": "running", "tags": ["participle"]}],
            "sounds": [{"ipa": "/rʌn/"}, {"mp3_url": "https://example.test/run.mp3"}],
            "senses": [
                {
                    "glosses": ["To move swiftly."],
                    "examples": [
                        {
                            "text": "Run fast.",
                            "bold_text_offsets": [[0, 3]],
                        }
                    ],
                    "form_of": [{"word": "running"}],
                    "alt_of": [{"word": "runne"}],
                    "tags": ["intransitive"],
                    "categories": ["English terms with usage examples"],
                    "synonyms": [{"word": "sprint"}],
                    "meronyms": [{"word": "stride"}],
                }
            ],
            "categories": ["English verbs"],
            "topics": ["motion"],
            "translations": [
                {"lang_code": "cmn", "word": "跑"},
                {"lang_code": "fr", "word": "courir"},
            ],
        },
        {
            "word": "run",
            "lang_code": "en",
            "pos": "noun",
            "senses": [{"glosses": ["Act of running."]}],
        },
    ]

    entry = wiktextract_records_to_entry(
        records,
        source_id="free_wiktextract_en",
        translation_lang_codes=("cmn",),
    )

    assert entry.word == "run"
    assert {sense.part_of_speech for sense in entry.senses} == {"verb", "noun"}
    assert entry.definitions == []
    assert entry.examples == []
    assert [
        definition.text for sense in entry.senses for definition in sense.definitions
    ] == [
        "To move swiftly.",
        "Act of running.",
    ]
    assert [t.model_dump() for t in entry.translations] == [
        {"text": "跑", "language": "zh"}
    ]
    assert entry.forms[0].form == "running"
    assert entry.pronunciations[0].value == "/rʌn/"
    assert entry.audio[0].api_url == "https://example.test/run.mp3"
    assert entry.tags == ["motion"]
    assert "intransitive" in entry.senses[0].labels
    assert "English verbs" not in entry.tags
    assert "English terms with usage examples" not in entry.senses[0].tags
    assert entry.senses[0].metadata["wiktextract_category_count"] == 1
    assert entry.senses[0].related_terms[0].term == "sprint"
    assert {term.relation for term in entry.senses[0].related_terms} >= {
        "synonym",
        "meronym",
    }
    assert {link.relation for link in entry.links} == {"form_of", "alt_of"}
    assert entry.senses[0].examples[0].metadata["bold_text_offsets"] == [[0, 3]]


def test_wiktextract_compiler_default_display_name_is_short(tmp_path: Path):
    jsonl = tmp_path / "wiktextract.jsonl"
    output_root = tmp_path / "artifacts"
    _write_wiktextract_jsonl(jsonl)

    result = WiktextractCompiler(
        jsonl_path=jsonl,
        output_root=output_root,
    ).compile(limit_entries=1)

    manifest = json.loads(result.manifest_path.read_text(encoding="utf-8"))
    assert manifest["display_name"] == "Wiktextract"


@pytest.mark.asyncio
async def test_wiktextract_coverage_counts_deduped_materialized_values(tmp_path: Path):
    jsonl = tmp_path / "wiktextract.jsonl"
    output_root = tmp_path / "artifacts"
    duplicate_records = [
        {
            "word": "repeat",
            "lang_code": "en",
            "pos": "verb",
            "forms": [
                {"form": "repeats", "tags": ["present"]},
                {"form": "repeats", "tags": ["present"]},
            ],
            "sounds": [
                {
                    "ipa": "/repeat/",
                    "mp3_url": "https://example.test/repeat.mp3",
                    "tags": ["US"],
                },
                {
                    "ipa": "/repeat/",
                    "mp3_url": "https://example.test/repeat.mp3",
                    "tags": ["US"],
                },
            ],
            "categories": ["English verbs", "English verbs"],
            "topics": ["speech", "speech"],
            "senses": [
                {
                    "glosses": ["To say again."],
                    "examples": [{"text": "Please repeat the word."}],
                    "tags": ["transitive", "transitive"],
                    "categories": ["English terms with usage examples"],
                    "synonyms": [{"word": "echo"}, {"word": "echo"}],
                }
            ],
            "translations": [
                {"lang_code": "cmn", "word": "repeat-cn"},
                {"lang_code": "cmn", "word": "repeat-cn"},
                {"lang_code": "fr", "word": "repeter"},
            ],
            "synonyms": [{"word": "echo"}, {"word": "echo"}],
        }
    ]
    jsonl.write_text(
        "\n".join(json.dumps(record) for record in duplicate_records),
        encoding="utf-8",
    )

    WiktextractCompiler(
        jsonl_path=jsonl,
        output_root=output_root,
        source_id="free_wiktextract_en",
        translation_lang_codes=("cmn",),
    ).compile()

    registry = DictionarySourceRegistry(output_root)
    hit = await registry.lookup("free_wiktextract_en", "repeat")

    assert hit.coverage is not None
    metrics = {metric["name"]: metric for metric in hit.coverage["metrics"]}
    assert all(metric["passed"] for metric in metrics.values())
    assert metrics["forms"]["source_count"] == 1
    assert metrics["sounds"]["source_count"] == 1
    assert metrics["audio"]["source_count"] == 1
    assert metrics["translations"]["source_count"] == 1
    assert metrics["related_derived_terms"]["source_count"] == 1
    assert metrics["tags_topics"]["source_count"] == 2
    assert metrics["tags_topics"]["entry_count"] == 2
    assert "source_total=3" in hit.coverage["exclusions"]["translations_total"]
    assert "selected_raw=2" in hit.coverage["exclusions"]["translations_total"]
    assert "selected_deduped=1" in hit.coverage["exclusions"]["translations_total"]
    assert "unselected_raw=1" in hit.coverage["exclusions"]["translations_total"]
    assert "source_total=3" in hit.coverage["exclusions"]["categories_total"]


@pytest.mark.asyncio
async def test_wiktextract_compiler_writes_compact_sense_first_payload(
    tmp_path: Path,
):
    jsonl = tmp_path / "wiktextract.jsonl"
    output_root = tmp_path / "artifacts"
    records = [
        {
            "word": "water",
            "lang_code": "en",
            "pos": "noun",
            "categories": ["English terms with usage examples"] * 10,
            "synonyms": [{"word": "H2O"}],
            "senses": [
                {
                    "glosses": ["A transparent liquid."],
                    "examples": [{"text": "Drink water."}],
                    "categories": ["English uncountable nouns"] * 5,
                    "synonyms": [{"word": "H2O"}],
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
        output_root=output_root,
        source_id="free_wiktextract_en",
    ).compile()

    registry = DictionarySourceRegistry(output_root)
    hit = await registry.lookup("free_wiktextract_en", "water")
    report = audit_artifact_payloads(
        artifact_dir=output_root,
        source="free_wiktextract_en",
        words=["water"],
    )
    word_report = report["sources"]["free_wiktextract_en"]["requested_words"][0]

    assert hit.entry is not None
    assert hit.entry.senses[0].definitions[0].text == "A transparent liquid."
    assert hit.entry.senses[0].examples[0].text == "Drink water."
    assert hit.entry.senses[0].related_terms[0].term == "H2O"
    assert hit.entry.definitions == []
    assert hit.entry.examples == []
    assert hit.entry.related_terms == []
    assert hit.entry.tags == []
    assert hit.entry.metadata["omitted_duplicate_top_level_related_term_count"] == 1
    assert word_report["potential_duplicate_fields"] == []
    assert word_report["entry_counts"].get("definitions", 0) == 0
    assert word_report["entry_counts"].get("examples", 0) == 0


@pytest.mark.asyncio
async def test_wiktextract_compiler_writes_grouped_artifact(tmp_path: Path):
    jsonl = tmp_path / "wiktextract.jsonl"
    output_root = tmp_path / "artifacts"
    _write_wiktextract_jsonl(jsonl)
    progress_events = []

    result = WiktextractCompiler(
        jsonl_path=jsonl,
        output_root=output_root,
        source_id="free_wiktextract_en",
        translation_lang_codes=("cmn",),
        batch_size=1,
    ).compile(progress_every=1, progress_callback=progress_events.append)

    registry = DictionarySourceRegistry(output_root)
    hit = await registry.lookup("free_wiktextract_en", "run")
    alias = await registry.lookup("free_wiktextract_en", "running")
    beautiful = await registry.lookup("free_wiktextract_en", "beautiful")
    miss = await registry.lookup("free_wiktextract_en", "missing")

    assert result.entry_count == 2
    assert result.source_record_count == 4
    assert result.skipped_record_count == 1
    assert result.import_error_count == 0
    assert result.records_per_second >= 0
    assert progress_events
    assert hit.found is True
    assert hit.entry is not None
    assert len(hit.entry.senses) == 2
    assert hit.entry.definitions == []
    assert hit.entry.examples == []
    assert [t.model_dump() for t in hit.entry.translations] == [
        {"text": "跑", "language": "zh"},
        {"text": "跑步", "language": "zh"},
    ]
    assert hit.coverage is not None
    assert all(metric["passed"] for metric in hit.coverage["metrics"])
    assert alias.found is True
    assert alias.entry is not None
    assert alias.entry.headword == "run"
    assert beautiful.found is True
    assert beautiful.entry is not None
    assert beautiful.entry.senses[0].definitions[0].text == "Possessing beauty."
    assert miss.found is False


@pytest.mark.asyncio
async def test_wiktextract_compiler_supports_word_subset(tmp_path: Path):
    jsonl = tmp_path / "wiktextract.jsonl"
    output_root = tmp_path / "artifacts"
    _write_wiktextract_jsonl(jsonl)

    result = WiktextractCompiler(
        jsonl_path=jsonl,
        output_root=output_root,
        source_id="free_wiktextract_en",
    ).compile(words=["beautiful"])

    registry = DictionarySourceRegistry(output_root)
    run = await registry.lookup("free_wiktextract_en", "run")
    beautiful = await registry.lookup("free_wiktextract_en", "beautiful")

    assert result.entry_count == 1
    assert run.found is False
    assert beautiful.found is True


def test_wiktextract_compiler_word_subset_stops_after_target_group(
    tmp_path: Path,
) -> None:
    jsonl = tmp_path / "wiktextract.jsonl"
    output_root = tmp_path / "artifacts"
    records = [
        {
            "word": "target",
            "lang_code": "en",
            "pos": "noun",
            "senses": [{"glosses": ["A selected word."]}],
        },
        {
            "word": "after",
            "lang_code": "en",
            "pos": "noun",
            "senses": [{"glosses": ["A word after the target."]}],
        },
        {
            "word": "tail",
            "lang_code": "en",
            "pos": "noun",
            "senses": [{"glosses": ["A tail record."]}],
        },
    ]
    jsonl.write_text(
        "\n".join(json.dumps(record) for record in records),
        encoding="utf-8",
    )

    result = WiktextractCompiler(
        jsonl_path=jsonl,
        output_root=output_root,
        source_id="free_wiktextract_en",
    ).compile(words=["target"])

    assert result.entry_count == 1
    assert result.source_record_count == 2
