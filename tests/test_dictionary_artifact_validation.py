from __future__ import annotations

import pytest

from noquitlingo_dictionary.artifacts.validation import (
    HTML_SEMANTIC_SUPPLEMENT_KEY,
    build_html_coverage_report,
    build_html_semantic_supplement,
    build_html_text_completeness_report,
    count_html_semantic_elements,
)
from noquitlingo_dictionary.benchmarking import (
    build_benchmark_corpus_diversity_report,
    get_benchmark_corpus,
    get_benchmark_words,
    summarize_samples,
)
from noquitlingo_dictionary.schemas.entry import (
    DictionaryAssetRef,
    DictionaryEntry,
    DictionaryLink,
)


@pytest.mark.parametrize(
    "url",
    [
        "https://upload.wikimedia.org/wikipedia/commons/a/ab/En-us-run.ogg",
        "http://audio.example.test/run.mp3",
        "//audio.example.test/run.mp3",
        "https://audio.example.test/assets/run.mp3",
    ],
)
def test_resource_validation_excludes_external_audio_provenance(url):
    from scripts.validate_dictionary_artifact import _entry_resource_refs

    payload = {
        "pronunciations": [
            {"audio": {"original_path": "En-us-run.ogg", "api_url": url}}
        ],
        # An external sibling must not hide a separate missing local resource.
        "assets": [{"original_path": "img/missing.png"}],
    }

    assert _entry_resource_refs(payload) == {"img/missing.png": "original_path"}


@pytest.mark.parametrize(
    "url",
    [
        "/api/dictionary/sources/local_fixture/assets/audio/run.mp3",
        "https://backend.example.test/api/dictionary/sources/local_fixture/assets/audio/run.mp3",
        "/dict/resource?path=audio%2Frun.mp3",
        "https://backend.example.test/dict/resource?path=audio%2Frun.mp3",
        "sound://audio/run.mp3",
    ],
)
def test_resource_validation_keeps_local_audio_references(url):
    from scripts.validate_dictionary_artifact import _entry_resource_refs

    assert _entry_resource_refs(
        {"audio": {"original_path": "audio/run.mp3", "api_url": url}}
    ) == {"audio/run.mp3": "api_url"}


def test_resource_validation_keeps_unresolved_original_path():
    from scripts.validate_dictionary_artifact import _entry_resource_refs

    assert _entry_resource_refs(
        {"audio": {"original_path": "audio/missing.mp3", "api_url": ""}}
    ) == {"audio/missing.mp3": "original_path"}


def test_full_resource_validation_bounds_memory_and_checks_the_last_payload(tmp_path):
    import json
    import sqlite3
    import tracemalloc

    from scripts.validate_dictionary_artifact import _validate_source_resource_integrity

    db = tmp_path / "large-payloads.db"
    with sqlite3.connect(db) as conn:
        conn.executescript(
            "CREATE TABLE entries (id INTEGER PRIMARY KEY, word TEXT);"
            "CREATE TABLE materialized_entries (entry_id INTEGER PRIMARY KEY, payload_json BLOB);"
            "CREATE TABLE resources (path TEXT);"
        )
        for index in range(24):
            payload = {"definitions": [{"text": "x" * (256 * 1024)}]}
            if index == 23:
                payload["assets"] = [{"original_path": "missing-last.png"}]
            conn.execute("INSERT INTO entries VALUES (?,?)", (index + 1, str(index)))
            conn.execute(
                "INSERT INTO materialized_entries VALUES (?,?)",
                (index + 1, json.dumps(payload).encode()),
            )
    tracemalloc.start()
    try:
        report = _validate_source_resource_integrity(
            db_path=db, source_id="fixture", words=[], scope="all"
        )
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert report["checked_entries"] == 24
    assert report["resource_failure_count"] == 1
    assert report["failures"][0]["word"] == "23"
    assert report["failures"][0]["path"] == "missing-last.png"
    # Six MiB of input must be checked without retaining the whole payload table.
    assert peak < 3 * 1024**2


def test_html_coverage_report_flags_suspected_definition_loss():
    html = """
    <html><body>
      <span class="def">first definition</span>
      <span class="def">second definition</span>
      <span class="example">example sentence</span>
    </body></html>
    """
    entry = DictionaryEntry(
        source_id="free_fixture",
        word="run",
        headword="run",
        definitions=[{"text": "first definition"}],
    )

    report = build_html_coverage_report(
        source_id="free_fixture",
        word="run",
        html=html,
        entry=entry,
    )

    by_name = {metric.name: metric for metric in report.metrics}
    assert by_name["definitions"].source_count == 2
    assert by_name["definitions"].entry_count == 1
    assert by_name["definitions"].passed is False
    assert report.passed is False


def test_html_coverage_report_allows_explicit_source_exclusions():
    report = build_html_coverage_report(
        source_id="free_fixture",
        word="run",
        html="<a href='xref'>see also</a>",
        entry=DictionaryEntry(source_id="free_fixture", word="run", headword="run"),
        exclusions={"related_cross_reference_links": "fixture excludes xrefs"},
    )

    by_name = {metric.name: metric for metric in report.metrics}
    assert by_name["related_cross_reference_links"].passed is True
    assert by_name["related_cross_reference_links"].reason == "fixture excludes xrefs"


def test_html_semantic_supplement_counts_as_structured_coverage():
    html = """
    <html><body>
      <span class="def">first definition</span>
      <span class="def">second definition</span>
      <span class="example">example sentence</span>
      <a href="sound://audio/run.mp3"></a>
      <a href="entry://running">running</a>
    </body></html>
    """
    entry = DictionaryEntry(
        source_id="local_fixture",
        word="run",
        headword="run",
        definitions=[{"text": "first definition"}],
    )

    supplement = build_html_semantic_supplement(html=html, entry=entry)
    assert supplement is not None

    enriched = entry.model_copy(deep=True)
    enriched.metadata[HTML_SEMANTIC_SUPPLEMENT_KEY] = supplement
    report = build_html_coverage_report(
        source_id="local_fixture",
        word="run",
        html=html,
        entry=enriched,
    )

    assert report.passed is True
    assert supplement["counts"]["definitions"] == 2
    assert supplement["items"]["audio_links"][0]["attrs"]["href"].startswith("sound://")


def test_html_coverage_counts_structured_assets_and_links():
    html = """
    <html><body>
      <img src="img/diagram.png" alt="diagram">
      <a href="sound://audio/run.mp3">audio</a>
      <a href="entry://running">running</a>
    </body></html>
    """
    entry = DictionaryEntry(
        source_id="local_fixture",
        word="run",
        headword="run",
        assets=[
            DictionaryAssetRef(
                type="image",
                role="illustration",
                original_path="img/diagram.png",
                api_url="/api/dictionary/sources/local_fixture/assets/img/diagram.png",
                media_type="image/png",
                caption="diagram",
            ),
            DictionaryAssetRef(
                type="audio",
                role="pronunciation",
                original_path="audio/run.mp3",
                api_url="/api/dictionary/sources/local_fixture/assets/audio/run.mp3",
                media_type="audio/mpeg",
                caption="audio",
            ),
        ],
        links=[
            DictionaryLink(
                type="cross_reference",
                label="running",
                target="running",
                href="entry://running",
            )
        ],
    )

    report = build_html_coverage_report(
        source_id="local_fixture",
        word="run",
        html=html,
        entry=entry,
    )

    by_name = {metric.name: metric for metric in report.metrics}
    assert by_name["audio_links"].source_count == 1
    assert by_name["audio_links"].entry_count == 1
    assert by_name["image_assets"].source_count == 1
    assert by_name["image_assets"].entry_count == 1
    assert by_name["related_cross_reference_links"].source_count == 1
    assert by_name["related_cross_reference_links"].entry_count == 1
    assert report.passed is True


def test_html_coverage_does_not_treat_collins_redirect_as_olcc_definition():
    html = """
    <div class="tab_content">
      <div class="collins_en_cn">
        <div class="caption">
          <span class="num">1</span>
          <span class="text_gray">->see: </span>
          <b class="text_blue"><a class="explain" href="entry://quick#quickly">quick</a></b>;
        </div>
      </div>
    </div>
    """

    counts = count_html_semantic_elements(html)

    assert counts["definitions"] == 0
    assert counts["related_cross_reference_links"] == 1


def test_html_text_completeness_report_flags_extraction_loss():
    report = build_html_text_completeness_report(
        source_html="<p>first definition</p><p>second definition</p>",
        extracted_html="<p>first definition</p>",
        threshold=0.85,
    )

    assert report["source_text_length"] > report["extracted_text_length"]
    assert report["retained_text_ratio"] < 0.85
    assert report["passed"] is False
    assert report["suspicious_empty_entry"] is False


def test_html_coverage_report_includes_text_completeness_metadata():
    report = build_html_coverage_report(
        source_id="local_fixture",
        word="run",
        html="<p>first definition</p><p>second definition</p>",
        extracted_html="<p>first definition</p>",
        entry=DictionaryEntry(source_id="local_fixture", word="run", headword="run"),
    )

    completeness = report.metadata["html_text_completeness"]

    assert completeness["source_text_hash"] != completeness["extracted_text_hash"]
    assert completeness["passed"] is False


def test_dictionary_benchmark_corpus_contains_required_diverse_words():
    report = build_benchmark_corpus_diversity_report(
        list(get_benchmark_corpus().sources["collins"].batch_words)
    )

    assert report["passed"] is True
    assert report["word_count"] >= 70
    assert report["missing_categories"] == []
    assert report["categories"]["high_frequency_complex_verbs"]["passed"] is True
    assert report["categories"]["homograph_cases"]["passed"] is True
    assert report["categories"]["case_variants"]["present_words"] == ["Hello", "RUN"]


def test_parser_coverage_word_profile_is_diverse():
    words = list(get_benchmark_words("parser-coverage"))
    report = build_benchmark_corpus_diversity_report(words)

    assert "put up with" in words
    assert "children" in words
    assert report["passed"] is True


def test_parser_stress_500_word_profile_is_broad_and_stable():
    words = list(get_benchmark_words("parser-stress-500"))
    report = build_benchmark_corpus_diversity_report(words)

    assert len(words) == 500
    assert len(set(words)) == 500
    assert "come up with" in words
    assert "look forward to" in words
    assert "state-of-the-art" in words
    assert "can't" in words
    assert "ran" in words
    assert "women" in words
    assert "dove" in words
    assert "invalid" in words
    assert "qwertyuiopasdf" in words
    assert report["passed"] is True


def test_dictionary_benchmark_corpus_diversity_flags_narrow_word_lists():
    report = build_benchmark_corpus_diversity_report(["run", "missing"])

    assert report["passed"] is False
    assert "short_simple_words" in report["missing_categories"]
    assert "hello" in report["missing_words"]
    assert report["categories"]["misses"]["passed"] is False


def test_dictionary_benchmark_summary_reports_p99():
    summary = summarize_samples([1.0, 2.0, 3.0, 4.0, 5.0])

    assert summary["p99_ms"] == 5.0


def test_completeness_failures_require_public_entry_capability():
    from scripts.validate_dictionary_artifact import collect_completeness_failures

    failures = collect_completeness_failures(
        {
            "sources": {
                "free_html": {
                    "kind": "free",
                    "capabilities": ["html"],
                    "words": [],
                }
            }
        }
    )

    failure_types = {item["type"] for item in failures}
    assert "public_entry_capability_missing" in failure_types
    assert "public_html_capability_not_allowed" in failure_types


def test_completeness_failures_require_coverage_for_entry_hits():
    from scripts.validate_dictionary_artifact import collect_completeness_failures

    failures = collect_completeness_failures(
        {
            "sources": {
                "free_ecdict": {
                    "kind": "free",
                    "capabilities": ["entry"],
                    "words": [
                        {
                            "word": "run",
                            "found": True,
                            "entry_found": True,
                            "has_entry": True,
                            "coverage": None,
                        }
                    ],
                }
            }
        }
    )

    assert failures == [
        {
            "source_id": "free_ecdict",
            "word": "run",
            "type": "entry_coverage_missing",
        }
    ]


def test_completeness_allows_redirect_html_without_entry_payload():
    from scripts.validate_dictionary_artifact import collect_completeness_failures

    failures = collect_completeness_failures(
        {
            "sources": {
                "local_mdx": {
                    "kind": "local",
                    "capabilities": ["entry", "html"],
                    "words": [
                        {
                            "word": "close",
                            "found": True,
                            "entry_found": False,
                            "has_entry": False,
                            "html_found": True,
                            "html_coverage": {
                                "source_kind": "html",
                                "metrics": [],
                                "metadata": {
                                    "html_text_completeness": {
                                        "passed": True,
                                        "suspicious_empty_entry": False,
                                    }
                                },
                            },
                        }
                    ],
                }
            }
        }
    )

    assert failures == []


def test_completeness_failures_require_exclusion_reasons():
    from scripts.validate_dictionary_artifact import collect_completeness_failures

    failures = collect_completeness_failures(
        {
            "sources": {
                "local_html": {
                    "kind": "local",
                    "capabilities": ["html"],
                    "words": [
                        {
                            "word": "run",
                            "found": True,
                            "html_found": True,
                            "html_coverage": {
                                "metrics": [
                                    {
                                        "name": "definitions",
                                        "source_count": 2,
                                        "entry_count": 0,
                                        "threshold": 1.0,
                                        "passed": True,
                                    }
                                ]
                            },
                        }
                    ],
                }
            }
        }
    )

    assert failures == [
        {
            "source_id": "local_html",
            "word": "run",
            "coverage": "html_coverage",
            "metric": "definitions",
            "type": "coverage_exclusion_reason_missing",
            "source_count": 2,
            "entry_count": 0,
        }
    ]


def test_completeness_failures_require_html_text_completeness_metadata():
    from scripts.validate_dictionary_artifact import collect_completeness_failures

    failures = collect_completeness_failures(
        {
            "sources": {
                "local_html": {
                    "kind": "local",
                    "capabilities": ["html"],
                    "words": [
                        {
                            "word": "run",
                            "found": True,
                            "html_found": True,
                            "html_coverage": {
                                "source_kind": "html",
                                "metrics": [],
                            },
                        }
                    ],
                }
            }
        }
    )

    assert failures == [
        {
            "source_id": "local_html",
            "word": "run",
            "coverage": "html_coverage",
            "type": "html_text_completeness_missing",
        }
    ]


def test_completeness_failures_flag_low_html_text_retention():
    from scripts.validate_dictionary_artifact import collect_completeness_failures

    failures = collect_completeness_failures(
        {
            "sources": {
                "local_html": {
                    "kind": "local",
                    "capabilities": ["html"],
                    "words": [
                        {
                            "word": "run",
                            "found": True,
                            "html_found": True,
                            "html_coverage": {
                                "source_kind": "html",
                                "metrics": [],
                                "metadata": {
                                    "html_text_completeness": {
                                        "passed": False,
                                        "suspicious_empty_entry": False,
                                        "retained_text_ratio": 0.5,
                                        "threshold": 0.85,
                                        "source_text_length": 100,
                                        "extracted_text_length": 50,
                                    }
                                },
                            },
                        }
                    ],
                }
            }
        }
    )

    assert failures == [
        {
            "source_id": "local_html",
            "word": "run",
            "coverage": "html_coverage",
            "type": "html_text_retained_ratio_below_threshold",
            "retained_text_ratio": 0.5,
            "threshold": 0.85,
            "source_text_length": 100,
            "extracted_text_length": 50,
        }
    ]
