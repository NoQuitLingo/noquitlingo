# EPUB Parser Hardening Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make EPUB chapter extraction reliable enough for Reading/Sentence Study by fixing fragment loss, weak TOC fallback, filename-title leakage, generated/front-matter units, and silent bad-index states.

**Architecture:** Keep the current `EpubProvider` and OPF spine-first flow. Add small centralized helpers for fragment preservation, candidate scoring, title fallback, generated-unit filtering, and parse-quality reporting. Persist parse diagnostics so future EPUB failures are observable and rule extensions stay localized.

**Tech Stack:** Python, FastAPI service layer, SQLAlchemy indexed content rows, BeautifulSoup, existing EPUB package reader, pytest, pnpm/Vitest for existing API/client regressions.

---

## Ground Rules

- Do not introduce a new EPUB reader engine.
- Do not add per-book special cases.
- Do not use SubAgents for implementation unless the user explicitly requests it.
- Do not create git commits unless the user explicitly requests a commit.
- Use TDD: failing test, minimal implementation, passing test.
- Keep new helpers local to EPUB parsing unless reuse becomes concrete.

## Task 1: Add Parser Quality Fixture Coverage

**Files:**
- Modify: `tests/test_epub_provider_helpers.py`
- Modify if needed: `tests/helpers/epub_fixtures.py`

**Step 1: Add failing tests for current failure shapes**

Add focused tests that do not depend on the local `D:\Documents` corpus:

- A Calibre-style EPUB fixture with:
  - `toc.ncx` entries pointing to `index_split_000.html#filepos...`.
  - Some anchors on short skipped elements like `<p id="filepos1">1.</p>`.
  - Real prose immediately after those skipped anchors.
- A weak-TOC fixture where TOC only contains `开始`, but body contains real headings.
- A fixture with generated units: `Cover`, `Contents`, `优质App推荐`, and signup XHTML-like pages.
- A fixture where no reliable headings exist and spine files would otherwise leak as titles.

Expected test names:

```python
def test_fragment_on_skipped_short_element_maps_to_next_readable_block(): ...
def test_weak_toc_uses_heading_fallback_instead_of_filename_titles(): ...
def test_generated_front_matter_units_are_filtered_from_visible_units(): ...
def test_unreliable_spine_fallback_marks_parse_quality_degraded(): ...
```

**Step 2: Run tests and verify they fail**

Run:

```powershell
uv run pytest tests/test_epub_provider_helpers.py -k "fragment_on_skipped_short_element or weak_toc_uses_heading_fallback or generated_front_matter or unreliable_spine_fallback" -v
```

Expected: the new tests fail against current parser behavior.

## Task 2: Preserve Fragment Anchors During Block Extraction

**Files:**
- Modify: `app/services/content_providers/epub_provider.py`
- Test: `tests/test_epub_provider_helpers.py`

**Step 1: Extend fragment extraction**

Update `_extract_element_fragment_id(...)` to read:

- `id`
- `xml:id`
- legacy `name`

**Step 2: Carry fragments from skipped elements**

Update `_extract_structured_blocks(...)` so when an element has a fragment but is not emitted as a block, the fragment stays as `pending_fragment` and is assigned to the next emitted readable block.

Key behavior:

- A short element like `<p id="filepos20829">1.</p>` should not become a paragraph block just because it has an ID.
- Its `filepos20829` should become the `source_fragment` of the next readable block.
- If the fragment is on a heading/paragraph that is emitted, use that block directly and clear pending state.

**Step 3: Run focused tests**

Run:

```powershell
uv run pytest tests/test_epub_provider_helpers.py -k "fragment_on_skipped_short_element" -v
```

Expected: fragment-preservation test passes.

## Task 3: Centralize Title And Generated-Unit Rules

**Files:**
- Modify: `app/services/content_providers/epub_provider.py`
- Test: `tests/test_epub_provider_helpers.py`

**Step 1: Add local helper functions**

Add small helpers near existing title-generation logic:

```python
def _is_filename_like_title(self, title: str) -> bool: ...
def _is_generated_title(self, title: str) -> bool: ...
def _is_navigation_title(self, title: str) -> bool: ...
def _is_front_matter_unit(self, article: dict[str, Any]) -> bool: ...
```

Initial filename-like patterns:

- `*.html`, `*.htm`, `*.xhtml`
- `index_split_\d+\.html`
- `text/part\d+\.html`
- `toc\d*\.xhtml`
- `copyright-*.xhtml`

Initial generated/front-matter titles:

- `Cover`
- `Contents`
- `Table of Contents`
- `Document Outline`
- `目录`
- `目錄`
- `优质App推荐`
- titles containing `signup_front` / `signup_back` / `SS_US_adult_signup`

**Step 2: Wire helpers into final visible-title selection**

Final visible title fallback order:

1. TOC title when not generated/filename-like.
2. Heading title when not generated/filename-like.
3. First meaningful short body line.
4. Neutral generated label: `Chapter N` or `Section N`.

Keep raw filename in metadata only, for example `source_file_title`.

**Step 3: Run focused tests**

Run:

```powershell
uv run pytest tests/test_epub_provider_helpers.py -k "generated_front_matter or filename" -v
```

Expected: generated/front-matter and filename-title tests pass or now fail only on missing candidate scoring.

## Task 4: Add Candidate Scoring For TOC/Nav/NCX/Spine Choices

**Files:**
- Modify: `app/services/content_providers/epub_provider.py`
- Test: `tests/test_epub_provider_helpers.py`

**Step 1: Introduce a minimal candidate shape**

Use plain dictionaries or small local dataclasses. Keep this internal to `EpubProvider`.

Candidate fields:

- `strategy`: `nav`, `ncx`, `toc_fragment`, `heading_fallback`, `spine_fallback`
- `units`: candidate unit dictionaries
- `metrics`: counts used for scoring
- `warnings`: warning codes
- `score`: numeric score

**Step 2: Score candidates deterministically**

Implement `_score_toc_candidate(candidate)` with simple rules:

- Add score for useful unit count >= 3.
- Add score for high href/spine coverage.
- Add score for high fragment match rate when fragments exist.
- Subtract for filename-like titles.
- Subtract for generated/front-matter titles.
- Subtract for duplicate-title ratio.
- Subtract for max prose sentence count above threshold.
- Subtract heavily for only `开始`, only `Cover`, or one giant prose unit.

**Step 3: Select candidate before final logical units**

Update `_build_logical_articles(...)` to build and choose the best candidate rather than directly accepting current split-or-spine output.

Keep current behavior for normal spine-per-chapter EPUBs by making `spine_fallback` valid when titles and sizes are good.

**Step 4: Run tests**

Run:

```powershell
uv run pytest tests/test_epub_provider_helpers.py -k "weak_toc or spine_fallback or toc_fragment" -v
```

Expected: weak TOC no longer beats heading fallback; normal split fixtures still pass.

## Task 5: Add Heading Fallback Candidate

**Files:**
- Modify: `app/services/content_providers/epub_provider.py`
- Test: `tests/test_epub_provider_helpers.py`

**Step 1: Extract heading candidates from structured blocks**

Add `_build_heading_fallback_candidate(...)`.

Recognize:

- Existing heading blocks (`h1`-`h4`).
- Short text lines matching:
  - `Chapter 1`, `CHAPTER 1`, `Chapter One`.
  - `第1章`, `第一章`, `第十章`.
  - Repeated short numeric fiction headings like `1`, `2`, `3`.

Reject:

- Long paragraphs.
- Navigation/back/next/home labels.
- Filename-like labels.
- Generated/front-matter labels.

**Step 2: Build units from heading boundaries**

For a physical prose spine document:

- Start a unit at each selected heading block.
- End at the next selected heading block or document end.
- Require at least a small useful sentence count unless the whole book is otherwise unparseable.

**Step 3: Run tests**

Run:

```powershell
uv run pytest tests/test_epub_provider_helpers.py -k "heading_fallback" -v
```

Expected: heading fallback passes and filename fallback is not selected when headings exist.

## Task 6: Add Parse Report And Quality Gate

**Files:**
- Modify: `app/services/content_providers/epub_provider.py`
- Modify: `app/services/content/epub_index_builder.py`
- Modify: `app/services/content/reading_content_indexer.py`
- Modify as needed: `app/services/content/content_index_query_service.py`
- Test: `tests/test_epub_index_builder_unit.py`
- Test: `tests/test_reading_content_indexer_unit.py`

**Step 1: Produce parse report in provider output**

Add provider-level parse report metadata containing:

- `quality_status`
- `strategy`
- `warnings`
- `metrics`
- `sample_titles`

Attach it to provider-level state and/or returned catalog/index metadata without adding a new global service.

**Step 2: Classify quality**

Add `_classify_parse_quality(report)`.

Initial statuses:

- `ready`
- `ready_with_warnings`
- `degraded`
- `failed`

Initial warning codes:

- `weak_toc`
- `low_fragment_match_rate`
- `filename_titles`
- `generated_units`
- `giant_unit`
- `collapsed_units`
- `heading_fallback_used`
- `spine_fallback_used`

**Step 3: Persist report during indexing**

Update `build_epub_unit_index_entries(...)` and indexer detail updates so `SourceItem.detail_json` stores:

- `epub_parse_report`
- `epub_parse_quality_status`

For unit rows, store debug-safe unit metadata where available:

- `document_path`
- `href`
- `spine_index`
- `split_strategy`
- `start_fragment`
- `end_fragment`
- `fallback_strategy`
- `source_file_title`

**Step 4: Gate failed/degraded behavior**

Minimum behavior:

- `failed`: do not expose units as normal ready units.
- `degraded`: expose only with degraded metadata and avoid marking sentence-study capability as normal prose if the units are unreliable.

Keep this minimal and test the exact current response shape before changing UI behavior.

**Step 5: Run tests**

Run:

```powershell
uv run pytest tests/test_epub_index_builder_unit.py tests/test_reading_content_indexer_unit.py -v
```

Expected: parse report and metadata persistence tests pass.

## Task 7: Add Read-Only Validation Tool

**Files:**
- Create: `scripts/validate_epub_parse_quality.py`
- Test if practical: `tests/test_epub_parse_quality_script_unit.py`

**Step 1: Build a read-only validator**

The script should:

- Query active Reading EPUB items with active units.
- Resolve filenames using existing content index helpers.
- Parse each with current `EpubProvider`.
- Print JSON or table output with:
  - item title
  - item id
  - status
  - unit count
  - max sentence count
  - filename-title count
  - generated-unit count
  - warnings
  - first/last titles

**Step 2: Keep it safe**

The script must not write DB rows, files, or cache mutations beyond normal provider in-memory cache.

**Step 3: Run locally**

Run:

```powershell
$env:PYTHONIOENCODING='utf-8'; uv run python scripts/validate_epub_parse_quality.py --limit 10
```

Expected: it prints parse-quality summaries for up to 10 books and exits 0.

## Task 8: Run Corpus Validation And Adjust Thresholds Conservatively

**Files:**
- Modify if needed: `app/services/content_providers/epub_provider.py`
- Modify if needed: tests added above

**Step 1: Run full local validation**

Run:

```powershell
$env:PYTHONIOENCODING='utf-8'; uv run python scripts/validate_epub_parse_quality.py
```

Expected:

- Known failures are explicit as `degraded` or `failed`, not silent `ready`.
- `我们赖以生存的隐喻` improves fragment coverage and chapter continuity.
- Filename-like visible titles drop sharply.
- Generated/front-matter visible units drop sharply.

**Step 2: Adjust only centralized thresholds/rules**

If output is too strict or too lenient, adjust only:

- `_is_filename_like_title(...)`
- `_is_generated_title(...)`
- `_is_chapter_heading_candidate(...)`
- `_score_toc_candidate(...)`
- `_classify_parse_quality(...)`

Do not add per-book conditions.

## Task 9: Final Verification

**Files:**
- No new files unless previous tasks require updates.

**Step 1: Run targeted backend tests**

Run:

```powershell
uv run pytest tests/test_epub_provider_helpers.py tests/test_epub_index_builder_unit.py tests/test_reading_content_indexer_unit.py tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py -v
```

Expected: all targeted tests pass.

**Step 2: Run backend fast gate if feasible**

Run:

```powershell
uv run pytest tests --ignore=tests/e2e -m "not external and not manual"
```

Expected: backend fast gate passes, or failures are documented with exact failing tests and cause.

**Step 3: Run relevant frontend/shared checks if API shape changed**

Run only if unit endpoint/schema/client payloads changed:

```powershell
pnpm turbo gen:types
pnpm --filter @lumoralingo/api test -- src/endpoints/reading.test.ts src/endpoints/sentence-study.test.ts src/auth.test.ts
pnpm --filter @lumoralingo/web test -- src/api/reading.test.ts src/api/navDashboard.test.ts src/components/sentence-study/api.test.ts
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/api typecheck
```

Expected: all relevant checks pass.

## Manual Acceptance Checklist

- `我们赖以生存的隐喻` does not start at chapter 6 when earlier fragments exist.
- `我们赖以生存的隐喻` no longer exposes an 8393-sentence normal unit.
- `Catcher_In_The_Rye` and `了不起的盖茨比` are not silently normal if they remain collapsed.
- `彷徨之刃`, `流星之绊`, and `幻夜` do not predominantly show raw `index_split_*.html` when fallback titles can be inferred.
- Economist issues do not expose `优质App推荐` as a normal reading unit.
- `Word Power Made Easy` does not expose `Contents` as a normal reading unit.
- Parse reports explain any degraded/failed book without ad-hoc debugging.
