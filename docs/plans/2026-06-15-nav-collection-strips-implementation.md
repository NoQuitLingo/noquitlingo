# Nav Collection Strips Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Replace the `/nav` home `Explore Collections` card grid with one horizontal cover strip per collection, including mobile pull-past-end release entry.

**Architecture:** Keep the change local to the web nav dashboard. Reuse existing source-summary preview data, `SourceCard` cover metadata, and `openCollection` routing. Add a small presentational/gesture layer inside `NavDashboard.tsx`, then update the matching skeleton and focused behavior tests.

**Tech Stack:** React, TypeScript, Vite, Vitest, Testing Library, Tailwind utility classes.

---

## Notes For This Repository

- Do not commit unless the user explicitly asks. The commit steps below are checkpoints only.
- Preserve unrelated dirty worktree changes.
- Existing media URL resolution already happens before `SourceCard.coverImage`; do not construct new `/api/content/asset` URLs.
- Podcast entry must continue to call the existing `openCollection("podcast")` path, which delegates to `openPodcastHub`.

### Task 1: Add Tests For Collection Strip Entry

**Files:**
- Modify: `apps/web/src/views/NavDashboard.behavior.test.tsx`

**Step 1: Add source-summary previews to a home test**

Add a helper or inline mock source summary with multiple preview items, for example:

```ts
navMocks.getSourceSummary.mockResolvedValue({
  schema_version: "1.0",
  collections: {
    reading: {
      count: 2,
      previews: [
        {
          id: "epub:901:book-one",
          source_type: "epub",
          item_id: "book-one",
          title: "Book One",
          subtitle: "Local EPUB Library",
        },
        {
          id: "epub:902:book-two",
          source_type: "epub",
          item_id: "book-two",
          title: "Book Two",
          subtitle: "Local EPUB Library",
        },
      ],
    },
    podcast: { count: 0, previews: [] },
    audiobook: { count: 0, previews: [] },
    "visual-reading": { count: 0, previews: [] },
  },
});
```

**Step 2: Write the failing header-entry test**

Add a test that renders home, waits for `Book One`, clicks the Reading Sources strip/header button, and expects the collection view heading.

```ts
it("opens a collection from the home collection strip header", async () => {
  const user = userEvent.setup();
  const windowScrollTo = vi
    .spyOn(window, "scrollTo")
    .mockImplementation(() => undefined);
  navMocks.getContinueItems.mockResolvedValue({ items: [] });
  navMocks.getSourceSummary.mockResolvedValue({
    schema_version: "1.0",
    collections: {
      reading: {
        count: 2,
        previews: [
          {
            id: "epub:901:book-one",
            source_type: "epub",
            item_id: "book-one",
            title: "Book One",
          },
          {
            id: "epub:902:book-two",
            source_type: "epub",
            item_id: "book-two",
            title: "Book Two",
          },
        ],
      },
      podcast: { count: 0, previews: [] },
      audiobook: { count: 0, previews: [] },
      "visual-reading": { count: 0, previews: [] },
    },
  });

  render(
    <MemoryRouter>
      <NavDashboard />
    </MemoryRouter>,
  );

  expect(await screen.findByText("Book One")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /open reading sources/i }));

  expect(
    await screen.findByRole("heading", { name: "Reading Sources" }),
  ).toBeVisible();
  windowScrollTo.mockRestore();
});
```

**Step 3: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- NavDashboard.behavior.test.tsx -t "opens a collection from the home collection strip header"`

Expected: FAIL because the accessible strip header button does not exist yet.

### Task 2: Add Tests For Mobile End-Pull Release Entry

**Files:**
- Modify: `apps/web/src/views/NavDashboard.behavior.test.tsx`

**Step 1: Write the failing end-pull test**

Use `fireEvent` for touch events and define scroll geometry on the rail element.

```ts
it("enters a collection when a mobile strip is pulled past the right edge and released", async () => {
  const windowScrollTo = vi
    .spyOn(window, "scrollTo")
    .mockImplementation(() => undefined);
  navMocks.getContinueItems.mockResolvedValue({ items: [] });
  navMocks.getSourceSummary.mockResolvedValue({
    schema_version: "1.0",
    collections: {
      reading: {
        count: 1,
        previews: [
          {
            id: "epub:901:book-one",
            source_type: "epub",
            item_id: "book-one",
            title: "Book One",
          },
        ],
      },
      podcast: { count: 0, previews: [] },
      audiobook: { count: 0, previews: [] },
      "visual-reading": { count: 0, previews: [] },
    },
  });

  render(
    <MemoryRouter>
      <NavDashboard />
    </MemoryRouter>,
  );

  expect(await screen.findByText("Book One")).toBeInTheDocument();
  const rail = screen.getByTestId("collection-strip-rail-reading");
  Object.defineProperty(rail, "scrollLeft", { configurable: true, value: 200 });
  Object.defineProperty(rail, "clientWidth", { configurable: true, value: 300 });
  Object.defineProperty(rail, "scrollWidth", { configurable: true, value: 500 });

  fireEvent.touchStart(rail, { touches: [{ clientX: 120, clientY: 20 }] });
  fireEvent.touchMove(rail, { touches: [{ clientX: 40, clientY: 20 }] });
  fireEvent.touchEnd(rail);

  expect(
    await screen.findByRole("heading", { name: "Reading Sources" }),
  ).toBeVisible();
  windowScrollTo.mockRestore();
});
```

Also import `fireEvent` from Testing Library if needed:

```ts
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- NavDashboard.behavior.test.tsx -t "enters a collection when a mobile strip is pulled"`

Expected: FAIL because the rail test id and gesture handlers do not exist yet.

### Task 3: Implement Collection Strips In Home

**Files:**
- Modify: `apps/web/src/views/NavDashboard.tsx`

**Step 1: Increase preview selection count**

Change `homePreviewSources` from three random previews to a larger count suitable for a strip, for example `12`.

```ts
const HOME_COLLECTION_PREVIEW_LIMIT = 12;
```

Then use that constant for all collection IDs.

**Step 2: Replace the card grid with stacked strips**

Replace the `grid grid-cols-1 ...` block under `Explore Collections` with a vertical stack:

```tsx
<div className="space-y-6 sm:space-y-7">
  {collections.map((collection) => (
    <section key={collection.id} className="group/collection">
      <div className="mb-3 flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => openCollection(collection.id)}
          onFocus={collection.id === "podcast" ? warmPodcastRoute : undefined}
          onPointerEnter={collection.id === "podcast" ? warmPodcastRoute : undefined}
          onTouchStart={collection.id === "podcast" ? warmPodcastRoute : undefined}
          className="min-w-0 text-left"
          aria-label={`Open ${collection.title}`}
        >
          <h3 className="truncate text-base font-bold text-text-primary sm:text-lg">
            {collection.title}
          </h3>
          <p className="mt-0.5 text-xs font-semibold uppercase tracking-wider text-text-muted">
            {collection.count} sources
          </p>
        </button>
        <ChevronRight className="h-4 w-4 shrink-0 text-text-muted transition group-hover/collection:translate-x-0.5" />
      </div>

      {/* rail goes here */}
    </section>
  ))}
</div>
```

**Step 3: Render covers as the main rail content**

For each `homePreviewSources[collection.id]`, render cover-only buttons or static cover items. Keep item buttons disabled for `source.isProblem`; otherwise call `openSource(source)` for direct source entry. If the intended behavior is only collection entry, render covers as non-button `div`s. The confirmed design allows covers to show internal items; header is the collection entry affordance.

Use stable widths, for example:

```tsx
<div className="-mx-5 overflow-hidden px-5 sm:mx-0 sm:px-0">
  <div
    data-testid={`collection-strip-rail-${collection.id}`}
    className="no-scrollbar flex touch-pan-x gap-3 overflow-x-auto overscroll-x-contain pb-1 sm:gap-4"
  >
    {homePreviewSources[collection.id].map((source, index) => (
      <button
        key={source.id}
        type="button"
        onClick={() => openSource(source)}
        disabled={source.isProblem}
        className="group/source w-[104px] shrink-0 text-left sm:w-[128px]"
        aria-label={source.title}
      >
        <CoverCard item={source} forceAspectClass="aspect-[2/3]" />
        <p className="mt-2 truncate text-xs font-semibold text-text-primary">
          {source.title}
        </p>
      </button>
    ))}
  </div>
</div>
```

**Step 4: Run header-entry test**

Run: `pnpm --filter @lumoralingo/web test -- NavDashboard.behavior.test.tsx -t "opens a collection from the home collection strip header"`

Expected: PASS.

### Task 4: Implement Mobile Pull-Past-End Gesture

**Files:**
- Modify: `apps/web/src/views/NavDashboard.tsx`

**Step 1: Add gesture constants and state**

Near constants:

```ts
const HOME_COLLECTION_PREVIEW_LIMIT = 12;
const COLLECTION_PULL_ENTER_THRESHOLD = 56;
const COLLECTION_PULL_MAX_OFFSET = 72;
```

Inside component:

```ts
const [collectionPullState, setCollectionPullState] = useState<{
  collectionId: CollectionId;
  startX: number;
  startY: number;
  offset: number;
  ready: boolean;
} | null>(null);
```

**Step 2: Add right-edge detection helper**

```ts
const isScrolledToRightEdge = (element: HTMLElement) => {
  const maxScrollLeft = element.scrollWidth - element.clientWidth;
  return maxScrollLeft <= 0 || maxScrollLeft - element.scrollLeft <= 2;
};
```

**Step 3: Add touch handlers**

Add handlers that track only horizontal pull leftward at the right edge. In LTR scrolling, the user keeps moving content left by dragging finger left, so `startX - currentX` is positive.

```ts
const handleCollectionRailTouchStart = (
  collectionId: CollectionId,
  event: React.TouchEvent<HTMLDivElement>,
) => {
  const touch = event.touches[0];
  if (!touch) return;
  setCollectionPullState({
    collectionId,
    startX: touch.clientX,
    startY: touch.clientY,
    offset: 0,
    ready: false,
  });
};

const handleCollectionRailTouchMove = (
  collectionId: CollectionId,
  event: React.TouchEvent<HTMLDivElement>,
) => {
  const state = collectionPullState;
  const touch = event.touches[0];
  if (!state || state.collectionId !== collectionId || !touch) return;

  const dx = state.startX - touch.clientX;
  const dy = Math.abs(state.startY - touch.clientY);
  if (dy > Math.abs(dx)) return;
  if (dx <= 0 || !isScrolledToRightEdge(event.currentTarget)) {
    setCollectionPullState({ ...state, offset: 0, ready: false });
    return;
  }

  const offset = Math.min(COLLECTION_PULL_MAX_OFFSET, dx * 0.55);
  setCollectionPullState({
    ...state,
    offset,
    ready: offset >= COLLECTION_PULL_ENTER_THRESHOLD,
  });
};

const finishCollectionRailPull = (collectionId: CollectionId) => {
  const state = collectionPullState;
  setCollectionPullState(null);
  if (state?.collectionId === collectionId && state.ready) {
    openCollection(collectionId);
  }
};
```

Use `type TouchEvent` import from React if the file prefers typed imports.

**Step 4: Wire handlers and animation**

Apply handlers to each rail and translate the rail content wrapper based on state:

```tsx
const pullOffset = collectionPullState?.collectionId === collection.id
  ? collectionPullState.offset
  : 0;
```

Then apply:

```tsx
onTouchStart={(event) => handleCollectionRailTouchStart(collection.id, event)}
onTouchMove={(event) => handleCollectionRailTouchMove(collection.id, event)}
onTouchEnd={() => finishCollectionRailPull(collection.id)}
onTouchCancel={() => setCollectionPullState(null)}
style={{ transform: pullOffset ? `translateX(-${pullOffset}px)` : undefined }}
```

Use a transition only when not actively pulling or keep it subtle with Tailwind classes.

**Step 5: Run end-pull test**

Run: `pnpm --filter @lumoralingo/web test -- NavDashboard.behavior.test.tsx -t "enters a collection when a mobile strip is pulled"`

Expected: PASS.

### Task 5: Update Loading Skeleton

**Files:**
- Modify: `apps/web/src/views/navDashboard/NavDashboardSkeleton.tsx`

**Step 1: Change collection skeleton layout**

Replace the grid skeleton in `NavCollectionsLoadingSkeleton` with stacked strip skeleton rows.

Example shape:

```tsx
export function NavCollectionsLoadingSkeleton() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading source collections"
      className="space-y-6 sm:space-y-7"
    >
      <span className="sr-only">Loading source collections</span>
      {[0, 1, 2, 3].map((item) => (
        <div key={item} className="overflow-hidden">
          <div className="mb-3 flex items-center justify-between gap-3">
            <SkeletonBlock className="h-5 w-40" />
            <SkeletonBlock className="h-4 w-4 rounded-full" />
          </div>
          <div className="flex gap-3 overflow-hidden sm:gap-4">
            {[0, 1, 2, 3, 4].map((cover) => (
              <SourceCardSkeleton key={cover} index={cover + item} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
```

Adjust cover skeleton width if `SourceCardSkeleton` is too large for strip rows.

**Step 2: Run relevant skeleton tests if present**

Run: `pnpm --filter @lumoralingo/web test -- NavDashboardSkeleton.test.tsx`

Expected: PASS.

### Task 6: Run Focused Verification

**Files:**
- No edits expected.

**Step 1: Run focused dashboard tests**

Run: `pnpm --filter @lumoralingo/web test -- NavDashboard.behavior.test.tsx NavDashboardSkeleton.test.tsx`

Expected: PASS.

**Step 2: Run asset URL guardrail**

Run: `pnpm --filter @lumoralingo/web run lint:asset-url`

Expected: PASS. This should be unchanged if no new hardcoded asset URL strings were added.

**Step 3: Optional manual check**

Run: `pnpm turbo dev --filter=@lumoralingo/web`

Open the web app and verify:

- Desktop: collection rows are one per line and covers scroll horizontally.
- Mobile viewport: pull past the right edge and release enters the collection.
- Podcast row: pull release or header click opens the podcast workspace.

### Task 7: Check Worktree Diff

**Files:**
- No edits expected.

**Step 1: Inspect status**

Run: `git status --short`

Expected: only intended nav dashboard files and docs are added/modified for this task, alongside any pre-existing unrelated user changes.

**Step 2: Inspect diff**

Run: `git diff -- apps/web/src/views/NavDashboard.tsx apps/web/src/views/navDashboard/NavDashboardSkeleton.tsx apps/web/src/views/NavDashboard.behavior.test.tsx docs/plans/2026-06-15-nav-collection-strips-design.md docs/plans/2026-06-15-nav-collection-strips-implementation.md`

Expected: diff matches the approved design and does not include unrelated changes.

**Step 3: Commit only if explicitly requested**

If the user asks for a commit, inspect `git status`, `git diff`, and `git log --oneline -10`, stage only intended files, then commit with a concise message such as:

```bash
git add apps/web/src/views/NavDashboard.tsx apps/web/src/views/navDashboard/NavDashboardSkeleton.tsx apps/web/src/views/NavDashboard.behavior.test.tsx docs/plans/2026-06-15-nav-collection-strips-design.md docs/plans/2026-06-15-nav-collection-strips-implementation.md
git commit -m "feat: add nav collection cover strips"
```
