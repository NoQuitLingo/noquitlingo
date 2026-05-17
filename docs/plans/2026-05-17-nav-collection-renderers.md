# Web And Mobile Nav Collection Renderers Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. In this repository, do not use git worktrees, do not use subagents for implementation, and do not commit unless the user explicitly asks.

**Goal:** Stop web and mobile collection views from leaking another collection's loading skeleton, card, and detail UI by introducing explicit renderer variants for Reading, Audiobook, Visual Reading, and Podcast.

**Architecture:** Keep `/nav?collection=<id>&source=<id>` as the web route contract. `NavDashboard` remains the web shell and derives route state directly from URL search params. Mobile `NavScreen` remains the tab-home shell with in-screen state, but both platforms move collection presentation behind collection-specific renderers for loading skeletons, source cards, empty states, and detail variants.

**Tech Stack:** React 19, React Router, React Native 0.83, Expo SDK 55, Vitest, Testing Library, React Native Testing Library, Tailwind/NativeWind classes, web nav components under `apps/web/src/views/navDashboard/`, mobile nav components under `apps/mobile/src/features/nav/`.

**Current Findings:** Web had route-state mirroring plus ambiguous skeleton reuse. Mobile has the same presentation-layer leak: `NavSourcesLoadingSkeleton` is used for home `Explore Collections`, collection loading, and source-detail loading; `NavSourceGrid` and `CoverCard` render reading, audiobook, podcast, and visual reading through one book-like path. Mobile query/cache boundaries are already collection-aware, so the fix belongs in presentation renderers.

---

### Task 1: Lock Web URL-Derived Route State

**Files:**
- Modify: `apps/web/src/views/NavDashboard.tsx`
- Test: `apps/web/src/views/NavDashboard.behavior.test.tsx`

**Step 1: Write the failing test**

Add a behavior test that renders `<NavDashboard />` at `/nav?collection=reading`, keeps `getContinueItems()` unresolved, and expects:

```tsx
expect(await screen.findByText("Reading Sources")).toBeVisible();
expect(screen.queryByRole("status", { name: /loading home dashboard/i })).not.toBeInTheDocument();
```

**Step 2: Verify RED**

Run: `pnpm --filter @lumoralingo/web test:ui -- src/views/NavDashboard.behavior.test.tsx -t "home critical data"`

Expected before implementation: FAIL because the home dashboard skeleton can appear on a collection route.

**Step 3: Implement URL-derived state**

In `NavDashboard.tsx`, replace mirrored state for `view`, `activeCollectionId`, and `activeSourceId` with render-time derivation:

```tsx
const getValidCollectionId = (value: string | null): CollectionId | null =>
  (Object.keys(COLLECTION_META) as CollectionId[]).find((id) => id === value) ||
  null;

const activeCollectionId = getValidCollectionId(searchParams.get("collection"));
const activeSourceId = activeCollectionId ? searchParams.get("source") : null;
const view = activeCollectionId
  ? activeSourceId
    ? "source"
    : "collection"
  : "home";
```

Keep only the home-tab side effect when `view === "home"`.

**Step 4: Verify GREEN**

Run: `pnpm --filter @lumoralingo/web test:ui -- src/views/NavDashboard.behavior.test.tsx -t "home critical data"`

Expected: PASS.

---

### Task 2: Split Web Home Collection Skeleton From Source Skeletons

**Files:**
- Modify: `apps/web/src/views/navDashboard/NavDashboardSkeleton.tsx`
- Modify: `apps/web/src/views/navDashboard/NavDashboardSkeleton.test.tsx`
- Modify: `apps/web/src/views/NavDashboard.tsx`
- Modify: `apps/web/src/views/navDashboard/CollectionSourceGrid.tsx`
- Modify: `apps/web/src/views/navDashboard/SourceDetailPanel.tsx`

**Step 1: Write the failing skeleton identity tests**

Update `NavDashboardSkeleton.test.tsx` so home collection loading and source-card loading have distinct labels:

```tsx
const collectionsHtml = renderToStaticMarkup(<NavCollectionsLoadingSkeleton />);
expect(collectionsHtml).toContain("Loading source collections");

const sourcesHtml = renderToStaticMarkup(<NavSourceCardsLoadingSkeleton />);
expect(sourcesHtml).toContain("Loading sources");
expect(sourcesHtml).not.toContain("Loading source collections");
```

**Step 2: Verify RED**

Run: `pnpm --filter @lumoralingo/web test -- src/views/navDashboard/NavDashboardSkeleton.test.tsx`

Expected before implementation: FAIL because `NavSourceCardsLoadingSkeleton` does not exist.

**Step 3: Implement separate web skeletons**

In `NavDashboardSkeleton.tsx`:

- Rename the existing collection-card skeleton export to `NavCollectionsLoadingSkeleton`.
- Add `NavSourceCardsLoadingSkeleton` using source-card grid classes: `grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5`.
- Keep `NavDashboardLoadingSkeleton` using `NavCollectionsLoadingSkeleton` for home `Explore Collections`.

**Step 4: Wire call sites**

Use `NavCollectionsLoadingSkeleton` only from home dashboard loading paths. Use `NavSourceCardsLoadingSkeleton` only from collection/source pages.

**Step 5: Verify GREEN**

Run: `pnpm --filter @lumoralingo/web test -- src/views/navDashboard/NavDashboardSkeleton.test.tsx`

Run: `pnpm --filter @lumoralingo/web test:ui -- src/views/NavDashboard.behavior.test.tsx -t "loading sources"`

Expected: both pass.

---

### Task 3: Introduce Web Collection Renderer Variants

**Files:**
- Create: `apps/web/src/views/navDashboard/collectionRenderers.tsx`
- Modify: `apps/web/src/views/navDashboard/CollectionSourceGrid.tsx`
- Modify: `apps/web/src/views/navDashboard/ReadingCollectionPanel.tsx`
- Modify: `apps/web/src/views/navDashboard/AudiobookCollectionPanel.tsx`
- Modify: `apps/web/src/views/navDashboard/VisualReadingCollectionPanel.tsx`
- Modify: `apps/web/src/views/navDashboard/PodcastCollectionPanel.tsx`
- Test: `apps/web/src/views/NavDashboard.behavior.test.tsx`

**Step 1: Write failing collection-specific behavior tests**

Add tests that click or direct-load each collection and assert collection-specific loading labels:

```tsx
expect(screen.getByRole("status", { name: /loading reading sources/i })).toBeVisible();
expect(screen.getByRole("status", { name: /loading audiobook sources/i })).toBeVisible();
expect(screen.getByRole("status", { name: /loading visual reading sources/i })).toBeVisible();
```

For podcast, assert it does not show book/source skeletons.

**Step 2: Verify RED**

Run: `pnpm --filter @lumoralingo/web test:ui -- src/views/NavDashboard.behavior.test.tsx -t "collection-specific loading"`

Expected before implementation: FAIL because all collection pages use the same source-card skeleton.

**Step 3: Define web renderer contract**

Create `collectionRenderers.tsx`:

```tsx
import type { ComponentType, ReactNode } from "react";
import type { SourceCard } from "./types";

export type SourceCardRendererProps = {
  source: SourceCard;
  imagePriority?: "high";
};

export type CollectionRenderer = {
  LoadingSkeleton: ComponentType;
  renderSourceCard?: (props: SourceCardRendererProps) => ReactNode;
};
```

Keep this contract minimal. Add fields only when a concrete collection needs them.

**Step 4: Add web collection-specific loading skeletons**

Define renderers for reading, audiobook, visual reading, and podcast. Use labels `Loading reading sources`, `Loading audiobook sources`, and `Loading visual reading sources`. Podcast should rely on hub transition/opening behavior, not book-like loading.

**Step 5: Wire `CollectionSourceGrid`**

Add a required `renderer: CollectionRenderer` prop. Render `renderer.LoadingSkeleton` for loading, and use `renderer.renderSourceCard` when provided.

**Step 6: Pass renderers from web collection panels**

Pass `readingCollectionRenderer`, `audiobookCollectionRenderer`, `visualReadingCollectionRenderer`, and `podcastCollectionRenderer` from their respective panels.

**Step 7: Verify GREEN**

Run: `pnpm --filter @lumoralingo/web test:ui -- src/views/NavDashboard.behavior.test.tsx`

Expected: all NavDashboard behavior tests pass.

---

### Task 4: Split Mobile Home And Collection Skeletons

**Files:**
- Modify: `apps/mobile/src/features/nav/components/NavHomeSkeleton.tsx`
- Modify: `apps/mobile/src/features/nav/components/NavHomeSkeleton.test.tsx`
- Modify: `apps/mobile/src/features/nav/screens/NavScreen.tsx`

**Step 1: Write failing mobile skeleton identity tests**

Update `NavHomeSkeleton.test.tsx` to assert distinct accessible labels:

```tsx
const homeTree = renderTree(<NavHomeCollectionLoadingSkeleton />);
expect(JSON.stringify(homeTree.toJSON())).toContain("Loading source collections");

const readingTree = renderTree(<ReadingSourcesLoadingSkeleton />);
expect(JSON.stringify(readingTree.toJSON())).toContain("Loading reading sources");
expect(JSON.stringify(readingTree.toJSON())).not.toContain("Loading source collections");
```

Use the existing test harness in that file. Keep labels accessible-only and avoid visible loading copy.

**Step 2: Verify RED**

Run: `pnpm --filter @lumoralingo/mobile test -- src/features/nav/components/NavHomeSkeleton.test.tsx`

Expected before implementation: FAIL because only `NavSourcesLoadingSkeleton` exists.

**Step 3: Implement separate mobile skeletons**

In `NavHomeSkeleton.tsx`:

- Rename current home collection placeholder to `NavHomeCollectionLoadingSkeleton`.
- Add `ReadingSourcesLoadingSkeleton`, `AudiobookSourcesLoadingSkeleton`, and `VisualReadingSourcesLoadingSkeleton`.
- Add `PodcastSourcesTransitionSkeleton` only if a visible transition surface is needed.
- Use `Animated` with `useNativeDriver: true` as existing skeletons do.
- Keep styles in `StyleSheet.create`; do not introduce banned foundation alpha class names.

**Step 4: Wire the home loading path**

In `NavScreen.tsx`, use `NavHomeCollectionLoadingSkeleton` only for home `Explore Collections` loading.

**Step 5: Verify GREEN**

Run: `pnpm --filter @lumoralingo/mobile test -- src/features/nav/components/NavHomeSkeleton.test.tsx`

Expected: PASS.

---

### Task 5: Add Mobile Collection Renderer Contract

**Files:**
- Create: `apps/mobile/src/features/nav/collectionRenderers.tsx`
- Modify: `apps/mobile/src/features/nav/components/NavSourceGrid.tsx`
- Modify: `apps/mobile/src/features/nav/screens/NavScreen.tsx`
- Test: `apps/mobile/src/features/nav/components/NavSourceGrid.test.tsx`

**Step 1: Write failing grid renderer test**

In `NavSourceGrid.test.tsx`, add a test proving a custom card renderer is used while `FlatList` virtualization props remain intact:

```tsx
let tree!: ReturnType<typeof create>;
await act(async () => {
  tree = create(
    <NavSourceGrid
      sources={[makeSource(1)]}
      sourceCardWidth={160}
      resolveRenderCoverUri={(uri) => uri}
      onOpenSource={vi.fn()}
      renderSourceCard={({ source }) => React.createElement("Text", null, `custom:${source.title}`)}
    />,
  );
});

expect(latestFlatListProps.numColumns).toBe(2);
expect(latestFlatListProps.initialNumToRender).toBeLessThan(80);
expect(collectVisibleText(tree.toJSON())).toContain("custom:Book 1");
```

**Step 2: Verify RED**

Run: `pnpm --filter @lumoralingo/mobile test -- src/features/nav/components/NavSourceGrid.test.tsx`

Expected before implementation: FAIL because `renderSourceCard` is not a prop.

**Step 3: Define mobile renderer contract**

Create `collectionRenderers.tsx`:

```tsx
import type { ReactNode } from "react";
import type { SourceCard, CollectionId } from "./navTypes";

export type MobileSourceCardRendererProps = {
  source: SourceCard;
  sourceCardWidth: number;
  resolveRenderCoverUri: (uri?: string) => string | undefined;
  onOpenSource: (source: SourceCard) => void;
};

export type MobileCollectionRenderer = {
  LoadingSkeleton: () => ReactNode;
  renderSourceCard?: (props: MobileSourceCardRendererProps) => ReactNode;
};

export const mobileCollectionRenderers: Record<CollectionId, MobileCollectionRenderer> = {
  reading: readingCollectionRenderer,
  audiobook: audiobookCollectionRenderer,
  "visual-reading": visualReadingCollectionRenderer,
  podcast: podcastCollectionRenderer,
};
```

Keep the contract minimal. Add detail renderers later only if needed.

**Step 4: Update `NavSourceGrid`**

Add optional `renderSourceCard` prop. If present, use it inside the virtualized item cell; otherwise keep the existing `CoverCard` path. Preserve `FlatList`, `numColumns={2}`, `initialNumToRender`, `maxToRenderPerBatch`, `windowSize`, and `removeClippedSubviews`.

**Step 5: Wire `NavScreen`**

Compute the active renderer:

```tsx
const activeCollectionRenderer = activeCollectionId
  ? mobileCollectionRenderers[activeCollectionId]
  : null;
```

Use `activeCollectionRenderer.LoadingSkeleton` for collection and source-detail loading. Pass `activeCollectionRenderer.renderSourceCard` to the virtualized `NavSourceGrid` and to any fallback non-virtualized collection map that remains.

**Step 6: Verify GREEN**

Run: `pnpm --filter @lumoralingo/mobile test -- src/features/nav/components/NavSourceGrid.test.tsx`

Run: `pnpm --filter @lumoralingo/mobile typecheck`

Expected: both pass.

---

### Task 6: Add Mobile Behavior Coverage

**Files:**
- Create or modify: `apps/mobile/src/features/nav/nav-collection-renderers.behavior.test.tsx`
- Modify if needed: `apps/mobile/src/test/renderWithProviders.tsx`

**Step 1: Write RNTL behavior tests**

Use React Native Testing Library through existing mobile test helpers. Do not add new direct `react-test-renderer` behavior tests.

Test Reading, Audiobook, and Visual Reading collection card presses:

```tsx
fireEvent.press(await screen.findByText("Reading Sources"));
expect(screen.getByLabelText("Loading reading sources")).toBeTruthy();
expect(screen.queryByLabelText("Loading source collections")).toBeNull();
```

For podcast, assert it routes to the Podcast Hub transition/path and does not show reading/audiobook/visual source skeletons.

**Step 2: Verify RED**

Run: `pnpm --filter @lumoralingo/mobile test -- src/features/nav/nav-collection-renderers.behavior.test.tsx`

Expected before implementation: FAIL because mobile still uses generic loading labels.

**Step 3: Implement missing wiring only**

If Task 5 already wired renderers, this should be minimal. Do not expand scope into unrelated mobile nav refactors.

**Step 4: Verify GREEN**

Run: `pnpm --filter @lumoralingo/mobile test -- src/features/nav/nav-collection-renderers.behavior.test.tsx`

Expected: PASS.

---

### Task 7: Clean Up Ambiguous Names

**Files:**
- Modify as needed: `apps/web/src/views/navDashboard/*`
- Modify as needed: `apps/mobile/src/features/nav/*`

**Step 1: Search for ambiguous names**

Run: `rg "NavSourcesLoadingSkeleton|Loading sources|Loading source collections" apps/web/src apps/mobile/src`

Expected:

- No ambiguous `NavSourcesLoadingSkeleton` remains.
- `Loading source collections` appears only in home collection loading contexts.
- Collection pages use labels such as `Loading reading sources`, `Loading audiobook sources`, and `Loading visual reading sources`.

**Step 2: Replace remaining ambiguous labels**

Use collection-specific labels in all collection/source loading surfaces. Keep home labels only for home `Explore Collections`.

**Step 3: Verify targeted tests**

Run: `pnpm --filter @lumoralingo/web test:ui -- src/views/NavDashboard.behavior.test.tsx`

Run: `pnpm --filter @lumoralingo/web test -- src/views/navDashboard/NavDashboardSkeleton.test.tsx`

Run: `pnpm --filter @lumoralingo/mobile test -- src/features/nav`

Expected: all pass.

---

### Task 8: Cross-Platform Verification

**Files:**
- Modify as needed: `docs/plans/2026-05-17-nav-collection-renderers-design.md`
- Modify as needed: `docs/plans/2026-05-17-nav-collection-renderers.md`

**Step 1: Run web checks**

Run: `pnpm --filter @lumoralingo/web typecheck`

Expected: exit 0.

Run: `pnpm --filter @lumoralingo/web lint`

Expected: 0 errors. Existing warnings may remain.

**Step 2: Run mobile checks**

Run: `pnpm --filter @lumoralingo/mobile typecheck`

Expected: exit 0.

Run: `pnpm --filter @lumoralingo/mobile lint`

Expected: style and route audits pass.

**Step 3: Final diff review**

Run: `git diff -- apps/web/src/views apps/mobile/src/features/nav docs/plans/2026-05-17-nav-collection-renderers-design.md docs/plans/2026-05-17-nav-collection-renderers.md`

Verify changes are limited to nav collection renderer boundaries, tests, and documentation.

Do not commit unless the user explicitly requests it.
