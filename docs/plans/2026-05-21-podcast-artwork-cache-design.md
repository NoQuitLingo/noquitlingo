# Podcast Artwork Cache Design

**Goal:** Add a maintainable podcast artwork thumbnail cache for DB-backed feed and episode artwork without changing search/trending discovery behavior.

**Scope:** Podcast feeds and episodes already stored in the database. Podcast search/trending artwork remains direct remote URL in v1. Local-book, remote Reading, and comic covers are out of scope.

---

## Current Flow

- iTunes search/trending returns `artwork_url` directly from Apple/CDN data.
- RSS parsing stores feed artwork in `PodcastFeed.image_url`.
- RSS parsing stores episode artwork in `PodcastEpisode.image_url`.
- Source subscription refresh copies podcast artwork into `ContentSource.cover_url` and `SourceItem.cover_url`.
- APIs expose raw `image_url` / `artwork_url` values.
- Web and Mobile often render those raw remote URLs directly.
- Existing proxy routes exist, but are not consistently used by UI and need stronger URL safety/resource limits before becoming a core path.

## Chosen Approach

Treat podcast artwork as public metadata and generate cached thumbnails lazily for DB-backed feed/episode artwork.

V1 does not pre-cache search/trending artwork. Search results and charts continue using direct remote URLs.

## Why Podcast-Specific Routes

Podcast artwork belongs to podcast feed/episode identities, not to content `source_id + path` assets.

Use podcast-specific routes backed by a shared internal cover cache helper:

```text
GET /api/podcast/feed/{feed_id}/artwork?variant=thumb&v=...
GET /api/podcast/episode/{episode_id}/artwork?variant=thumb&v=...
```

The route resolves the feed/episode from DB, obtains its stored artwork URL, and lazily generates/serves a thumbnail. It must not proxy arbitrary user-provided URLs.

## Public Metadata Policy

Podcast feed/episode artwork is treated as public metadata in v1.

Implications:

- Artwork routes do not require subscription ownership.
- They should still not be arbitrary URL proxies.
- Cache headers can be public if the route does not use user tokens.
- Existing `image_url` / `artwork_url` fields remain as fallback.

Recommended headers for cached thumbnails:

```text
Cache-Control: public, max-age=604800, stale-while-revalidate=86400
```

If a future route includes versioned content-addressed URLs, immutable caching can be considered.

## Lazy Generation

On first request for a feed/episode artwork thumbnail:

1. Load feed/episode from DB.
2. Pick source URL:
   - episode artwork if present;
   - otherwise feed artwork fallback.
3. Validate URL is HTTP(S).
4. Reject loopback/private/link-local hosts after DNS resolution.
5. Stream download with max byte limit.
6. Validate raster image MIME/bytes.
7. Generate WebP thumbnail, with JPEG/PNG fallback if needed.
8. Save under `CONTENT_ROOT/cache/covers/podcast/...`.
9. Serve cached thumbnail.

Subsequent requests should hit the cache.

## Cache Layout

Use source URL hash for dedupe:

```text
CONTENT_ROOT/cache/covers/podcast/<hash-prefix>/<url-hash>-thumb.webp
```

The public route should resolve by feed/episode ID first, then derive the source URL hash. Do not expose a generic URL hash proxy in v1.

## Metadata

V1 can be file-only to avoid a migration, but a table is cleaner if multiple domains will share cache status later.

Recommended future table:

```text
cover_asset_cache(
  id,
  scope_type,
  scope_key,
  source_url,
  source_url_hash,
  thumbnail_asset_key,
  mime,
  width,
  height,
  version,
  etag,
  last_modified,
  status,
  last_error,
  last_checked_at,
  created_at,
  updated_at
)
```

For v1, file-only cache with deterministic source URL hash is acceptable if errors fail back to raw artwork URLs.

## API Response Contract

Keep existing fields:

- `image_url`
- `artwork_url`
- `cover_url`

Add optional structured artwork/cover fields only where DB-backed feed/episode APIs can emit them:

```json
{
  "artwork": {
    "thumbnail_url": "/api/podcast/feed/123/artwork?variant=thumb",
    "image_url": "https://original.example/image.jpg",
    "version": null
  }
}
```

For source shelf/list items, use the existing `cover.thumbnail_url` shape if practical so Web/Mobile list resolvers can consume it without podcast-specific logic.

## Client Contract

V1 search/trending remains direct remote URLs.

For DB-backed podcast library/feed/episode views, clients should prefer structured thumbnail fields when present and fall back to existing raw URL fields.

No protected asset token behavior should be needed if podcast artwork routes are public metadata.

## Security Requirements

- Do not proxy arbitrary request URLs.
- Only fetch URLs stored on DB feed/episode rows.
- Allow only HTTP(S).
- Reject private, loopback, link-local, and malformed hosts after DNS resolution.
- Enforce max download bytes, timeout, and redirect limits.
- Validate decoded image bytes with Pillow.
- Reject SVG/scriptable formats in v1.
- Prefer generated WebP/JPEG/PNG output, not original bytes.

## Testing

Backend tests:

- Feed artwork thumbnail lazy generation from `PodcastFeed.image_url`.
- Episode artwork thumbnail uses `PodcastEpisode.image_url` first and feed fallback second.
- Cache hit avoids repeated remote download.
- Invalid URL/private IP/oversize/bad MIME returns safe fallback/404 and does not write cache.
- Routes do not accept arbitrary URL query proxying.

Client tests:

- Podcast DB-backed components prefer `artwork.thumbnail_url` or `cover.thumbnail_url` over raw `image_url` when present.
- Search/trending components continue accepting raw remote `artwork_url`.

Runtime/HAR checks:

- Podcast feed/detail/library screens request cached thumbnail routes after warm-up.
- Search/trending still uses direct remote artwork URLs in v1.
- No repeated large third-party artwork downloads for DB-backed episode lists after warm cache.

## Non-Goals

- No search/trending artwork cache in v1.
- No mandatory subscription access check for podcast artwork v1.
- No arbitrary URL proxy endpoint.
- No offline artwork guarantee in v1.
- No shared DB table unless implementation needs it.

## Open Questions

- Should lazy generation happen synchronously on first image request or enqueue background generation and return raw fallback first?
- What max byte size should be used for podcast artwork downloads?
- Should feed refresh opportunistically warm only feed-level artwork, while episode artwork remains lazy?
