# Remote Source Cover Cache Design

**Goal:** Move subscribed remote Reading item covers away from large inline/base64 payloads and into backend-owned cached thumbnail assets, while reusing the existing Web/Mobile thumbnail-first cover contract.

**Scope:** Subscribed remote Reading source item covers whose `cover_url` is a `data:image/...;base64,...` URI. Source-level covers, HTTP(S) cover downloading, podcast artwork, comic covers, and local-book cover handling stay out of scope for v1.

---

## Problem

Some remote Reading sources, such as New Yorker, provide cover images as `data:image/jpeg;base64,...` values in source item JSON. Those values are stored as `SourceItem.cover_url` and returned in shelf payloads.

This creates several issues:

- `include_cover=true` shelf responses can become several megabytes.
- Browser DevTools shows many `data:image/jpeg` image entries instead of cacheable URLs.
- Image bytes are embedded in JSON, so HTTP image caching is poor.
- Web and Mobile cannot benefit from the local-book `cover-thumb&v=...` style thumbnail flow.

The local-book cover path already has a better model: original image semantics are preserved, generated thumbnails are stored under `CONTENT_ROOT/cache/covers`, and clients consume backend-emitted thumbnail URLs through one resolver.

## Non-Goals

- Do not change local-book cover caching. It already has `cover-thumb` and access checks.
- Do not optimize podcast artwork in this pass.
- Do not require clients to synthesize cache URLs.
- Do not force HTTP(S) remote artwork to be downloaded eagerly in refresh.
- Do not implement source-level remote cover caching in v1.
- Do not implement original-image variant caching in v1; generate thumbnails only.
- Do not remove `cover_url`; keep it as compatibility/fallback/original-source metadata.

## Chosen Approach

Use a hybrid backend cache strategy:

- `data:image/...;base64,...` item covers are decoded and cached during subscribed Reading source refresh.
- HTTP(S) cover URLs are preserved initially and may be cached later by background/on-demand work.
- Shelf responses prefer cached thumbnail URLs when available.
- If no cached thumbnail exists, responses fall back to the original `cover_url`.

Expose cached covers through a new generic cover asset endpoint instead of overloading `/api/content/asset` with fake `source_id` values.

## Why Hybrid

Base64 covers are already present in the fetched JSON payload. Decoding and caching them during refresh removes large image bytes from future shelf responses without adding network requests.

HTTP(S) covers are different. Eagerly downloading every remote HTTP image during refresh can slow refresh and add provider/network failure modes. Keeping those as fallback URLs first is lower risk.

## Data Model

Store cache metadata in source/source-item detail JSON, not in client-only fields.

For source item covers:

```json
{
  "cover": {
    "cache_scope": "remote-reading-item",
    "cover_id": "remote-reading-item:<opaque-or-hmac-id>",
    "thumbnail_asset_key": "remote-reading/items/<safe-id>/<version>-thumb.webp",
    "version": "<hash-prefix>",
    "thumbnail_mime": "image/webp",
    "image_mime": "image/jpeg",
    "width": 320,
    "height": 480,
    "source_fingerprint": "<sha256-of-original-bytes>",
    "access_policy": "subscription_required"
  }
}
```

Exact metadata can stay minimal in implementation. The important contract is that `thumbnail_asset_key`, `version`, MIME, scope, and access policy are server-generated and available to build URLs and enforce access. Remote JSON must not be allowed to inject `cover_id`, `asset_key`, MIME, or `access_policy` values.

`cover_id` must not be a raw provider item ID. It should be either opaque or HMAC-bound to a server-side secret. A practical v1 format is a typed ID derived from `SourceItem.id` plus version/HMAC, resolved back through indexed DB columns before file lookup. Do not implement endpoint resolution by scanning JSON metadata.

## Cache Layout

Use the existing cover cache root:

```text
CONTENT_ROOT/cache/covers/
```

Add remote Reading namespaces:

```text
CONTENT_ROOT/cache/covers/remote-reading/items/<safe-id>/<version>-thumb.webp
```

Use safe path segments and reject absolute paths or `..`, matching the local-book cover cache safety pattern.

## API Contract

Add a generic authenticated cover asset endpoint:

```text
GET /api/content/cover-asset?cover_id=<id>&variant=thumb&v=<version>
```

The endpoint resolves `cover_id` to persisted metadata, verifies access, reads the cached file, and returns the image bytes.

Recommended response headers:

- Versioned thumbnail: `Cache-Control: private, max-age=31536000, immutable`
- Unversioned or fallback responses, if any: `private, max-age=86400`

## Access Check

The cover asset endpoint must not be a direct file server. It must verify the current user can access the source or item represented by `cover_id`.

Policies:

- `subscription_required`: allow if the current user has an active subscription to the source that owns the `SourceItem`.

This keeps the model aligned with local-book cover serving: file existence is not enough to grant access.

Implementation must join `SourceItem -> ContentSource -> UserSourceSubscription`, requiring all of these to be active and the subscription to belong to the current user. Return `401` for unauthenticated requests and collapse missing/inactive/unauthorized/missing-file cases to `404` to avoid existence leaks.

Web and Mobile must treat `/api/content/cover-asset` as a protected backend asset, the same way they already treat `/api/content/asset`, so browser/native image requests can use the existing query-token/header fallback.

## Response Builder Contract

Remote Reading shelf items should use the same `CoverResource` shape already used by local-book:

```json
{
  "cover_url": null,
  "cover": {
    "thumbnail_url": "/api/content/cover-asset?cover_id=...&variant=thumb&v=...",
    "image_url": null,
    "version": "..."
  }
}
```

When a base64 cover is successfully cached, normal shelf/list API responses must not return the original data URI in `cover_url`. Keep original/fallback metadata server-side if needed, but do not re-embed large base64 image bytes in JSON. This is required to satisfy the payload-size goal.

If no cached thumbnail exists:

```json
{
  "cover_url": "<original-http-or-data-url>",
  "cover": {
    "thumbnail_url": null,
    "image_url": null,
    "version": null
  }
}
```

For summary/catalog/discover-style payloads, `thumbnail_url` should only contain a true cached thumbnail URL. It should not be populated with original `cover_url`.

## Client Contract

No new client-specific cover selection logic is required.

Web and Mobile should continue using:

```text
cover.thumbnail_url -> thumbnail_url -> cover_url
```

Clients must not construct `/api/content/cover-asset` URLs. They only consume URLs returned by backend responses.

## Refresh Flow

During remote Reading source refresh:

1. Fetch remote source JSON.
2. For each item-level `cover_url`:
   - If it is `data:image/...;base64,...`, decode it.
   - Validate MIME and image bytes.
   - Enforce max decoded bytes, max pixels, allowed raster formats, and Pillow decompression-bomb protections.
   - Generate a WebP thumbnail, with JPEG/PNG fallback if WebP encoding is unavailable.
   - Write cache files under `CONTENT_ROOT/cache/covers/remote-reading/...`.
   - Store cover metadata in source/item `detail_json["cover"]`.
   - Suppress the base64 `cover_url` from normal API responses once cached.
3. If it is HTTP(S), keep `cover_url` and do not block refresh on download.

Cover processing is CPU/blocking I/O work. Implement it as sync helpers invoked through `run_in_threadpool` or an equivalent bounded worker path; do not do Pillow work inline in an async refresh loop.

Before decoding, compare the incoming source fingerprint against existing `detail_json["cover"].source_fingerprint`. If unchanged and the cache file exists, reuse existing metadata. If processing fails, preserve existing valid cover metadata when possible instead of dropping it.

## Error Handling

- Invalid base64: keep `cover_url` fallback, do not fail the whole refresh.
- Unsupported image format: keep `cover_url` fallback.
- Pillow/image processing failure: keep `cover_url` fallback.
- Cache write failure: keep `cover_url` fallback and log a warning.
- Cover asset request for missing file: return `404`.
- Cover asset request without access: return `404` after authentication succeeds.

## Migration Strategy

Existing remote source items may already have base64 `cover_url` values in the database.

Migration can be lazy:

- On next source refresh, decode/cache base64 covers and populate metadata.
- No database migration is required for the first pass.
- Existing payloads continue to work through `cover_url` fallback until refreshed.

Optional maintenance script later:

```text
uv run python scripts/rebuild_remote_cover_cache.py --source-type reading
```

## Testing Strategy

Backend unit tests should cover:

- Base64 data URI decode creates thumbnail metadata and cache files.
- Cached base64 covers do not emit the original data URI in shelf `cover_url`.
- Invalid data URI falls back without failing refresh.
- HTTP(S) cover URL is preserved and not eagerly downloaded.
- Shelf response emits `cover.thumbnail_url` for cached remote covers.
- `thumbnail_url` remains `null` when no real thumbnail exists.
- Cover asset endpoint enforces subscription access through DB joins.
- Cover asset endpoint rejects traversal/absolute asset paths.
- Cache headers are long-lived for versioned assets.
- Web/Mobile treat `/api/content/cover-asset` as a protected backend image endpoint.

Web/Mobile tests should mostly remain resolver-level and integration-level:

- Existing `cover.thumbnail_url -> thumbnail_url -> cover_url` tests should cover remote cached URLs automatically.
- Add one payload fixture test if a component has source-level remote covers.

## HAR Acceptance Criteria

For a remote Reading source such as New Yorker:

- `include_cover=true` shelf payload should not contain large `data:image/jpeg;base64,...` item cover values for successfully cached covers after refresh.
- Rendered item cover images should request `/api/content/cover-asset?...variant=thumb&v=...` where cached thumbnails exist.
- `data:image/jpeg` image entries should drop substantially or disappear for cached item covers.
- `cover_url` fallback may remain for HTTP(S) covers or failed cache conversions.
- `/api/content/cover-asset` image requests should return `200` or `304`, not repeated `401`/`403` failures.
- No image requests should bypass access control by reading static cache paths directly.

## Open Questions

- Should HTTP(S) remote covers get an async background cache job in the same phase, or remain a later enhancement?
- Should cached remote covers be garbage-collected when source items disappear from the index?
- Should source-level covers use authenticated discover-visible access or public metadata when implemented later?

## Recommended First Implementation Slice

Implement the smallest useful slice:

1. Base64 data URI decoding and thumbnail-only cache for subscribed remote Reading source item covers.
2. `cover.thumbnail_url` emission in shelf responses.
3. Generic `/api/content/cover-asset` endpoint with subscription-required access for item covers.
4. Web/Mobile protected asset recognition for `/api/content/cover-asset`.
5. Suppression of cached base64 `cover_url` from normal shelf/list responses.

Leave source-level covers, HTTP(S) remote cover downloading, original image variants, and garbage collection for later slices.
