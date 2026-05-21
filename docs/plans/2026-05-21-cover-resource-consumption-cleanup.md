# Cover Resource Consumption Cleanup Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Remove accidental original local-book cover usage from list/card surfaces so Web and Mobile consistently request backend-emitted thumbnails.

**Architecture:** Keep `cover_url` and `path=cover` as compatibility/original-image fields, but make list/card consumers use one thumbnail-first resolver. Backend response builders should emit true thumbnails in thumbnail fields and should not label original `path=cover` URLs as thumbnails. Continue cards should use the same local-book thumbnail helper as shelf, catalog, and source summary.

**Tech Stack:** FastAPI, Pydantic, SQLAlchemy async ORM, React/Vite, Expo React Native, Vitest, pytest, OpenAPI generation.

**Commit Policy:** Do not commit unless the user explicitly asks.

---

## Context

The first cover optimization fixed `/sources?tab=library` by adding `ShelfItem.cover.thumbnail_url`, local-book `cover-thumb` WebP generation, and Web/Mobile shelf consumers that prefer thumbnails.

Later HARs showed two separate remaining paths:

- Web `/nav?collection=reading` used `source-summary` and `catalog/epub`, not the shelf response. This was fixed by adding `thumbnail_url` to those backend payloads and preferring it in Web nav.
- Mobile `D:\Downloads\network-log.har` still showed original JPEG usage after the backend was already emitting `cover-thumb` fields. The HAR had 89 `local-book` asset requests, all `path=cover`, with `image/jpeg` or `image/png`; it had zero `path=cover-thumb` image requests. Mobile nav/discover builders were still consuming legacy `cover_url` in several places.

This cleanup plan addresses the remaining code paths that can regress into original-cover usage.

## Definitions

- `path=cover-thumb`: derived thumbnail asset for list/grid/card surfaces. For local books this should be versioned (`v=...`) and usually served as WebP.
- `path=cover`: original/best available cover. This remains legal for detail/full-size/fallback contexts.
- `cover.thumbnail_url`: structured thumbnail field on shelf-style items.
- `thumbnail_url`: flat thumbnail field on summary/catalog/discover-style items.
- `cover_url`: legacy original/fallback field. It must not be the first choice in list/card surfaces.
- `cover_image_url`: Continue API field currently consumed by card surfaces; for local books it should be populated with the thumbnail URL when available.

## Success Criteria

- Local-book list/card surfaces prefer `cover-thumb` over `cover` on Web and Mobile.
- `thumbnail_url` fields do not fall back to original `path=cover`; missing thumbnail is represented as `null`/missing and clients explicitly fall back if needed.
- Continue Learning cards use local-book thumbnails where available.
- Existing original cover access remains available through `path=cover` and `cover_url` for compatibility/fallback.
- Tests fail before implementation and pass after implementation for each changed path.
- A lightweight guardrail catches new high-risk direct `cover_url` consumption in list/card code.
- Fresh HAR recapture should show local-book list/card image requests as `path=cover-thumb&v=...`, with original `path=cover` only in legitimate full-size/fallback paths.

## What JPEG Usage Is Still Legitimate

Do not attempt to eliminate every JPEG response.

- `GET /api/content/asset?...&path=cover` is still the original/full cover endpoint.
- EPUB article images and comic page images may legitimately be JPEG.
- Remote discover/podcast/audiobook artwork may legitimately be JPEG if the remote source only provides JPEG.
- Fallback behavior may use `cover_url` when no backend thumbnail exists.

The bug class is narrower: local-book list/card surfaces requesting `source_id=local-book:*&path=cover` when a backend-emitted `cover-thumb` exists.

## Findings To Address

### Backend

- `app/services/content/continue_items_service.py` emits local-book reading continue card images from `source_item.cover_url`, so Continue Learning can still load original `path=cover`.
- `app/services/content/content_index_query_service.py` currently falls back `thumbnail_url` to `item.cover_url` when no generated thumbnail exists. This makes `thumbnail_url` ambiguous.
- `app/services/content/source_subscription_service.py` and `cover_resource_service.py` correctly keep `cover_url`/`cover.image_url` as original and `cover.thumbnail_url` as thumbnail. Preserve this split.

### Web

- `apps/web/src/views/navDashboard/sourceCards.ts` reading summary/source cards were fixed, but audiobook shelf cards still read `item.cover_url` directly.
- `apps/web/src/views/sourceSubscriptions/useDiscoverSourceMetrics.ts` subscribed shelf previews read `entry.cover_url` directly and do not request/consume structured shelf cover data consistently.
- `apps/web/src/views/sourceSubscriptions/useDiscoverSourceMetrics.ts` external discover payload parsing reads only `cover_url`, ignoring `thumbnail_url` or structured `cover.thumbnail_url` if provided.
- `apps/web/src/views/sourceSubscriptions/DiscoverDeck.tsx` and `apps/web/src/components/nav/MarqueeDiscoverRail.tsx` use source-level `cover_url`. These are less likely to be local-book item covers, but should still go through a shared resolver so future thumbnail fields are honored.
- `apps/web/src/views/navDashboard/continueItems.ts` consumes `cover_image_url`; the backend should normalize this for local books.

### Mobile

- Mobile reading nav and source summary builders were fixed to prefer thumbnails.
- Remaining risk: `apps/mobile/src/features/nav/navDashboardBuilders.ts` discover marquee items still use source-level `item.cover_url`.
- Remaining risk: `apps/mobile/src/features/sources/screens/DiscoverSourceCard.tsx` fallback uses `item.cover_url`.
- Remaining risk: `apps/mobile/src/features/sources/useDiscoverSourceMetrics.ts` remote payload parser reads only `cover_url`.
- `apps/mobile/src/features/nav/screens/NavScreen.tsx` prefetch/render code is not the selector; it downloads whatever `coverImage` upstream builders provide. Fix selectors, not the prefetch layer.

## Implementation Tasks

### Task 1: Backend Continue Cards Use Local-Book Thumbnails

**Files:**
- Modify: `app/services/content/cover_resource_service.py`
- Modify: `app/services/content/continue_items_service.py`
- Test: `tests/test_content_continue_router_unit.py` or existing continue service/router test file if present
- Possibly modify generated types if response schema changes; this task should avoid schema changes if `cover_image_url` is reused

**Step 1: Write failing backend test**

Add a test that builds an EPUB/local-book continue item whose `SourceItem.detail_json["cover"]` has `thumbnail_asset_key` and `version`, and whose `cover_url` points to `path=cover`.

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

**Step 2: Verify RED**

Run the targeted continue test.

Expected: FAIL because `cover_image_url` is currently `source_item.cover_url`.

**Step 3: Implement minimal backend helper**

In `app/services/content/cover_resource_service.py`, add one helper that returns the list/card URL for a `SourceItem`:

```python
def build_list_cover_url(item: Any) -> str | None:
    cover = build_shelf_cover_resource(item, include_cover=True)
    if cover and cover.thumbnail_url:
        return cover.thumbnail_url
    return _clean_optional_string(getattr(item, "cover_url", None))
```

Use this in `continue_items_service.py` for EPUB/local-book reading continue rows instead of `source_item.cover_url`.

**Step 4: Verify GREEN**

Run the targeted continue tests.

Expected: PASS.

### Task 2: Backend Thumbnail Fields Must Not Masquerade As Originals

**Files:**
- Modify: `app/services/content/content_index_query_service.py`
- Test: `tests/test_content_catalog_router_unit.py`

**Step 1: Write failing test**

Add/adjust a catalog test for an indexed EPUB item with `cover_url="...&path=cover"` and no `detail_json["cover"]` metadata.

Expected:

```python
assert item_payload["cover_url"].endswith("&path=cover")
assert item_payload["thumbnail_url"] is None
```

Keep the existing positive test where thumbnail metadata exists:

```python
assert item_payload["thumbnail_url"].endswith("&path=cover-thumb&v=v1")
```

**Step 2: Verify RED**

Run:

```powershell
uv run pytest tests/test_content_catalog_router_unit.py::test_epub_catalog_prefers_local_book_thumbnail_url -q
```

and the new missing-thumbnail test.

Expected: missing-thumbnail test fails because `thumbnail_url` falls back to `item.cover_url`.

**Step 3: Implement minimal fix**

Change:

```python
"thumbnail_url": cover.thumbnail_url if cover else item.cover_url,
```

to:

```python
"thumbnail_url": cover.thumbnail_url if cover else None,
```

or equivalent that only emits a true thumbnail URL.

**Step 4: Verify GREEN**

Run catalog tests.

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

Also include empty-string cases so `""` does not block fallback.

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

export function resolveListCoverImageUrl(item: CoverLike) {
  return (
    resolveCoverImageUrl(item.cover?.thumbnail_url) ||
    resolveCoverImageUrl(item.thumbnail_url) ||
    resolveCoverImageUrl(item.cover_url) ||
    undefined
  );
}
```

Do not use `cover.image_url` for list/card thumbnails unless a caller explicitly asks for detail/full-size behavior.

**Step 4: Verify GREEN**

Run the resolver test.

Expected: PASS.

### Task 4: Web Migrate Remaining List/Card Consumers

**Files:**
- Modify: `apps/web/src/views/navDashboard/sourceCards.ts`
- Modify: `apps/web/src/views/sourceSubscriptions/useDiscoverSourceMetrics.ts`
- Modify: `apps/web/src/views/sourceSubscriptions/DiscoverDeck.tsx`
- Modify: `apps/web/src/components/nav/MarqueeDiscoverRail.tsx`
- Test: `apps/web/src/views/navDashboard/sourceCards.test.ts`
- Add/modify tests for source subscription discover metrics/cards if existing test files are present

**Step 1: Write failing tests**

Add tests proving:

- `buildAudiobookSourceCards` prefers `item.cover.thumbnail_url` over `item.cover_url`.
- Web discover subscribed shelf previews prefer `entry.cover.thumbnail_url` over `entry.cover_url`.
- Remote discover payload parser prefers `thumbnail_url` / `cover.thumbnail_url` over `cover_url` when those fields are present.

**Step 2: Verify RED**

Run targeted Web tests.

Expected: FAIL because current code reads `cover_url` directly in those paths.

**Step 3: Implement minimal migration**

Replace direct list/card cover selection with `resolveListCoverImageUrl`.

For subscribed discover shelf preview metrics, request cover data if needed:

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

For source-level discover cards, call the resolver even if today only `cover_url` exists. This makes future `thumbnail_url` fields automatically work.

**Step 4: Verify GREEN**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- src/views/navDashboard/sourceCards.test.ts src/views/sourceSubscriptions
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/web run lint:asset-url
```

Expected: PASS.

### Task 5: Mobile Unified List Cover Resolver

**Files:**
- Modify or create: `apps/mobile/src/features/sources/sourceCoverUrl.ts`
- Modify or create tests: `apps/mobile/src/features/sources/sourceCoverUrl.test.ts`

**Step 1: Write failing resolver tests**

Extend mobile source cover tests for flat and structured thumbnail priority:

```ts
expect(resolveSourceListCoverUrl({
  cover: { thumbnail_url: "/thumb.webp" },
  thumbnail_url: "/flat-thumb.webp",
  cover_url: "/cover.jpg",
})).toContain("/thumb.webp");
```

Include empty-string fallback behavior.

**Step 2: Verify RED**

Run:

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/features/sources/sourceCoverUrl.test.ts
```

Expected: FAIL if helper does not exist or does not support flat thumbnail fields.

**Step 3: Implement helper**

Centralize mobile list/card resolution with the same priority:

```ts
cover?.thumbnail_url -> thumbnail_url -> cover_url
```

Use existing auth-aware `resolveSourceCoverUrl` / `resolveAssetUrl` behavior rather than composing URLs.

**Step 4: Verify GREEN**

Run the targeted mobile test.

Expected: PASS.

### Task 6: Mobile Migrate Remaining List/Card Consumers

**Files:**
- Modify: `apps/mobile/src/features/nav/navDashboardBuilders.ts`
- Modify: `apps/mobile/src/features/sources/screens/DiscoverSourceCard.tsx`
- Modify: `apps/mobile/src/features/sources/useDiscoverSourceMetrics.ts`
- Test: `apps/mobile/src/features/nav/navDashboardBuilders.test.ts`
- Test: `apps/mobile/src/features/sources/useDiscoverSourceMetrics.test.ts`
- Add/modify test for `DiscoverSourceCard` if practical

**Step 1: Write failing tests**

Add tests proving:

- `buildDiscoverMarqueeItems` prefers `thumbnail_url` over `cover_url` for reading/audiobook discover items.
- `DiscoverSourceCard` fallback prefers thumbnail fields over `cover_url` when `previewCoverUrls` is absent.
- Remote preview payload parsing prefers `cover.thumbnail_url` / `thumbnail_url` over `cover_url`.

Existing tests already cover mobile nav source-summary and shelf paths; keep them.

**Step 2: Verify RED**

Run targeted mobile tests.

Expected: FAIL in remaining direct-`cover_url` paths.

**Step 3: Implement minimal migration**

Use the unified mobile resolver in:

- `buildDiscoverMarqueeItems`
- `DiscoverSourceCard`
- `parseDiscoverSourceCoverCandidates`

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
- Modify: `packages/api/src/endpoints/sources.ts`
- Generated: `apps/web/openapi.json`
- Generated: `apps/web/src/types/schema.d.ts`
- Generated: `packages/api/src/schema.d.ts`

**Step 1: Add optional fields where backend supports them**

If backend source discover/subscription schemas are extended, align shared types:

```ts
thumbnail_url?: string | null;
cover?: CoverResource | null;
```

Only add backend fields when a backend response actually emits them. Do not add client-only fantasy fields and assume they exist at runtime.

**Step 2: Generate types when backend schemas change**

Run:

```powershell
pnpm turbo gen:types
pnpm exec openapi-typescript apps/web/openapi.json -o packages/api/src/schema.d.ts
```

**Step 3: Verify typechecks**

Run:

```powershell
pnpm --filter @lumoralingo/api typecheck
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/mobile typecheck
```

Expected: PASS.

### Task 8: Cover URL Guardrail

**Files:**
- Create: `scripts/check_cover_url_priority.py` or JS equivalent under the relevant app scripts directory
- Modify: root/package scripts only if the project wants this guard in `test:ci`
- Test: add script unit test if the repo has script tests; otherwise document expected command output

**Step 1: Define high-risk patterns**

Flag direct thumbnail/card usage patterns such as:

```text
resolveCoverImageUrl(item.cover_url)
resolveCoverImageUrl(entry.cover_url)
assetUrlResolver(item.cover_url)
resolveAssetUrl(entry.cover_url)
resolveSourceCoverUrl(item.cover_url)
```

Allowlist:

- unified resolver files
- backend compatibility builders
- tests that intentionally assert fallback behavior
- detail/full-size image contexts with clear naming

**Step 2: Run guardrail locally**

Expected behavior:

- Current direct usages in migrated list/card files should be gone or allowlisted with a reason.
- New direct card/list usages fail with a clear message telling developers to use the unified resolver.

**Step 3: Decide CI integration**

Recommended: run the guardrail in `pnpm test:ci` only after false positives are low. Until then, keep it as a manual verification command documented in this plan.

### Task 9: Final Verification And HAR Recapture

**Files:**
- No code changes unless verification reveals a missed path.

**Step 1: Run backend focused tests**

```powershell
uv run pytest tests/test_source_summary_service_unit.py tests/test_content_catalog_router_unit.py tests/test_content_bundle_router_unit.py tests/test_source_shelf_router_unit.py tests/test_local_book_cover_service_unit.py -q
```

Add continue tests to this command once the continue test file is identified.

**Step 2: Run Web focused tests**

```powershell
pnpm --filter @lumoralingo/web test -- src/views/navDashboard src/views/sourceSubscriptions src/utils/coverResource.test.ts
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/web run lint:asset-url
```

**Step 3: Run Mobile focused tests**

```powershell
pnpm --filter @lumoralingo/mobile exec vitest run src/features/nav/navDashboardBuilders.test.ts src/features/nav/queries.test.ts src/features/sources/useDiscoverSourceMetrics.test.ts src/features/sources/sourceCoverUrl.test.ts src/features/sources/sourceShelfCovers.test.ts src/features/sources/screens/SourceShelfGrid.test.tsx
pnpm --filter @lumoralingo/mobile typecheck
pnpm --filter @lumoralingo/mobile run lint:styles
```

**Step 4: Browser/Web recapture**

Open `/nav?collection=reading` and `/sources?tab=library`.

Expected DOM/network evidence:

- local-book card/list image `src` values use `path=cover-thumb&v=...`.
- `path=cover` does not appear in card/list image requests when thumbnails exist.
- fallback cards do not show broken images.

**Step 5: Mobile HAR recapture**

Capture the same mobile screen that produced `D:\Downloads\network-log.har`.

Expected HAR evidence:

- `/api/content/asset` local-book list/card requests mostly use `path=cover-thumb&v=...`.
- `image/webp` appears for generated thumbnails.
- `path=cover` remains only for legitimate fallback/original contexts.

## Rollback Plan

- Backend changes keep `cover_url` and `path=cover`, so rollback can be limited to client resolver preference if a thumbnail-specific bug appears.
- If thumbnail generation metadata is missing or corrupt, clients should fall back to `cover_url` rather than breaking images.
- If the guardrail has false positives, remove it from CI first; do not revert runtime thumbnail preference.

## Open Questions

- Should source-level discover/subscription APIs grow `thumbnail_url`/`cover`, or should they remain source-logo/original-only until a concrete HAR shows those source-level images are a bottleneck?
- Should `cover_image_url` be renamed or extended in a future API version to distinguish `thumbnail_url` from original `image_url`? For this cleanup, keep the field stable and populate thumbnail URLs for local-book continue cards.
- Should generated thumbnail format always be WebP, or should the service keep JPEG fallback when Pillow WebP support is unavailable? Current implementation should preserve fallback support.

## Execution Handoff

Plan complete and saved to `docs/plans/2026-05-21-cover-resource-consumption-cleanup.md`.

Execution options:

1. **This session** - Implement task-by-task with TDD and review checkpoints.
2. **Later session** - Start from this plan and use `executing-plans` to execute each task.
