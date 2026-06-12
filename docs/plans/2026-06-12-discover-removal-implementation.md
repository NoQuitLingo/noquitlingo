# Discover Removal Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Remove the user-facing Discover capability from Web and Mobile Sources/Home while preserving backend source lookup primitives required for subscription creation.

**Architecture:** Convert Sources to a Library-only experience, remove homepage Discover rails, and clean public discover-list API usage. Backend keeps known-`source_id` metadata resolution for `POST /api/subscriptions`, but removes discover-list browsing and startup prewarm.

**Tech Stack:** React + Vite Web, Expo React Native Mobile, TanStack Query, FastAPI, Pydantic, generated OpenAPI TypeScript types.

---

## Preconditions

- Read `docs/plans/2026-06-12-discover-removal-design.md`.
- Read `docs/playbooks/content-source-subscriptions-v1.md`.
- If touching backend under `app/`, keep `app/AGENTS.md` constraints in mind.
- Do not commit unless the user explicitly requests it. Use diff checkpoints instead.

## Task 1: Web Sources Becomes Library-Only

**Files:**
- Modify: `apps/web/src/views/SourceSubscriptionsView.tsx`
- Modify or delete Discover sections before deleting components: `apps/web/src/stories/patterns/SourceSubscriptions.stories.tsx`
- Delete if unused after edits: `apps/web/src/views/sourceSubscriptions/DiscoverDeck.tsx`
- Delete if unused after edits: `apps/web/src/views/sourceSubscriptions/useDiscoverDeckLoop.ts`
- Delete if unused after edits: `apps/web/src/views/sourceSubscriptions/useDiscoverSourceMetrics.ts`
- Delete matching tests when modules are deleted:
  - `apps/web/src/views/sourceSubscriptions/useDiscoverDeckLoop.behavior.test.tsx`
  - `apps/web/src/views/sourceSubscriptions/useDiscoverSourceMetrics.test.ts`

**Step 1: Add or update the focused behavior test**

Search for existing `SourceSubscriptionsView` tests. If a page-level test exists, add coverage that rendering `/sources?tab=discover&source_type=reading&q=x` still shows Library UI and does not show `Discover Sources`, `Search source providers`, or `Discover` tab controls.

If no practical page-level test exists, document this gap in the final verification notes and rely on downstream type/test failures plus manual route inspection.

Stale `/sources?tab=discover...` behavior is: render Library and ignore Discover query params. Do not add a redirect unless a test already requires URL normalization.

**Step 2: Remove Discover imports and state**

In `SourceSubscriptionsView.tsx`, remove imports for:

```ts
ChevronDown, Search, X
type SourceDiscoverItem
parseDiscoverSourceType
useDiscoverDeckLoop
DiscoverDeck
useDiscoverSourceMetrics
```

Keep `Loader2` if Library loading still uses it.

Remove `DISCOVER_FILTER_OPTIONS`, `isInteractiveDragTarget`, Discover query/input/loading/filter state, Discover item state, mobile discover layout state, and Discover refs/handlers.

**Step 3: Make tab state Library-only**

Remove `isDiscoverMode`, `discoverSourceTypeParam`, and `sourcesPageTab`. Replace logic that branches on Discover with fixed Library behavior.

Important replacements:

```ts
const topNavActiveTab = "sources" as const;
const isPodcastSourceActive = activeSub?.source_type === "podcast";
```

Update effects that previously skipped work in Discover mode so Library always loads subscriptions/downloads/shelf as needed.

**Step 4: Remove Discover rendering**

Remove the segmented `Library / Discover` control and the entire `isDiscoverMode ? (...) : ...` render branch. The page title should be fixed:

```tsx
<h1>Source Library</h1>
<p>Switch source, refresh shelf, and open learning modes.</p>
```

Keep the existing Library layout for active source selector, podcast source panel, shelf loading, shelf grid, and empty subscribed sources.

**Step 5: Clean subscribe side effects**

Remove `subscribeSource`, `handleSubscribe`, `pendingSubscribeSourceId`, and any `loadDiscover(discoverQuery)` refreshes. Keep unsubscribe only where Library still exposes it, such as podcast source panel.

**Step 5a: Clean Web SourceSubscriptions stories**

Before deleting Discover components, remove Discover imports and story sections from `apps/web/src/stories/patterns/SourceSubscriptions.stories.tsx`. Keep Library/shelf/subscription stories.

**Step 6: Run focused checks**

Run one or more focused checks depending on available scripts:

```powershell
pnpm --filter @lumoralingo/web test -- SourceSubscriptions useDiscoverDeckLoop useDiscoverSourceMetrics
pnpm --filter @lumoralingo/web typecheck
```

Expected: no references to deleted Discover modules or missing symbols.

**Step 7: Diff checkpoint**

Run:

```powershell
git diff -- apps/web/src/views/SourceSubscriptionsView.tsx apps/web/src/views/sourceSubscriptions
```

Expected: only Web Sources Discover removal changes.

## Task 2: Remove Web Home Discover Rail

**Files:**
- Modify: `apps/web/src/views/NavDashboard.tsx`
- Modify: `apps/web/src/views/NavDashboard.behavior.test.tsx`
- Modify: `apps/web/src/components/nav/NavNoHistoryTaskHero.tsx`
- Modify: `apps/web/src/components/nav/NavNoHistoryTaskHero.test.tsx`
- Modify: `apps/web/src/utils/navNoHistoryRouting.ts`
- Modify: `apps/web/src/utils/navNoHistoryRouting.test.ts`
- Modify: `apps/web/src/utils/mobileRouteMapper.test.ts`
- Delete if unused: `apps/web/src/components/nav/MarqueeDiscoverRail.tsx`
- Delete if unused: `apps/web/src/components/nav/MarqueeDiscoverRail.test.tsx`
- Modify: `apps/web/src/api/navDashboard.ts`

**Step 1: Update no-history hero tests first**

Change `NavNoHistoryTaskHero.test.tsx` so it no longer expects `Discover sources first`, `Find something to learn`, or an `onOpenDiscover` action. It should still verify direct actions for Reading, Podcast, and Audiobook.

**Step 2: Simplify `NavNoHistoryTaskHero`**

Remove `onOpenDiscover` from props and delete the Discover section. Keep quick actions only.

**Step 3: Remove Discover rail state and loading from `NavDashboard`**

Remove state and logic for:

```ts
discoverSources
trendingPodcasts
discoverLoading
discoverError
emptyRailHeight
showNoHistoryDiscoverRail
emptyRailHostRef
subscribedDiscoverSourceIds
readingDiscoverSources
audiobookDiscoverSources
trendingPodcastSources
shouldShowDiscoverRail
isNoHistoryDiscoverRailActive
handleNoHistoryOpenDiscover
handleNoHistoryCloseDiscover
handleMarqueeSubscribe
```

Remove imports for `MarqueeDiscoverRail`, `getDiscoverSources`, `SourceDiscoverItem`, and any icons used only by the rail.

Update `NavDashboard.behavior.test.tsx` mocks/reset/defaults to remove `getDiscoverSources`.

**Step 4: Restore normal no-history home content**

When `continueItems.length === 0`, render `NavNoHistoryTaskHero` directly with only the three start handlers. Do not branch into a full-screen discover rail.

**Step 5: Update quick routing helper**

In `navNoHistoryRouting.ts`, remove `DiscoverSourceTypeFilter` and `parseDiscoverSourceType` if no remaining Web code uses them.

Change `getNoHistoryQuickPath` so non-podcast quick paths go to direct content entry points, for example:

```ts
export const getNoHistoryQuickPath = getNoHistoryPrimaryPath;
```

This intentionally changes podcast quick routing from `/podcast/search?from=nav&collection=podcast` to `/podcast?from=nav&collection=podcast` only if product accepts direct podcast hub routing. If preserving podcast search is preferred, keep the current podcast branch and change only reading/audiobook.

Update `navNoHistoryRouting.test.ts` and `mobileRouteMapper.test.ts` for stale `/sources?tab=discover...` behavior.

**Step 6: Remove API helper**

Delete `getDiscoverSources` from `apps/web/src/api/navDashboard.ts` once no Web callers remain.

**Step 7: Run focused checks**

```powershell
pnpm --filter @lumoralingo/web test -- NavNoHistory navNoHistoryRouting NavDashboard mobileRouteMapper MarqueeDiscoverRail
pnpm --filter @lumoralingo/web typecheck
```

Expected: removed tests are not referenced; remaining tests pass or reveal only expected update sites.

**Step 8: Diff checkpoint**

Run:

```powershell
git diff -- apps/web/src/views/NavDashboard.tsx apps/web/src/components/nav apps/web/src/utils/navNoHistoryRouting.ts apps/web/src/api/navDashboard.ts
```

Expected: Web home no longer fetches or renders Discover sources.

## Task 3: Mobile Sources Becomes Library-Only

**Files:**
- Modify: `apps/mobile/src/features/sources/screens/SourcesScreen.tsx`
- Modify: `apps/mobile/src/features/sources/screens/SourcesScreenParts.tsx`
- Modify: `apps/mobile/src/features/sources/screens/SourcesScreen.helpers.ts`
- Modify: `apps/mobile/src/features/sources/screens/SourcesScreen.helpers.test.ts`
- Modify: `apps/mobile/src/features/sources/queries.ts`
- Modify: `apps/mobile/src/features/sources/queries.test.ts`
- Delete if unused:
  - `apps/mobile/src/features/sources/screens/DiscoverSourceCard.tsx`
  - `apps/mobile/src/features/sources/useDiscoverSourceMetrics.ts`
  - `apps/mobile/src/features/sources/useDiscoverSourceMetrics.test.ts`
- Modify: `apps/mobile/src/storybook/patterns/Sources.stories.tsx`

**Step 1: Update helper tests first**

In `SourcesScreen.helpers.test.ts`, remove tests about Discover loading gates. Add or update a test that Library loading depends only on subscriptions/downloads and not Discover state.

**Step 2: Collapse source tab types**

In `SourcesScreen.helpers.ts`, remove `SourceTab = "discover" | "library"` and `DiscoverSourceFilter` if no longer used. Replace `parseSourceTab` with no-op Library behavior or delete it.

Update `shouldShowInitialSourcesLoading` to remove `activeTab` and `discoverLoading` parameters.

Remove or narrow `forcedTab?: SourceTab` in `SourcesScreen.tsx`; after removal, stale `tab=discover` params should be ignored and Library should render.

**Step 3: Remove Discover query hook from Sources queries**

In `queries.ts`, remove `mobileSourcesQueryKeys.discover` and `useSourceDiscoverQuery` if no remaining callers exist.

Keep `usePodcastSourceDetailQuery` for now if the podcast Library panel still needs `getDiscoverSourceDetail`; this gets revisited in backend/API cleanup.

**Step 4: Simplify `SourcesScreen` state and data flow**

Remove:

```ts
activeTab
discoverInput
discoverQuery
discoverSourceTypeFilter
discoverQueryEnabled
discoverQueryState
discoverItems
filteredDiscoverItems
subscriptionsBySourceId
subscribedSourceIds
useDiscoverSourceMetrics
visibleSubscribedDiscoverCount
discoverCountByType
headerTitle/headerDescription Discover variants
```

Keep Library state: subscriptions, downloads, active subscription, shelf, podcast detail, download mutations, open item.

Remove `subscribeMutation` and `pendingSubscribeSourceId` unless a new Library subscribe entry is intentionally added; Discover cards were the only source subscribe UI.

**Step 5: Remove Discover UI**

Remove `SourcesTabRail`, `DiscoverControls`, and Discover card rendering from `SourcesScreenParts.tsx` and `SourcesScreen.tsx`.

Change `EmptySourcesPrompt` to not accept `onOpenDiscover`. It should display the empty Library message only, or direct entry buttons if product copy requires them.

Update `LoadingSourcesCard` copy so it no longer says “discover results.”

Update `Sources.stories.tsx` in the same task if deleted components or props were used there.

**Step 6: Clean analytics**

Update `trackScreenView("sources", ...)` attributes to remove `initial_tab` and `source_filter`, or hardcode `surface: "library"`.

**Step 7: Run focused checks**

```powershell
pnpm --filter @lumoralingo/mobile test -- SourcesScreen queries sourceLibraryVisibility sourceLibraryCacheScope
pnpm --filter @lumoralingo/mobile typecheck
```

Expected: no mobile Sources references to Discover card/control/metrics remain.

**Step 8: Diff checkpoint**

Run:

```powershell
git diff -- apps/mobile/src/features/sources apps/mobile/src/storybook/patterns/Sources.stories.tsx
```

Expected: Mobile Sources is Library-only.

## Task 4: Remove Mobile Home Discover Rail

**Files:**
- Modify: `apps/mobile/src/features/nav/screens/NavScreen.tsx`
- Modify: `apps/mobile/src/features/nav/queries.ts`
- Modify: `apps/mobile/src/features/nav/queries.test.ts`
- Modify: `apps/mobile/src/features/nav/nav-collection-renderers.behavior.test.tsx`
- Modify: `apps/mobile/src/features/nav/navDashboardBuilders.ts`
- Modify: `apps/mobile/src/features/nav/navDashboardBuilders.test.ts`
- Modify: `apps/mobile/src/features/nav/navTypes.ts`
- Modify: `apps/mobile/src/components/nav/NavCards.tsx`
- Modify: `apps/mobile/src/features/nav/nav-entry.behavior.test.tsx`
- Delete if unused: `apps/mobile/src/features/nav/components/DiscoverRailSection.tsx`

**Step 1: Update no-history hero tests first**

In `nav-entry.behavior.test.tsx`, remove `onOpenDiscover` expectations and assert only direct start actions remain.

**Step 2: Simplify `NoHistoryTaskHero`**

In `NavCards.tsx`, remove `onOpenDiscover` prop and delete the `Discover sources first` section.

**Step 3: Remove Discover rail query**

In `apps/mobile/src/features/nav/queries.ts`, delete `useMobileNavDiscoverRailQuery` and related query key if no remaining callers exist.

Update `queries.test.ts` and `nav-collection-renderers.behavior.test.tsx` mocks/expectations that reference `mobileNavQueryKeys.discoverRail` or `useMobileNavDiscoverRailQuery`.

**Step 4: Remove Discover marquee builders/types**

In `navDashboardBuilders.ts`, remove `buildDiscoverMarqueeItems` and its input type.

In `navTypes.ts`, remove `DiscoverMarqueeItem` if no remaining references exist.

Update tests by deleting Discover marquee-specific cases.

**Step 5: Simplify `NavScreen`**

Remove state and logic for:

```ts
showNoHistoryDiscoverRail
activeDiscoverCardKey
subscribePending
subscribedNow
subscribeError
discoverQuery
discoverRail
subscribedDiscoverSourceIds
discoverMarqueeItems
discoverRows
subscribeDiscoverSource
subscribePodcastSource
handleNoHistoryOpenDiscover
handleNoHistoryCloseDiscover
```

Remove imports for `DiscoverRailSection`, `SourceDiscoverItem`, `ItunesSearchResult`, and discover-only helpers.

Do not remove `ItunesSearchResult` outside Discover-rail files; it is still used by podcast features.

Also remove Discover rail references from protected-cover prefetching and retry handling, including any `discoverQuery.refetch()` calls.

When `continueItems.length === 0`, render `NoHistoryTaskHero` with only start handlers.

**Step 6: Run focused checks**

```powershell
pnpm --filter @lumoralingo/mobile test -- navDashboardBuilders nav-entry queries nav-collection-renderers
pnpm --filter @lumoralingo/mobile typecheck
```

Expected: Mobile home no longer calls discover source or podcast trending APIs for a Discover rail.

**Step 7: Diff checkpoint**

Run:

```powershell
git diff -- apps/mobile/src/features/nav apps/mobile/src/components/nav/NavCards.tsx
```

Expected: Mobile home no-history state has no Discover rail.

## Task 5: Backend Public Discover List Cleanup

**Files:**
- Modify: `app/api/routers/content_interfaces/source_subscriptions.py`
- Modify: `app/services/content/subscription/source_subscription_service.py`
- Modify: `app/app_factory.py`
- Modify: `tests/test_source_subscriptions_router_unit.py`
- Modify tests under `tests/` that reference `/api/discover/sources`

**Step 1: Find backend tests for discover list**

Search:

```powershell
rg "/api/discover/sources|list_discover_sources|prewarm_discover_sources_cache" tests app
```

Identify tests that should be deleted or changed to subscription creation tests.

In `tests/test_source_subscriptions_router_unit.py`, split list endpoint coverage from detail endpoint coverage. Remove list coverage, but keep detail invalid-source behavior if the detail endpoint remains.

**Step 2: Preserve subscription creation test**

Ensure there is a backend test that proves `POST /api/subscriptions` still creates a subscription from a known `source_id`. If missing, add one near existing source subscription tests.

The test should mock or fixture the known source metadata path rather than relying on a network call.

**Step 3: Remove list route**

Delete only this route from `source_subscriptions.py`:

```py
@router.get("/api/discover/sources", response_model=DiscoverSourcesResponse)
async def discover_sources(...):
    ...
```

Remove imports that become unused: `DiscoverSourcesResponse`, `list_discover_sources`, and `Query` only if no other route still uses it.

**Step 4: Remove startup prewarm**

In `app/app_factory.py`, remove the `prewarm_discover_sources_cache` import and background task registration.

**Step 5: Keep known-source primitives**

In `source_subscription_service.py`, keep:

```py
build_podcast_source_id
parse_podcast_source_id
get_discover_source_detail
upsert_subscription_from_source_id
```

Remove `prewarm_discover_sources_cache` and `list_discover_sources` only when no tests or internal callers remain.

Keep `_get_builtin_discover_source_detail` and remote JSON fetch if `upsert_subscription_from_source_id` still depends on them.

Keep `app/services/content/subscription/source_subscription_discover.py`. Despite the Discover name, `fetch_discover_json` remains an atomic metadata-fetch primitive for known `source_id` resolution and remote source refresh.

Keep `SourceSummary`, `SourceDetail`, and `DiscoverSourceDetailResponse` if the detail endpoint remains.

**Step 6: Run focused backend checks**

```powershell
uv run pytest tests --ignore=tests/e2e -m "not external and not manual" -k "source_subscription or subscription"
```

Expected: subscription creation still passes; discover list tests are removed or updated.

**Step 7: Diff checkpoint**

Run:

```powershell
git diff -- app/api/routers/content_interfaces/source_subscriptions.py app/services/content/subscription/source_subscription_service.py app/app_factory.py tests
```

Expected: public discover list removed, known-source subscription path preserved.

## Task 6: Shared API And Generated Type Cleanup

**Files:**
- Modify: `packages/api/src/endpoints/sources.ts`
- Regenerate: `packages/api/src/schema.d.ts`
- Regenerate or modify if applicable: `apps/web/src/types/schema.d.ts`
- Modify tests referencing discover endpoints/types.

**Step 1: Remove shared discover list client**

In `packages/api/src/endpoints/sources.ts`, delete `sourcesApi.discoverSources` after all frontend/mobile callers are gone.

Keep `SourceDiscoverItem` and `getDiscoverSourceDetail` only if still needed by `usePodcastSourceDetailQuery` or `POST /api/subscriptions` callers. If `SourceDiscoverItem` has no remaining client usage, remove it too.

**Step 2: Decide detail endpoint compatibility**

Search:

```powershell
rg "getDiscoverSourceDetail|SourceDiscoverItem|discoverSources" apps packages
```

If only mobile podcast Library detail uses `getDiscoverSourceDetail`, either:

- keep the method temporarily and document it as compatibility, or
- add a clearer backend endpoint for source/subscription detail in a separate task.

Do not combine endpoint redesign with this removal unless required by typecheck.

For this implementation, prefer temporary compatibility: keep `getDiscoverSourceDetail` and `GET /api/discover/sources/{source_id}` unless a replacement endpoint already exists. Remove only the discover list client and list route.

**Step 3: Regenerate API types**

Run:

```powershell
pnpm turbo gen:types
```

Expected: generated schemas no longer include `GET /api/discover/sources`. Detail endpoint remains only if the backend route remains.

**Step 4: Run package checks**

```powershell
pnpm --filter @lumoralingo/api typecheck
pnpm test:ci
```

Expected: no stale discover-list client/type references.

**Step 5: Diff checkpoint**

Run:

```powershell
git diff -- packages/api/src/endpoints/sources.ts packages/api/src/schema.d.ts apps/web/src/types/schema.d.ts
```

Expected: generated API surface matches backend route removals.

## Task 7: Storybook, Docs, And Global Search Cleanup

**Files:**
- Verify already cleaned: `apps/web/src/stories/patterns/SourceSubscriptions.stories.tsx`
- Verify already cleaned: `apps/mobile/src/storybook/patterns/Sources.stories.tsx`
- Modify: `docs/playbooks/content-source-subscriptions-v1.md`
- Leave historical docs under `docs/plans/` unless they are actively misleading in current docs.

**Step 1: Clean stories**

Verify Discover-specific story sections and imports were removed in the Web/Mobile tasks. Keep Library/shelf/subscription stories.

**Step 2: Update playbook**

In `docs/playbooks/content-source-subscriptions-v1.md`, replace Discover API surface notes with the new contract:

- Discover list UI/API removed.
- Known `source_id` metadata resolution remains an internal primitive for subscription creation.
- Library/shelf/download APIs remain unchanged.

Also correct the service path reference to `app/services/content/subscription/source_subscription_service.py` if it still points to the older path.

**Step 3: Global reference search**

Run:

```powershell
rg "Discover Sources|Go to Discover|Discover sources first|discoverSources|useSourceDiscoverQuery|useMobileNavDiscoverRailQuery|MarqueeDiscoverRail|DiscoverDeck|DiscoverSourceCard" apps packages app docs
```

Expected: only historical plan docs or intentionally retained compatibility names remain.

**Step 4: Run broad verification**

Run the best affordable gate:

```powershell
pnpm test:ci
uv run pytest tests --ignore=tests/e2e -m "not external and not manual"
```

If time allows, run:

```powershell
./scripts/test.ps1
```

Expected: pass, or failures documented with exact command and owner.

**Step 5: Final diff checkpoint**

Run:

```powershell
git status --short
git diff --stat
```

Expected: changes are limited to Discover removal and generated API output.

## Final Acceptance Criteria

- Web `/sources` shows only Source Library.
- Mobile Sources tab shows only Source Library.
- No Web or Mobile home surface shows Discover source rails or `Find something to learn` Discover entry.
- No client calls `GET /api/discover/sources`.
- Backend no longer exposes or prewarms discover list browsing.
- `POST /api/subscriptions` still works for known source IDs.
- API types and tests reflect the reduced surface.
