# Dictionary Benchmark Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build a comprehensive local dictionary benchmark workflow that measures structured-result completeness and backend lookup/parse latency, with enough breadth to surface the slow words causing multi-second frontend click stalls.

**Architecture:** Keep one shared benchmark corpus in the shared Python dictionary package so both tests and scripts use the same word definitions and expectations. Put completeness regression checks in `pytest`, then add a standalone local benchmark script that measures parser-only, local query-service, and local API-route latency while explicitly forcing the API layer onto the local query path instead of the default remote mode.

**Tech Stack:** Python 3.11, `pytest`, `httpx` `ASGITransport`, FastAPI app routes, `lumoralingo_dictionary` parsers/runtime, standard-library `argparse`/`json`/`statistics`/`time`.

---

### Task 1: Add Shared Benchmark Corpus

**Files:**
- Create: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/benchmarking.py`
- Modify: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/__init__.py`
- Test: `tests/test_dictionary_benchmark_integrity.py`

**Step 1: Write the failing test**

Add a small import-and-shape test to `tests/test_dictionary_benchmark_integrity.py` that proves the shared corpus exists and includes both representative and batch cases.

```python
from lumoralingo_dictionary.benchmarking import get_benchmark_corpus


def test_dictionary_benchmark_corpus_contains_core_sources():
    corpus = get_benchmark_corpus()
    assert "collins" in corpus.sources
    assert "ldoce" in corpus.sources
    assert "run" in corpus.sources["collins"].representative_words
    assert len(corpus.sources["collins"].batch_words) >= 20
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_benchmark_integrity.py::test_dictionary_benchmark_corpus_contains_core_sources -v`

Expected: FAIL with `ModuleNotFoundError` or missing benchmark corpus API.

**Step 3: Write minimal implementation**

Create a small shared module with typed corpus definitions, grouped words, and per-source expectations.

```python
from dataclasses import dataclass


@dataclass(frozen=True)
class BenchmarkSourceCorpus:
    representative_words: tuple[str, ...]
    batch_words: tuple[str, ...]


def get_benchmark_corpus() -> BenchmarkCorpus:
    return BenchmarkCorpus(
        sources={
            "collins": BenchmarkSourceCorpus(...),
            "ldoce": BenchmarkSourceCorpus(...),
        }
    )
```

Use this task to lock in the initial multi-tier word set:

- light words such as `hello`, `beautiful`, `apple`
- complex words such as `run`, `work`, `get`, `set`, `take`, `on`
- edge words such as redirects, case variants, and misses
- a first batch list large enough to rank slow words meaningfully

Keep expectations minimal and structural, not parser-golden detailed.

**Step 4: Run test to verify it passes**

Run: `uv run pytest tests/test_dictionary_benchmark_integrity.py::test_dictionary_benchmark_corpus_contains_core_sources -v`

Expected: PASS.

**Step 5: Commit**

```bash
git add packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/benchmarking.py tests/test_dictionary_benchmark_integrity.py
git commit -m "test: add shared dictionary benchmark corpus"
```

### Task 2: Add Integrity Regression Benchmarks

**Files:**
- Modify: `tests/test_dictionary_benchmark_integrity.py`
- Reuse: `tests/fixtures/collins_*.html`
- Reuse: `tests/fixtures/ldoce_*.html`
- Reuse: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/benchmarking.py`

**Step 1: Write the failing test**

Add source-specific integrity tests that assert the representative fixture words still produce useful structures.

```python
def test_collins_integrity_case_run_has_senses_and_examples():
    result = parse_fixture("collins", "run")
    assert result.found is True
    assert result.entry is not None
    assert len(result.entry.senses) >= 3
    assert any(sense.examples for sense in result.entry.senses)


def test_ldoce_integrity_case_simmer_has_entries_and_phrasal_verbs():
    result = parse_fixture("ldoce", "simmer")
    assert result.found is True
    assert len(result.entries) >= 1
    assert any(entry.phrasal_verbs for entry in result.entries)
```

Also add one snapshot-style test that computes compact structure stats for each representative word and fails loudly on obviously broken states.

**Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/test_dictionary_benchmark_integrity.py -v`

Expected: FAIL until the helper functions and shared expectations exist.

**Step 3: Write minimal implementation**

Implement small fixture-loading helpers in the test file, then drive assertions from the shared corpus instead of hand-writing isolated one-off cases.

```python
def summarize_collins(result: CollinsWord) -> dict[str, int]:
    entry = result.entry
    return {
        "senses": len(entry.senses) if entry else 0,
        "examples": sum(len(s.examples) for s in entry.senses) if entry else 0,
        "phrasal_verbs": len(entry.phrasal_verbs) if entry else 0,
    }
```

Validate at least these conditions:

- expected fixture words are found
- not-found words remain not-found
- headword or entries exist when found
- important high-complexity words keep minimum sense/example coverage
- `found=True` never pairs with empty primary structures for critical cases

Do not overfit the benchmark to exact counts; use floor thresholds so parser improvements do not cause churn.

**Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/test_dictionary_benchmark_integrity.py -v`

Expected: PASS.

**Step 5: Commit**

```bash
git add tests/test_dictionary_benchmark_integrity.py
git commit -m "test: add dictionary integrity benchmark coverage"
```

### Task 3: Add Parser Benchmark Layer

**Files:**
- Create: `scripts/benchmark_dictionary.py`
- Reuse: `tests/fixtures/collins_*.html`
- Reuse: `tests/fixtures/ldoce_*.html`
- Reuse: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/benchmarking.py`
- Test: `tests/test_dictionary_benchmark_integrity.py`

**Step 1: Write the failing test**

Add a small unit-level test that exercises a reusable stats helper intended for the script so the summary math lands under test.

```python
from scripts.benchmark_dictionary import summarize_samples


def test_summarize_samples_reports_p50_p95_and_max():
    summary = summarize_samples([1.0, 2.0, 3.0, 4.0, 5.0])
    assert summary["count"] == 5
    assert summary["max_ms"] == 5.0
    assert summary["p95_ms"] >= summary["p50_ms"]
```

If importing directly from the script proves awkward, move shared stats helpers into `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/benchmarking.py` and test them there instead.

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_benchmark_integrity.py::test_summarize_samples_reports_p50_p95_and_max -v`

Expected: FAIL because the summary helper does not exist yet.

**Step 3: Write minimal implementation**

Create the benchmark script with parser-only support first.

The parser layer should:

- load representative and batch fixture HTML from `tests/fixtures`
- parse each word repeatedly using the source-specific parser
- collect elapsed milliseconds using `perf_counter`
- store raw samples and aggregated stats
- print a short terminal summary

```python
started = perf_counter()
result = collins_parser.parse(html, word)
elapsed_ms = (perf_counter() - started) * 1000
```

Add CLI arguments early, even if only parser works in this task:

- `--source collins|ldoce|all`
- `--layer parser|all`
- `--top N`
- `--output-json PATH`

**Step 4: Run tests and the parser benchmark**

Run: `uv run pytest tests/test_dictionary_benchmark_integrity.py::test_summarize_samples_reports_p50_p95_and_max -v`

Expected: PASS.

Run: `uv run python scripts/benchmark_dictionary.py --layer parser --top 10`

Expected: terminal output showing parser summaries and top slow words.

**Step 5: Commit**

```bash
git add scripts/benchmark_dictionary.py packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/benchmarking.py tests/test_dictionary_benchmark_integrity.py
git commit -m "feat: add parser dictionary benchmark"
```

### Task 4: Add Local Query-Service Benchmark Layer

**Files:**
- Modify: `scripts/benchmark_dictionary.py`
- Reuse: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/runtime/query.py`
- Reuse: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/factories.py`
- Reuse: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/runtime/backends.py`
- Test: `tests/test_dictionary_benchmark_integrity.py`

**Step 1: Write the failing test**

Add a small test around any new helper that detects local dictionary availability and skips query/API layers when `.db` files are absent.

```python
from scripts.benchmark_dictionary import detect_local_dictionary_sources


def test_detect_local_dictionary_sources_returns_empty_for_missing_base_dir(tmp_path):
    result = detect_local_dictionary_sources(tmp_path / "missing")
    assert result == {"collins": 0, "ldoce": 0}
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_benchmark_integrity.py::test_detect_local_dictionary_sources_returns_empty_for_missing_base_dir -v`

Expected: FAIL because the helper does not exist.

**Step 3: Write minimal implementation**

Extend the script to benchmark the local query-service layer using a locally constructed service instead of app settings.

Important implementation rule:

- do **not** rely on `app.services.dictionary.query_service.dictionary_query_service`, because the app default is remote mode
- build a local service explicitly with the shared factory and `resources/dictionaries`

Add two kinds of query scenarios:

1. cold lookups using a fresh service instance
2. hot lookups using a warmed service instance

Then add concurrency scenarios:

- repeated identical-word lookups to exercise inflight deduplication
- repeated different-word lookups to approximate multi-click pressure

```python
service = create_local_query_service(base_dir="resources/dictionaries")
await service.lookup_collins("run")
```

If no local `.db` files are detected, print a clear skip message and mark the layer as skipped in JSON instead of crashing.

**Step 4: Run tests and query benchmark**

Run: `uv run pytest tests/test_dictionary_benchmark_integrity.py::test_detect_local_dictionary_sources_returns_empty_for_missing_base_dir -v`

Expected: PASS.

Run: `uv run python scripts/benchmark_dictionary.py --layer query --top 10`

Expected: terminal output showing cold vs hot summaries, cache speedup, and slow words, or a clean skip if dictionaries are unavailable.

**Step 5: Commit**

```bash
git add scripts/benchmark_dictionary.py tests/test_dictionary_benchmark_integrity.py
git commit -m "feat: add local query dictionary benchmark"
```

### Task 5: Add Local API Benchmark Layer

**Files:**
- Modify: `scripts/benchmark_dictionary.py`
- Reuse: `app/main.py`
- Reuse: `app/api/routers/learning/dictionary.py`
- Reuse: `tests/conftest.py`
- Test: `tests/test_dictionary_benchmark_integrity.py`

**Step 1: Write the failing test**

Add a small test for a helper that builds an API benchmark client against the local ASGI app.

```python
from scripts.benchmark_dictionary import build_benchmark_client


@pytest.mark.asyncio
async def test_build_benchmark_client_returns_async_client():
    async with build_benchmark_client() as client:
        response = await client.get("/docs")
    assert response.status_code == 200
```

If this couples too much to script internals, move the helper beside the shared benchmark helpers and test there.

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_benchmark_integrity.py::test_build_benchmark_client_returns_async_client -v`

Expected: FAIL because the benchmark client helper does not exist.

**Step 3: Write minimal implementation**

Extend the script with an API layer that measures the local route cost seen by frontend dictionary clicks.

Critical rule for this task:

- patch `app.api.routers.learning.dictionary.dictionary_query_service` to a freshly built local query service before timing requests
- do not benchmark the default remote service path

Use `ASGITransport` with the existing FastAPI app so measurements stay local and deterministic.

```python
router.dictionary_query_service = create_local_query_service(base_dir="resources/dictionaries")

async with AsyncClient(
    transport=ASGITransport(app=app),
    base_url="http://benchmark",
) as client:
    response = await client.get(f"/api/dictionary/collins/{word}")
```

If dictionaries are unavailable, skip this layer cleanly the same way as the query layer.

**Step 4: Run tests and API benchmark**

Run: `uv run pytest tests/test_dictionary_benchmark_integrity.py::test_build_benchmark_client_returns_async_client -v`

Expected: PASS.

Run: `uv run python scripts/benchmark_dictionary.py --layer api --top 10`

Expected: terminal output showing API-route timings and slow words, or a clean skip when local dictionaries are missing.

**Step 5: Commit**

```bash
git add scripts/benchmark_dictionary.py tests/test_dictionary_benchmark_integrity.py
git commit -m "feat: add local api dictionary benchmark"
```

### Task 6: Finalize Reporting and Usage Documentation

**Files:**
- Modify: `scripts/benchmark_dictionary.py`
- Modify: `docs/playbooks/dictionary-maintenance.md`
- Modify: `docs/plans/2026-04-23-dictionary-benchmark-design.md`
- Test: `tests/test_dictionary_benchmark_integrity.py`

**Step 1: Write the failing test**

Add a small assertion around JSON report shape for the benchmark summary helper.

```python
def test_benchmark_report_contains_layers_sources_and_slowest_words():
    report = build_report_stub()
    assert "layers" in report
    assert "sources" in report
    assert "slowest_words" in report
```

**Step 2: Run test to verify it fails**

Run: `uv run pytest tests/test_dictionary_benchmark_integrity.py::test_benchmark_report_contains_layers_sources_and_slowest_words -v`

Expected: FAIL until report assembly is complete.

**Step 3: Write minimal implementation**

Finish the script so it produces:

- terminal summaries for parser/query/API layers
- p50/p95/max stats
- cold vs hot query comparison
- top slow words per source and layer
- JSON output with metadata, per-word samples, aggregated stats, skips, and anomalies

Document the workflow in `docs/playbooks/dictionary-maintenance.md`, including the exact commands:

- `uv run pytest tests/test_dictionary_benchmark_integrity.py -v`
- `uv run python scripts/benchmark_dictionary.py`
- `uv run python scripts/benchmark_dictionary.py --layer parser --source collins`
- `uv run python scripts/benchmark_dictionary.py --top 20 --output-json tmp/dictionary-benchmark.json`

Keep documentation explicit that query/API layers need local dictionary `.db` files under `resources/dictionaries`.

**Step 4: Run full verification**

Run: `uv run pytest tests/test_dictionary_benchmark_integrity.py -v`

Expected: PASS.

Run: `uv run python scripts/benchmark_dictionary.py --top 10 --output-json tmp/dictionary-benchmark.json`

Expected: summary output plus a JSON file with aggregated benchmark results.

Then use `@verification-before-completion` discipline and confirm the command outputs before claiming success.

**Step 5: Commit**

```bash
git add scripts/benchmark_dictionary.py docs/playbooks/dictionary-maintenance.md docs/plans/2026-04-23-dictionary-benchmark-design.md tests/test_dictionary_benchmark_integrity.py
git commit -m "docs: add dictionary benchmark workflow"
```

## Notes For Execution

- Follow `@test-driven-development` for each task: failing test first, minimal implementation second, verification third.
- Prefer standard-library timing and statistics utilities over new dependencies.
- Keep thresholds structural and loose enough to survive parser improvements.
- Keep the benchmark focused on local causes of frontend click latency.
- Do not introduce default CI performance gates in this iteration.
