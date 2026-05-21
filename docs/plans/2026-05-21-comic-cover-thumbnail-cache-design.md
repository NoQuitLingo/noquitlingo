# Comic Cover Thumbnail Cache Design

**Goal:** Replace comic card/list cover images that currently load full archive pages with cached thumbnail assets, while keeping reader page assets unchanged.

**Scope:** Local comic catalog/nav/library covers generated from ZIP/CBZ cover pages. Remote comics, OCR, archive format expansion, and reader page behavior are out of scope.

---

## Current Flow

- Comic catalog scans `CONTENT_ROOT/library/comics` for `.zip` / `.cbz`.
- `build_comic_manifest()` identifies a `cover_asset_path`, usually `pages/0`.
- `comic_content_indexer.py` stores `SourceItem.cover_url` from the catalog item's `thumbnail_url`.
- The current `thumbnail_url` is actually a full content asset URL:

```text
/api/content/asset?source_id=comic:{item_id}:0&path=pages/0
```

- Web and Mobile use this URL as a card/list image.
- Reader pages also use `/api/content/asset?source_id=comic:{item_id}:0&path=pages/{n}`.

## Problem

Comic covers in cards are full page images, not thumbnails. Rendering nav/library grids can cause many archive page reads and large image transfers. The full page path is correct for the reader, but not for card thumbnails.

## Chosen Approach

Keep comics on the content asset endpoint, but add a comic-specific thumbnail path:

```text
/api/content/asset?source_id=comic:{item_id}:0&path=cover-thumb&v={version}
```

This avoids adding comics to the remote Reading `/api/content/cover-asset` design. Comic covers are archive-derived local content assets, so `/api/content/asset` remains the right semantic surface.

## Cache Layout

Use the shared cover cache root:

```text
CONTENT_ROOT/cache/covers/comic/{safe_item_id}/{version}-thumb.webp
```

Use safe path handling and reject absolute paths or traversal in DB-stored asset keys.

## Metadata

Store thumbnail metadata on `SourceItem.detail_json["cover"]`:

```json
{
  "cover_asset_path": "pages/0",
  "cover": {
    "thumbnail_asset_key": "comic/<safe_item_id>/<version>-thumb.webp",
    "version": "<version>",
    "thumbnail_mime": "image/webp",
    "width": 320,
    "height": 480,
    "source_fingerprint": "<archive-and-cover-fingerprint>",
    "generator": "comic-cover-v1"
  }
}
```

Version should include the generator version, archive path/size/mtime, cover asset path, and thumbnail parameters.

## API Contract

- Catalog/nav/list `thumbnail_url` should point to `path=cover-thumb&v=...` when thumbnail metadata exists.
- Fallback remains `path=pages/{cover_index}` if thumbnail generation fails.
- Reader pages continue using `path=pages/{n}`.
- `/api/content/asset` comic branch should serve `path=cover-thumb` from cache without opening the archive when the cached file exists.

Recommended cache headers:

- Versioned `cover-thumb`: `private, max-age=31536000, immutable`
- Reader page assets: keep existing behavior initially, but consider `private, max-age=86400` instead of `public` for authenticated local content.

## Access Policy

V1 follows current comic access semantics: authenticated users can access builtin local visual-reading content.

For `cover-thumb`, prefer resolving through indexed active `SourceItem` metadata. If the item is missing/inactive or the cached file is absent, return `404`.

## Client Impact

Minimal. Web and Mobile already consume `thumbnail_url` and resolve backend asset URLs.

No new resolver priority is needed. The URL changes from `path=pages/0` to `path=cover-thumb&v=...`.

## Testing

Backend tests:

- Comic indexer stores `cover-thumb&v=...` when thumbnail generation succeeds.
- Thumbnail metadata is stable for unchanged archive fingerprint.
- Version changes when archive fingerprint or cover path changes.
- `GET /api/content/asset?...path=cover-thumb` returns cached WebP with long cache headers.
- Missing/inactive item returns `404`.
- Reader `path=pages/0` still returns original page bytes.
- Unsafe thumbnail asset keys are rejected.

Runtime/HAR checks:

- `/nav?collection=visual-reading` and comic library card images request `path=cover-thumb&v=...`.
- Card images no longer request full `path=pages/0` except fallback cases.
- Comic reader still requests `path=pages/{n}`.

## Non-Goals

- No new DB table.
- No remote comic support.
- No multi-size responsive image set.
- No cache garbage collection in v1.
- No reader page changes.

## Open Questions

- Should thumbnail generation happen during index rebuild or lazily on first `cover-thumb` request? Recommended v1: index-time with fallback.
- Should animated GIF covers be flattened to first frame? Recommended v1: yes.
- Should comic page cache headers become private in the same change?
