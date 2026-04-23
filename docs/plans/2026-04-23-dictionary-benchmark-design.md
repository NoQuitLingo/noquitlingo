# Dictionary Benchmark Design

## Goal

Add a comprehensive dictionary benchmark workflow focused on two concerns:

- completeness of structured query/parse results
- performance of local dictionary lookup and parsing paths

The immediate motivation is a real user-facing issue: clicking a word in the frontend can stall for several seconds. The benchmark should help identify whether the slowdown comes from parser cost, local query-service cost, cache behavior, or API-layer overhead.

## Scope

This design covers the local dictionary path only:

- `lumoralingo_dictionary.parsers.collins`
- `lumoralingo_dictionary.parsers.ldoce`
- `lumoralingo_dictionary.runtime.query.LocalDictionaryQueryService`
- local FastAPI dictionary routes (`/api/dictionary/collins/{word}`, `/api/dictionary/ldoce/{word}`)

Out of scope for this first version:

- remote dictionary-service benchmark as a separate target
- frontend rendering or browser interaction benchmark
- CI performance thresholds
- profiler/flamegraph integration

## Approach

Use a hybrid benchmark setup with one shared case corpus.

1. Integrity benchmark in `tests/`
2. Performance benchmark in `scripts/`

This keeps structural correctness in the normal test workflow while preserving flexible local performance analysis and report generation.

## Shared Benchmark Corpus

Introduce a shared benchmark corpus consumed by both integrity tests and performance scripts.

Planned contents:

- representative hand-picked words for both Collins and LDOCE
- larger batch word list for bulk scans and slow-word detection
- per-word metadata describing expected baseline structure
- parser-fixture word subset for parser-only benchmark runs

Word selection should cover four groups:

1. light entries
2. complex high-sense entries
3. edge-path entries such as redirects, case variants, and misses
4. larger batch corpus for broad scans

Initial representative words should include at least:

- `hello`
- `beautiful`
- `simmer`
- `work`
- `run`
- additional complex/common words such as `get`, `set`, `take`, `on`

The larger corpus should be easy to extend without rewriting the benchmark logic.

## Integrity Benchmark

Add integrity-focused benchmark tests under `tests/`.

Proposed files:

- `tests/dictionary_benchmark_cases.py`
- `tests/test_dictionary_benchmark_integrity.py`

These tests should validate that representative words still produce structurally useful results. They are not intended to duplicate detailed parser unit tests. Instead, they serve as a stable regression guard for optimization work.

Each case should express minimal expectations, such as:

- `found == True` for expected-present words
- valid headword or entry list presence
- minimum counts for senses/examples where applicable
- expected not-found behavior for negative cases
- no obviously broken outputs such as `found=True` with empty primary structures on important words

The integrity suite should also compute a compact structure snapshot for later comparison, including counts such as:

- entries
- senses
- examples
- phrasal verbs
- inflections

## Performance Benchmark

Add a script-driven benchmark for local analysis.

Proposed file:

- `scripts/benchmark_dictionary.py`

The script should benchmark three layers:

1. parser-only
2. local query service
3. local API route

### Parser Layer

Measure pure parse cost from HTML fixtures without backend lookup overhead.

Metrics:

- per-word elapsed samples
- p50 / p95 / max
- top slow words per source

### Local Query Layer

Measure `LocalDictionaryQueryService` performance against real local dictionary data.

Scenarios:

- cold lookup
- hot cached lookup
- repeated lookup distribution
- concurrent identical-word lookup to exercise inflight deduplication
- concurrent different-word lookup to approximate bulk interaction pressure

Metrics:

- per-word samples
- aggregated p50 / p95 / max
- cache speedup ratio
- slowest words by source

### API Layer

Measure local FastAPI route latency for dictionary endpoints to approximate the backend cost seen by frontend click-to-query flows.

This should stay thin and isolate backend response cost only, without frontend rendering.

Metrics:

- per-word route timing
- p50 / p95 / max
- top slow words

## Reporting

Performance benchmark output should include:

1. terminal summary for quick inspection
2. JSON report for later comparison and tooling

Terminal summary should show:

- parser/query/API p50/p95/max
- cold vs hot lookup comparison
- top slow words
- anomaly counts

JSON report should contain:

- run metadata
- layer/source/word timing samples
- aggregated statistics
- integrity summary where available
- slow-word rankings

## Command Entrypoints

Planned usage:

- `uv run pytest tests/test_dictionary_benchmark_integrity.py -v`
- `uv run python scripts/benchmark_dictionary.py`
- `uv run python scripts/benchmark_dictionary.py --source collins --layer parser`
- `uv run python scripts/benchmark_dictionary.py --top 20 --output-json tmp/dictionary-benchmark.json`

## Design Tradeoffs

### Why not use only pytest?

Pytest is a good fit for structural regression guards, but a weaker fit for exploratory local performance reporting across cold/hot/cache/concurrency scenarios and slow-word ranking.

### Why not use only scripts?

Scripts are good for analysis, but completeness guards belong in the normal test suite so parser/query optimizations do not silently drop important fields.

### Why not include remote microservice now?

The current problem is frontend click lag, and the first hypothesis should focus on local parsing and local query-service behavior. Remote benchmarking can be added later if needed without changing the core corpus model.

## Success Criteria

The first version is successful if it provides:

- a reusable shared benchmark corpus
- integrity regression coverage for representative words
- local performance measurement for parser, query, and API layers
- clear visibility into slow words and cache effects
- straightforward commands for repeated local comparison during optimization work
