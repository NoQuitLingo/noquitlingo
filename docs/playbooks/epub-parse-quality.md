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

The validator scans every relevant active EPUB source item, including first-time books with zero units, failed candidates, and failed replacements whose previous index remains active. For a newly added book, limit the output to the latest active EPUB books:

```powershell
$env:PYTHONIOENCODING='utf-8'; uv run python scripts/validate_epub_parse_quality.py --limit 5 --format table
```

Use strict mode for a gate. It returns non-zero for candidate-build errors, failed parse quality, or parsed articles with zero production index entries:

```powershell
$env:PYTHONIOENCODING='utf-8'; uv run python scripts/validate_epub_parse_quality.py --format table --strict
```

If the new book does not appear, first confirm it is an active Reading source item with an EPUB filename. Rebuild through the normal entry point only when source discovery/indexing is actually stale:

```powershell
uv run python scripts/rebuild_content_index.py --scope reading
```

## Status Meaning

- `ready`: The parser found a reliable unit structure.
- `ready_with_warnings`: Inspect titles manually. This can be acceptable for magazines, weak TOC books, or spine-fallback books.
- `degraded`: The structure is unreliable. Reading may still work, but chapter boundaries, titles, or Sentence Study suitability need review.
- `failed`: No usable unit structure was produced.

## Table Columns

- `articles`: Parsed production article/page count.
- `useful`: Parser `useful_unit_count`; zero is visible even when an old active index is preserved.
- `index_entries`: Entries emitted by the canonical production `EpubIndexCandidate`.
- `images`: `event/block/raw_image` counts. Investigate a retained event that does not survive into projected blocks/raw images.
- `active_index`: Persisted active index status and active-unit count.
- `candidate`: Persisted replacement-candidate status, kept separate from the active index.
- `title`: Source book title.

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
- `article_count`, `useful_unit_count`, and `index_entry_count`
- `image_event_count`, `image_block_count`, and `raw_image_count`
- `profile_counts`
- `active_index` and `persisted_candidate`
- `candidate_error` and `hard_failures`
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

Protect readable content before scoring chapter structure. A converter filename
(`partNNN` or `index_split_NNN`) alone does not make a single physical document
front matter when its own ordinary
paragraphs contain at least three unlinked canonical sentences. Keep explicit
navigation, front-matter path, preformatted and list exclusions; do not borrow
prose evidence across a merged document boundary. A cover-only candidate is not
proof that the narrative was retained. Preserve the original blocks and use the
existing continuous spine fallback when chapter evidence is weak, with neutral
reading-passage labels rather than invented chapter numbers or a stray page number.

A heading fallback must not silently drop a meaningful opening prefix, a short
section, or another eligible prose document. If it cannot form a complete retained
plan, prefer continuous reading over a partial collection of guessed chapters.
This does not reject clean, fully retained numbered chapters or corroborated TOC
plans; retain visible authored headings even when navigation remains weak.

When every normal candidate is empty, a prose document whose title is only a
converter stem (`partNNN` or `index_split_NNN`) may use its first visible body
block as a title. Require a short, non-generated, unlinked title and a later
ordinary paragraph with at least three unlinked canonical sentences. Keep
explicit navigation, cover, copyright, signup/ad and preformatted/list exclusions;
never scan forward arbitrarily for a plausible title. This failure-only recovery
preserves the original blocks, physical sentence ranges and migration anchors,
and does not change the selection of already accepted books. A single recovered
story may still have degraded chapter structure.

A TOC-fragment plan is assembled across physical documents. A physical document
with one valid target still contributes one unit; requiring two targets in every
document can silently omit an otherwise complete chapter. Keep generated-page
filtering and exact fragment/sentence coordinates independent of this count.
Physical text conservation alone is not selected Reading-unit conservation.

A mixed TOC can name some chapters by whole-document href and others by fragment.
After ordinary selection chooses a fragment plan, retain its explicit
whole-document starts too, without inventing a boundary for a missing nonempty
fragment. This recovery must not change the ranking of books already served by
spine, heading or official-range plans. A resolved fragment already at block zero
keeps its existing label rather than being replaced by its parent whole-document
label. Count actual fragment matches separately; normal whole-document TOC range
merging and unreferenced-page policy stay unchanged.
For the expanded fragment plan, preserve an existing official TOC-range plan
if its exact physical document spans contain every fragment span. A score/count
comparison alone must not drop converter continuation files; ambiguous repeated
physical paths do not prove containment.

For a mixed front-matter/story file, a reliable TOC-fragment plan may also beat
irregular all-numeric heading splits when it excludes explicit generated ranges,
retains at least two useful units, matches at least 65% of fragments, and covers
at least 90% of reading sentences. This avoids treating printed page numbers as
chapters without changing ordinary sequential numeric chapters or the existing
dominant-coverage protection.

## Canonical Parser Guardrails

- Construct current well-formed XHTML as strict XML, with network/DTD loading,
  entity expansion and huge-tree recovery disabled at construction as well as
  validation. Configure `<pre>`/`<textarea>` whitespace preservation on the builder
  before feeding bytes. Validating XML and then constructing an HTML tree can
  silently change ancestors and C1 characters. Keep namespace/qualified-attribute
  identity and HTML class/rel tokenization consistent in memory and the disk DOM;
  unnamespaced HTML-shaped documents retain HTML selector matching. HTML5 tree
  construction remains malformed-input recovery only. Multiple direct `<body>`
  children are malformed XHTML even when the XML is well-formed; recover the
  ORIGINAL document with HTML5 rather than silently selecting its first body.
  Independent `_legacy_v8` replay retains the old HTML construction and encoding
  policy.
- libxml2 can report unresolved external-DTD entities without throwing, then
  silently omit them in callback-target construction. Prepare only standard HTML
  named character references as numeric XML references outside comments, CDATA,
  processing instructions and the doctype; never load/expand a DTD or override an
  internal subset. Both validation and construction diagnostics reject the strict
  path (`error_log` for validation; `feed_error_log` for feed construction).
  Encode prepared output in bounded chunks without another whole-document
  Unicode assembly. Malformed recovery always receives the ORIGINAL bytes, not
  prepared XML.
- With `resolve_entities=False`, libxml's target callbacks may serialize an
  attribute's escaped ampersand as `&#38;`. Normalize that callback placeholder
  exactly once before building current XML attributes, in both memory and disk
  lanes. Do not apply general HTML-unescaping: a deliberately literal `&amp;#38;`
  must remain the literal `&#38;` value, not decode twice. Clean-book overlap must
  compare link targets and fragment attributes, not just text/style gate totals.
- Decode href segments before contextual path normalization. Reject percent-decoding
  that introduces a parent segment, encoded separators, backslashes, and resolved
  ZIP-root escapes. An already-literal `../` can be legal relative to its owning
  document; an independently escaped filename (such as `%20` or `%28`) must not
  turn that legal parent step into an encoded-traversal refusal.
- Dispatch XML/HTML tags by lowercase local name. EPUB 2 books often serialize
  SVG as `svg:svg` / `svg:image`; treating the prefix as part of the tag name
  silently loses `xlink:href` images and resource semantics.
- Resolve current linked/imported stylesheet hrefs from the physical document's
  ZIP-member path, independently of OPF-relative reader provenance. A legal parent
  traversal can leave the OPF directory while staying inside the archive; do not
  reject it in the wrong coordinate frame or prepend the OPF directory twice.
  Keep the archive-only safe-path checks and historical v8 manifest-only loader
  coordinates unchanged.
- On a current-selector compilation failure, normalize only CSS whitespace
  tokens before retrying the pinned matcher; valid repeated whitespace before a
  combinator must not discard a style. Preserve strings, escapes and attribute
  values, and keep historical v8 compilation independent.
- Current `all: initial` declarations reset the six canonical CSS cascade
  properties at their normal declaration priority, including inherited font
  style/weight and visibility. This bounded semantic reset does not implement
  full layout resets or other `all` values such as layer/origin rollback.
  Preserve historical v8 declaration parsing and its independent cache entries.
- A generated front-matter TOC fragment label describes a range, not an entire
  shared story file. Prefer a descriptive physical title only over those
  generated fragment labels. Preserve descriptive chapter TOC titles (including
  subtitles) and exact whole-document labels, including generated-page labels.
- Image-only documents are presentation content. An `alt` value must not trigger
  the body-text fallback or create a learning sentence anchor.
- Ignore non-rendered string subclasses such as comments, declarations, doctypes,
  and processing instructions in raw text, events, inline projection, and source
  ordering. Metadata such as `<?pagebreak ...?>` must never become prose.
- A fallback text ancestor must not claim and suppress a retained descendant image. Verify image-event-to-block conservation by `(source_path, resource)` through `parse_epub_document`, artifact/article projection, and the production index candidate.
- Partial paragraph containers must emit direct text around nested reading
  blocks in source order, just like partial list items and table cells. Do not
  concatenate a paragraph's prefix/suffix before a nested address subtree.
  Preserve a preceding empty TOC anchor on the first replacement paragraph run,
  without repeating that boundary on later runs.
- A literal leading numbered prefix (`1. Read this instruction.`) belongs to the following instruction, not a numeric-only learning sentence. Match its exact block-start boundary; do not protect real numeric endings such as `I chose 1. You chose 2.`. Multi-sentence instructions still retain their later sentence boundaries. The structural reference gate must reject a deliberately detached leading prefix even when all text and emphasis survive.
- CJK `。！？` sentence terminals may create boundaries without following whitespace. Keep exact span reconstruction and existing English abbreviation protections covered whenever sentence splitting changes.
- Treat `St.` contextually. Protect saint/place names such as `St. Peter`, but
  allow a street suffix only when a close, capitalized street-name token proves
  that context. Broad preposition-and-word regexes misclassify phrases such as
  `outside of St. Anne's`. A proposed following subject/predicate must contain
  a lowercase clause verb; `Library Do ...` does not prove a sentence boundary
  inside a library's street-address name. A close month/year date before `St.`
  is not a street name; temporal ranges must not split a following Saint name.

## Calibre Differential Gate

After parser or logical-unit changes, run the complete checksum-deduplicated
local corpus in addition to parse-quality validation:

```powershell
uv run python scripts/benchmarks/run_ab.py epub-reference --force --jobs 4 --retain-ledgers failures --assert-gates
```

A strict candidate passes only when every selected EPUB completes and has zero structural or production-projection gate totals. Exploratory runs omit `--assert-gates`; they still archive reports but are marked `completed_with_failures` when red.
Keep `invalid_input`, Calibre extraction failures, and timeouts as explicit
execution outcomes; never count them as fidelity passes. Inspect
`comparison.md`, then use retained failure ledgers for targeted reruns by
`--sha256` before repeating the full corpus. Use `--jobs 4` for ordinary corpus
runs and reduce it only when local memory pressure requires it.

CSS semantics are compared as character ranges, not event counts. The reference
side renders Calibre's prepared DOM in Chromium and reads computed styles; it
must remain independent of `app/services/content_providers/epub/css_semantics.py`.
Strict runs also reject missing or unexpected semantic ranges, hidden-text leaks,
stylesheet failures, missing documents, and matched declarations that have no
explicit disposition. Keep the mutation tests in
`tests/test_epub_reference_benchmark.py` red-capable whenever those gates change.

## Local Web And Mobile Acceptance

Seed and index `scripts/seed_mobile_e2e_content.py` in an isolated backend
`CONTENT_ROOT`. With that backend and the Web dev server running, execute the
real Playwright gate:

```powershell
$env:LUMORALINGO_EPUB_CSS_E2E_BACKEND_URL = "http://127.0.0.1:8000"
pnpm --filter @noquitlingo/web exec playwright test e2e/epub-css-semantics.real.spec.ts --project=chromium --workers=1
```

For Android, keep the development client attached to Metro and run:

```powershell
pnpm --filter @noquitlingo/mobile test:e2e:epub-css-semantics
```

The Maestro flow proves the canonical fixture text reaches the native reader and
that hidden markers do not. The follow-up runtime verifier independently reads
resolved React Native styles from the mounted DevTools fiber tree and checks all
six supported semantic styles. Evidence is written below
`.local/e2e-css-evidence/`.

## Regression Gate

After parser changes, run the focused parser and content API tests:

```powershell
uv run pytest tests/test_epub_canonical_parser.py tests/test_epub_artifact_store.py tests/test_epub_index_builder_unit.py tests/test_epub_unit_migration.py tests/test_reading_content_indexer_epub_orchestration_unit.py tests/test_epub_reference_benchmark.py tests/test_content_import_benchmark_tools.py tests/test_epub_parse_quality_script_unit.py -q
```

Then run corpus validation and check that visible filename/generated counters remain zero:

```powershell
$env:PYTHONIOENCODING='utf-8'; uv run python scripts/validate_epub_parse_quality.py --format table
```
