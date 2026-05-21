# Cover Resource Loading Design

## Context

Opening `http://localhost:5173/sources?tab=library` with a large local book library currently triggers many cover asset requests at once. The HAR from `D:\Downloads\localhost.har` showed 111 `GET /api/content/asset?...&path=cover` requests. Most were scheduled around the same timestamp, but later requests spent most of their duration in browser `blocked` time. The slowest observed local-book cover request spent about 15.8s blocked and about 0.9s waiting for the backend.

This means the page is not intentionally awaiting covers one-by-one. The current behavior mounts too many image elements at once, and the browser queues same-origin HTTP/1.1 image requests. The backend also contributes avoidable work because local-book cover assets are resolved by scanning the local library and reading original cover bytes per asset request.

The mobile sources screen has the same class of problem. It renders shelf items through `ScrollView` plus `items.map`, uses React Native `Image`, and hydrates covers separately. That can mount every shelf image immediately on large libraries.

## Goals

- Use thumbnails for list/grid surfaces and reserve original cover images for detail or full-size contexts.
- Give Web and Mobile the same cover resource semantics.
- Avoid per-image local-library scans and repeated EPUB cover extraction on backend asset requests.
- Make cover URLs cacheable and versioned so unchanged covers can use long-lived caches.
- Keep current routes working while migrating incrementally.
- First reduce the visible `/sources?tab=library` performance issue for local-book shelf covers.
- Keep the architecture extensible, but only expand to nav, discover, audiobook, and comic surfaces after measuring that they have the same problem.

## Non-Goals

- Do not redesign the visual layout of source cards.
- Do not replace the unified content protocol.
- Do not remove legacy `cover_url` in the first migration phase.
- Do not require all content providers to generate perfect thumbnails before clients can ship lazy loading improvements.
- Do not migrate nav, discover, audiobook, or comic cover schemas in the first durable backend change.
- Do not add visual metadata such as dominant colors or blurhash until a UI consumes it.

## Current Problems

### Web

- `SourceSubscriptionsView` fetches `/api/subscriptions/{id}/shelf?include_cover=false`, then hydrates covers with `include_cover=true`.
- `ShelfItemsGrid` maps every shelf item into an `<img src=...>` once cover URLs arrive.
- Cover `<img>` elements do not use `loading="lazy"`, `decoding="async"`, or explicit priority control.
- All list cards use the same legacy `cover_url`, which points to original cover assets for local books.

### Mobile

- `SourcesScreen` renders the source library inside a `ScrollView`.
- `SourceShelfGrid` maps all items and uses React Native `Image`.
- Non-visible rows can be mounted immediately, causing image work before the user scrolls.
- Mobile cover auth appends tokens for protected `/api/content/asset` URLs, making URL identity depend on token state.

### Backend

- `get_local_book_cover_asset()` calls `_find_local_book_record()`, which scans `CONTENT_ROOT/library/books` for every cover asset request.
- Local-book cover responses return original cover bytes and `Cache-Control: public, max-age=86400`.
- The asset URL has no explicit content version, so long-lived immutable caching is unsafe.
- The shelf response only has legacy `cover_url`; clients cannot distinguish thumbnails from originals.

## Recommended Architecture

Adopt a minimal cover resource model for source shelf items first, then generate/cache local-book thumbnails during source refresh or content indexing. This is intentionally narrower than a platform-wide cover resource system: the first durable backend change is local-book shelf covers only.

### Cover Model

Add a structured cover field to `ShelfItem` while keeping `cover_url` as a legacy fallback. Other content surfaces can adopt the same model later when there is measured need.

```ts
type CoverResource = {
  thumbnail_url?: string | null;
  image_url?: string | null;
  version?: string | null;
};
```

Do not include visual metadata in the initial contract. Add fields such as dominant color or blurhash only when a committed UI requires them and the generation pipeline exists.

Client resolution order for list/grid surfaces:

1. `cover.thumbnail_url`
2. `cover_url` legacy fallback
3. generated fallback card or monogram

Client resolution order for detail/full-size surfaces:

1. `cover.image_url`
2. `cover.thumbnail_url`
3. `cover_url` legacy fallback
4. generated fallback card or monogram

### URL Semantics

Use resource paths with explicit size intent:

- `path=cover-thumb` for list/grid thumbnails.
- `path=cover` for original or best available cover image.

`cover-thumb` is a reserved derived asset key, not a provider file path. Clients must never guess or synthesize it. Clients may only use thumbnail URLs emitted by backend response builders.

Version the URL when possible:

```text
/api/content/asset?source_id=local-book:{book_id}:0&path=cover-thumb&v={cover_version}
```

The `v` parameter should come from a source fingerprint. For local stopgap behavior, `mtime + size` is acceptable to invalidate common changes without hashing large books during every request. For one-year immutable caching, prefer a hash of the extracted cover bytes or generated thumbnail bytes when the thumbnail is created.

### Backend Storage

Store generated thumbnails under `CONTENT_ROOT/cache/covers`.

```text
CONTENT_ROOT/cache/covers/{source_type}/{item_id}/{version}-thumb.webp
```

Initial metadata can live in `SourceItem.detail_json` to keep the change small. Persist stable asset metadata, not rendered API URLs. A single backend cover metadata helper should own parsing, validation, and response URL derivation so `detail_json["cover"]` reads do not spread across indexers, shelf builders, nav builders, and providers.

```json
{
  "cover": {
    "thumbnail_asset_key": "local-book/local-book-.../abc-thumb.webp",
    "image_asset_key": "local-book/local-book-.../original-cover.jpg",
    "version": "abc",
    "thumbnail_mime": "image/webp",
    "image_mime": "image/jpeg",
    "width": 320,
    "height": 480,
    "source_fingerprint": "mtime-size-or-hash"
  }
}
```

If this grows beyond local needs, move it to dedicated resource index columns or a `content_assets` table. The first implementation should avoid a new table unless `detail_json` becomes insufficient.

### Thumbnail Generation

Generate thumbnails during source refresh or indexing, not during normal image requests. The first backend implementation should target local-book shelf items only.

Thumbnail generation must not block FastAPI event-loop paths. Pillow work, EPUB resource reads, filesystem scans, and large file I/O should run in a sync worker, `run_in_threadpool`, or a bounded background job. Concurrency must be capped so a large local library cannot start hundreds of simultaneous image operations. A failed thumbnail job should mark only that item as missing a thumbnail and must not fail the entire shelf response.

Refresh behavior should be explicit. The first implementation may perform bounded best-effort thumbnail generation during refresh, but it should not make the entire shelf refresh wait for every thumbnail in a huge library. If a thumbnail is pending, skipped by a time/concurrency budget, or fails, the item should return with `cover.thumbnail_url = null` and continue to use fallback rendering or legacy `cover_url`.

Recommended thumbnail profile:

- Dimensions: fit within `320x480`.
- Format: `webp` when Pillow supports it, otherwise JPEG.
- Quality: `75-82` for WebP/JPEG.
- Orientation: preserve portrait aspect, do not crop unless source has extreme dimensions.
- Failure mode: keep `thumbnail_url` empty and allow clients to fall back to `image_url` or `cover_url`.

For local books:

- Prefer Calibre-style external `cover.jpg/jpeg/png` when present.
- Otherwise extract cover from EPUB or converted EPUB cache.
- Do not convert MOBI/AZW/AZW3 just to produce a thumbnail during ordinary page load.
- If conversion is required and unavailable, return fallback metadata and no thumbnail.

### Asset Serving

Asset requests should resolve through indexed metadata or deterministic cache paths.

- `cover-thumb` should read the cached thumbnail file directly.
- `cover` may read the original external cover path or extracted cover resource, but should avoid a full library scan by using indexed detail metadata.
- When indexed metadata is missing, the endpoint may use the existing fallback scan for compatibility, but this should be treated as a slow path.

Asset serving must not accept client-controlled filesystem paths. The request should identify a source item and a logical asset path, then server-side metadata should resolve that logical path to an approved asset key. Every resolved path must be normalized and verified to stay under an approved root such as `CONTENT_ROOT/cache/covers` or the known local book folder/cache root. The endpoint must keep the existing user/source access checks before reading cached or original files.

Local-book covers and thumbnails are not globally readable by any authenticated user. They must use the same user/source/item access policy as the shelf item that advertises them. If a user cannot see the source item in their active library context, the derived thumbnail and original cover should not be served.

Cache headers:

- Versioned thumbnails without long-lived token query parameters: `Cache-Control: private, max-age=31536000, immutable`.
- Versioned public remote covers where no user data is involved: `public, max-age=31536000, immutable`.
- Unversioned legacy cover URLs: keep a shorter TTL and add `ETag` or `Last-Modified` later.

Use `private` for local/user-owned resources unless the resource is explicitly public.

## Web Design

### Phase 1 Client Stopgap

Apply low-risk image loading controls on existing `cover_url` usage:

- Add `loading="lazy"` to non-priority list images.
- Add `decoding="async"`.
- Give only the first cover, or at most the first row, `fetchpriority="high"` and eager loading.
- Keep every other list cover lazy with normal/auto priority.
- Keep fixed aspect-ratio wrappers to avoid layout shifts.

This directly reduces the current HAR symptom without waiting for backend thumbnail work.

### Unified Cover Consumption

Add a shared Web cover resolver that accepts either a structured `cover` object or a legacy URL.

Responsibilities:

- Prefer thumbnails for list cards.
- Keep `resolveBackendResourceUrl` as the only path for backend resource URL resolution.
- Preserve `accessTokenFallback: auto` for cross-origin desktop until auth is redesigned.
- Avoid ad-hoc `/api/...` string composition in components.

Apply it to:

- `ShelfItemsGrid`

Do not migrate nav collection cards, discover preview stacks, audiobook cards, or comic cards in the first backend contract change. Reuse the resolver there later only after those surfaces show the same performance problem.

## Mobile Design

### Phase 1 Client Stopgap

Replace large source-library `ScrollView + map` rendering with a virtualized list. This is a real screen-architecture slice, not a trivial image attribute change, because the current page-level `ScrollView` owns the scroll container.

Preferred option:

- Use FlashList if the app already accepts the dependency and it fits Expo SDK constraints.
- Otherwise use React Native `FlatList` first.

List requirements:

- Render two-column cards through `numColumns={2}` or an equivalent grid layout.
- Keep item components memoized.
- Avoid inline expensive work inside item render paths.
- Ensure menu overlays still work for per-card download actions.
- Do not nest the virtualized shelf grid inside a same-axis parent `ScrollView`.
- Make the virtualized list the scroll owner and move page header, filters, empty states, and loading states into list header/footer/empty components.

Image requirements:

- Use `expo-image` for source/library covers.
- Use `contentFit="cover"`.
- Use memory/disk cache policy appropriate for remote covers.
- Keep fallback cards for missing thumbnails.

### Unified Cover Consumption

Create a mobile cover resolver equivalent to Web:

- Prefer `cover.thumbnail_url` for lists.
- Fall back to legacy `cover_url`.
- Keep protected asset handling centralized.
- Keep mobile account/backend scope in cache keys so images do not leak across active account contexts.

Mobile should not depend on token query parameters as the long-term primary strategy. It can keep current header/token fallback short-term because React Native images need explicit auth handling for protected assets.

## Auth Design

Short-term:

- Keep token fallback for protected image URLs to avoid breaking desktop and mobile.
- Keep resource URL resolution centralized.
- Do not combine long-lived immutable cache semantics with canonical URLs that include long-lived JWT query parameters.

Medium-term:

- Prefer same-origin cookie or refresh-cookie fallback for Web images.
- Prefer headers or short-lived signed resource URLs for Mobile.
- Avoid long-lived JWT query params in stable thumbnail URLs because they pollute cache keys and can appear in logs/HAR exports.

Long-term:

- Treat protected cover URLs as signed, scoped, and short-lived, or serve them through authenticated sessions without embedding access tokens in the canonical URL.
- Keep version identity separate from auth identity so cache reuse is possible inside the same account/session.

## Data Flow

### Refresh/Index Time

1. Source refresh scans or fetches source items.
2. For each item with a cover candidate, compute a cover version.
3. Generate or validate cached thumbnail for the version.
4. Persist structured cover asset metadata on `SourceItem` or a later asset index.
5. The cover metadata helper validates metadata and derives `cover.thumbnail_url` and `cover.image_url` for shelf responses.
6. Shelf responses include both structured `cover` and legacy `cover_url`.

### Render Time

1. Client fetches shelf/source summary.
2. List cards resolve `cover.thumbnail_url`.
3. Web/browser lazy loading or Mobile virtualized list limits mounted images.
4. Asset endpoint reads cached thumbnail by indexed path.
5. Versioned thumbnail cache prevents repeat transfers.

### Fallback Time

1. If thumbnail metadata is absent, client falls back to legacy `cover_url`.
2. If legacy cover is absent or fails, card fallback renders immediately.
3. Backend can use existing slow scan fallback only for legacy compatibility.

## Migration Plan

### Phase 1a: Web Stopgap

- Add Web image lazy loading and async decoding on source library cards.
- Keep API unchanged.
- Re-capture HAR for `/sources?tab=library` before deciding whether deeper Web list virtualization is needed.

### Phase 1b: Mobile Source Library Virtualization

- Treat Mobile virtualization as a separate screen-architecture slice.
- Replace the source library `ScrollView + map` shelf rendering with a virtualized grid.
- Use `expo-image` for Mobile source covers.
- Move header, selector, empty, loading, and footer content into virtualized list components as needed.
- Keep API unchanged.

### Phase 2: Add Unified Cover Contract

- Add `CoverResource` schema to backend response models.
- Add `cover` to shelf items first.
- Regenerate TypeScript schema with `pnpm turbo gen:types`.
- Update Web/Mobile shelf builders and card components to prefer thumbnails.
- Preserve `cover_url` for compatibility.
- Allow `cover.thumbnail_url` to be `null` until Phase 3 creates thumbnails.
- Do not let clients synthesize `cover-thumb` URLs. Clients may only use URLs emitted by the backend.
- Defer source summaries, discover details, audiobook records, comic catalog cards, and nav cards until a measured need exists.

### Phase 3: Generate and Serve Cached Thumbnails

- Add backend cover thumbnail service.
- Generate local-book shelf thumbnails during source refresh/index.
- Add `cover-thumb` asset path support.
- Resolve local-book cover assets from indexed metadata before falling back to scanning.
- Add cache headers for versioned thumbnails.
- Backfill existing `source_items` through the normal source refresh path and document whether `uv run python scripts/rebuild_content_index.py --scope all` participates.
- Clean up stale thumbnails for removed, renamed, or version-changed local books without deleting files outside the approved cover cache root.

### Phase 4: Auth and Cache Hardening

- Add `ETag` or `Last-Modified` support for legacy unversioned covers.
- Reduce long-lived token query usage.
- Consider signed resource URLs or authenticated cookie/header strategies per platform.
- Document final cover resource contract in the content/source subscription playbooks.
- Only after this phase should non-shelf surfaces consider long-lived canonical thumbnail URLs.

## Testing Strategy

### Backend

- Unit test local-book cover version computation.
- Unit test thumbnail generation fallback behavior.
- Unit test thumbnail generation runs through the sync/threadpool/background seam rather than directly inside async request handlers.
- Unit test `cover-thumb` asset resolution without scanning when indexed metadata exists.
- Unit test cache asset path normalization rejects traversal and paths outside approved roots.
- Unit test the cover metadata helper is the only parser/URL derivation path for shelf cover metadata.
- Integration test shelf response includes structured `cover` while keeping `cover_url`.
- Integration test a user without access to a source item cannot read its local-book thumbnail.
- Regression test missing cover does not fail shelf listing.

### Web

- Unit/behavior test cover resolver priority: thumbnail, legacy, fallback.
- Component test `ShelfItemsGrid` renders lazy/async image attributes.
- Asset URL lint remains the guardrail for centralized resource URL resolution.

### Mobile

- Unit test mobile cover resolver priority.
- Component test source shelf uses virtualized list primitives.
- Component test the virtualized grid is not nested inside a same-axis `ScrollView` for the shelf content.
- Component test protected asset source construction remains account/token aware.
- Run mobile style guardrail after UI changes.

### Manual/Performance Verification

- Capture HAR for `/sources?tab=library` before and after Phase 1.
- Confirm initial cover requests approximate visible cards, not full shelf size.
- Confirm total `blocked` time for cover requests drops sharply.
- Confirm thumbnail payload sizes are stable and much smaller than source covers after Phase 3.
- Confirm Mobile source library scroll remains smooth with a large local library.

## Risks and Mitigations

### Thumbnail Generation Cost

Generating thumbnails during refresh may slow refresh for huge libraries. Mitigate by generating only missing/stale thumbnails and allowing refresh to return item metadata even if a thumbnail fails.

### Event Loop Blocking

Thumbnail generation and EPUB resource reads can block the backend if run directly inside async routes or async service loops. Keep this work behind bounded sync/threadpool/background execution and test that the request path does not run heavy image work inline.

### Cache Invalidation Bugs

Incorrect version computation could show stale covers. Use file `mtime + size` first, and consider hash-based versions for external cover files if stale covers are observed.

Do not use one-year immutable caching for a thumbnail unless its URL version is based on a strong enough fingerprint for the source. For weak local fingerprints, prefer a shorter TTL or a stronger hash produced at thumbnail generation time.

### Auth Regressions

Image auth differs between Web, desktop Web, and Mobile. Keep the existing token fallback during early phases and centralize all URL construction before changing auth semantics.

### API Contract Churn

Adding a structured `cover` field touches schemas and builders. Limit the first contract change to `ShelfItem`, keep `cover_url` stable, and expand only when another surface has measured cover-loading pressure.

### Mobile Layout Regressions

Moving from `ScrollView` to virtualized grid can affect menus and card heights. Keep the initial virtualization change focused on source library only and preserve existing card shell styles.

### Stale Thumbnail Files

Versioned thumbnails can accumulate as local books are edited, renamed, or removed. Keep cleanup scoped to `CONTENT_ROOT/cache/covers`, compare against currently indexed asset keys, and never delete through client-provided paths.

## Open Decisions

- Whether to use `FlatList` first or add/use FlashList for the Mobile source grid.
- Whether structured cover asset metadata should stay in `SourceItem.detail_json` long-term or move to dedicated columns/table.
- Whether `cover-thumb` should be a path variant under `/api/content/asset` or a separate `/api/content/cover` endpoint.
- Whether thumbnail format should always prefer WebP or choose JPEG for maximum compatibility in edge desktop environments.

## Recommended First Implementation Slice

Start with Phase 1a because it is low-risk and directly addresses the HAR symptom:

1. Web `/sources` source library cover images use lazy loading and async decoding.
2. Add focused tests for the changed rendering behavior.
3. Re-capture HAR and compare cover request count/timing.

Then decide whether to run Phase 1b for Mobile immediately or proceed to the local-book shelf cover contract and thumbnail backend work.
