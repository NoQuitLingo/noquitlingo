# Nav Empty State Marquee Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a reusable multi-row right-to-left marquee of discoverable sources that appears only when `/nav` is fully empty and lets users subscribe directly.

**Architecture:** Introduce a reusable `MarqueeDiscoverRail` component fed by discover sources (reading/audiobook) and podcast trending data. Add a small utility to detect the fully-empty state and integrate the component into `NavDashboard` with conditional data fetching and subscription callbacks.

**Tech Stack:** React 19, Vite, Tailwind CSS, Vitest, existing `@lumoralingo/api` + `apps/web/src/api/podcast` APIs.

---

### Task 1: Add empty-state helper + tests

**Files:**

- Create: `apps/web/src/utils/navEmptyState.ts`
- Create: `apps/web/src/utils/navEmptyState.test.ts`

**Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { isNavFullyEmpty } from "./navEmptyState";

describe("isNavFullyEmpty", () => {
  it("returns true when continue and collections are empty", () => {
    expect(
      isNavFullyEmpty({
        continueItemsCount: 0,
        collectionCounts: { reading: 0, podcast: 0, audiobook: 0 },
      }),
    ).toBe(true);
  });

  it("returns false when any collection has items", () => {
    expect(
      isNavFullyEmpty({
        continueItemsCount: 0,
        collectionCounts: { reading: 1, podcast: 0, audiobook: 0 },
      }),
    ).toBe(false);
  });

  it("returns false when continue has items", () => {
    expect(
      isNavFullyEmpty({
        continueItemsCount: 1,
        collectionCounts: { reading: 0, podcast: 0, audiobook: 0 },
      }),
    ).toBe(false);
  });
});
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- navEmptyState.test.ts`
Expected: FAIL with “isNavFullyEmpty is not defined”.

**Step 3: Write minimal implementation**

```ts
export type NavEmptyStateInput = {
  continueItemsCount: number;
  collectionCounts: {
    reading: number;
    podcast: number;
    audiobook: number;
  };
};

export const isNavFullyEmpty = (input: NavEmptyStateInput) => {
  const { continueItemsCount, collectionCounts } = input;
  if (continueItemsCount > 0) return false;
  return (
    collectionCounts.reading === 0 &&
    collectionCounts.podcast === 0 &&
    collectionCounts.audiobook === 0
  );
};
```

**Step 4: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- navEmptyState.test.ts`
Expected: PASS.

**Step 5: Commit**

```bash
git add apps/web/src/utils/navEmptyState.ts apps/web/src/utils/navEmptyState.test.ts
git commit -m "test: add nav empty-state helper"
```

### Task 2: Build MarqueeDiscoverRail component

**Files:**

- Create: `apps/web/src/components/nav/MarqueeDiscoverRail.tsx`
- Create: `apps/web/src/components/nav/MarqueeDiscoverRail.test.tsx`
- Modify: `apps/web/src/index.css`

**Step 1: Write a failing render test (minimal)**

```ts
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import MarqueeDiscoverRail from "./MarqueeDiscoverRail";

describe("MarqueeDiscoverRail", () => {
  it("renders heading", () => {
    const html = renderToString(
      <MarqueeDiscoverRail
        readingSources={[]}
        audiobookSources={[]}
        podcastSources={[]}
        onSubscribe={async () => undefined}
      />,
    );
    expect(html).toContain("Start here");
  });
});
```

**Step 2: Run test to verify it fails**

Run: `pnpm --filter @lumoralingo/web test -- MarqueeDiscoverRail.test.tsx`
Expected: FAIL with “module not found” or missing component.

**Step 3: Implement the component (minimal skeleton)**

```tsx
export default function MarqueeDiscoverRail({
  readingSources,
  audiobookSources,
  podcastSources,
  onSubscribe,
}: {
  readingSources: DiscoverItem[];
  audiobookSources: DiscoverItem[];
  podcastSources: PodcastTrendingItem[];
  onSubscribe: (payload: SubscribePayload) => Promise<void>;
}) {
  return (
    <section className="marquee-shell">
      <h2 className="marquee-title">Start here</h2>
      {/* marquee rows */}
    </section>
  );
}
```

**Step 4: Expand to full UI/interaction**

Implementation requirements:

- Build 4–6 rows (responsive), right-to-left animation.
- Row-specific speed class (e.g., `marquee-row--fast`, `--slow`).
- Per-row pause on hover, using `animation-play-state: paused`.
- Card state:
  - Active card scales up and adds elevated shadow.
  - Neighboring cards shift with translate based on index vs active index.
  - Detail layer with summary + subscribe CTA.
- Mobile: tap toggles the active card state; tap outside closes.
- `prefers-reduced-motion`: disable animation and provide horizontal scroll.

**Step 5: Add marquee CSS**

Add keyframes and utility classes in `apps/web/src/index.css`:

- `@keyframes marquee-slide`
- `.marquee-track` with animation
- `.marquee-track.is-paused` to pause
- Reduced motion override

**Step 6: Run test to verify it passes**

Run: `pnpm --filter @lumoralingo/web test -- MarqueeDiscoverRail.test.tsx`
Expected: PASS.

**Step 7: Commit**

```bash
git add apps/web/src/components/nav/MarqueeDiscoverRail.tsx apps/web/src/index.css apps/web/src/components/nav/MarqueeDiscoverRail.test.tsx
git commit -m "feat: add marquee discover rail"
```

### Task 3: Integrate marquee into NavDashboard

**Files:**

- Modify: `apps/web/src/views/NavDashboard.tsx`
- Modify: `apps/web/src/api/navDashboard.ts`

**Step 1: Add discover/trending API helpers**

Add to `apps/web/src/api/navDashboard.ts`:

```ts
export const getDiscoverSources = async () => {
  return apiGet("/api/discover/sources");
};
```

**Step 2: Wire empty state + data fetching**

In `NavDashboard.tsx`:

- Compute `isNavFullyEmpty` using the new helper.
- When `isNavFullyEmpty` is true, fetch discover sources and podcast trending.
- Map discover + trending data into `MarqueeDiscoverRail` props.
- Provide `onSubscribe` callback that routes to `sourcesApi.createSubscription` or `podcastApi.subscribeToPodcast`.

**Step 3: Replace current empty state content**

- Keep existing empty “Continue” card for non-empty cases.
- When fully empty, render the marquee block instead.

**Step 4: Commit**

```bash
git add apps/web/src/views/NavDashboard.tsx apps/web/src/api/navDashboard.ts
git commit -m "feat: show marquee on empty nav"
```

### Task 4: Verify and adjust UI

**Files:**

- Modify: `apps/web/src/components/nav/MarqueeDiscoverRail.tsx`
- Modify: `apps/web/src/index.css`

**Step 1: Manual UI check**

Run: `pnpm --filter @lumoralingo/web dev`
Visit: `http://localhost:5173/nav`
Expected: marquee visible when no sources and no continue items.

**Step 2: Verify hover/tap behavior**

- Desktop: hover pauses row, scales card, neighboring cards shift.
- Mobile: tap toggles detail state and subscribe CTA.

**Step 3: Commit visual tweaks**

```bash
git add apps/web/src/components/nav/MarqueeDiscoverRail.tsx apps/web/src/index.css
git commit -m "chore: refine marquee interaction"
```
