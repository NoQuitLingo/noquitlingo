---
name: Content Protocol EPUB
description: Use when modifying EPUB provider boundaries, source id parsing, content catalog or bundle APIs, asset serving, or content progress locator contracts.
---

# Content Protocol And EPUB Boundaries

Use this playbook when changing provider-facing content contracts, especially EPUB and unified content endpoints.

## EPUB Provider Boundary

- Provider: `app/services/content_providers/epub_provider.py`

### Public methods for callers

- `list_books()`
- `resolve_filename(filename_or_id)`
- `get_articles(filename_or_id)`
- `get_block_sentence_count(article)`
- `split_sentences(text)`

### Private internals rule

Callers should not access private EPUB internals outside the provider:

- `_load_epub`
- `_cached_articles`
- `_split_sentences_lenient`
- `_extract_structured_blocks`

## EPUB Contract

- EPUB parsing is spine-first through the OPF package model.
- Do not reintroduce catalog or unit ordering from loose archive item scans.
- EPUB resources should resolve by normalized manifest href.
- EPUB resources should be read lazily from the EPUB container.
- `/api/content/asset` must preserve the same EPUB access checks as bundle reads.
- EPUB list items remain learnable `paragraph` blocks and carry additive `list_kind`, `list_level`, and `list_index` presentation metadata. Parsers must preserve `<ol start>` and `<li value>` while clients keep sentence interactions and progress behavior unchanged.

## EPUB Profile And Progress Contract

- EPUB units expose `content_profile` as `prose|image_pages|fixed_layout|mixed`.
- EPUB units expose `progress_unit` as `sentence|page|region`.
- EPUB units include capabilities metadata.
- Image-heavy and fixed-layout units remain valid for Reading.
- Image-heavy and fixed-layout units must not be offered as Sentence Study prose.
- EPUB bundles may expose stable anchors such as `block_id`, `anchor_id`, and per-block sentence coordinates.
- New Reading and Sentence Study progress writes should include typed `content_progress_cursors.locator` data while preserving legacy sentence progress fields.
- OCR may be advertised additively under `metadata.capabilities.ocr` for image-backed profiles only; it must not replace EPUB prose extraction, content assets, or progress locator semantics.

### EPUB Unit Identity And Migration

- The current logical-unit identity is v4 and must be generated through `build_epub_source_id`, producing `epub:{item_id}@u4:{unit_index}`. Unversioned ids are v1; explicit `@u2` and `@u3` ids are legacy.
- When Calibre or another converter splits one official TOC chapter across consecutive spine documents, expose one logical unit for the full TOC range. Preserve each source document's physical and merged logical sentence span in `document_spans` so legacy progress can migrate into the merged unit.
- Never resolve a legacy id to a current unit by ordinal alone. Logical parser changes can split, merge, insert, or reorder units while leaving the same numeric index attached to different text.
- Before overwriting legacy indexed units, snapshot their document path, fragments, physical sentence interval, title, and progress total. Build aliases primarily from overlapping physical sentence intervals within the same normalized document, then use only unique stable locators as fallback.
- Persist aliases in the source item's `epub_unit_aliases` detail and migrate every durable EPUB unit reference in the same index transaction: `content_progress`, `content_progress_cursors`, `review_items` (`source_id` plus `sentence_index`), and Reading `content_review_items` (`content_scope_id`). Retain unresolved ids in the migration report. Ambiguous units must remain unmapped instead of being guessed by ordinal.
- Resolve `review_items` with their sentence index as the legacy anchor. Resolve a Reading content-review item without an anchor so the alias's primary target is used. If a canonical review row already occupies the target uniqueness key, preserve both rows and report a conflict; never guess how to merge SM-2 state, logs, signals, or active review sessions during automatic indexing.
- Sentence Review anchors must fall inside an alias segment; unlike a reading-progress cursor, a removed sentence must not clamp to the nearest surviving sentence. Automatic reindexing must abort before commit when any Review reference is conflicted or unmapped, so old units remain readable until an operator resolves or explicitly acknowledges the orphan rows.
- A production backfill must default to dry-run and refuse conflicts. The only explicit merge exception is `--merge-pristine-content-review-conflicts`: it may collapse Reading rows that resolve to one target only when every row is active, stage 0, never reviewed, and has no signals or sessions. Lock the candidate rows and validate the whole target group before deleting anything. When a canonical target row exists, retain it and copy the earliest `next_due_at`; otherwise retain the earliest-due legacy row. Any conflict with learning history must still block the backfill, and automatic indexing must never enable this merge. Unresolved totals default to zero; a nonzero total may be committed only when the operator supplies that exact expected count after proving those source documents no longer exist in the current index. Preserve those orphan rows. If persisted aliases do not cover historical ids, rebuild aliases from a pre-upgrade indexed-unit snapshot; never recover them by changing only the `@uN` marker or by matching ordinal alone.
- Use `uv run python scripts/backfill_epub_review_references.py --legacy-database-name <restored_db> --snapshot <oldest.jsonl> --snapshot <next.jsonl>` for the rollback-only rehearsal. Add the pristine-conflict merge flag only after inspecting the conflicting rows, add exact `--expected-unresolved-review-items` / `--expected-unresolved-content-review-items` values when justified, inspect the count-only report, then repeat the identical command with `--apply`. The restored database name must never be the live database name.
- Sentence cursor locators should carry the canonical source id plus available `document_path`, fragment fields, and `physical_sentence_index`, so later unit-model migrations can recover the same reading position.
- Increment the unit-model version whenever a parser or candidate-selection change can alter logical boundaries. A normal reindex that preserves the model must not discard the stored legacy aliases.

### EPUB OCR Reservation

EPUB OCR is protocol-reserved but not implemented in Content OCR v1.

Allowed future targets:

- `image_pages` and `fixed_layout` units may expose page/image targets with `presentation_profile="image_overlay"`.
- `mixed` units may expose explicit image block targets only; prose blocks should not default to OCR.
- Target identity should use bundle/block ids or stable provider target ids, never raw manifest hrefs or EPUB container paths.

V1 exclusions:

- No EPUB OCR resolver in the first Comic-only implementation.
- No `manual_item_batch` for EPUB until safe target enumeration and durable jobs exist.
- No PDF or screenshot OCR through the EPUB provider.
- No OCR response should expose normalized manifest hrefs, raw archive paths, filesystem paths, or provider-private internals.

## Source ID Parsing

- Shared helpers live in `app/services/core/source_id.py`.
- Reuse `parse_source_id` and `parse_epub_source_id`.
- Do not reintroduce ad-hoc `{source_type}:{item_id}:{index}` parsing via `split(":")`.

## Unified Content Protocol

### Catalog

- `GET /api/content/catalog/{source_type}` returns provider items.
- For EPUB, catalog items include stable `id` and `filename`.
- EPUB catalog may include optional `thumbnail_url` from cover detection.

### Units

- `GET /api/content/units/{source_type}/{item_id}`
- `GET /api/content/units/{source_type}/{item_id}/with-status`

These return chapter or unit lists keyed by stable item id.

### Bundle

- `GET /api/content/bundle?source_id=...` is the unified read endpoint for reading and sentence-study overlays.

### Asset

- `GET /api/content/asset?source_id=...&path=...` serves provider assets, including EPUB in-book images and cover images.

### Router split

- `app/api/routers/content_interfaces/content.py` is composition-only.
- Catalog, units, and status logic live in `app/api/routers/content_interfaces/content_catalog.py`.
- Bundle and asset logic live in `app/api/routers/content_interfaces/content_bundle.py`.

### Unified player

- `GET /api/content/player/{source_type}/{content_id}` is handled in `app/api/routers/content_interfaces/content_player.py`.
- This currently covers podcast and audiobook bundle assembly for the intensive player.

### Capabilities

- Providers expose `get_capabilities()`.
- Capability flags are included under `ContentBundle.metadata.capabilities`.
- OCR capability metadata, when present, should use `metadata.capabilities.ocr` with triggers such as `manual_current_target`; v1 product code may still reject EPUB OCR targets until an EPUB resolver is implemented.
