# Review Workspace Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build a Web-first unified Review Workspace that coordinates Sentence, Article, and Podcast review without changing the underlying review state machines.

**Architecture:** Add small workspace primitives for queue summaries, mode selection, and segmented navigation. Replace the `/review` hub with a workspace-style entry surface, then integrate the shared navigator into the existing Sentence, Article, and Podcast review routes. Article review keeps the Reading renderer, moves review completion into a sidebar, and uses lookup without writing global vocabulary logs.

**Tech Stack:** React 19, Vite, Vitest, React Router, Tailwind tokens, `@lumoralingo/shared`, existing FastAPI review/content-review endpoints.

---

## Preconditions

- Read `docs/plans/2026-06-12-review-workspace-design.md`.
- Read `docs/playbooks/frontend-mobile-testing.md` before running Web checks.
- Read `docs/playbooks/content-review-queues.md` before touching Article/Podcast content review behavior.
- Read `docs/playbooks/shared-hooks-view-model.md` before changing shared hook behavior.
- Do not change backend contracts in this implementation.
- Do not change Podcast review logic beyond adding shared workspace navigation/chrome.
- Do not change Sentence review button semantics or SM-2 mappings.
- Do not change the Article body renderer, underline color, or highlight logic.
- Do not commit unless the user explicitly requests it. Use diff checkpoints instead of commits.
- Work in the current workspace unless the user explicitly asks for a git worktree.

## Implementation Boundaries

### Web V1 Includes

- `/review` becomes a workspace-style page with segmented Sentence / Article / Podcast navigation.
- URL mode selection supports `/review?tab=sentence`, `/review?tab=reading`, and `/review?tab=podcast`.
- The active mode falls back to recently used mode, then the first due mode.
- All queues empty shows one unified empty explanation panel with no Random review button.
- Article review uses a right sidebar on desktop for collected unclear items and completion.
- Article review lookup opens the existing `WordInspector` but does not POST `/api/vocabulary/log`.
- Existing Sentence, Article, and Podcast review routes continue to own their session logic.

### Web V1 Excludes

- Backend schema/API changes.
- A mixed universal queue.
- Weak-points integration.
- Random review entry in the all-empty state.
- New Article paragraph/selected-text audio.
- New Podcast review behavior.
- Mobile code changes.

## Task 1: Add Pure Workspace Data Helpers

**Files:**
- Create: `apps/web/src/views/reviewWorkspace/workspaceData.ts`
- Create: `apps/web/src/views/reviewWorkspace/workspaceData.test.ts`

**Step 1: Write the failing helper tests**

Create `workspaceData.test.ts` with coverage for tab parsing, mode fallback, due checks, and review hrefs.

```ts
import { describe, expect, it } from "vitest";

import {
  EMPTY_REVIEW_WORKSPACE_DATA,
  buildReadingReviewHref,
  getFirstDueMode,
  isReviewWorkspaceEmpty,
  mergeReviewWorkspaceData,
  normalizeReviewTab,
  selectReviewWorkspaceMode,
} from "./workspaceData";

describe("review workspace data", () => {
  it("normalizes supported review tabs", () => {
    expect(normalizeReviewTab("sentence")).toBe("sentence");
    expect(normalizeReviewTab("reading")).toBe("reading");
    expect(normalizeReviewTab("article")).toBe("reading");
    expect(normalizeReviewTab("podcast")).toBe("podcast");
    expect(normalizeReviewTab("stats")).toBeNull();
    expect(normalizeReviewTab(null)).toBeNull();
  });

  it("selects url tab before recent mode and due fallback", () => {
    const data = mergeReviewWorkspaceData({
      sentence: { dueCount: 2, items: [] },
      reading: { dueCount: 1, totalCount: 1, items: [] },
    });

    expect(selectReviewWorkspaceMode(data, "podcast", "sentence")).toBe(
      "podcast",
    );
    expect(selectReviewWorkspaceMode(data, null, "reading")).toBe("reading");
    expect(selectReviewWorkspaceMode(data, null, null)).toBe("sentence");
  });

  it("returns null when all queues are empty", () => {
    expect(getFirstDueMode(EMPTY_REVIEW_WORKSPACE_DATA)).toBeNull();
    expect(isReviewWorkspaceEmpty(EMPTY_REVIEW_WORKSPACE_DATA)).toBe(true);
    expect(selectReviewWorkspaceMode(EMPTY_REVIEW_WORKSPACE_DATA, null, null)).toBeNull();
  });

  it("builds the existing reading content-review route", () => {
    expect(
      buildReadingReviewHref({
        id: 12,
        title: "Chapter 1",
        content_scope_id: "epub:book one:0",
        current_stage: 2,
        next_due_at: "2026-06-12T00:00:00Z",
      }),
    ).toBe(
      "/reading?source_id=epub%3Abook%20one%3A0&review_item_id=12&review_mode=content_review",
    );
  });
});
```

**Step 2: Run the failing tests**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- src/views/reviewWorkspace/workspaceData.test.ts
```

Expected: fail because `workspaceData.ts` does not exist.

**Step 3: Add the minimal helper implementation**

Create `workspaceData.ts`.

```ts
export type ReviewModeId = "sentence" | "reading" | "podcast";

export interface SentencePreviewItem {
  id: number;
  sentence_text?: string;
  source_id?: string;
}

export interface SentenceQueueData {
  dueCount: number;
  items: SentencePreviewItem[];
}

export interface ContentReviewWorkspaceItem {
  id: number;
  title: string;
  subtitle?: string | null;
  content_scope_id: string;
  current_stage: number;
  next_due_at: string;
  metadata?: Record<string, unknown>;
}

export interface ContentQueueData {
  dueCount: number;
  totalCount: number;
  items: ContentReviewWorkspaceItem[];
}

export interface ReviewWorkspaceData {
  sentence: SentenceQueueData;
  reading: ContentQueueData;
  podcast: ContentQueueData;
}

export const REVIEW_MODE_ORDER: ReviewModeId[] = [
  "sentence",
  "reading",
  "podcast",
];

export const EMPTY_REVIEW_WORKSPACE_DATA: ReviewWorkspaceData = {
  sentence: { dueCount: 0, items: [] },
  reading: { dueCount: 0, totalCount: 0, items: [] },
  podcast: { dueCount: 0, totalCount: 0, items: [] },
};

export const mergeReviewWorkspaceData = (
  data?: Partial<ReviewWorkspaceData>,
): ReviewWorkspaceData => ({
  sentence: {
    ...EMPTY_REVIEW_WORKSPACE_DATA.sentence,
    ...(data?.sentence || {}),
  },
  reading: {
    ...EMPTY_REVIEW_WORKSPACE_DATA.reading,
    ...(data?.reading || {}),
  },
  podcast: {
    ...EMPTY_REVIEW_WORKSPACE_DATA.podcast,
    ...(data?.podcast || {}),
  },
});

export const normalizeReviewTab = (
  tab: string | null | undefined,
): ReviewModeId | null => {
  if (tab === "sentence") return "sentence";
  if (tab === "reading" || tab === "article") return "reading";
  if (tab === "podcast") return "podcast";
  return null;
};

export const hasDueReviewMode = (
  data: ReviewWorkspaceData,
  mode: ReviewModeId,
) => data[mode].dueCount > 0;

export const getFirstDueMode = (
  data: ReviewWorkspaceData,
): ReviewModeId | null =>
  REVIEW_MODE_ORDER.find((mode) => hasDueReviewMode(data, mode)) || null;

export const isReviewWorkspaceEmpty = (data: ReviewWorkspaceData) =>
  REVIEW_MODE_ORDER.every((mode) => !hasDueReviewMode(data, mode));

export const selectReviewWorkspaceMode = (
  data: ReviewWorkspaceData,
  urlMode: ReviewModeId | null,
  recentMode: ReviewModeId | null,
): ReviewModeId | null => {
  if (urlMode) return urlMode;
  if (recentMode) return recentMode;
  return getFirstDueMode(data);
};

export const buildReadingReviewHref = (item: ContentReviewWorkspaceItem) =>
  `/reading?source_id=${encodeURIComponent(item.content_scope_id)}&review_item_id=${item.id}&review_mode=content_review`;

export const buildReviewModeHref = (
  mode: ReviewModeId,
  data: ReviewWorkspaceData,
) => {
  if (mode === "sentence") return "/review/sentences";
  if (mode === "reading") {
    const item = data.reading.items[0];
    return data.reading.dueCount > 0 && item
      ? buildReadingReviewHref(item)
      : "/review?tab=reading";
  }
  const item = data.podcast.items[0];
  return data.podcast.dueCount > 0 && item
    ? `/review/podcast/${item.id}`
    : "/review?tab=podcast";
};
```

**Step 4: Run helper tests**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- src/views/reviewWorkspace/workspaceData.test.ts
```

Expected: pass.

**Step 5: Diff checkpoint**

Run:

```powershell
git diff -- apps/web/src/views/reviewWorkspace/workspaceData.ts apps/web/src/views/reviewWorkspace/workspaceData.test.ts
```

Expected: only pure helper and helper-test changes.

## Task 2: Add Workspace Queue Hook And Mode Navigator

**Files:**
- Create: `apps/web/src/views/reviewWorkspace/useReviewWorkspaceData.ts`
- Create: `apps/web/src/views/reviewWorkspace/ReviewModeNavigator.tsx`
- Create: `apps/web/src/views/reviewWorkspace/ReviewModeNavigator.test.tsx`

**Step 1: Write navigator rendering tests**

Create `ReviewModeNavigator.test.tsx`.

```tsx
import { renderToString } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";

import { ReviewModeNavigator } from "./ReviewModeNavigator";
import { mergeReviewWorkspaceData } from "./workspaceData";

describe("ReviewModeNavigator", () => {
  it("renders the three modes with honest due counts", () => {
    const data = mergeReviewWorkspaceData({
      sentence: { dueCount: 12, items: [] },
      reading: { dueCount: 0, totalCount: 15, items: [] },
      podcast: { dueCount: 5, totalCount: 5, items: [] },
    });

    const html = renderToString(
      <MemoryRouter>
        <ReviewModeNavigator activeMode="sentence" data={data} />
      </MemoryRouter>,
    );

    expect(html).toContain("Sentence Review");
    expect(html).toContain("Article Review");
    expect(html).toContain("Podcast Review");
    expect(html).toContain("12 due");
    expect(html).toContain("0 due");
    expect(html).toContain("5 due");
    expect(html).not.toContain("12 of 20");
  });
});
```

**Step 2: Run the failing navigator test**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- src/views/reviewWorkspace/ReviewModeNavigator.test.tsx
```

Expected: fail because the component does not exist.

**Step 3: Implement `useReviewWorkspaceData`**

Use existing endpoints and normalize response keys.

```ts
import { useEffect, useState } from "react";

import { apiGet } from "../../api/auth";
import {
  mergeReviewWorkspaceData,
  type ContentReviewWorkspaceItem,
  type ReviewWorkspaceData,
  type SentencePreviewItem,
} from "./workspaceData";

export function useReviewWorkspaceData(
  initialData?: Partial<ReviewWorkspaceData>,
) {
  const [data, setData] = useState<ReviewWorkspaceData>(() =>
    mergeReviewWorkspaceData(initialData),
  );
  const [loading, setLoading] = useState(!initialData);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (initialData) return;

    let cancelled = false;
    setLoading(true);
    setError(null);

    void Promise.all([
      apiGet("/api/review/queue?limit=4") as Promise<{
        count?: number;
        items?: SentencePreviewItem[];
      }>,
      apiGet("/api/content-review/reading/queue?limit=20") as Promise<{
        due_count?: number;
        total_count?: number;
        items?: ContentReviewWorkspaceItem[];
      }>,
      apiGet("/api/content-review/podcast/queue?limit=20") as Promise<{
        due_count?: number;
        total_count?: number;
        items?: ContentReviewWorkspaceItem[];
      }>,
    ])
      .then(([sentence, reading, podcast]) => {
        if (cancelled) return;
        setData(
          mergeReviewWorkspaceData({
            sentence: {
              dueCount: sentence.count || 0,
              items: sentence.items || [],
            },
            reading: {
              dueCount: reading.due_count || 0,
              totalCount: reading.total_count || 0,
              items: reading.items || [],
            },
            podcast: {
              dueCount: podcast.due_count || 0,
              totalCount: podcast.total_count || 0,
              items: podcast.items || [],
            },
          }),
        );
      })
      .catch((nextError) => {
        if (cancelled) return;
        console.error("Failed to load review workspace data:", nextError);
        setError(nextError);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [initialData]);

  return { data, loading, error };
}
```

**Step 4: Implement `ReviewModeNavigator`**

Keep this component presentation-only. It should not fetch data.

```tsx
import { Link } from "react-router-dom";

import {
  REVIEW_MODE_ORDER,
  buildReviewModeHref,
  type ReviewModeId,
  type ReviewWorkspaceData,
} from "./workspaceData";

const LABELS: Record<ReviewModeId, string> = {
  sentence: "Sentence Review",
  reading: "Article Review",
  podcast: "Podcast Review",
};

const SHORT_LABELS: Record<ReviewModeId, string> = {
  sentence: "Sentence",
  reading: "Article",
  podcast: "Podcast",
};

export function ReviewModeNavigator({
  activeMode,
  data,
}: {
  activeMode: ReviewModeId | null;
  data: ReviewWorkspaceData;
}) {
  return (
    <nav
      aria-label="Review modes"
      className="mx-auto w-full max-w-5xl rounded-[1.75rem] border border-border bg-surface-card/90 p-2 shadow-sm backdrop-blur-xl"
    >
      <div className="grid grid-cols-3 divide-x divide-border">
        {REVIEW_MODE_ORDER.map((mode, index) => {
          const active = mode === activeMode;
          const dueCount = data[mode].dueCount;
          return (
            <Link
              key={mode}
              to={buildReviewModeHref(mode, data)}
              aria-current={active ? "page" : undefined}
              className="flex min-w-0 items-center justify-center gap-2 px-2 py-2 text-center transition-colors hover:bg-surface-raised sm:px-4"
            >
              <span
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${
                  active
                    ? "border-text-primary bg-text-primary text-text-inverse"
                    : "border-border bg-surface-canvas text-text-secondary"
                }`}
              >
                {index + 1}
              </span>
              <span className="min-w-0 text-left">
                <span className="block truncate text-xs font-semibold text-text-primary sm:text-sm">
                  <span className="sm:hidden">{SHORT_LABELS[mode]}</span>
                  <span className="hidden sm:inline">{LABELS[mode]}</span>
                </span>
                <span className="mt-0.5 block truncate text-[11px] text-text-muted">
                  {dueCount} due
                </span>
              </span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
```

**Step 5: Run focused tests**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- src/views/reviewWorkspace/workspaceData.test.ts src/views/reviewWorkspace/ReviewModeNavigator.test.tsx
```

Expected: pass.

**Step 6: Diff checkpoint**

Run:

```powershell
git diff -- apps/web/src/views/reviewWorkspace
```

Expected: workspace helpers, hook, navigator, and tests only.

## Task 3: Replace `/review` Hub With Workspace Entry

**Files:**
- Modify: `apps/web/src/views/ReviewHub.tsx`
- Modify: `apps/web/src/views/ReviewHub.test.tsx`

**Step 1: Replace the old card-hub test expectations**

Update `ReviewHub.test.tsx` so it no longer expects `Choose a review mode`, `Start sentence review`, or the three equal mode cards. Add coverage for URL tab selection, active mode rendering, and all-empty state.

Use this shape:

```tsx
it("honors the reading tab and renders the workspace navigator", () => {
  const html = renderToString(
    <MemoryRouter initialEntries={["/review?tab=reading"]}>
      <ReviewHub
        showTopNav={false}
        initialData={{
          sentence: { dueCount: 2, items: [] },
          reading: {
            dueCount: 1,
            totalCount: 2,
            items: [
              {
                id: 12,
                title: "Chapter 1",
                subtitle: "Book",
                content_scope_id: "epub:book:0",
                current_stage: 1,
                next_due_at: "2026-04-18T12:00:00Z",
                metadata: {},
              },
            ],
          },
          podcast: { dueCount: 0, totalCount: 0, items: [] },
        }}
      />
    </MemoryRouter>,
  );

  expect(html).toContain("Article Review");
  expect(html).toContain("Continue article review");
  expect(html).toContain("1 due");
  expect(html).toContain(
    "/reading?source_id=epub%3Abook%3A0&amp;review_item_id=12&amp;review_mode=content_review",
  );
  expect(html).not.toContain("Choose a review mode");
  expect(html).not.toContain("Start random review");
});

it("shows one unified empty panel when all queues are empty", () => {
  const html = renderToString(
    <MemoryRouter initialEntries={["/review"]}>
      <ReviewHub showTopNav={false} initialData={{}} />
    </MemoryRouter>,
  );

  expect(html).toContain("Nothing due right now");
  expect(html).toContain("Sentence Review");
  expect(html).toContain("Article Review");
  expect(html).toContain("Podcast Review");
  expect(html).not.toContain("Random Review");
});
```

**Step 2: Run the failing hub test**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- src/views/ReviewHub.test.tsx
```

Expected: fail against the old hub UI.

**Step 3: Implement the workspace entry**

In `ReviewHub.tsx`:

- Replace local queue data types/helpers with imports from `reviewWorkspace/workspaceData`.
- Replace local fetch effect with `useReviewWorkspaceData(initialData)`.
- Use `useLocation()` to read `tab`.
- Read recent mode from localStorage in a browser-safe effect.
- Use `selectReviewWorkspaceMode(data, urlMode, recentMode)`.
- Render `ReviewModeNavigator` above the active-mode body.
- Render one active-mode panel instead of three cards.
- Render unified empty state when `activeMode` is `null`.

Implementation skeleton:

```tsx
const RECENT_REVIEW_MODE_KEY = "lumoralingo.review.recentMode";

const ReviewHub = ({ initialData, showTopNav = true }: ReviewHubProps) => {
  const location = useLocation();
  const { data, loading, error } = useReviewWorkspaceData(initialData);
  const [recentMode, setRecentMode] = useState<ReviewModeId | null>(null);

  const urlMode = normalizeReviewTab(
    new URLSearchParams(location.search).get("tab"),
  );
  const activeMode = selectReviewWorkspaceMode(data, urlMode, recentMode);

  useEffect(() => {
    if (typeof window === "undefined") return;
    setRecentMode(normalizeReviewTab(window.localStorage.getItem(RECENT_REVIEW_MODE_KEY)));
  }, []);

  useEffect(() => {
    if (!activeMode || typeof window === "undefined") return;
    window.localStorage.setItem(RECENT_REVIEW_MODE_KEY, activeMode);
  }, [activeMode]);

  return (
    <div className="relative h-safe-viewport overflow-hidden bg-surface-canvas text-text-primary flex flex-col">
      {showTopNav && <AppTopNav activeTab="review" />}
      <main className="relative flex-1 min-h-0 overflow-y-auto px-4 py-4 md:px-8 md:py-8">
        <ReviewModeNavigator activeMode={activeMode} data={data} />
        {loading ? <ReviewWorkspaceLoading /> : null}
        {!loading && error ? <ReviewWorkspaceError /> : null}
        {!loading && !error && activeMode ? (
          <ReviewWorkspaceActivePanel activeMode={activeMode} data={data} />
        ) : null}
        {!loading && !error && !activeMode ? <ReviewWorkspaceEmpty /> : null}
      </main>
    </div>
  );
};
```

Keep the active panels small and route-preserving:

- Sentence CTA: `/review/sentences`.
- Article CTA: first due reading item route from `buildReadingReviewHref`; fallback `/review?tab=reading` with empty explanation.
- Podcast CTA: `/review/podcast/{id}` for first due item; fallback `/review?tab=podcast`.

**Step 4: Run hub and workspace tests**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- src/views/ReviewHub.test.tsx src/views/reviewWorkspace/workspaceData.test.ts src/views/reviewWorkspace/ReviewModeNavigator.test.tsx
```

Expected: pass.

**Step 5: Diff checkpoint**

Run:

```powershell
git diff -- apps/web/src/views/ReviewHub.tsx apps/web/src/views/ReviewHub.test.tsx apps/web/src/views/reviewWorkspace
```

Expected: `/review` entry rewrite plus workspace primitives only.

## Task 4: Add Workspace Navigation To Existing Review Routes

**Files:**
- Create: `apps/web/src/views/reviewWorkspace/ReviewWorkspaceHeader.tsx`
- Modify: `apps/web/src/views/ReviewQueue.tsx`
- Modify: `apps/web/src/components/reading/ReaderView.tsx`
- Modify: `apps/web/src/components/reading/ReadingMode.tsx`
- Modify: `apps/web/src/views/podcast/PodcastEpisodeReviewView.tsx`

**Step 1: Add `ReviewWorkspaceHeader`**

This component should fetch current summaries and render `ReviewModeNavigator` with the supplied active mode.

```tsx
import { ReviewModeNavigator } from "./ReviewModeNavigator";
import { useReviewWorkspaceData } from "./useReviewWorkspaceData";
import type { ReviewModeId } from "./workspaceData";

export function ReviewWorkspaceHeader({
  activeMode,
  className = "",
}: {
  activeMode: ReviewModeId;
  className?: string;
}) {
  const { data } = useReviewWorkspaceData();
  return (
    <div className={className}>
      <ReviewModeNavigator activeMode={activeMode} data={data} />
    </div>
  );
}
```

**Step 2: Mount header in Sentence review**

In `ReviewQueue.tsx`, render `ReviewWorkspaceHeader activeMode="sentence"` below `AppTopNav` or inside the top chrome area without changing `ReviewQueueSurface` props.

Do not change:

- `handleSubmitReview`
- Forgot/help stage logic
- quality values
- random queue behavior
- undo/redo behavior

**Step 3: Add a slot to `ReaderView`**

In `ReaderView.tsx`, add an optional prop:

```ts
reviewWorkspaceHeader?: React.ReactNode;
```

Render it after the main toolbar and before the scrollable reading body:

```tsx
{reviewWorkspaceHeader ? (
  <div className="shrink-0 border-b border-border/60 bg-surface-canvas/80 px-4 py-3 backdrop-blur-xl md:px-8">
    {reviewWorkspaceHeader}
  </div>
) : null}
```

This preserves the Reading renderer and only adds review chrome.

**Step 4: Pass Article header from `ReadingMode`**

In `ReadingMode.tsx`, pass the header only when `isContentReviewMode` is true:

```tsx
reviewWorkspaceHeader={
  isContentReviewMode ? (
    <ReviewWorkspaceHeader activeMode="reading" />
  ) : null
}
```

**Step 5: Mount header in Podcast review**

In `PodcastEpisodeReviewView.tsx`, add `ReviewWorkspaceHeader activeMode="podcast"` near the top of the page shell. Do not alter playback/session handlers.

**Step 6: Run focused checks**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- src/views/ReviewHub.test.tsx src/views/podcast/PodcastEpisodeReviewView.test.tsx src/components/reading/bootstrap.test.ts src/components/reading/reviewState.test.ts
pnpm --filter @lumoralingo/web typecheck
```

Expected: existing behavior tests still pass, and TypeScript catches any prop mismatches.

**Step 7: Diff checkpoint**

Run:

```powershell
git diff -- apps/web/src/views/reviewWorkspace apps/web/src/views/ReviewQueue.tsx apps/web/src/components/reading/ReaderView.tsx apps/web/src/components/reading/ReadingMode.tsx apps/web/src/views/podcast/PodcastEpisodeReviewView.tsx
```

Expected: workspace navigation chrome only; no Sentence/Podcast behavior rewrites.

## Task 5: Add No-Global-Log Lookup Mode To `useWordExplainer`

**Files:**
- Modify: `packages/shared/src/hooks/useWordExplainer.ts`
- Create: `packages/shared/src/hooks/useWordExplainer.test.tsx`
- Modify if needed: `packages/shared/src/index.ts`

**Step 1: Write a failing shared-hook test**

Create `useWordExplainer.test.tsx` using the existing `react-test-renderer` pattern from `useReviewQueue.test.tsx`.

```tsx
import * as React from "react";
// @ts-expect-error react-test-renderer types are not installed in this workspace.
import { act, create } from "react-test-renderer";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiGet, apiPost, authFetch } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  authFetch: vi.fn(),
}));

vi.mock("@lumoralingo/api", () => ({
  apiGet,
  apiPost,
  authFetch,
}));

import { useWordExplainer } from "./useWordExplainer";

const flushPromises = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

describe("useWordExplainer lookup logging", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiGet.mockResolvedValue({ found: false });
    authFetch.mockResolvedValue(new Response("", { status: 200 }));
  });

  it("can open lookup data without posting a global vocabulary log", async () => {
    const onLookupLogged = vi.fn();
    let hook!: ReturnType<typeof useWordExplainer>;

    function Harness() {
      hook = useWordExplainer({ logLookups: false, onLookupLogged });
      return null;
    }

    await act(async () => {
      create(<Harness />);
    });

    act(() => {
      hook.handleWordClick("Sanitized", "The text was sanitized.", undefined, {
        sourceType: "epub",
        sourceId: "epub:book:0",
      });
    });
    await act(async () => {
      await flushPromises();
    });

    expect(apiPost).not.toHaveBeenCalledWith(
      "/api/vocabulary/log",
      expect.anything(),
    );
    expect(apiGet).toHaveBeenCalled();
    expect(onLookupLogged).toHaveBeenCalledWith(
      expect.objectContaining({
        id: undefined,
        selectedText: "sanitized",
        sourceType: "epub",
        sourceId: "epub:book:0",
      }),
    );
  });
});
```

**Step 2: Run the failing shared test**

Run:

```powershell
pnpm --filter @lumoralingo/shared test -- useWordExplainer
```

Expected: fail because `logLookups` is not a supported option and the hook still posts vocabulary logs.

**Step 3: Implement `logLookups`**

In `UseWordExplainerOptions`, add:

```ts
logLookups?: boolean;
```

In `useWordExplainer`, default to true:

```ts
const {
  onLookupLogged,
  streamExplanation = defaultStreamExplanation,
  prefetchExplanation = defaultPrefetchExplanation,
  deferDictionaryLookup = false,
  dictionaryLookupDelayMs = 350,
  logLookups = true,
} = options;
```

Replace the existing `logPromise` creation with:

```ts
const logPromise = logLookups && selectedWord
  ? apiPost("/api/vocabulary/log", {
      word: selectedWord,
      context_sentence: currentSentenceContext,
      source_type: lookupSource.sourceType || "sentence_study",
      source_id: lookupSource.sourceId || undefined,
    }).catch((err) => {
      console.error("Failed to log vocab lookup:", err);
      return null;
    })
  : Promise.resolve(null);
```

Keep `onLookupLogged` firing even when `logLookups` is false so Article review can update the sidebar from the same lookup event.

Add `logLookups` to the dependency list of the dictionary lookup effect.

**Step 4: Run shared tests**

Run:

```powershell
pnpm --filter @lumoralingo/shared test -- useWordExplainer useReviewQueue
```

Expected: pass.

**Step 5: Diff checkpoint**

Run:

```powershell
git diff -- packages/shared/src/hooks/useWordExplainer.ts packages/shared/src/hooks/useWordExplainer.test.tsx
```

Expected: only hook option and focused test changes.

## Task 6: Add Article Review Signal Helpers And Sidebar UI

**Files:**
- Create: `apps/web/src/components/reading/readingReviewSignals.ts`
- Create: `apps/web/src/components/reading/readingReviewSignals.test.ts`
- Create: `apps/web/src/components/reading/ReadingContentReviewSidebar.tsx`
- Create: `apps/web/src/components/reading/ReadingContentReviewSidebar.test.tsx`
- Modify: `apps/web/src/components/reading/reviewState.ts`
- Modify: `apps/web/src/components/reading/reviewState.test.ts`

**Step 1: Write signal helper tests**

Create `readingReviewSignals.test.ts` based on the existing mobile behavior and add removal coverage.

```ts
import { describe, expect, it } from "vitest";

import {
  addReadingReviewSignal,
  getReadingReviewSignalKey,
  removeReadingReviewSignal,
} from "./readingReviewSignals";

describe("web reading review signals", () => {
  it("adds and deduplicates content-review token signals", () => {
    const first = addReadingReviewSignal({}, {
      sourceId: "epub:book:2",
      sentenceIndex: 4,
      sentence: "A big deal requires clarity.",
      text: " big   deal ",
    });
    const second = addReadingReviewSignal(first, {
      sourceId: "epub:book:2",
      sentenceIndex: 4,
      sentence: "A big deal requires clarity.",
      text: "big deal",
    });

    expect(second).toBe(first);
    expect(Object.values(second)).toEqual([
      expect.objectContaining({
        signal_key: "epub:book:2:4:big deal",
        signal_text: "big deal",
        metadata: { source_id: "epub:book:2", is_collocation: true },
      }),
    ]);
  });

  it("removes a signal by source sentence and text", () => {
    const key = getReadingReviewSignalKey({
      sourceId: "epub:book:2",
      sentenceIndex: 4,
      text: "clarity",
    });
    const current = addReadingReviewSignal({}, {
      sourceId: "epub:book:2",
      sentenceIndex: 4,
      sentence: "A big deal requires clarity.",
      text: "clarity",
    });

    expect(removeReadingReviewSignal(current, key)).toEqual({});
  });
});
```

**Step 2: Add signal helper implementation**

Implement a Web-local helper for this pass. Do not refactor mobile code in Web V1.

```ts
export interface ReadingReviewSignalPayload {
  signal_type: "reading_review_token";
  signal_key: string;
  sentence_index: number;
  sentence_text: string;
  signal_text: string;
  mark_count: number;
  review_fail_count: number;
  metadata: Record<string, unknown>;
}

export type ReadingReviewSignalMap = Record<string, ReadingReviewSignalPayload>;

const normalizeSignalText = (value: string) =>
  value.toLowerCase().trim().replace(/\s+/g, " ");

export const getReadingReviewSignalKey = ({
  sourceId,
  sentenceIndex,
  text,
}: {
  sourceId: string;
  sentenceIndex: number;
  text: string;
}) => `${sourceId.trim()}:${Math.max(0, Math.floor(sentenceIndex))}:${normalizeSignalText(text)}`;

export const addReadingReviewSignal = (
  current: ReadingReviewSignalMap,
  input: {
    sourceId: string;
    sentenceIndex: number;
    sentence: string;
    text: string;
  },
): ReadingReviewSignalMap => {
  const sourceId = input.sourceId.trim();
  const signalText = normalizeSignalText(input.text);
  if (!sourceId || !signalText) return current;

  const sentenceIndex = Number.isFinite(input.sentenceIndex)
    ? Math.max(0, Math.floor(input.sentenceIndex))
    : 0;
  const signalKey = getReadingReviewSignalKey({
    sourceId,
    sentenceIndex,
    text: signalText,
  });
  if (current[signalKey]) return current;

  return {
    ...current,
    [signalKey]: {
      signal_type: "reading_review_token",
      signal_key: signalKey,
      sentence_index: sentenceIndex,
      sentence_text: input.sentence || signalText,
      signal_text: signalText,
      mark_count: 1,
      review_fail_count: 0,
      metadata: {
        source_id: sourceId,
        is_collocation: signalText.includes(" "),
      },
    },
  };
};

export const removeReadingReviewSignal = (
  current: ReadingReviewSignalMap,
  signalKey: string,
): ReadingReviewSignalMap => {
  if (!current[signalKey]) return current;
  const next = { ...current };
  delete next[signalKey];
  return next;
};
```

**Step 3: Write sidebar rendering tests**

Create `ReadingContentReviewSidebar.test.tsx`.

```tsx
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { ReadingContentReviewSidebar } from "./ReadingContentReviewSidebar";

describe("ReadingContentReviewSidebar", () => {
  it("renders collected unclear items and completion controls", () => {
    const html = renderToString(
      <ReadingContentReviewSidebar
        isReviewSessionLoading={false}
        isReviewSubmitting={false}
        reviewSessionId={22}
        reviewSignalCount={2}
        title="Chapter One"
        orderedLookupItems={[
          {
            key: "epub:book:0:0:aptly titled",
            text: "aptly titled",
            sentence: "It was aptly titled.",
            sentenceIndex: 0,
            sourceId: "epub:book:0",
            createdAt: "2026-06-12T00:00:00Z",
            count: 1,
          },
        ]}
        onAbandon={vi.fn()}
        onClearAll={vi.fn()}
        onComplete={vi.fn()}
        onJumpToSentence={vi.fn()}
        onRemoveLookupItem={vi.fn()}
      />,
    );

    expect(html).toContain("Unclear words and phrases");
    expect(html).toContain("aptly titled");
    expect(html).toContain("Complete Review");
    expect(html).toContain("Abandon");
  });
});
```

**Step 4: Implement sidebar component**

Create `ReadingContentReviewSidebar.tsx` by reusing the current panel copy but converting layout to a desktop right sidebar and mobile bottom-sheet-ready structure.

Props:

```ts
type ReadingContentReviewSidebarProps = {
  isReviewSessionLoading: boolean;
  isReviewSubmitting: boolean;
  reviewSessionId: number | null;
  reviewSignalCount: number;
  title: string;
  orderedLookupItems: ReadingLookupItem[];
  onAbandon: () => void;
  onClearAll: () => void;
  onComplete: () => void;
  onJumpToSentence: (sentenceIndex: number) => void;
  onRemoveLookupItem: (item: ReadingLookupItem) => void;
};
```

Minimum UI requirements:

- Heading: `Unclear words and phrases`.
- Count badge from `reviewSignalCount`.
- Empty copy when no items are collected.
- List of `orderedLookupItems`.
- Each item can jump to sentence and can be removed.
- `Clear all` button.
- `Complete Review` primary button.
- `Abandon` secondary button.
- Disable actions when `reviewSessionId === null || isReviewSessionLoading || isReviewSubmitting`.

**Step 5: Update z-index naming**

In `reviewState.ts`, either rename or alias the review panel constants so the new sidebar keeps the old layer order below lookup/inspector layers:

```ts
export const READING_REVIEW_SIDEBAR_Z_INDEX = READING_REVIEW_PANEL_Z_INDEX;
export const READING_REVIEW_SIDEBAR_Z_CLASS = READING_REVIEW_PANEL_Z_CLASS;
```

Update `reviewState.test.ts` to assert sidebar layer stays below lookup and word inspector layers.

**Step 6: Run focused tests**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- src/components/reading/readingReviewSignals.test.ts src/components/reading/ReadingContentReviewSidebar.test.tsx src/components/reading/reviewState.test.ts
```

Expected: pass.

**Step 7: Diff checkpoint**

Run:

```powershell
git diff -- apps/web/src/components/reading/readingReviewSignals.ts apps/web/src/components/reading/readingReviewSignals.test.ts apps/web/src/components/reading/ReadingContentReviewSidebar.tsx apps/web/src/components/reading/ReadingContentReviewSidebar.test.tsx apps/web/src/components/reading/reviewState.ts apps/web/src/components/reading/reviewState.test.ts
```

Expected: Article helper/sidebar only.

## Task 7: Wire Article Review Sidebar And No-Log Lookup Into ReadingMode

**Files:**
- Modify: `apps/web/src/components/reading/ReadingMode.tsx`
- Modify: `apps/web/src/components/reading/ReadingMode.behavior.test.tsx`

**Step 1: Update the shared hook mock in tests**

In `ReadingMode.behavior.test.tsx`, change the `useWordExplainer` mock to capture options.

```ts
const sharedMocks = vi.hoisted(() => ({
  useWordExplainer: vi.fn(),
  handleWordClick: vi.fn(),
}));

vi.mock("@lumoralingo/shared", () => ({
  useCollocationLoader: () => ({
    getCollocations: vi.fn(() => []),
    loadCollocations: vi.fn(),
    prefetchCollocations: vi.fn(),
  }),
  useWordExplainer: sharedMocks.useWordExplainer,
}));
```

Set the mock default in `beforeEach`:

```ts
sharedMocks.handleWordClick.mockReset();
sharedMocks.useWordExplainer.mockReturnValue({
  selectedWord: null,
  isPhrase: false,
  inspectorData: null,
  isInspecting: false,
  contextExplanation: null,
  isExplaining: false,
  explainStyle: "default",
  currentSentenceContext: "",
  handleWordClick: sharedMocks.handleWordClick,
  closeInspector: vi.fn(),
  changeExplainStyle: vi.fn(),
  generatedImage: null,
  isGeneratingImage: false,
  imagePrompt: null,
  generateImage: vi.fn(),
  prefetchContextExplanation: vi.fn(),
});
```

**Step 2: Add a failing no-log option test**

Add a test that renders content review mode and asserts `useWordExplainer` receives `logLookups: false`.

Use existing Reading mocks and route:

```tsx
render(
  <ToastProvider>
    <MemoryRouter
      initialEntries={[
        "/reading?source_id=epub%3Abook-one%3A0&review_item_id=12&review_mode=content_review",
      ]}
    >
      <ReadingMode />
    </MemoryRouter>
  </ToastProvider>,
);

await waitFor(() => {
  expect(sharedMocks.useWordExplainer).toHaveBeenCalledWith(
    expect.objectContaining({ logLookups: false }),
  );
});
```

Also add a normal reading route assertion that `logLookups` is not false:

```ts
expect(sharedMocks.useWordExplainer).toHaveBeenCalledWith(
  expect.not.objectContaining({ logLookups: false }),
);
```

**Step 3: Implement `logLookups` wiring**

In `ReadingMode.tsx`, change the `useWordExplainer` call:

```ts
} = useWordExplainer({
  logLookups: !isContentReviewMode,
  onLookupLogged: (payload) => {
    // existing callback body
  },
});
```

This ensures Article review lookups still populate local UI through `onLookupLogged`, but shared hook does not write the global vocabulary log.

**Step 4: Replace inline review signal creation**

Import `addReadingReviewSignal`, `getReadingReviewSignalKey`, and `removeReadingReviewSignal` from `./readingReviewSignals`.

Replace the inline `setReviewSignals` block in `handleWordClick` with:

```ts
setReviewSignals((prev) =>
  addReadingReviewSignal(prev, {
    sourceId: selectedArticle.id,
    sentenceIndex,
    sentence: sentence || normalizedText,
    text: normalizedText,
  }),
);
```

**Step 5: Make sidebar item removal remove review signals**

In `removeLookupItem`, before returning for `!item.id`, remove the content-review signal when `isContentReviewMode` is true:

```ts
if (isContentReviewMode) {
  const signalKey = getReadingReviewSignalKey({
    sourceId: item.sourceId,
    sentenceIndex: item.sentenceIndex,
    text: item.text,
  });
  setReviewSignals((prev) => removeReadingReviewSignal(prev, signalKey));
}
```

Because Article review lookups do not create global lookup IDs, no delete API call should be made for these review-only items.

**Step 6: Add clear-all handler**

Add:

```ts
const clearContentReviewLookups = useCallback(() => {
  setLookupItems([]);
  setReviewSignals({});
  setSelectedArticle((prev) => {
    if (!prev) return prev;
    return {
      ...prev,
      studyWordSet: new Set(),
      studyPhraseSet: new Set(),
    };
  });
}, []);
```

If clearing all study sets is too broad after reading the current state, narrow this to only remove the collected lookup texts. Do not clear `highlightSet` or wordbook highlights.

**Step 7: Replace floating panel render with sidebar**

Remove the `ReadingContentReviewPanel` render and render `ReadingContentReviewSidebar` when `isContentReviewMode && selectedArticle`.

Pass:

- `orderedLookupItems`
- `reviewSignalsList.length`
- `jumpToSentence`
- `removeLookupItem`
- `clearContentReviewLookups`
- existing complete/abandon handlers

Keep the existing `WordInspector` render unchanged.

For normal Reading mode, keep `ReadingLookupPanel` as-is. For content review mode, do not render `ReadingLookupPanel`; the new review sidebar owns that side area.

**Step 8: Run focused Reading tests**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- src/components/reading/ReadingMode.behavior.test.tsx src/components/reading/readingReviewSignals.test.ts src/components/reading/ReadingContentReviewSidebar.test.tsx src/components/reading/reviewState.test.ts
```

Expected: pass.

**Step 9: Diff checkpoint**

Run:

```powershell
git diff -- apps/web/src/components/reading/ReadingMode.tsx apps/web/src/components/reading/ReadingMode.behavior.test.tsx apps/web/src/components/reading
```

Expected: content-review sidebar/no-log changes only; Reading renderer logic remains intact.

## Task 8: Keep Podcast Logic Stable While Integrating Workspace Chrome

**Files:**
- Modify: `apps/web/src/views/podcast/PodcastEpisodeReviewView.tsx`
- Modify if needed: `apps/web/src/views/podcast/PodcastEpisodeReviewView.test.tsx`

**Step 1: Add a test assertion for existing behavior stability**

Use the existing test file. Add or update one assertion that the view still renders existing Podcast review controls after the workspace header is present.

Do not add new Podcast rating labels or Sentence-style actions.

**Step 2: Keep implementation chrome-only**

If Task 4 already mounted `ReviewWorkspaceHeader activeMode="podcast"`, review the diff and verify no changes were made to:

- `loadReviewData`
- session start/resume
- progress autosave
- reveal/replay/slower replay/still unclear handlers
- complete/abandon handlers

**Step 3: Run Podcast tests**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- src/views/podcast/PodcastEpisodeReviewView.test.tsx src/views/podcast/podcastReviewPlayback.test.ts src/views/podcast/podcastReviewLoop.test.ts
```

Expected: pass.

**Step 4: Diff checkpoint**

Run:

```powershell
git diff -- apps/web/src/views/podcast/PodcastEpisodeReviewView.tsx apps/web/src/views/podcast/PodcastEpisodeReviewView.test.tsx
```

Expected: only workspace chrome and matching test updates.

## Task 9: Update Storybook Or Pattern Coverage If Present

**Files:**
- Modify: `apps/web/src/stories/patterns/PlayerReviewPracticePerformance.stories.tsx`
- Modify if needed: `apps/web/src/stories/patterns/ReadingSentenceSurfaces.stories.tsx`

**Step 1: Locate existing review stories**

Search for `ReviewHubStates`, `ReviewQueueSurfaces`, and `ReadingContentReviewPanel`.

**Step 2: Update workspace stories**

Replace old ReviewHub/card-state stories with workspace states:

- Sentence active with due items.
- Article active with one due item.
- Podcast active with due items.
- All-empty state.

**Step 3: Update Article review panel story**

If a story imports `ReadingContentReviewPanel`, switch it to `ReadingContentReviewSidebar` and show:

- empty collected list
- several collected items
- submitting/disabled state

**Step 4: Run story or type checks**

Run:

```powershell
pnpm --filter @lumoralingo/web typecheck
```

Optional if time allows:

```powershell
pnpm --filter @lumoralingo/web build-storybook
```

Expected: no stale imports for deleted/unused story components.

## Task 10: Final Web Verification

**Files:**
- No new files unless fixing failures.

**Step 1: Run focused review/reading/podcast tests**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- src/views/ReviewHub.test.tsx src/views/reviewWorkspace src/components/reading/ReadingMode.behavior.test.tsx src/components/reading/readingReviewSignals.test.ts src/components/reading/ReadingContentReviewSidebar.test.tsx src/components/reading/bootstrap.test.ts src/components/reading/reviewState.test.ts src/views/podcast/PodcastEpisodeReviewView.test.tsx src/views/podcast/podcastReviewPlayback.test.ts src/views/podcast/podcastReviewLoop.test.ts
```

Expected: all listed tests pass.

**Step 2: Run shared hook tests**

Run:

```powershell
pnpm --filter @lumoralingo/shared test -- useWordExplainer useReviewQueue
```

Expected: shared hook tests pass.

**Step 3: Run Web typecheck**

Run:

```powershell
pnpm --filter @lumoralingo/web typecheck
```

Expected: TypeScript succeeds.

**Step 4: Run Web lint**

Run:

```powershell
pnpm --filter @lumoralingo/web lint
```

Expected: ESLint, semantic color lint, and asset URL lint pass.

**Step 5: Inspect diff**

Run:

```powershell
git diff -- docs/plans/2026-06-12-review-workspace-design.md docs/plans/2026-06-12-review-workspace-implementation.md apps/web/src/views apps/web/src/components/reading packages/shared/src/hooks
```

Expected:

- Workspace shell/navigation changes are isolated to review-related Web files.
- Article no-log behavior is isolated to `useWordExplainer` and `ReadingMode` wiring.
- No backend contract changes.
- No Podcast session logic changes.
- No Sentence rating logic changes.

## Deferred Mobile Follow-Up Plan

Do not execute this section during the Web V1 pass unless the user explicitly expands scope.

When Web stabilizes, use the same product rules in Mobile:

**Likely files:**

- Modify: `apps/mobile/src/features/review/screens/ReviewHubScreen.tsx`
- Modify: `apps/mobile/src/features/review/screens/ReviewScreen.tsx`
- Modify: `apps/mobile/src/features/review/screens/PodcastReviewScreen.tsx`
- Modify: `apps/mobile/app/reading/[id].tsx`
- Modify or share later: `apps/mobile/src/features/reading/readingReviewSignals.ts`
- Add mobile tests near existing review/reading review tests.

**Mobile rules to preserve:**

- Same active-mode fallback order.
- Same Sentence behavior.
- Same Podcast behavior.
- Article review keeps native Reading style.
- Article review uses a bottom sheet instead of a desktop right sidebar.
- Article review lookup must not write global vocabulary logs.
- All-empty state has no Random review action.

## Manual QA Checklist

Use this after automated checks when a dev server is available.

- Open `/review` with all queue mocks/data available and confirm the segmented navigator appears.
- Open `/review?tab=reading` and confirm Article is active.
- Open `/review?tab=podcast` and confirm Podcast is active.
- With no due items, confirm only the unified empty panel appears and no Random review button appears.
- Open Sentence review and confirm the existing buttons and Forgot/help flow are unchanged.
- Open Article review and confirm the Reading style, underline color, and highlight behavior match normal Reading.
- Click an unclear Article word/phrase and confirm it appears in the sidebar and opens `WordInspector`.
- Confirm Article review clicks do not POST `/api/vocabulary/log` in the network panel.
- Remove one sidebar item and confirm it is not submitted on complete.
- Clear all sidebar items and confirm completion sends `signal_count: 0`.
- Open Podcast review and confirm the existing Podcast flow is unchanged.

## Rollback Notes

If the workspace shell creates unexpected regressions, the safest rollback is:

- Restore `ReviewHub.tsx` and `ReviewHub.test.tsx` to the previous hub behavior.
- Remove `ReviewWorkspaceHeader` usage from Sentence, Article, and Podcast pages.
- Keep the `useWordExplainer` `logLookups` option only if Article no-log behavior has already shipped and tests pass.

Avoid reverting unrelated user changes in a dirty worktree.
