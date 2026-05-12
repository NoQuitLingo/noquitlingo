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

## EPUB Profile And Progress Contract

- EPUB units expose `content_profile` as `prose|image_pages|fixed_layout|mixed`.
- EPUB units expose `progress_unit` as `sentence|page|region`.
- EPUB units include capabilities metadata.
- Image-heavy and fixed-layout units remain valid for Reading.
- Image-heavy and fixed-layout units must not be offered as Sentence Study prose.
- EPUB bundles may expose stable anchors such as `block_id`, `anchor_id`, and per-block sentence coordinates.
- New Reading and Sentence Study progress writes should include typed `content_progress_cursors.locator` data while preserving legacy sentence progress fields.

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
