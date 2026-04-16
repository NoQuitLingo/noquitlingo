# Mobile Sources Web Parity Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Rebuild the mobile `Sources` workspace so it closely replicates the web `Sources` page across Discover, Library, and podcast-source flows.

**Architecture:** Use the web `SourceSubscriptionsView` subtree as the product specification and split the mobile Sources page into web-aligned feature components and helpers. Port the web discover metrics, library visibility, and cache-scope rules into mobile-safe helpers, then rebuild the native UI around those rules without changing backend contracts.

**Tech Stack:** React Native, Expo Router, TypeScript, TanStack Query, Vitest or repo mobile test runner

---

### Task 1: Create mobile shared rules for library visibility and cache scope

**Files:**

- Create: `apps/mobile/src/features/sources/sourceLibraryVisibility.ts`
- Create: `apps/mobile/src/features/sources/sourceLibraryCacheScope.ts`
- Test: `apps/mobile/src/features/sources/sourceLibraryVisibility.test.ts`
- Test: `apps/mobile/src/features/sources/sourceLibraryCacheScope.test.ts`

**Step 1: Write the failing tests**

Add tests that mirror the web rules from `apps/web/src/views/sourceSubscriptions/localSourceVisibility.ts` and `apps/web/src/views/sourceSubscriptions/cacheScope.ts`, including built-in local visibility edge cases and normalized scope token generation.

**Step 2: Run tests to verify they fail**

Run: `pnpm --filter @lumoralingo/mobile test -- sourceLibraryVisibility sourceLibraryCacheScope`

Expected: FAIL because the new helpers do not exist yet.

**Step 3: Write the minimal implementation**

Port the web logic into mobile feature helpers with the same inputs and outputs, using mobile-safe imports for backend-origin normalization where needed.

**Step 4: Run tests to verify they pass**

Run: `pnpm --filter @lumoralingo/mobile test -- sourceLibraryVisibility sourceLibraryCacheScope`

Expected: PASS.

### Task 2: Port discover metrics enrichment into a mobile hook

**Files:**

- Create: `apps/mobile/src/features/sources/useDiscoverSourceMetrics.ts`
- Test: `apps/mobile/src/features/sources/useDiscoverSourceMetrics.test.ts`

**Step 1: Write the failing tests**

Add tests for:

- subscribed discover items deriving count and preview covers from shelf
- non-podcast discover items deriving count from source detail
- `items_url` payload parsing for `items` and legacy `books`
- random preview cover output staying distinct and capped at three

**Step 2: Run tests to verify they fail**

Run: `pnpm --filter @lumoralingo/mobile test -- useDiscoverSourceMetrics`

Expected: FAIL because the mobile hook does not exist yet.

**Step 3: Write the minimal implementation**

Port the web `useDiscoverSourceMetrics` logic into a mobile hook and replace web-only cover resolution with a mobile-safe resolver.

**Step 4: Run tests to verify they pass**

Run: `pnpm --filter @lumoralingo/mobile test -- useDiscoverSourceMetrics`

Expected: PASS.

### Task 3: Centralize mobile Sources cover resolution

**Files:**

- Create: `apps/mobile/src/features/sources/sourceCoverUrl.ts`
- Modify: `apps/mobile/src/utils/navHelpers.ts`
- Test: `apps/mobile/src/features/sources/sourceCoverUrl.test.ts`

**Step 1: Write the failing tests**

Add tests that require relative `/api/...` asset paths and relative non-leading-slash paths to resolve to full backend URLs, while preserving absolute HTTP(S) values and blank-value fallback behavior.

**Step 2: Run tests to verify they fail**

Run: `pnpm --filter @lumoralingo/mobile test -- sourceCoverUrl`

Expected: FAIL because Sources still relies on the old absolute-only gate.

**Step 3: Write the minimal implementation**

Add a dedicated Sources cover resolver built on `resolveAssetUrl`, then update downstream usage to rely on it instead of `getRenderableCoverUrl`.

**Step 4: Run tests to verify they pass**

Run: `pnpm --filter @lumoralingo/mobile test -- sourceCoverUrl`

Expected: PASS.

### Task 4: Extract mobile Sources feature components

**Files:**

- Create: `apps/mobile/src/features/sources/SourcesScreen.tsx`
- Create: `apps/mobile/src/features/sources/DiscoverSection.tsx`
- Create: `apps/mobile/src/features/sources/DiscoverSourceCard.tsx`
- Create: `apps/mobile/src/features/sources/SourceSelector.tsx`
- Create: `apps/mobile/src/features/sources/ShelfItemsGrid.tsx`
- Create: `apps/mobile/src/features/sources/PodcastSourceLibraryPanel.tsx`
- Modify: `apps/mobile/app/sources.tsx`

**Step 1: Write a smoke test for screen branching**

Add a focused component test that renders the extracted mobile Sources screen and verifies `discover`, `library`, and podcast-library branch selection.

**Step 2: Run the test to verify it fails**

Run: `pnpm --filter @lumoralingo/mobile test -- SourcesScreen`

Expected: FAIL because the extracted components do not exist.

**Step 3: Write the minimal implementation**

Move orchestration into `SourcesScreen.tsx`, keep `app/sources.tsx` as a thin route wrapper, and create the presentational components listed above without changing API endpoints.

**Step 4: Run the test to verify it passes**

Run: `pnpm --filter @lumoralingo/mobile test -- SourcesScreen`

Expected: PASS.

### Task 5: Rebuild Discover cards to match the web card model

**Files:**

- Modify: `apps/mobile/src/features/sources/DiscoverSection.tsx`
- Modify: `apps/mobile/src/features/sources/DiscoverSourceCard.tsx`
- Modify: `apps/mobile/src/features/sources/SourcesScreen.tsx`
- Test: `apps/mobile/src/features/sources/DiscoverSourceCard.test.tsx`

**Step 1: Write the failing tests**

Add tests that require discover cards to render:

- source-type badge
- item-count badge
- mode chips or labels in web order
- subscribed and subscribe button states
- fallback cover stack when no image is available

**Step 2: Run tests to verify they fail**

Run: `pnpm --filter @lumoralingo/mobile test -- DiscoverSourceCard`

Expected: FAIL because mobile discover cards do not yet mirror web structure.

**Step 3: Write the minimal implementation**

Implement the web `DiscoverDeck` content model in the native card components, wire in the mobile discover metrics hook, and keep native scrolling instead of DOM drag-loop behavior.

**Step 4: Run tests to verify they pass**

Run: `pnpm --filter @lumoralingo/mobile test -- DiscoverSourceCard`

Expected: PASS.

### Task 6: Align library selection and visible-subscription rules

**Files:**

- Modify: `apps/mobile/src/features/sources/SourcesScreen.tsx`
- Modify: `apps/mobile/src/features/sources/SourceSelector.tsx`
- Test: `apps/mobile/src/features/sources/SourcesScreen.test.tsx`

**Step 1: Write the failing tests**

Add tests that require:

- built-in local subscriptions to respect the web visibility rules
- the active subscription to fall back to the first visible option when the current one disappears
- the selector rows to show source-type badges and active highlighting

**Step 2: Run tests to verify they fail**

Run: `pnpm --filter @lumoralingo/mobile test -- SourcesScreen`

Expected: FAIL because mobile still uses raw subscriptions and the old selector semantics.

**Step 3: Write the minimal implementation**

Apply the new visibility helper, derive a visible-subscription list, and update the selector UI to match the web information hierarchy.

**Step 4: Run tests to verify they pass**

Run: `pnpm --filter @lumoralingo/mobile test -- SourcesScreen`

Expected: PASS.

### Task 7: Align shelf capability ordering and download actions

**Files:**

- Modify: `apps/mobile/src/features/sources/ShelfItemsGrid.tsx`
- Modify: `apps/mobile/src/features/sources/SourcesScreen.tsx`
- Test: `apps/mobile/src/features/sources/ShelfItemsGrid.test.tsx`

**Step 1: Write the failing tests**

Add tests that require:

- `mode_capabilities` to sort by capability rank then mode label
- actionable modes to exclude `unsupported`
- download button states to match queued, downloading, completed, failed, missing, and deleted mappings
- more-actions menu entries to follow web ordering

**Step 2: Run tests to verify they fail**

Run: `pnpm --filter @lumoralingo/mobile test -- ShelfItemsGrid`

Expected: FAIL because mobile shelf rendering is not fully aligned to the web rules.

**Step 3: Write the minimal implementation**

Port the web shelf-card derivation rules into the native grid component and keep the current open/download handlers wired through mobile navigation and API calls.

**Step 4: Run tests to verify they pass**

Run: `pnpm --filter @lumoralingo/mobile test -- ShelfItemsGrid`

Expected: PASS.

### Task 8: Replace the simplified podcast source card with a web-parity native panel

**Files:**

- Modify: `apps/mobile/src/features/sources/PodcastSourceLibraryPanel.tsx`
- Modify: `apps/mobile/src/features/sources/SourcesScreen.tsx`
- Read for reference: `apps/web/src/components/podcast/PodcastChannelDiscovery.tsx`
- Test: `apps/mobile/src/features/sources/PodcastSourceLibraryPanel.test.tsx`

**Step 1: Write the failing tests**

Add tests that require podcast-library mode to render the dedicated podcast source panel instead of the old simplified actions-only card, with loading and empty states tied to the selected source.

**Step 2: Run tests to verify they fail**

Run: `pnpm --filter @lumoralingo/mobile test -- PodcastSourceLibraryPanel`

Expected: FAIL because the native podcast panel does not yet exist.

**Step 3: Write the minimal implementation**

Implement a native podcast source panel that follows the web component's information architecture and wire it into the library branch when the active source type is `podcast`.

**Step 4: Run tests to verify they pass**

Run: `pnpm --filter @lumoralingo/mobile test -- PodcastSourceLibraryPanel`

Expected: PASS.

### Task 9: Add cache-scope resets and focused verification

**Files:**

- Modify: `apps/mobile/src/features/sources/SourcesScreen.tsx`
- Modify: any new feature tests created above

**Step 1: Add failing coverage for scope change reset**

Add a test that changes the account or backend scope inputs and expects discover metrics and local derived state to reset before rehydrating.

**Step 2: Run tests to verify they fail**

Run: `pnpm --filter @lumoralingo/mobile test -- SourcesScreen useDiscoverSourceMetrics`

Expected: FAIL because scope resets are not complete yet.

**Step 3: Write the minimal implementation**

Wire the cache-scope helper into the screen state and clear discover metrics and library-local caches whenever the scope changes.

**Step 4: Run tests to verify they pass**

Run: `pnpm --filter @lumoralingo/mobile test -- SourcesScreen useDiscoverSourceMetrics`

Expected: PASS.

### Task 10: Run full focused verification

**Files:**

- Modify: any touched mobile Sources files from Tasks 1-9

**Step 1: Run focused mobile Sources tests**

Run: `pnpm --filter @lumoralingo/mobile test -- sourceLibraryVisibility sourceLibraryCacheScope useDiscoverSourceMetrics DiscoverSourceCard ShelfItemsGrid PodcastSourceLibraryPanel SourcesScreen`

**Step 2: Run mobile style audit**

Run: `pnpm --filter @lumoralingo/mobile run lint:styles`

**Step 3: Run mobile type check**

Run: `pnpm --filter @lumoralingo/mobile exec tsc --noEmit`

**Step 4: Review final diff for Sources-only scope**

Run: `git diff -- apps/mobile/app/sources.tsx apps/mobile/src/features/sources apps/mobile/src/utils/navHelpers.ts`

Expected: only the intended Sources parity changes remain.
