# EPUB Parser Hardening Design

**Status:** Approved design; implementation plan pending

**Date:** 2026-05-18

## Goal

Fix EPUB chapter extraction failures comprehensively without rewriting the EPUB subsystem, adding a new reader engine, or creating per-book patches.

The immediate target is the current indexed EPUB corpus, but the design must make future parser failures observable and easy to extend.

## Current Evidence

Validation against the current active Reading EPUB index found 61 EPUB books with active units. The parser output is mixed:

- Many normal EPUBs are already acceptable.
- Some books expose generated/front-matter units such as `Cover`, `Contents`, `目录`, `优质App推荐`, signup XHTML files, or copyright pages.
- Some books expose filename-like chapter titles such as `index_split_000.html`, `text/part0000.html`, `toc01.xhtml`, or `copyright-1.xhtml`.
- Some books collapse into one or two giant units.
- `我们赖以生存的隐喻` has a richer NCX TOC, but many `filepos*` anchors are lost before fragment splitting, so chaptering starts at chapter 6 and later units become huge.

Representative failures:

- `我们赖以生存的隐喻`: TOC has 39 entries, but only a subset of `filepos*` fragments map to readable blocks; output starts at `6 Ontological Metaphors` and has a 1553-sentence unit.
- `Catcher_In_The_Rye`: output is `开始 | text/part0000.html`, with one 6077-sentence unit.
- `了不起的盖茨比`: output is `开始 | index.html`, with one 1566-sentence unit.
- `彷徨之刃` and `流星之绊`: output mostly uses `index_split_*.html` titles.
- Economist issues are mostly coherent article lists but include generated `优质App推荐` and issue-stem front matter.

## Root Causes

1. Fragment anchors are lost when they sit on short or non-readable elements.
   - Example: `<p id="filepos20829">1.</p>` is filtered out as a short block, and its fragment is not carried to the next readable paragraph or heading.

2. The parser trusts a weak or missing package TOC too much.
   - Some EPUBs only expose `开始` in TOC, so the provider falls back to spine files and filename titles.

3. Heading/title extraction is too narrow.
   - Many converted EPUBs use ordinary `p/div` nodes, numeric chapter markers, or non-semantic HTML instead of `h1-h4`.

4. Filename fallback leaks to the user.
   - If no good title is found, the current output can expose raw archive names.

5. Generated/front matter is not filtered consistently.
   - Existing generated TOC detection is too narrow and misses ads, signup pages, cover-only pages, and ordinary linear TOC pages.

6. There is no quality gate.
   - Bad parser output can silently enter `source_item_units` and then pollute Reading, Sentence Study, progress, and review provenance.

## Non-Goals

- Do not add Readium, Foliate, epub.js, or another reader/parser engine.
- Do not copy code from external projects.
- Do not implement full EPUB CFI/KOReader interop as part of this fix.
- Do not solve native MOBI/AZW parsing; converted EPUB remains the local-book strategy.
- Do not create per-book special cases.
- Do not guarantee every malformed EPUB becomes perfect. If reliable parsing is impossible, expose a degraded/failed status instead of silently passing bad units.

## Design Principles

- Keep the current `EpubProvider` flow and make the smallest correct changes around logical unit creation.
- Preserve OPF spine as the physical reading-order source of truth.
- Build logical reading units from multiple candidate sources, then choose the best candidate by simple quality signals.
- Never show raw archive filenames as user-facing chapter titles unless explicitly in debug metadata.
- Treat parser output quality as part of the import/index contract.
- Make future failures diagnosable through structured parse reports and centralized rules.

## Recommended Pipeline

The EPUB provider should keep one fixed pipeline:

1. Read package metadata, manifest, spine, nav, and NCX.
2. Extract physical spine documents in OPF order.
3. Extract readable blocks while preserving fragment anchors.
4. Build chapter candidates.
5. Score/select the best candidate.
6. Build logical units.
7. Filter generated/front-matter units.
8. Classify parse quality and persist a parse report.
9. Index only units that match the selected quality behavior.

This keeps the main flow stable while allowing future candidate strategies or rules to be added without rewriting the provider.

## Repair Plan

### 1. Preserve Fragment Anchors

Fix `_extract_structured_blocks(...)` so fragment IDs are not lost when their owning element is skipped.

Required behavior:

- Detect `id`, `xml:id`, and legacy `name` attributes.
- If a fragment belongs to a short/non-readable element, keep it as a pending fragment.
- Attach the pending fragment to the next readable block in DOM order.
- If an anchor is inside a readable block, map to that containing block.
- Never split inside a paragraph/text block.

Acceptance target:

- `我们赖以生存的隐喻` should resolve early chapter fragments such as `filepos20829`, not start at chapter 6.

### 2. Score TOC Candidates Instead Of Trusting One Source

Build candidate chapter lists from available sources:

- EPUB 3 nav.
- EPUB 2 NCX.
- Fragment-based split candidates from package TOC entries.
- Heading fallback candidates from document content.
- Spine fallback candidates only as a last resort.

Candidate scoring should remain simple and deterministic:

- Prefer candidates with at least 3 useful units.
- Prefer candidates whose hrefs resolve to spine documents.
- Prefer candidates whose fragments resolve to readable blocks.
- Penalize filename-like titles.
- Penalize duplicate-title ratio.
- Penalize generated/front-matter titles.
- Penalize giant prose units.
- Penalize candidates that only contain `开始`, `Cover`, `Contents`, `目录`, or equivalent navigation labels.

This avoids overengineering while fixing weak TOC cases.

### 3. Add Heading Fallback

When package TOC is weak or missing, infer chapters from spine document content.

Allowed title candidates:

- `h1` through `h4`.
- Short standalone lines matching common patterns:
  - `Chapter 1`, `CHAPTER 1`, `Chapter One`.
  - `第1章`, `第一章`, `第十章`.
  - Short numeric fiction headings such as `1`, `2`, `3` when repeated consistently.
  - Short section titles near chapter boundaries.

Rejected title candidates:

- Long prose paragraphs.
- Navigation words such as back/next/home/previous and Chinese equivalents.
- Raw filenames or archive paths.
- Empty/duplicate-only labels.
- Generated TOC/ad/signup/copyright labels unless no better fallback exists and the unit is explicitly marked degraded.

Acceptance target:

- Books like `彷徨之刃`, `流星之绊`, and `幻夜` should not predominantly show `index_split_*.html` if useful headings can be inferred.

### 4. Improve Title Fallback

Final user-facing title selection should use this order:

1. Selected TOC title.
2. Selected heading title.
3. First meaningful short body line.
4. Generated neutral label such as `Chapter 1` or `Section 1`.

Raw archive names stay in metadata only:

- `document_path`
- `href`
- `source_file_title`
- debug fields in `parse_report`

Acceptance target:

- Visible chapter lists should not expose `index_split_000.html`, `text/part0000.html`, `toc01.xhtml`, or similar filenames as normal titles.

### 5. Filter Generated And Front Matter Units

Centralize generated/front-matter checks.

Filter or strongly penalize:

- `Cover` and cover-only units.
- `Contents`, `Table of Contents`, `Document Outline`, `目录`, `目錄`.
- High-link-density navigation pages with low prose.
- `优质App推荐` and similar source-injected ad pages.
- Signup pages such as `SS_US_adult_signup_front.xhtml` / `back.xhtml`.
- Empty copyright/front-matter pages.

Do not filter real prose solely because its title contains a suspicious word. Require multiple signals: title, low prose, high link density, generated path, or zero meaningful sentence count.

### 6. Add Parse Quality Gate

Every parsed book should get a lightweight `parse_report` and `quality_status`.

Statuses:

- `ready`: chapters are coherent enough for Reading and Sentence Study.
- `ready_with_warnings`: readable, but includes minor front matter or weak signals.
- `degraded`: content is readable, but chapters are unreliable; disable Sentence Study or show a warning where appropriate.
- `failed`: no reliable readable units, collapsed giant prose, or no text content; do not silently expose as a normal book.

Initial metrics:

- `unit_count`
- `max_sentence_count`
- `filename_title_count`
- `generated_unit_count`
- `empty_unit_count`
- `duplicate_title_ratio`
- `fragment_match_rate`
- `fallback_strategy`
- `sample_titles` with first/last titles

Initial warning codes:

- `weak_toc`
- `low_fragment_match_rate`
- `filename_titles`
- `generated_units`
- `giant_unit`
- `collapsed_units`
- `heading_fallback_used`
- `spine_fallback_used`

Quality thresholds should be conservative and test-driven. They can be adjusted after running the current 61-book validation report.

### 7. Keep Extensibility Small And Explicit

Do not introduce a plugin system. Add focused extension points as functions/constants near the EPUB provider:

- `is_generated_title(title)`
- `is_filename_like_title(title)`
- `is_chapter_heading_candidate(text)`
- `score_toc_candidate(candidate)`
- `classify_parse_quality(report)`

Future strategies must produce the same candidate shape and enter the same scoring path. Possible future candidates:

- Calibre inline-TOC candidate.
- Dense-link HTML TOC candidate.
- External converter metadata candidate.
- Disabled-by-default AI-assisted title repair.

## Index/API Behavior

Persist the parse report in item detail metadata so failures are visible after indexing.

For each indexed unit, keep existing useful metadata and add debug-safe fields where available:

- `document_path`
- `href`
- `spine_index`
- `split_strategy`
- `start_fragment`
- `end_fragment`
- `fallback_strategy`
- `source_file_title`

Do not expose low-quality units as normal Reading units if the book is `failed`. For `degraded`, expose only when the UI/API can identify the degraded status and avoid sentence-study enrollment.

The already added query-style units endpoint remains the correct API surface for slash-containing item ids:

- `GET /api/content/units/{source_type}?item_id=...&include_status=true`

## Validation Tooling

Add or keep a local read-only validation script/helper that can dump parser quality for any content root.

Output per book:

- title and item id
- status
- unit count
- max sentence count
- filename-title count
- generated-unit count
- warning codes
- first/last titles

This is a long-term diagnostic tool, not a one-off manual check.

## Acceptance Criteria

### Current Failure Cases

- `我们赖以生存的隐喻` no longer starts at chapter 6 when earlier `filepos*` anchors exist and can be mapped.
- `我们赖以生存的隐喻` no longer has the original giant 8393-sentence prose unit exposed as one normal chapter.
- `Catcher_In_The_Rye` and `了不起的盖茨比` do not silently pass as normal two-unit books with `text/part0000.html` or `index.html` as visible chapter titles.
- `彷徨之刃`, `流星之绊`, and `幻夜` reduce or eliminate filename-like visible titles when heading fallback can infer better labels.
- Economist issues do not expose `优质App推荐` as a normal reading unit.
- `Word Power Made Easy` does not expose `Contents` as a normal reading unit.

### General Behavior

- Normal spine-per-chapter EPUBs keep their current order and readable titles.
- Fixed-layout/image-page EPUBs are not fragment-split as prose.
- Books with poor structure become `ready_with_warnings`, `degraded`, or `failed` instead of silently polluting normal units.
- Parse reports make the reason for degraded/failed status visible without rerunning ad-hoc scripts.
- Existing route-safe units endpoint and client usage continue to work.

## Testing Strategy

### Unit Tests

- Fragment on skipped short element is carried to the next readable block.
- Fragment inside a readable block maps to the containing block.
- NCX/nav candidates with resolvable fragments beat weak spine fallback.
- TOC containing only `开始` is classified weak.
- Heading fallback identifies English chapter headings, Chinese chapter headings, and repeated numeric fiction headings.
- Filename-like titles are not selected as final user-facing titles.
- Generated/front-matter units are filtered only when multiple signals agree.
- Quality gate marks collapsed giant books as `degraded` or `failed`.

### Regression Fixtures

- Calibre-style single large prose document with `filepos*` NCX fragments.
- EPUB with weak TOC and real headings inside one or more spine documents.
- EPUB with only filename-like spine files and no reliable headings.
- EPUB with generated TOC/front-matter pages.
- Normal spine-per-chapter EPUB non-regression.
- Fixed-layout/image-page EPUB non-regression.

### Local Corpus Validation

Run the validation helper against the current 61 indexed Reading EPUBs.

Expected direction:

- `failed` and `degraded` cases are explicit, not silent normal books.
- Filename-like visible titles drop sharply.
- Generated/front-matter visible units drop sharply.
- No normal book regresses into fewer useful units.

## Rollout Plan

1. Add regression tests and validation helper around current failure patterns.
2. Fix fragment preservation in block extraction.
3. Add candidate scoring and weak-TOC classification.
4. Add heading fallback.
5. Replace visible filename-title fallback with neutral labels and debug metadata.
6. Centralize generated/front-matter filtering.
7. Add parse report and quality gate.
8. Rebuild/revalidate Reading index locally.
9. Run backend/provider tests plus relevant frontend/shared type and API tests.

## Risks

- Heading fallback can over-split if title regexes are too permissive.
- Generated/front-matter filtering can hide real content if based on title alone; require multiple signals.
- Quality thresholds can initially be too strict or too lenient; keep them centralized and covered by corpus validation.
- Some EPUBs cannot be reliably chaptered without source-specific conversion improvements; those should become degraded/failed rather than receive per-book hacks.
