# Dictionary Query Performance Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Reduce cold local LDOCE structured-query latency by removing repeated DOM-wide scans while preserving parsed output completeness.

**Architecture:** Keep the current `BeautifulSoup`-based parser and the same response models, but replace the hottest repeated CSS-selector traversals with one-time popup indexing and narrower `find()` / `find_all()` traversal in the LDOCE parser. Verify the change with local fail-first performance tests, existing parser tests, and the dictionary benchmark script.

**Tech Stack:** Python 3.12, BeautifulSoup with `lxml`, `pytest`, FastAPI local benchmark script, existing `lumoralingo_dictionary` parsers/runtime.

---

### Task 1: Add Local Performance Regression Tests

**Files:**
- Create: `tests/test_dictionary_parser_performance_local.py`
- Reuse: `tests/fixtures/ldoce_go.html`
- Reuse: `tests/fixtures/ldoce_take.html`

**Step 1: Write the failing test**

Add env-gated local performance tests that force a cold parse for large LDOCE fixtures and assert a target below the current multi-second baseline.

**Step 2: Run test to verify it fails**

Run: `set RUN_LOCAL_DICTIONARY_PERF=1 && uv run pytest tests/test_dictionary_parser_performance_local.py::test_ldoce_go_cold_parse_stays_under_threshold -v`

Expected: FAIL because the current parser exceeds the threshold.

**Step 3: Write minimal implementation**

Only the local performance tests and shared helpers needed to measure cold parse time.

**Step 4: Run test to verify it passes**

Re-run the explicit test once the parser optimization is complete.

### Task 2: Add Complex-Word Completeness Coverage

**Files:**
- Modify: `tests/test_ldoce_parser.py`

**Step 1: Write the failing test**

Add focused regression assertions for large entries such as `go` so popup-heavy fields remain present after the refactor.

**Step 2: Run test to verify it fails**

Run the targeted test first so the expected coverage is locked before the parser change.

**Step 3: Write minimal implementation**

Only add the assertions needed to preserve current behavior.

**Step 4: Run test to verify it passes**

Run the targeted parser test.

### Task 3: Optimize LDOCE Popup Lookup

**Files:**
- Modify: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/parsers/ldoce.py`

**Step 1: Write the failing test**

Use Task 1's local performance test as the red phase.

**Step 2: Run test to verify it fails**

Confirm the cold parse threshold still fails.

**Step 3: Write minimal implementation**

Build popup lookup data once per entry and pass the resolved popup nodes into the extended-data extractors instead of rescanning the popup container each time.

**Step 4: Run tests to verify it passes**

Run targeted parser correctness tests plus the local performance test.

### Task 4: Optimize LDOCE Hot Selectors

**Files:**
- Modify: `packages/python/lumoralingo_dictionary/src/lumoralingo_dictionary/parsers/ldoce.py`

**Step 1: Write the failing test**

Keep the same local performance test red until the threshold is satisfied.

**Step 2: Run test to verify it fails**

Confirm current timing is still above target after only popup indexing if needed.

**Step 3: Write minimal implementation**

Replace the most expensive `select()` / `select_one()` usage in entry, senses, phrasal-verb, and popup extraction paths with narrower `find()` / `find_all()` traversal that preserves the current extraction semantics.

**Step 4: Run tests to verify it passes**

Run targeted correctness tests and local performance tests.

### Task 5: Full Verification

**Files:**
- Reuse: `scripts/benchmark_dictionary.py`
- Reuse: `tests/test_ldoce_parser.py`
- Reuse: `tests/test_dictionary_benchmark_integrity.py`

**Step 1: Run parser correctness tests**

Run: `uv run pytest tests/test_ldoce_parser.py tests/test_dictionary_benchmark_integrity.py -v`

**Step 2: Run local performance tests**

Run: `set RUN_LOCAL_DICTIONARY_PERF=1 && uv run pytest tests/test_dictionary_parser_performance_local.py -v`

**Step 3: Run benchmark comparison**

Run:

- `uv run python scripts/benchmark_dictionary.py --source ldoce --layer parser --repeat 1 --top 5`
- `uv run python scripts/benchmark_dictionary.py --source ldoce --layer query --repeat 1 --top 5`
- `uv run python scripts/benchmark_dictionary.py --source ldoce --layer api --repeat 1 --top 5`

Expected: materially lower cold-path timings with hot-path behavior unchanged.
