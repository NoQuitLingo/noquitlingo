# Comic Content Protocol

This snapshot freezes the client-visible protocol for ZIP/CBZ, CBR/RAR, and image-page EPUB comics exposed through the unified content APIs. Backend internals may change archive paths, manifest caching, metadata extraction, and storage layout as long as this contract remains stable.

## Stable Identifiers

- Stable source type: `comic`
- Stable source id: `comic:{item_id}:0`
- Stable unit index: `0`
- Stable asset path: `pages/{index}`
- Stable progress anchor: `{ kind: "page", index }`
- Primary page list: `bundle.metadata.page_refs`
- Compatibility page blocks: `bundle.blocks[type=image]`

Clients must treat `item_id`, `source_id`, and `pages/{index}` as backend-owned identifiers. Do not assume `item_id` equals the filename.

## Catalog

Endpoint:

```http
GET /api/content/catalog/comic
```

Required response fields:

```json
{
  "source_type": "comic",
  "items": [
    {
      "id": "comic-item-id",
      "filename": "local/or/scoped/name.cbz",
      "title": "Display Title",
      "page_count": 24
    }
  ]
}
```

Stable optional fields include `format`, `thumbnail_url`, `cover_asset_path`, and `metadata`. Clients may require only `id`, `filename`, `title`, and positive `page_count` for readable comic items. Invalid archives may appear with `page_count=0` and error metadata, but they must not be opened as units or bundles.

## Units

Endpoints:

```http
GET /api/content/units/comic/{item_id}
GET /api/content/units/comic/{item_id}/with-status
```

Required unit shape:

```json
{
  "source_type": "comic",
  "item_id": "comic-item-id",
  "title": "Display Title",
  "total_units": 1,
  "toc": [],
  "units": [
    {
      "index": 0,
      "title": "Display Title",
      "preview": "24 pages",
      "source_id": "comic:comic-item-id:0",
      "sentence_count": 0,
      "progress_total": 24,
      "content_profile": "image_pages",
      "progress_unit": "page"
    }
  ]
}
```

Clients must open the reader from `units[0].source_id`. `/with-status` may add progress fields later, but it must preserve unit identity and the same `source_id`.

## Bundle

Endpoint:

```http
GET /api/content/bundle?source_id=comic:{item_id}:0
```

Required top-level shape:

```json
{
  "id": "comic:comic-item-id:0",
  "source_type": "comic",
  "title": "Display Title",
  "full_text": "",
  "metadata": {
    "filename": "local/or/scoped/name.cbz",
    "content_profile": "image_pages",
    "progress_unit": "page",
    "page_count": 24,
    "capabilities": {},
    "page_refs": []
  },
  "highlights": [],
  "study_highlights": [],
  "blocks": []
}
```

Required page ref shape:

```json
{
  "page_id": "comic:comic-item-id:0#p0",
  "index": 0,
  "source_id": "comic:comic-item-id:0",
  "kind": "archive_entry",
  "media_type": "image/jpeg",
  "asset_path": "pages/0"
}
```

Stable optional page ref fields are `locator`, `byte_size`, `width`, `height`, and `roles`. `locator` is backend/debug metadata only; clients must not depend on it.

Required image block shape:

```json
{
  "type": "image",
  "block_id": "p0",
  "anchor_id": "comic:comic-item-id:0#p0",
  "page_index": 0,
  "image_path": "pages/0",
  "alt": "Page 1"
}
```

Stable optional image block fields are `image_width`, `image_height`, and `caption`.

Rules:

- `metadata.page_refs.length` must equal `metadata.page_count`.
- `blocks` should contain one `image` block per page.
- `page_refs[index].asset_path` and the matching image block `image_path` should point to the same opaque asset path.
- Clients should prefer `metadata.page_refs` as the primary page list and use image blocks only for shared-renderer compatibility or defensive fallback.

## Assets

Endpoint:

```http
GET /api/content/asset?source_id=comic:{item_id}:0&path=pages/{index}
```

Rules:

- `path` must come from `page_ref.asset_path` or block `image_path`.
- Clients must not send archive entry names or local filesystem paths.
- Successful responses return raw image bytes with an image content type when known.
- Missing pages, unsafe paths, or invalid archives return controlled errors.
- Browser URL sinks must use centralized backend-origin helpers.

Web consumption example:

```ts
import { resolveBackendResourceUrl } from "../utils/mediaUrl";

const imageUrl = resolveBackendResourceUrl(
  `/api/content/asset?source_id=${encodeURIComponent(sourceId)}&path=${encodeURIComponent(page.asset_path)}`,
);
```

Use the actual relative import path for the caller. Do not hardcode relative `/api/content/asset?...` strings directly in views or components.

## Progress

Endpoints:

```http
GET /api/content/progress?source_type=comic&source_id=comic:{item_id}:0
PUT /api/content/progress
```

PUT request shape:

```json
{
  "source_type": "comic",
  "source_id": "comic:comic-item-id:0",
  "anchor": {
    "kind": "page",
    "index": 12
  }
}
```

Response shape:

```json
{
  "source_type": "comic",
  "source_id": "comic:comic-item-id:0",
  "anchor": {
    "kind": "page",
    "index": 12
  },
  "updated_at": "2026-05-05T00:00:00Z"
}
```

Rules:

- `anchor.index` is 0-based.
- `anchor.index` must be less than page count.
- `anchor.kind` must be `page` for comics.
- Comic progress does not write content activity through `/api/content/activity` in this phase.
- Backend `ContentProgress` is the source of truth for resume; clients may cache locally only for responsiveness.

## Client Rules

- Do not use archive entry names in clients.
- Do not build asset URLs outside central media URL helpers.
- Do not assume dimensions are present.
- Do not assume `item_id` equals filename.
- Do not infer page count from local files.
- Do not implement text learning overlays for comic image pages in this phase.
- Do not add 7z archive, PDF, MOBI, or OCR behavior under this protocol without dependency and threat-model review.
