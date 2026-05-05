# Comic Protocol Freeze Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Freeze the client-visible comic content protocol before implementing Web or Mobile readers.

**Architecture:** Define stable required fields, optional additive fields, endpoint semantics, and client consumption rules for `source_type=comic`. Keep the backend free to change internal archive paths, manifest implementation, cache strategy, and metadata extraction as long as this protocol remains stable.

**Tech Stack:** FastAPI OpenAPI schema, `ContentBundle`, content catalog/units/bundle/asset/progress endpoints, generated TypeScript API types, Web `mediaUrl` helpers, future Web/Mobile reader clients.

---

## Scope

Freeze:

- Comic `source_id` shape.
- Catalog item fields required by clients.
- Units payload for the single comic unit.
- Bundle `metadata`, `page_refs`, and image block fields.
- Asset endpoint path rules.
- Page progress request/response shape.
- Client tolerance rules for optional metadata.

Do not freeze:

- Internal ZIP entry names.
- Local filesystem paths.
- Manifest cache implementation.
- Exact catalog ordering beyond deterministic provider order.
- Future series/chapter grouping.
- Future PDF/MOBI/RAR/7z protocols.
- Web/Mobile reader UI behavior.

## Contract Principles

- Clients must treat `pages/{index}` as an opaque asset path.
- Clients must not read or construct ZIP entry names.
- Clients must not infer page count from local files.
- Clients should prefer `metadata.page_refs` when available and fall back to image blocks only for defensive compatibility.
- Clients must tolerate missing optional dimensions, metadata, thumbnails, and roles.
- Clients must use backend-origin URL helpers for `/api/content/asset` URLs.
- Clients must persist resume with `ContentProgress` page anchors, not local storage only.

## Task 1: Freeze Source Identity

**Files:**

- Verify: `app/services/core/source_id.py`
- Verify: `app/models/content/content_schemas.py`
- Verify: `app/services/content_providers/comic/provider.py`

**Contract:**

```text
source_type = "comic"
source_id = "comic:{item_id}:0"
unit_index = 0
```

Rules:

- `item_id` is provider-generated and stable for the current archive identity.
- A comic archive exposes exactly one unit in this phase.
- Clients must not assume `item_id` equals the filename.
- Clients must keep `source_id` as the resume and asset authority.

**Verification command:**

```powershell
uv run pytest tests/test_comic_provider_unit.py tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py -v
```

Expected: comic provider, catalog, and bundle tests pass.

## Task 2: Freeze Catalog Contract

**Endpoint:**

```http
GET /api/content/catalog/comic
```

**Required response shape:**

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

**Stable optional item fields:**

```json
{
  "format": "cbz",
  "thumbnail_url": "/api/content/asset?source_id=comic:comic-item-id:0&path=pages%2F0",
  "cover_asset_path": "pages/0",
  "metadata": {
    "title": "ComicInfo Title",
    "series": "Series Name",
    "number": "1",
    "volume": "2",
    "summary": "Optional summary",
    "writers": ["Alice"],
    "pencillers": ["Bob"],
    "translators": ["Carol"],
    "genres": ["Adventure"],
    "tags": ["tag"],
    "language": "en",
    "manga": "YesAndRightToLeft",
    "reading_direction": "rtl",
    "page_count": 24
  }
}
```

Rules:

- Clients may require `id`, `filename`, `title`, and positive `page_count`.
- Clients must treat every other field as optional.
- `thumbnail_url` is a convenience URL. Web clients should still resolve it through `resolveBackendResourceUrl` or the central media URL helper when placing it in `img.src`.
- `metadata.reading_direction` may be `ltr`, `rtl`, or `unknown`.

**Verification command:**

```powershell
uv run pytest tests/test_comic_library_repository_unit.py tests/test_content_catalog_router_unit.py -v
```

Expected: catalog fields are present and route-level comic catalog behavior remains stable.

## Task 3: Freeze Units Contract

**Endpoint:**

```http
GET /api/content/units/comic/{item_id}
GET /api/content/units/comic/{item_id}/with-status
```

**Required response shape:**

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
      "progress_unit": "page",
      "capabilities": {
        "has_catalog": true,
        "has_units": true,
        "has_text": false,
        "has_segments": false,
        "has_audio": false,
        "has_images": true,
        "has_timeline": false,
        "has_region_alignment": false,
        "supports_tts_fallback": false,
        "supports_highlight": false,
        "supports_sentence_study": false
      }
    }
  ]
}
```

Rules:

- `/with-status` may later include progress status fields, but it must preserve the same unit identity and `source_id`.
- Clients must open the reader from `units[0].source_id`.
- `sentence_count` remains `0` for image-page comics.
- `progress_total` must equal page count.

**Verification command:**

```powershell
uv run pytest tests/test_content_catalog_router_unit.py tests/test_content_progress_service_unit.py::test_resolve_comic_unit_metadata_returns_page_total -v
```

Expected: units and page-total metadata pass.

## Task 4: Freeze Bundle Contract

**Endpoint:**

```http
GET /api/content/bundle?source_id=comic:{item_id}:0
```

**Required top-level response shape:**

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

**Required page ref shape:**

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

**Stable optional page ref fields:**

```json
{
  "locator": "internal/archive/entry.jpg",
  "byte_size": 12345,
  "width": 1200,
  "height": 1800,
  "roles": ["cover"]
}
```

**Required image block shape:**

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

**Stable optional image block fields:**

```json
{
  "image_width": 1200,
  "image_height": 1800,
  "caption": null
}
```

Rules:

- `metadata.page_refs.length` must equal `metadata.page_count`.
- `blocks` should contain one `image` block per page.
- `page_refs[index].asset_path` and matching image block `image_path` should point to the same opaque asset path.
- Clients may use `page_refs` as the primary page list and `blocks` as compatibility data for the shared content renderer shape.
- Clients must not depend on `locator`; it is backend/debug metadata only.

**Verification command:**

```powershell
uv run pytest tests/test_comic_manifest_builder_unit.py tests/test_content_bundle_router_unit.py -v
```

Expected: bundle contract tests pass.

## Task 5: Freeze Asset Contract

**Endpoint:**

```http
GET /api/content/asset?source_id=comic:{item_id}:0&path=pages/{index}
```

Rules:

- `path` must come from `page_ref.asset_path` or block `image_path`.
- Supported paths are opaque `pages/{index}` values.
- Clients must not send ZIP entry names.
- Successful response returns raw image bytes.
- `Content-Type` must match the image type when known.
- Missing pages or unsafe paths return a controlled error, not filesystem traversal.
- Browser URL sinks must use centralized backend-origin helpers.

Web consumption rule:

```ts
import { resolveBackendResourceUrl } from "../utils/mediaUrl";

const imageUrl = resolveBackendResourceUrl(
  `/api/content/asset?source_id=${encodeURIComponent(sourceId)}&path=${encodeURIComponent(page.asset_path)}`,
);
```

Use the actual relative import path for the caller. Do not hardcode relative `/api/content/asset?...` strings directly in views or components.

**Verification command:**

```powershell
uv run pytest tests/test_comic_archive_reader_unit.py tests/test_content_bundle_router_unit.py -v
pnpm --filter @lumoralingo/web run lint:asset-url
```

Expected: asset safety tests pass and the web asset URL guardrail remains green.

## Task 6: Freeze Progress Contract

**Endpoint:**

```http
GET /api/content/progress?source_type=comic&source_id=comic:{item_id}:0
PUT /api/content/progress
```

**PUT request shape:**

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

**Response shape:**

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
- Clients may cache progress locally for responsiveness, but backend `ContentProgress` is the source of truth for resume.

**Verification command:**

```powershell
uv run pytest tests/test_content_progress_service_unit.py tests/test_content_progress_router_unit.py -v
```

Expected: comic page progress validation and persistence tests pass.

## Task 7: Freeze Generated Type Contract

**Files:**

- Verify or modify: `packages/api/src/schema.d.ts`
- Verify or modify: `apps/web/src/types/schema.d.ts`
- Verify or modify: `apps/web/openapi.json`

**Step 1: Generate types**

Run:

```powershell
pnpm turbo gen:types
```

Expected: command succeeds.

**Step 2: Inspect schema contract**

Run:

```powershell
git diff -- packages/api/src/schema.d.ts apps/web/src/types/schema.d.ts apps/web/openapi.json
```

Expected:

- `SourceType` includes `comic`.
- `ContentProgressRequest.source_type` includes `comic`.
- `ContentAnchor.kind` includes `page`.
- `ContentBlock` image fields remain available.
- No unrelated API schema churn.

## Task 8: Add A Contract Snapshot Document

**Files:**

- Create: `docs/playbooks/comic-content-protocol.md`
- Or append to an existing content-renderer/backend protocol playbook if the user prefers consolidation

**Step 1: Write the snapshot**

The snapshot should contain:

```markdown
# Comic Content Protocol

Stable source type: `comic`
Stable source id: `comic:{item_id}:0`
Stable asset path: `pages/{index}`
Stable progress anchor: `{ kind: "page", index }`
Primary page list: `bundle.metadata.page_refs`
Compatibility page blocks: `bundle.blocks[type=image]`
```

**Step 2: Include endpoint examples**

Include examples for:

```text
GET /api/content/catalog/comic
GET /api/content/units/comic/{item_id}
GET /api/content/bundle?source_id=comic:{item_id}:0
GET /api/content/asset?source_id=comic:{item_id}:0&path=pages/{index}
PUT /api/content/progress
```

**Step 3: Include client rules**

Include:

```text
Do not use ZIP entry names in clients.
Do not build asset URLs outside central media URL helpers.
Do not assume dimensions are present.
Do not assume `item_id` equals filename.
Do not implement text learning overlays for comic image pages in this phase.
```

## Task 9: Final Protocol Freeze Gate

**Files:**

- Read: `docs/playbooks/comic-content-protocol.md` if created
- Read: generated schema diffs
- Read: backend acceptance evidence

**Step 1: Confirm backend acceptance is complete**

Expected: `docs/plans/2026-05-05-comic-backend-acceptance-verification.md` has been executed and all acceptance criteria passed.

**Step 2: Confirm generated types are current**

Run:

```powershell
pnpm turbo gen:types
git status --short
```

Expected: no unexpected generated API diffs remain.

**Step 3: State freeze result**

Expected final result:

```text
Comic protocol frozen for Web reader implementation.
```

Do not start Web or Mobile reader implementation until this gate passes.
