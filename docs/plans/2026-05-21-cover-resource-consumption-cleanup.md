# Cover Resource Consumption Cleanup Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Remove accidental original local-book cover usage from list/card surfaces by making backend payload semantics and Web/Mobile cover selection centralized, explicit, and guardrailed.

**Architecture:** Preserve `cover_url` and `path=cover` as original/compatibility fields. All list/card surfaces must select images through one thumbnail-first contract: structured `cover.thumbnail_url`, then flat `thumbnail_url`, then legacy `cover_url`. Backend builders own API field semantics; Web and Mobile each own one resolver that cleans inputs, respects the same priority, delegates to existing auth/media URL helpers, and never guesses `cover-thumb` URLs.

**Tech Stack:** FastAPI, Pydantic, SQLAlchemy async ORM, React/Vite, Expo React Native, Vitest, pytest, OpenAPI generation.

**Commit Policy:** Do not commit unless the user explicitly asks.

---

## Context

The first cover optimization fixed `/sources?tab=library` by adding `ShelfItem.cover.thumbnail_url`, local-book `cover-thumb` WebP generation, and initial Web/Mobile shelf consumers that prefer thumbnails.

Later HARs showed additional paths:

- Web `/nav?collection=reading` used `source-summary` and `catalog/epub`, not the shelf response. This was fixed by adding `thumbnail_url` to those backend payloads and preferring it in Web nav.
- Mobile `D:\Downloads\network-log.har` still showed original JPEG usage after the backend was already emitting `cover-thumb` fields. The HAR had 89 `local-book` asset requests, all `path=cover`, with `image/jpeg` or `image/png`; it had zero `path=cover-thumb` image requests. Mobile builders were still consuming legacy `cover_url` in several places.

SubAgent review found that the remaining risk is broader than one component. The codebase needs a durable cover-selection architecture, not another one-off replacement.

## Definitions

- `path=cover-thumb`: derived thumbnail asset for list/grid/card surfaces. For local books this should be versioned (`v=...`) and usually served as WebP.
- `path=cover`: original/best available cover. This remains legal for detail/full-size/fallback contexts.
- `cover.thumbnail_url`: structured thumbnail field on shelf-style items.
- `cover.image_url`: structured original/full image field. Do not use this for list/card thumbnails unless a caller explicitly requests detail/full-size behavior.
- `thumbnail_url`: flat thumbnail field on summary/catalog/discover-style items. It must represent a real thumbnail, not a fallback original.
- `cover_url`: legacy original/fallback field. It must not be first choice in list/card surfaces.
- `cover_image_url`: Continue API field currently consumed by card surfaces. For local books it should be populated with the thumbnail URL when available, while the field name remains stable.

## Architectural Contract

### Backend Data Flow

- `app/services/content/local_book_metadata_service.py` owns the original local-book cover URL through `build_local_book_cover_url(record)`. This intentionally returns `/api/content/asset?source_id=local-book:...&path=cover`.
- `app/services/content/source_subscription_refresh.py` stores that original URL on `SourceItem.cover_url` in `_local_book_entry(record)`.
- Generated thumbnail metadata belongs in `SourceItem.detail_json["cover"]`, including `thumbnail_asset_key`, `version`, MIME info, dimensions, and fingerprint.
- `cover_url` should not be rewritten into a thumbnail. It is the original/compatibility field.
- Backend response builders that expose thumbnail fields should use `app/services/content/cover_resource_service.py` so thumbnail semantics stay centralized.
- Backend fields named `thumbnail_url` must be `null`/missing when no true thumbnail exists. They must not silently fallback to `cover_url`.
- Backend card fields that only have one image URL today, such as Continue `cover_image_url`, may use a list/card helper that returns thumbnail first and `cover_url` fallback second.

### Client Data Flow

- Web list/card image selection goes through one resolver, for example `apps/web/src/utils/coverResource.ts` `resolveListCoverImageUrl(item)`.
- Mobile list/card image selection goes through one resolver, for example `apps/mobile/src/features/sources/sourceCoverUrl.ts` `resolveSourceListCoverUrl(item)`.
- Resolver priority must be identical on both clients:

```text
cover.thumbnail_url -> thumbnail_url -> cover_url
```

- Empty strings and whitespace-only strings count as missing. Do not use raw `??` priority where `""` blocks fallback.
- Resolvers must delegate to existing URL/auth helpers (`resolveCoverImageUrl` on Web, existing `resolveSourceCoverUrl` / `resolveAssetUrl` behavior on Mobile). Do not synthesize `/api/content/asset?...path=cover-thumb` on the client.
- Prefetch/render layers are not selectors. They should receive already-selected image URLs from builders/resolvers.

### Hydration Rule

- Shelf hydration should answer: "Does this list/card item have a usable thumbnail candidate?"
- It should not answer only: "Does this item have any `cover_url`?"
- A compact shelf response with legacy `cover_url` but no structured/flat thumbnail still needs `include_cover=true` hydration if the UI can show local-book cards.

### Source-Level Discover Boundary

- Current first-party source-level types such as `SourceDiscoverItem`, `SourceSummary`, and `SubscriptionListItem` mostly expose `cover_url` only.
- Source-level artwork may be remote/logo-like and is not the same as local-book item covers.
- Client runtime parsers may accept optional `thumbnail_url` / `cover.thumbnail_url` from remote JSON payloads, but shared API types should only grow those fields when backend responses actually emit them.

## Success Criteria

- Local-book list/card surfaces prefer `cover-thumb` over `cover` on Web and Mobile when thumbnail metadata exists.
- `thumbnail_url` fields do not fallback to original `path=cover`; missing thumbnail is represented as `null`/missing and clients explicitly fallback if needed.
- Continue Learning cards use local-book thumbnails where available in both EPUB continue branches.
- Existing original cover access remains available through `path=cover` and `cover_url` for compatibility/fallback/detail contexts.
- Tests fail before implementation and pass after implementation for each changed path.
- Lightweight guardrails catch new high-risk direct `cover_url` consumption in list/card code.
- Fresh HAR recapture shows local-book list/card image requests as `path=cover-thumb&v=...` when API payloads include thumbnails. Original `path=cover` is allowed only for legitimate fallback/full-size contexts.

## What JPEG Usage Is Still Legitimate

Do not attempt to eliminate every JPEG response.

- `GET /api/content/asset?...&path=cover` is still the original/full cover endpoint.
- EPUB article images and comic page images may legitimately be JPEG.
- Remote discover/podcast/audiobook artwork may legitimately be JPEG if the remote source only provides JPEG.
- Fallback behavior may use `cover_url` when no backend thumbnail exists.

The bug class is narrower: local-book list/card surfaces requesting `source_id=local-book:*&path=cover` when a backend-emitted `cover-thumb` exists.

## Findings To Address

### Backend

- `app/services/content/local_book_metadata_service.py` and `app/services/content/source_subscription_refresh.py` are the true origin of original local-book `cover_url`. Preserve this behavior and document it in tests/comments where helpful.
- `app/services/content/continue_items_service.py` emits local-book reading continue card images from `source_item.cover_url`. Both EPUB continue branches must use the backend list/card helper instead.
- `app/services/content/content_index_query_service.py` has a fallback expression that can imply `thumbnail_url` may equal `cover_url`. Current code may make this branch mostly unreachable, but it should be cleaned for semantic clarity.
- `app/services/content/source_subscription_service.py` and `cover_resource_service.py` correctly keep `cover_url`/`cover.image_url` as original and `cover.thumbnail_url` as thumbnail. Preserve this split.

### Web

- `apps/web/src/views/sourceSubscriptions/ShelfItemsGrid.tsx` still uses `item.cover?.thumbnail_url ?? item.cover_url`. It ignores flat `thumbnail_url` and treats empty string as a valid candidate.
- `apps/web/src/views/sourceSubscriptions/shelfCoverHydration.ts` currently treats `cover_url` as sufficient. It should hydrate when no usable thumbnail candidate exists.
- `apps/web/src/views/sourceSubscriptions/useDiscoverSourceMetrics.ts` subscribed shelf previews and remote payload parsing still need the unified resolver/priority.
- `apps/web/src/views/sourceSubscriptions/DiscoverDeck.tsx` and `apps/web/src/components/nav/MarqueeDiscoverRail.tsx` use source-level `cover_url`. These are less likely to be local-book item covers, but should still go through the shared resolver so future thumbnail fields are honored.
- `apps/web/src/views/navDashboard/sourceCards.ts` active `/nav` uses `buildSourceSummaryPreviewSources`. Legacy/test-only builders such as `buildAudiobookSourceCards` should be migrated or removed from the risk surface, but do not treat them as the current `/nav` HAR root cause.
- `apps/web/src/views/navDashboard/continueItems.ts` consumes `cover_image_url`; backend should normalize this for local books.

### Mobile

- Mobile reading nav and source summary builders were fixed to prefer thumbnails, but the existing resolver is not yet the unified contract.
- `apps/mobile/src/features/sources/sourceCoverUrl.ts` should support structured thumbnail, flat thumbnail, legacy fallback, and empty-string cleanup.
- `apps/mobile/src/features/nav/navDashboardBuilders.ts` discover marquee items still need resolver-backed selection.
- `apps/mobile/src/features/sources/screens/DiscoverSourceCard.tsx` fallback uses `item.cover_url` and should use the unified resolver.
- `apps/mobile/src/features/sources/useDiscoverSourceMetrics.ts` remote payload parser should parse `cover.thumbnail_url`, then `thumbnail_url`, then `cover_url`.
- `apps/mobile/src/features/nav/screens/NavScreen.tsx` prefetch/render code is not the selector; it downloads whatever `coverImage` upstream builders provide. Fix selectors, not the prefetch layer.

## Implementation Tasks

### Task 1: Backend Cover Contract And Continue Helper

**Files:**
- Modify: `app/services/content/cover_resource_service.py`
- Modify: `app/services/content/continue_items_service.py`
- Test: `tests/test_continue_items_service_unit.py`
- Optional test: `tests/test_local_book_metadata_service_unit.py` if adding an explicit original-cover contract assertion

**Step 1: Write failing backend tests**

Add tests for both EPUB Continue Learning branches in `tests/test_continue_items_service_unit.py`:

- Cursor-based EPUB resume path.
- Legacy `ContentProgress` fallback path.

Each test should build a local-book `SourceItem` whose `detail_json["cover"]` contains thumbnail metadata and whose `cover_url` points to `path=cover`.

Expected assertion:

```python
assert item["cover_image_url"] == (
    "/api/content/asset?source_id=local-book:local-book-id:0"
    "&path=cover-thumb&v=v1"
)
```

Also assert original fallback remains when no thumbnail metadata exists:

```python
assert item_without_thumb["cover_image_url"].endswith("&path=cover")
```

If there is no existing explicit metadata test, add a small contract assertion that `build_local_book_cover_url(record)` still returns `path=cover`, not `path=cover-thumb`.

**Step 2: Verify RED**

Run:

```powershell
uv run pytest tests/test_continue_items_service_unit.py -q
```

Expected: new continue assertions fail because `cover_image_url` currently uses `source_item.cover_url`.

**Step 3: Implement backend helper**

In `app/services/content/cover_resource_service.py`, add one helper for backend-owned list/card fields:

```python
def build_list_cover_url(item: Any) -> str | None:
    cover = build_shelf_cover_resource(item, include_cover=True)
    if cover and _clean_optional_string(cover.thumbnail_url):
        return cover.thumbnail_url
    return _clean_optional_string(getattr(item, "cover_url", None))
```

Use this helper in both EPUB branches in `continue_items_service.py` instead of `source_item.cover_url`.

Do not change `SourceItem.cover_url` generation in `local_book_metadata_service.py` or `source_subscription_refresh.py`.

**Step 4: Verify GREEN**

Run:

```powershell
uv run pytest tests/test_continue_items_service_unit.py -q
```

Expected: PASS.

### Task 2: Backend Thumbnail Fields Are True Thumbnails

**Files:**
- Modify: `app/services/content/content_index_query_service.py`
- Test: `tests/test_content_catalog_router_unit.py`

**Step 1: Add/confirm catalog tests**

Add or confirm a catalog test for an indexed EPUB item with `cover_url="...&path=cover"` and no `detail_json["cover"]` thumbnail metadata.

Expected:

```python
assert item_payload["cover_url"].endswith("&path=cover")
assert item_payload["thumbnail_url"] is None
```

Keep the positive thumbnail test:

```python
assert item_payload["thumbnail_url"].endswith("&path=cover-thumb&v=v1")
```

**Step 2: Verify current behavior**

Run:

```powershell
uv run pytest tests/test_content_catalog_router_unit.py::test_epub_catalog_prefers_local_book_thumbnail_url -q
```

and the missing-thumbnail test.

Expected: the missing-thumbnail test may already pass because the fallback branch is mostly unreachable. Treat this as semantic cleanup, not a guaranteed RED.

**Step 3: Implement semantic cleanup**

Change any catalog `thumbnail_url` fallback that can imply original-as-thumbnail:

```python
"thumbnail_url": cover.thumbnail_url if cover else item.cover_url,
```

to:

```python
"thumbnail_url": cover.thumbnail_url if cover else None,
```

or equivalent that only emits a true thumbnail URL.

**Step 4: Verify GREEN**

Run:

```powershell
uv run pytest tests/test_content_catalog_router_unit.py -q
```

Expected: PASS.

### Task 3: Web Unified List Cover Resolver

**Files:**
- Create: `apps/web/src/utils/coverResource.ts`
- Create: `apps/web/src/utils/coverResource.test.ts`

**Step 1: Write failing resolver tests**

Test the intended priority:

```ts
expect(resolveListCoverImageUrl({
  cover: { thumbnail_url: "/thumb.webp" },
  thumbnail_url: "/flat-thumb.webp",
  cover_url: "/cover.jpg",
})).toContain("/thumb.webp");

expect(resolveListCoverImageUrl({
  thumbnail_url: "/flat-thumb.webp",
  cover_url: "/cover.jpg",
})).toContain("/flat-thumb.webp");

expect(resolveListCoverImageUrl({
  cover_url: "/cover.jpg",
})).toContain("/cover.jpg");
```

Also include empty-string and whitespace-only cases:

```ts
expect(resolveListCoverImageUrl({
  cover: { thumbnail_url: " " },
  thumbnail_url: "",
  cover_url: "/cover.jpg",
})).toContain("/cover.jpg");
```

Add a test that verifies the helper delegates through `resolveCoverImageUrl` for backend/token handling rather than returning raw ad-hoc URLs.

**Step 2: Verify RED**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- src/utils/coverResource.test.ts
```

Expected: FAIL because the helper does not exist.

**Step 3: Implement helper**

The helper should call `resolveCoverImageUrl` internally and never synthesize `cover-thumb`.

```ts
type CoverLike = {
  cover?: { thumbnail_url?: string | null; image_url?: string | null } | null;
  thumbnail_url?: string | null;
  cover_url?: string | null;
};

function cleanOptionalString(value: string | null | undefined) {
  const cleaned = value?.trim();
  return cleaned ? cleaned : undefined;
}

export function resolveListCoverImageUrl(item: CoverLike) {
  return (
    resolveCoverImageUrl(cleanOptionalString(item.cover?.thumbnail_url)) ||
    resolveCoverImageUrl(cleanOptionalString(item.thumbnail_url)) ||
    resolveCoverImageUrl(cleanOptionalString(item.cover_url)) ||
    undefined
  );
}
```

Do not use `cover.image_url` for list/card thumbnails unless a caller explicitly asks for detail/full-size behavior.

**Step 4: Verify GREEN**

Run the resolver test.

Expected: PASS.

### Task 4: Web Migrate List/Card Consumers And Hydration

**Files:**
- Modify: `apps/web/src/views/sourceSubscriptions/ShelfItemsGrid.tsx`
- Modify: `apps/web/src/views/sourceSubscriptions/shelfCoverHydration.ts`
- Modify: `apps/web/src/views/sourceSubscriptions/useDiscoverSourceMetrics.ts`
- Modify: `apps/web/src/views/sourceSubscriptions/DiscoverDeck.tsx`
- Modify: `apps/web/src/components/nav/MarqueeDiscoverRail.tsx`
- Modify as needed: `apps/web/src/views/navDashboard/sourceCards.ts`
- Test: `apps/web/src/views/sourceSubscriptions/ShelfItemsGrid.test.tsx`
- Test: `apps/web/src/views/sourceSubscriptions/shelfCoverHydration.test.ts`
- Add test: `apps/web/src/views/sourceSubscriptions/useDiscoverSourceMetrics.test.ts` if absent
- Add/modify tests: `apps/web/src/components/nav/MarqueeDiscoverRail.test.tsx` and/or `DiscoverDeck` tests if practical
- Test: `apps/web/src/views/navDashboard/sourceCards.test.ts`

**Step 1: Write failing tests**

Add tests proving:

- `ShelfItemsGrid` uses `cover.thumbnail_url`, then flat `thumbnail_url`, then `cover_url`.
- `ShelfItemsGrid` treats empty structured thumbnail as missing and falls back.
- `needsShelfCoverHydration` returns true when an item has `cover_url` but no usable structured/flat thumbnail.
- Web discover subscribed shelf previews prefer `entry.cover.thumbnail_url` over `entry.cover_url`.
- Remote discover payload parser prefers `cover.thumbnail_url`, then `thumbnail_url`, then `cover_url`.
- Source-level discover cards call the shared resolver so future thumbnail fields are honored.

If keeping legacy/test-only nav builders, add a test that `buildAudiobookSourceCards` uses the resolver. If they are truly unused, consider reducing the surface in a separate cleanup instead of presenting them as active `/nav` behavior.

**Step 2: Verify RED**

Run targeted Web tests.

Expected: FAIL in direct-`cover_url` or `??` priority paths.

**Step 3: Implement minimal migration**

Replace direct list/card cover selection with `resolveListCoverImageUrl`.

For subscribed discover shelf preview metrics, keep or add `includeCover: true`:

```ts
const shelf = await sourcesApi.getShelf(linkedSubscription.subscription_id, {
  includeCover: true,
});
```

Then map with the resolver.

For remote payload parsing, accept candidates in this priority:

```ts
entry.cover?.thumbnail_url
entry.thumbnail_url
entry.cover_url
```

Update hydration to check for a usable thumbnail candidate, not only any `cover_url`.

**Step 4: Verify GREEN**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- src/utils/coverResource.test.ts src/views/navDashboard/sourceCards.test.ts src/views/sourceSubscriptions src/components/nav/MarqueeDiscoverRail.test.tsx
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/web run lint:asset-url
```

Expected: PASS.

### Task 5: Mobile Unified List Cover Resolver

**Files:**
- Modify: `apps/mobile/src/features/sources/sourceCoverUrl.ts`
- Modify: `apps/mobile/src/features/sources/sourceCoverUrl.test.ts`

**Step 1: Write failing resolver tests**

Extend mobile source cover tests for structured/flat/fallback priority:

```ts
expect(resolveSourceListCoverUrl({
  cover: { thumbnail_url: "/thumb.webp" },
  thumbnail_url: "/flat-thumb.webp",
  cover_url: "/cover.jpg",
})).toContain("/thumb.webp");
```

Add cases for:

- flat `thumbnail_url` without structured `cover`.
- structured thumbnail wins over flat thumbnail.
- empty/whitespace structured thumbnail falls back to flat thumbnail or `cover_url`.
- no thumbnail falls back to `cover_url`.

**Step 2: Verify RED**

Run:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/features/sources/sourceCoverUrl.test.ts
```

Expected: FAIL if current helper does not support flat thumbnail fields or empty-string fallback.

**Step 3: Implement helper**

Centralize mobile list/card resolution with the same priority:

```text
cover.thumbnail_url -> thumbnail_url -> cover_url
```

Use existing auth-aware `resolveSourceCoverUrl` / `resolveAssetUrl` behavior rather than composing URLs.

Keep `resolveSourceShelfCoverUrl` as an alias or wrapper if existing callers/tests use it, but make it call the unified resolver.

**Step 4: Verify GREEN**

Run the targeted mobile test.

Expected: PASS.

### Task 6: Mobile Migrate List/Card Consumers

**Files:**
- Modify: `apps/mobile/src/features/nav/navDashboardBuilders.ts`
- Modify: `apps/mobile/src/features/sources/screens/SourceShelfGrid.tsx` tests if resolver is mocked
- Modify: `apps/mobile/src/features/sources/screens/DiscoverSourceCard.tsx`
- Modify: `apps/mobile/src/features/sources/useDiscoverSourceMetrics.ts`
- Modify types as needed: `packages/api/src/endpoints/sources.ts`
- Test: `apps/mobile/src/features/nav/navDashboardBuilders.test.ts`
- Test: `apps/mobile/src/features/sources/useDiscoverSourceMetrics.test.ts`
- Test: `apps/mobile/src/features/sources/screens/SourceShelfGrid.test.tsx`
- Add/modify test for `DiscoverSourceCard` if practical

**Step 1: Write failing tests**

Add tests proving:

- `buildDiscoverMarqueeItems` prefers thumbnail fields over `cover_url` for reading/audiobook discover items when those fields are available.
- `DiscoverSourceCard` fallback prefers thumbnail fields over `cover_url` when `previewCoverUrls` is absent.
- Remote preview payload parsing prefers `cover.thumbnail_url`, then `thumbnail_url`, then `cover_url`.
- `SourceShelfGrid` has at least one test that uses the real resolver or otherwise proves rendered image source uses thumbnail over original. Do not rely only on a resolver mock that returns `item.cover_url`.

Existing tests already cover mobile nav source-summary and shelf paths; keep them.

**Step 2: Verify RED**

Run targeted mobile tests.

Expected: FAIL in remaining direct-`cover_url` paths.

**Step 3: Implement minimal migration**

Use the unified mobile resolver in:

- `buildDiscoverMarqueeItems`
- `DiscoverSourceCard`
- `parseDiscoverSourceCoverCandidates`
- any shelf/list card code that still selects URLs manually

If `SourceDiscoverItem` or related shared API types need optional thumbnail fields, add them only if backend/runtime data can actually provide those fields. For remote JSON-only fields, use narrow local parser types instead of pretending first-party API always emits them.

Keep podcast artwork behavior unchanged.

**Step 4: Verify GREEN**

Run:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/features/nav/navDashboardBuilders.test.ts src/features/nav/queries.test.ts src/features/sources/useDiscoverSourceMetrics.test.ts src/features/sources/sourceCoverUrl.test.ts src/features/sources/sourceShelfCovers.test.ts src/features/sources/screens/SourceShelfGrid.test.tsx
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile run lint:styles
```

Expected: tests/typecheck pass; style audit may keep existing unrelated warnings but strict checks must pass.

### Task 7: Shared API Type Alignment

**Files:**
- Modify if needed: `packages/api/src/endpoints/sources.ts`
- Generated if backend schema changes: `apps/web/openapi.json`
- Generated if backend schema changes: `apps/web/src/types/schema.d.ts`
- Generated if backend schema changes: `packages/api/src/schema.d.ts`

**Step 1: Decide which types are real API fields**

Only add fields to first-party shared types when backend responses actually emit them.

Examples:

```ts
thumbnail_url?: string | null;
cover?: CoverResource | null;
```

Do not add client-only fantasy fields and assume they exist at runtime. If remote discover JSON can optionally contain thumbnail fields, parse those with local runtime types.

**Step 2: Generate types when backend schemas change**

If backend schemas changed, run the repository's established type generation:

```powershell
pnpm turbo gen:types
pnpm exec openapi-typescript apps/web/openapi.json -o packages/api/src/schema.d.ts
```

If only hand-maintained endpoint helper types changed, run typechecks without regeneration.

**Step 3: Verify typechecks**

Run:

```powershell
pnpm --filter @lumoralingo/api typecheck
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/mobile typecheck
```

Expected: PASS.

### Task 8: Cover URL Guardrails

**Files:**
- Create: `apps/web/scripts/check-cover-url-priority.mjs`
- Create: `apps/mobile/scripts/check-cover-url-priority.mjs`
- Modify: `apps/web/package.json` only after false positives are tuned
- Modify: `apps/mobile/package.json` only after false positives are tuned

**Step 1: Define high-risk scope**

Start with high-risk list/card directories:

- Web: `apps/web/src/views/navDashboard`, `apps/web/src/views/sourceSubscriptions`, `apps/web/src/components/nav`.
- Mobile: `apps/mobile/src/features/nav`, `apps/mobile/src/features/sources`.

Ignore:

- generated schemas and type declarations
- tests that intentionally assert fallback behavior
- unified resolver files
- backend compatibility builders
- detail/full-size contexts with clear naming
- cache/hydration code that preserves `cover_url` without rendering it

**Step 2: Flag direct priority violations**

Flag patterns such as:

```text
resolveCoverImageUrl(item.cover_url)
resolveCoverImageUrl(entry.cover_url)
assetUrlResolver(item.cover_url)
resolveAssetUrl(entry.cover_url)
resolveSourceCoverUrl(item.cover_url)
src={item.cover_url}
source={{ uri: item.cover_url }}
cover_url before thumbnail_url in the same priority expression
```

Allowlist entries should be file-specific and include a reason.

**Step 3: Run guardrails locally**

Expected behavior:

- Migrated list/card files should not fail.
- New direct card/list usage fails with a clear message telling developers to use the approved resolver.

**Step 4: Decide CI integration**

Recommended: wire each guardrail into the app's lint/test script only after false positives are low. Until then, keep it as a manual verification command documented in this plan.

### Task 9: Final Verification And HAR Recapture

**Files:**
- No code changes unless verification reveals a missed path.

**Step 1: Run backend focused tests**

```powershell
uv run pytest tests/test_continue_items_service_unit.py tests/test_source_summary_service_unit.py tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py tests/test_source_shelf_router_unit.py tests/test_local_book_cover_service_unit.py -q
```

Expected: PASS.

**Step 2: Run Web focused tests**

```powershell
pnpm --filter @lumoralingo/web test -- src/utils/coverResource.test.ts src/views/navDashboard src/views/sourceSubscriptions src/components/nav/MarqueeDiscoverRail.test.tsx
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/web run lint:asset-url
```

Expected: PASS.

**Step 3: Run Mobile focused tests**

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/features/nav/navDashboardBuilders.test.ts src/features/nav/queries.test.ts src/features/sources/useDiscoverSourceMetrics.test.ts src/features/sources/sourceCoverUrl.test.ts src/features/sources/sourceShelfCovers.test.ts src/features/sources/screens/SourceShelfGrid.test.tsx
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile run lint:styles
```

Expected: tests/typecheck pass; style audit strict checks pass.

**Step 4: Browser/Web recapture**

Use a fresh browser context or disable cache.

Open `/nav?collection=reading` and `/sources?tab=library`.

Expected DOM/network evidence:

- At least one local-book card/list item has payload data with both original `cover_url=...path=cover` and thumbnail metadata.
- Rendered local-book card/list image `src` values use `path=cover-thumb&v=...`.
- There are zero rendered card/list image requests matching `/api/content/asset` with `source_id=local-book:*` and `path=cover` for items whose payload includes a thumbnail.
- `path=cover` appears only for items without thumbnails or for documented full-size/detail contexts.
- Fallback cards do not show broken images.

**Step 5: Mobile HAR recapture**

Capture the same mobile screen that produced `D:\Downloads\network-log.har`.

Filter HAR by:

```text
/api/content/asset + source_id=local-book + image resource type
```

Expected HAR evidence:

- For every local-book list/card item whose API payload includes `cover.thumbnail_url` or `thumbnail_url`, the image request uses `path=cover-thumb&v=...`.
- `image/webp` appears for generated thumbnails.
- `path=cover` remains only when the corresponding payload lacks a thumbnail or when the screen is a documented full-size/detail context.

## Rollback Plan

- Backend changes keep `cover_url` and `path=cover`, so rollback can be limited to resolver preference if a thumbnail-specific bug appears.
- If thumbnail generation metadata is missing or corrupt, clients should fall back to `cover_url` rather than breaking images.
- If a guardrail has false positives, remove it from CI first; do not revert runtime thumbnail preference.

## Open Questions

- Should source-level discover/subscription APIs grow `thumbnail_url`/`cover`, or should they remain source-logo/original-only until a concrete HAR shows those source-level images are a bottleneck?
- Should `cover_image_url` be renamed or extended in a future API version to distinguish `thumbnail_url` from original `image_url`? For this cleanup, keep the field stable and populate thumbnail URLs for local-book continue cards.
- Should generated thumbnail format always be WebP, or should the service keep JPEG fallback when Pillow WebP support is unavailable? Current implementation should preserve fallback support.

## Execution Handoff

Plan complete and saved to `docs/plans/2026-05-21-cover-resource-consumption-cleanup.md`.

Execution options:

1. **This session** - Implement task-by-task with TDD and review checkpoints.
2. **Later session** - Start from this plan and use `executing-plans` to execute each task.
