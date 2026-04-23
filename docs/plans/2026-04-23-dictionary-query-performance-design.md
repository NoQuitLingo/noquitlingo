# Dictionary Query Performance Design

## Goal

Reduce local structured dictionary lookup latency without changing response schemas or dropping parsed content.

The benchmark work already showed that raw local lookup is fast, while full structured LDOCE parsing dominates cold-path latency for complex words such as `go`, `take`, `make`, `run`, and `work`.

## Root Cause

Current measurements isolate the slow path to the LDOCE parser rather than the SQLite lookup layer.

- Raw `SQLiteDictionaryBackend.lookup_html()` is typically single-digit milliseconds even for very large entries.
- Cold `LocalDictionaryQueryService.lookup_ldoce()` remains in the multi-second range for complex words.
- Profiling shows most time spent inside BeautifulSoup CSS selector traversal rather than HTML decoding or database access.

The heaviest hotspots are:

- repeated popup button scans in `_find_popup_content()`
- repeated `select()` and `select_one()` scans across large entry subtrees
- popup thesaurus/collocation extraction that repeatedly walks the same DOM

## Recommended Approach

Use a minimal-risk parser refactor focused on traversal cost, not behavior changes.

1. Build popup-content lookup once per entry instead of rescanning the popup container for each extended section.
2. Replace the hottest CSS-selector calls with equivalent `find()` / `find_all()` / local-child traversal where semantics stay identical.
3. Keep the same output models and extraction scope so query completeness stays unchanged.

## Alternatives Considered

### 1. Cache-first improvements only

Pros:

- very small code change
- good for repeated identical queries

Cons:

- does not materially improve first lookup for a new word
- does not address the actual hot path shown by profiling

### 2. Large parser rewrite with XPath or a different HTML engine

Pros:

- potentially larger long-term speedup

Cons:

- much higher regression risk
- larger test surface and longer review cycle

### 3. Recommended: surgical LDOCE hot-path refactor

Pros:

- directly targets measured bottlenecks
- preserves existing schema and extraction behavior
- small enough to verify against current fixture coverage and benchmarks

Cons:

- limited to current parser architecture
- may need a second pass later if popup extraction still dominates

## Validation Plan

Use both correctness and performance checks.

1. Add local-only failing performance regression tests for large LDOCE fixtures.
2. Add completeness regression coverage for representative complex words so optimized traversal does not silently drop fields.
3. Re-run parser/query/API benchmarks after the change.

## Success Criteria

- LDOCE cold parser/query latency improves materially on large words.
- Existing fixture-based parser tests keep passing.
- No response-schema change and no meaningful completeness regression on entries, senses, examples, phrasal verbs, thesaurus, verb tables, or collocations.
