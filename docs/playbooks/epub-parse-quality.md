---
name: EPUB Parse Quality
description: Use after adding or converting a Reading EPUB to check whether chapters, titles, generated pages, and parser quality status look reliable.
---

# EPUB Parse Quality

Use this playbook after adding a new Reading EPUB, converting a local book, or changing EPUB parser rules.

## Quick Check

Run the validation script from the repository root:

```powershell
$env:PYTHONIOENCODING='utf-8'; uv run python scripts/validate_epub_parse_quality.py --format table
```

For a newly added book, limit the output to the latest indexed books:

```powershell
$env:PYTHONIOENCODING='utf-8'; uv run python scripts/validate_epub_parse_quality.py --limit 5 --format table
```

If the new book does not appear, rebuild the content index first:

```powershell
uv run python scripts/rebuild_content_index.py --scope all
```

## Status Meaning

- `ready`: The parser found a reliable unit structure.
- `ready_with_warnings`: Inspect titles manually. This can be acceptable for magazines, weak TOC books, or spine-fallback books.
- `degraded`: The structure is unreliable. Reading may still work, but chapter boundaries, titles, or Sentence Study suitability need review.
- `failed`: No usable unit structure was produced.

## Table Columns

- `units`: Parsed chapter/article/page unit count. Compare this with the expected structure of the book.
- `max_sent`: Largest sentence count in a single unit. Very large values often mean chapters collapsed together.
- `filename_titles`: Should be `0`. Non-zero means filenames like `index_split_001.html` leaked into titles.
- `generated_units`: Should be `0`. Non-zero means generated pages such as `Cover`, `Contents`, ads, or copyright pages are visible units.
- `title`: Source book title, not the parsed unit title list.

## Detailed Inspection

Use JSON output when a row is `degraded`, has warning signs, or needs title inspection:

```powershell
$env:PYTHONIOENCODING='utf-8'; uv run python scripts/validate_epub_parse_quality.py --format json
```

Check these fields for the target book:

- `status`
- `strategy`
- `warnings`
- `first_titles`
- `last_titles`
- `unit_count`
- `max_sentence_count`

## Problem Signals

- Titles include `index.html`, `index_split_000.html`, `part0000.html`, or similar filenames.
- Titles include `Cover`, `Contents`, `Table of Contents`, `Title Page`, `Copyright`, `优质App推荐`, or signup/ad pages.
- Only 1-2 units are produced for a prose book, especially with `max_sent > 1200`.
- Numeric titles repeat or skip unexpectedly, such as `17, 18, 19, 19, 21`.
- Only broad part headings are detected, such as `BOOK I` and `BOOK IV`.
- A prose book has many empty units or only image-like content.

## Acceptable Warning Patterns

- Magazine/article-list EPUBs can be `ready_with_warnings` if `first_titles` and `last_titles` are real section/article titles.
- Image-page books can have `max_sent=0` when they produce many page units and titles/page ordering are coherent.
- Spine-fallback books can be acceptable when unit count, title sequence, and sentence counts match the book's real structure.

## Candidate Selection Guardrail

Candidate score alone is not sufficient when a heading fallback extracts only a small index, appendix, or contents page. If a reliable TOC-fragment candidate has strong fragment matching, at least three useful units, and dominant sentence coverage while the nominal winner covers less than half of the available text, prefer the TOC candidate. Keep a real fixture where the complete TOC beats a higher-scoring low-coverage heading fallback, and re-run the corpus A/B before changing these thresholds.

## Canonical Parser Guardrails

- Validate well-formed XHTML as XML, then use the `lxml` HTML adapter to retain
  source order and `<pre>` whitespace. Use HTML5 tree construction only for
  malformed recovery.
- Dispatch XML/HTML tags by lowercase local name. EPUB 2 books often serialize
  SVG as `svg:svg` / `svg:image`; treating the prefix as part of the tag name
  silently loses `xlink:href` images and resource semantics.
- Image-only documents are presentation content. An `alt` value must not trigger
  the body-text fallback or create a learning sentence anchor.
- Treat `St.` contextually. Protect saint/place names such as `St. Peter`, but
  allow a street suffix only when a close, capitalized street-name token proves
  that context. Broad preposition-and-word regexes misclassify phrases such as
  `outside of St. Anne's`.

## Calibre Differential Gate

After parser or logical-unit changes, run the complete checksum-deduplicated
local corpus in addition to parse-quality validation:

```powershell
uv run python scripts/benchmarks/run_ab.py epub-reference --force --jobs 2 --retain-ledgers failures
```

A candidate passes only when every comparable EPUB has zero strict gate totals.
Keep `invalid_input`, Calibre extraction failures, and timeouts as explicit
execution outcomes; never count them as fidelity passes. Inspect
`comparison.md`, then use retained failure ledgers for targeted reruns by
`--sha256` before repeating the full corpus.

## Regression Gate

After parser changes, run the focused parser and content API tests:

```powershell
uv run pytest tests/test_epub_provider_helpers.py tests/test_epub_index_builder_unit.py tests/test_reading_content_indexer_unit.py tests/test_epub_parse_quality_script_unit.py tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py -v
```

Then run corpus validation and check that visible filename/generated counters remain zero:

```powershell
$env:PYTHONIOENCODING='utf-8'; uv run python scripts/validate_epub_parse_quality.py --format table
```
