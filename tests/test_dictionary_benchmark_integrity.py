from pathlib import Path

import pytest
from scripts.benchmark_dictionary import (
    build_benchmark_client,
    build_benchmark_report,
    detect_local_dictionary_sources,
    ensure_repo_root_on_path,
)

from lumoralingo_dictionary.benchmarking import (
    BenchmarkIntegrityCase,
    get_benchmark_corpus,
    summarize_samples,
)
from lumoralingo_dictionary.parsers.collins import collins_parser
from lumoralingo_dictionary.parsers.ldoce import ldoce_parser


FIXTURES_DIR = Path(__file__).parent / "fixtures"


def _load_fixture(source: str, word: str) -> str:
    return (FIXTURES_DIR / f"{source}_{word}.html").read_text(encoding="utf-8")


def _parse_fixture(source: str, word: str):
    html = _load_fixture(source, word)
    if source == "collins":
        return collins_parser.parse(html, word)
    return ldoce_parser.parse(html, word)


def _summarize_result(source: str, word: str) -> dict[str, int | bool]:
    result = _parse_fixture(source, word)
    if source == "collins":
        entry = result.entry
        senses = len(entry.senses) if entry else 0
        examples = sum(len(sense.examples) for sense in entry.senses) if entry else 0
        phrasal_verbs = len(entry.phrasal_verbs) if entry else 0
        return {
            "found": result.found,
            "entries": 1 if entry else 0,
            "senses": senses,
            "examples": examples,
            "phrasal_verbs": phrasal_verbs,
        }

    entries = len(result.entries)
    senses = sum(len(entry.senses) for entry in result.entries)
    examples = sum(len(sense.examples) for entry in result.entries for sense in entry.senses)
    phrasal_verbs = sum(len(entry.phrasal_verbs) for entry in result.entries)
    return {
        "found": result.found,
        "entries": entries,
        "senses": senses,
        "examples": examples,
        "phrasal_verbs": phrasal_verbs,
    }


def _representative_cases(source: str) -> tuple[BenchmarkIntegrityCase, ...]:
    corpus = get_benchmark_corpus()
    return corpus.sources[source].representative_cases


def test_dictionary_benchmark_corpus_contains_core_sources():
    corpus = get_benchmark_corpus()

    assert "collins" in corpus.sources
    assert "ldoce" in corpus.sources
    assert "run" in corpus.sources["collins"].representative_words
    assert len(corpus.sources["collins"].batch_words) >= 20


def test_dictionary_benchmark_corpus_exposes_collins_integrity_cases():
    corpus = get_benchmark_corpus()

    run_case = corpus.sources["collins"].representative_cases_by_word["run"]

    assert run_case.min_senses >= 3
    assert run_case.min_examples >= 1


def test_dictionary_benchmark_corpus_exposes_ldoce_integrity_cases():
    corpus = get_benchmark_corpus()

    simmer_case = corpus.sources["ldoce"].representative_cases_by_word["simmer"]

    assert simmer_case.min_entries >= 1
    assert simmer_case.min_phrasal_verbs >= 1


@pytest.mark.parametrize("case", _representative_cases("collins"))
def test_collins_integrity_benchmark_cases_meet_minimum_structure(case: BenchmarkIntegrityCase):
    summary = _summarize_result("collins", case.word)

    assert summary["found"] is True
    assert summary["entries"] >= 1
    assert summary["senses"] >= case.min_senses
    assert summary["examples"] >= case.min_examples
    assert summary["phrasal_verbs"] >= case.min_phrasal_verbs


@pytest.mark.parametrize("case", _representative_cases("ldoce"))
def test_ldoce_integrity_benchmark_cases_meet_minimum_structure(case: BenchmarkIntegrityCase):
    summary = _summarize_result("ldoce", case.word)

    assert summary["found"] is True
    assert summary["entries"] >= case.min_entries
    assert summary["senses"] >= case.min_senses
    assert summary["examples"] >= case.min_examples
    assert summary["phrasal_verbs"] >= case.min_phrasal_verbs


def test_dictionary_integrity_benchmark_snapshot_has_no_empty_primary_structures():
    corpus = get_benchmark_corpus()

    for source, source_corpus in corpus.sources.items():
        for case in source_corpus.representative_cases:
            summary = _summarize_result(source, case.word)
            assert summary["found"] is True
            assert summary["entries"] >= 1
            assert summary["senses"] >= 1


def test_summarize_samples_reports_p50_p95_and_max():
    summary = summarize_samples([1.0, 2.0, 3.0, 4.0, 5.0])

    assert summary["count"] == 5
    assert summary["min_ms"] == 1.0
    assert summary["p50_ms"] == 3.0
    assert summary["p95_ms"] == 5.0
    assert summary["max_ms"] == 5.0


def test_dictionary_benchmark_corpus_exposes_parser_fixture_words():
    corpus = get_benchmark_corpus()

    assert corpus.sources["collins"].parser_fixture_words == (
        "hello",
        "beautiful",
        "simmer",
        "work",
        "run",
    )


def test_detect_local_dictionary_sources_returns_empty_for_missing_base_dir(tmp_path):
    result = detect_local_dictionary_sources(tmp_path / "missing")

    assert result == {"collins": 0, "ldoce": 0}


@pytest.mark.asyncio
async def test_build_benchmark_client_returns_async_client():
    async with build_benchmark_client() as client:
        response = await client.get("/docs")

    assert response.status_code == 200


def test_benchmark_report_contains_layers_sources_and_slowest_words():
    report = build_benchmark_report(
        requested={"layer": "all", "source": "all"},
        detected_sources={"collins": 1, "ldoce": 0},
        layers={
            "parser": {
                "collins": {
                    "slowest_words": [{"word": "run"}],
                }
            }
        },
    )

    assert "layers" in report
    assert "sources" in report
    assert report["layers"]["parser"]["collins"]["slowest_words"][0]["word"] == "run"


def test_ensure_repo_root_on_path_adds_repo_root(monkeypatch):
    import scripts.benchmark_dictionary as benchmark_script

    repo_root = str(benchmark_script.REPO_ROOT)
    monkeypatch.setattr(
        benchmark_script.sys,
        "path",
        [path for path in benchmark_script.sys.path if path != repo_root],
    )

    ensure_repo_root_on_path()

    assert repo_root in benchmark_script.sys.path
