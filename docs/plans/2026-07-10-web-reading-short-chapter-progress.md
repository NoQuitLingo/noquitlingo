# Web Reading Short-Chapter Progress Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Desktop Web short-chapter progress and TOC positioning consistent across window sizes, including reliable progress after resume and chapter switches.

**Architecture:** Keep the existing backend progress contract and repair the Web-owned viewport and lifecycle boundaries. The renderer will treat fully visible no-scroll prose like a true bottom, `ReadingMode` will install the matching tracker before mounting a new article, and the TOC will center its active row.

**Tech Stack:** React, TypeScript, React Virtuoso, Vitest, Testing Library, jsdom, pnpm.

## Global Constraints

- A scrollable long unit continues to save the actual top-visible sentence during ordinary reading.
- A scrollable unit at its true bottom saves the final visible sentence.
- A unit whose full content fits in one viewport saves the final visible sentence and reaches 100%.
- Resume suppression must be followed by one settled anchor report without requiring user scroll.
- The correct tracker must be installed before the matching article's first visible-range report.
- TOC current-item positioning uses centered alignment when scroll bounds permit.
- Do not change backend progress APIs, database schemas, Mobile behavior, Electron preload/IPC, or production data.
- Do not make reading progress globally monotonic; intentional backward reading must remain a valid current position.
- Add no dependencies and do not refactor unrelated reading code.
- Design reference: `docs/superpowers/specs/2026-07-10-web-reading-short-chapter-progress-design.md`.

---

## File Structure

- Modify `apps/web/src/components/reading/ReadingTocPanel.tsx`: active TOC row auto-positioning only.
- Modify `apps/web/src/components/reading/ReadingTocPanel.behavior.test.tsx`: user-visible active-row positioning regression.
- Modify `apps/web/src/components/reading/ReadingVirtualizedRenderer.tsx`: no-scroll anchor selection and post-resume republish.
- Modify `apps/web/src/components/reading/ReadingVirtualizedRenderer.test.tsx`: pure geometry regression for a complete no-scroll unit.
- Create `apps/web/src/components/reading/ReadingVirtualizedRenderer.behavior.test.tsx`: timer/frame-level resume-settle behavior with a mocked Virtuoso boundary.
- Modify `apps/web/src/components/reading/ReadingMode.tsx`: tracker/article installation ordering while preserving load-epoch cancellation.
- Modify `apps/web/src/components/reading/ReadingMode.behavior.test.tsx`: slow tracker shutdown and rapid chapter navigation regressions.

### Task 1: Center the Current TOC Entry

**Files:**
- Modify: `apps/web/src/components/reading/ReadingTocPanel.tsx:62-67`
- Test: `apps/web/src/components/reading/ReadingTocPanel.behavior.test.tsx`

**Interfaces:**
- Consumes: the existing `activeItemRef: RefObject<HTMLButtonElement | null>` and `activeItem?.id` effect dependency.
- Produces: the unchanged `ReadingTocPanel` component with active-row auto-scroll using `{ block: "center" }`.

- [ ] **Step 1: Write the failing active-row positioning test**

Update the Testing Library import and add this test to `ReadingTocPanel.behavior.test.tsx`:

```tsx
import { render, screen, waitFor } from "@testing-library/react";

it("centers the current chapter when the panel opens", async () => {
  const scrollIntoView = vi
    .spyOn(HTMLElement.prototype, "scrollIntoView")
    .mockImplementation(() => undefined);

  render(
    <ReadingTocPanel
      toc={[
        { id: "chapter-1", title: "Chapter One", source_id: "epub:book:0" },
        { id: "chapter-2", title: "Chapter Two", source_id: "epub:book:1" },
      ]}
      currentSourceId="epub:book:1"
      onClose={() => undefined}
      onSelectSourceId={() => undefined}
    />,
  );

  expect(screen.getByRole("button", { name: /chapter two/i })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await waitFor(() => {
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" });
  });
});
```

- [ ] **Step 2: Run the test and confirm the current implementation fails**

Run:

```powershell
pnpm --filter @lumoralingo/web test:ui -- ReadingTocPanel
```

Expected: FAIL because the spy receives `{ block: "nearest" }`.

- [ ] **Step 3: Make the minimal TOC implementation change**

Change the existing effect in `ReadingTocPanel.tsx` to:

```tsx
useEffect(() => {
  const frame = window.requestAnimationFrame(() => {
    activeItemRef.current?.scrollIntoView({ block: "center" });
  });
  return () => window.cancelAnimationFrame(frame);
}, [activeItem?.id]);
```

- [ ] **Step 4: Run the focused TOC tests**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- ReadingTocPanel
pnpm --filter @lumoralingo/web test:ui -- ReadingTocPanel
```

Expected: both commands PASS; the behavior test observes centered alignment and existing click/close behavior remains green.

- [ ] **Step 5: Commit the TOC fix**

```powershell
git add -- apps/web/src/components/reading/ReadingTocPanel.tsx apps/web/src/components/reading/ReadingTocPanel.behavior.test.tsx
git commit -m "fix: center current reading toc entry"
```

### Task 2: Report Complete No-Scroll and Restored Anchors

**Files:**
- Modify: `apps/web/src/components/reading/ReadingVirtualizedRenderer.tsx:86-133,252-305,378-402`
- Test: `apps/web/src/components/reading/ReadingVirtualizedRenderer.test.tsx`
- Create: `apps/web/src/components/reading/ReadingVirtualizedRenderer.behavior.test.tsx`

**Interfaces:**
- Consumes: `getTopSentenceIndexFromContainer(container: HTMLElement | null): number | null`, `scheduleRestoreSuppressionRelease`, and `ReadingTrackerRef`.
- Produces: unchanged public renderer props and handles; a no-scroll container returns its final visible sentence, and a completed resume release schedules one anchor publication.

- [ ] **Step 1: Add the failing pure geometry test**

Add this case to the `getTopSentenceIndexFromContainer` suite in `ReadingVirtualizedRenderer.test.tsx`:

```tsx
it("uses the final visible sentence when the complete chapter fits without scrolling", () => {
  const container = fakeContainer(
    0,
    800,
    [
      { index: 0, top: 120, bottom: 170 },
      { index: 1, top: 180, bottom: 230 },
      { index: 2, top: 240, bottom: 290 },
      { index: 3, top: 300, bottom: 350 },
      { index: 4, top: 360, bottom: 410 },
      { index: 5, top: 420, bottom: 470 },
    ],
    { scrollTop: 0, scrollHeight: 600, clientHeight: 800 },
  );

  expect(getTopSentenceIndexFromContainer(container)).toBe(5);
});
```

- [ ] **Step 2: Run the pure geometry test and verify the regression**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- ReadingVirtualizedRenderer
```

Expected: FAIL with `expected 0 to be 5` while ordinary and scrollable-bottom cases still pass.

- [ ] **Step 3: Implement complete no-scroll geometry semantics**

Replace the initial scroll-state calculation and final branch in `getTopSentenceIndexFromContainer` with:

```tsx
const containerRect = container.getBoundingClientRect();
const scrollRemaining =
  container.scrollHeight - container.scrollTop - container.clientHeight;
const hasViewport = container.clientHeight > 0;
const hasContent = container.scrollHeight > 0;
const isScrollable = container.scrollHeight > container.clientHeight + 1;
const isScrolledToBottom = hasViewport && isScrollable && scrollRemaining <= 2;
const isCompleteNoScroll = hasViewport && hasContent && !isScrollable;
```

After collecting `lastVisible`, use:

```tsx
if (isScrolledToBottom || isCompleteNoScroll) {
  return lastVisible?.index ?? firstAtOrBelowTop?.index ?? lastBeforeTop?.index ?? null;
}

return firstAtOrBelowTop?.index ?? lastBeforeTop?.index ?? null;
```

- [ ] **Step 4: Run the geometry suite and confirm all position modes pass**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- ReadingVirtualizedRenderer
```

Expected: PASS for ordinary top-visible, scrollable true-bottom, and complete no-scroll cases.

- [ ] **Step 5: Add the failing resume-settle behavior test**

Create `ReadingVirtualizedRenderer.behavior.test.tsx` with a Virtuoso mock that exposes `rangeChanged` and the real scroller element. The critical test body is:

```tsx
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ListRange } from "react-virtuoso";
import type { ReadingTrackerRef } from "../content/types";

const virtuosoMock = vi.hoisted(() => ({
  rangeChanged: null as ((range: ListRange) => void) | null,
}));

vi.mock("react-virtuoso", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  return {
    Virtuoso: React.forwardRef(function MockVirtuoso(props: any, ref) {
      const scrollerRef = React.useRef<HTMLDivElement | null>(null);
      React.useImperativeHandle(ref, () => ({ scrollToIndex: () => undefined }));
      React.useLayoutEffect(() => {
        props.scrollerRef?.(scrollerRef.current);
        virtuosoMock.rangeChanged = props.rangeChanged;
        return () => props.scrollerRef?.(null);
      }, [props.rangeChanged, props.scrollerRef]);

      return React.createElement(
        "div",
        { ref: scrollerRef, "data-testid": "virtuoso-scroller" },
        props.components.Header?.(),
        ...Array.from({ length: props.totalCount }, (_, index) =>
          React.createElement(React.Fragment, { key: index }, props.itemContent(index)),
        ),
        props.components.Footer?.(),
      );
    }),
  };
});

import ReadingVirtualizedRenderer from "./ReadingVirtualizedRenderer";

describe("ReadingVirtualizedRenderer resume behavior", () => {
  const frames: FrameRequestCallback[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    frames.length = 0;
    virtuosoMock.rangeChanged = null;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const flushFrames = () => {
    while (frames.length > 0) {
      frames.shift()?.(0);
    }
  };

  it("republishes the final visible anchor after resume settles without scrolling", () => {
    const tracker = {
      setAnchor: vi.fn(),
      setProgressSuppressed: vi.fn(),
      onWordClick: vi.fn(),
    };
    const trackerRef = {
      current: tracker,
    } as unknown as React.RefObject<ReadingTrackerRef | null>;

    render(
      <ReadingVirtualizedRenderer
        articleId="epub:book:110"
        title="Short Chapter"
        sentenceCount={2}
        blocks={[{ type: "paragraph", sentences: ["First.", "Final."] }]}
        initialSentenceIndex={1}
        trackerRef={trackerRef}
        onWordClick={() => undefined}
        onImageClick={() => undefined}
      />,
    );

    const scroller = screen.getByTestId("virtuoso-scroller");
    Object.defineProperties(scroller, {
      scrollTop: { configurable: true, value: 0 },
      scrollHeight: { configurable: true, value: 200 },
      clientHeight: { configurable: true, value: 600 },
    });
    vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue({
      top: 0,
      bottom: 600,
    } as DOMRect);
    Array.from(scroller.querySelectorAll<HTMLElement>("[data-sentence-idx]")).forEach(
      (element, index) => {
        vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
          top: 100 + index * 60,
          bottom: 140 + index * 60,
        } as DOMRect);
      },
    );

    act(() => {
      virtuosoMock.rangeChanged?.({ startIndex: 0, endIndex: 0 });
      flushFrames();
    });
    expect(tracker.setAnchor).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(180);
      flushFrames();
    });

    expect(tracker.setProgressSuppressed).toHaveBeenCalledWith(false);
    expect(tracker.setAnchor).toHaveBeenLastCalledWith({
      kind: "sentence",
      index: 1,
    });
  });
});
```

- [ ] **Step 6: Run the resume behavior test and confirm it fails before the runtime change**

Run:

```powershell
pnpm --filter @lumoralingo/web test:ui -- ReadingVirtualizedRenderer
```

Expected: FAIL because suppression is released but `setAnchor` is not called again.

- [ ] **Step 7: Republish only after a live restore settles**

Remove the `finishRestoreAfterScrollSettles` callback and schedule the release directly inside the resume effect. Use a local cancellation flag so effect cleanup does not publish a detached article:

```tsx
useEffect(() => {
  const resumeIndex = clampSentenceIndex(initialSentenceIndex);
  if (resumeIndex <= 0) {
    return;
  }

  let cancelled = false;
  suppressProgressDuringRestore();
  const frame = window.requestAnimationFrame(() => {
    scrollToSentence(resumeIndex, "center", "auto");
  });
  const cleanupRestore = scheduleRestoreSuppressionRelease(
    trackerRef,
    undefined,
    180,
    () => {
      restoreActiveRef.current = false;
      if (!cancelled) {
        scheduleTopSentenceAnchorPublish();
      }
    },
  );

  return () => {
    cancelled = true;
    window.cancelAnimationFrame(frame);
    cleanupRestore();
    trackerRef?.current?.setProgressSuppressed(false);
  };
}, [
  articleId,
  initialSentenceIndex,
  scheduleTopSentenceAnchorPublish,
  scrollToSentence,
  suppressProgressDuringRestore,
  trackerRef,
]);
```

Delete the now-unused `finishRestoreAfterScrollSettles` callback at lines 289-293.

- [ ] **Step 8: Run both renderer suites**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- ReadingVirtualizedRenderer restoreSuppression
pnpm --filter @lumoralingo/web test:ui -- ReadingVirtualizedRenderer
```

Expected: PASS. The restore helper's existing timer/two-frame contract remains green, and cleanup does not publish because the local flag is set first.

- [ ] **Step 9: Commit the short-unit renderer fix**

```powershell
git add -- apps/web/src/components/reading/ReadingVirtualizedRenderer.tsx apps/web/src/components/reading/ReadingVirtualizedRenderer.test.tsx apps/web/src/components/reading/ReadingVirtualizedRenderer.behavior.test.tsx
git commit -m "fix: complete short web reading units"
```

### Task 3: Install the Matching Tracker Before Article Mount

**Files:**
- Modify: `apps/web/src/components/reading/ReadingMode.tsx:958-1250`
- Test: `apps/web/src/components/reading/ReadingMode.behavior.test.tsx:25-126,460-720`

**Interfaces:**
- Consumes: `shutdownTracker(): Promise<void>`, `articleLoadEpochRef`, `isUnmountedRef`, `ReadingTracker`, and `trackerRef`.
- Produces: `loadArticle(sourceId: string): Promise<void>` with the same external signature and latest-load-wins behavior, but `selectedArticle` is never committed before its tracker is ready in normal Reading mode.

- [ ] **Step 1: Expose tracker readiness and deterministic chapter navigation in the ReaderView test double**

Extend the mocked ReaderView props in `ReadingMode.behavior.test.tsx`:

```tsx
onNavigateToSource?: (sourceId: string) => void;
trackerRef?: React.RefObject<{ setAnchor: (anchor: unknown) => void } | null>;
```

Add these controls to the mock's rendered `<div>`:

```tsx
<div data-testid="reader-tracker-state">
  {props.trackerRef?.current ? "ready" : "missing"}
</div>
<button
  type="button"
  onClick={() => props.onNavigateToSource?.("epub:book-one:1")}
>
  Navigate chapter two
</button>
<button
  type="button"
  onClick={() => props.onNavigateToSource?.("epub:book-one:2")}
>
  Navigate chapter three
</button>
```

- [ ] **Step 2: Add the failing slow-shutdown chapter-switch test**

Add this helper and test to `ReadingMode.behavior.test.tsx`:

```tsx
const readingBundle = (index: number, title: string) => ({
  id: `epub:book-one:${index}`,
  title,
  source_type: "epub",
  sentence_count: 2,
  blocks: [{ type: "paragraph", sentences: ["First.", "Final."] }],
  sentences: [],
  metadata: {
    source_item_id: "book-one",
    toc: [
      { id: "chapter-1", title: "Chapter One", source_id: "epub:book-one:0" },
      { id: "chapter-2", title: "Chapter Two", source_id: "epub:book-one:1" },
      { id: "chapter-3", title: "Chapter Three", source_id: "epub:book-one:2" },
    ],
  },
  study_highlights: [],
  unclear_sentences: [],
});

it("keeps the old article mounted until the next tracker is installed", async () => {
  const user = userEvent.setup();
  const previousEnd = createDeferred<void>();
  readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
  readingApiMocks.getEpubUnitsWithStatus.mockResolvedValue({ units: [] });
  readingApiMocks.getReadingBundle.mockImplementation(async (sourceId: string) => {
    return sourceId.endsWith(":1")
      ? readingBundle(1, "Chapter Two")
      : readingBundle(0, "Chapter One");
  });

  render(
    <ToastProvider>
      <MemoryRouter initialEntries={["/reading?source_id=epub%3Abook-one%3A0"]}>
        <ReadingMode />
      </MemoryRouter>
    </ToastProvider>,
  );

  expect(await screen.findByRole("heading", { name: "Chapter One" })).toBeVisible();
  expect(screen.getByTestId("reader-tracker-state")).toHaveTextContent("ready");
  readingTrackerMocks.end.mockReturnValueOnce(previousEnd.promise);

  await user.click(screen.getByRole("button", { name: "Navigate chapter two" }));
  await waitFor(() => {
    expect(readingApiMocks.getReadingBundle).toHaveBeenCalledWith(
      "epub:book-one:1",
      { includeSentences: false },
      null,
    );
  });

  expect(screen.getByRole("heading", { name: "Chapter One" })).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Chapter Two" })).toBeNull();

  act(() => previousEnd.resolve());

  expect(await screen.findByRole("heading", { name: "Chapter Two" })).toBeVisible();
  expect(screen.getByTestId("reader-tracker-state")).toHaveTextContent("ready");
});
```

- [ ] **Step 3: Run the behavior test and prove the mount race**

Run:

```powershell
pnpm --filter @lumoralingo/web test:ui -- ReadingMode
```

Expected: FAIL because the current code renders `Chapter Two` while `previousEnd.promise` is still pending and the tracker state is `missing`.

- [ ] **Step 4: Reorder tracker installation ahead of the article state commit**

In `loadArticle`, finish preparing `data.studyWordSet`, `data.studyPhraseSet`, `data.knownWords`, and `data.unclearSentenceMap`, then execute the tracker transition before the existing `setSelectedArticle(data)` block:

```tsx
await shutdownTracker();

if (
  isUnmountedRef.current ||
  loadEpoch !== articleLoadEpochRef.current
) {
  return;
}

let tracker: ReadingTracker | null = null;
if (!isContentReviewMode) {
  tracker = new ReadingTracker(
    {
      id: sourceId,
      source_type: data.source_type,
      title: data.title,
      sentences: collectArticleSentences(data),
    },
    readingTrackerApi,
  );
  trackerRef.current = tracker;
  await tracker.start();

  if (
    isUnmountedRef.current ||
    loadEpoch !== articleLoadEpochRef.current
  ) {
    await tracker.end();
    if (trackerRef.current === tracker) {
      trackerRef.current = null;
    }
    return;
  }
} else {
  trackerRef.current = null;
}

setSelectedArticle(data);
collocationFilterCacheRef.current.clear();
setLookupItems([]);
setReviewSignals({});
setReviewSessionId(null);
setLookupSidebarMobileOpen(false);
setVisibleCount(BATCH_SIZE);
```

Keep the unfamiliar-item and lookup-log hydration after this state block. Remove the old duplicate tracker shutdown/construction/start block near the end of `loadArticle`.

- [ ] **Step 5: Run the slow-shutdown test and the full ReadingMode behavior file**

Run:

```powershell
pnpm --filter @lumoralingo/web test:ui -- ReadingMode
```

Expected: PASS. `Chapter One` remains mounted during the old flush, and `Chapter Two` first appears with tracker state `ready`.

- [ ] **Step 6: Add latest-load-wins coverage after the reorder**

Add this test using the same `readingBundle` helper:

```tsx
it("does not let a slower obsolete chapter replace the latest tracker", async () => {
  const user = userEvent.setup();
  const chapterTwo = createDeferred<ReturnType<typeof readingBundle>>();
  readingApiMocks.getEpubCatalog.mockResolvedValue({ items: [] });
  readingApiMocks.getEpubUnitsWithStatus.mockResolvedValue({ units: [] });
  readingApiMocks.getReadingBundle.mockImplementation((sourceId: string) => {
    if (sourceId.endsWith(":1")) return chapterTwo.promise;
    if (sourceId.endsWith(":2")) {
      return Promise.resolve(readingBundle(2, "Chapter Three"));
    }
    return Promise.resolve(readingBundle(0, "Chapter One"));
  });

  render(
    <ToastProvider>
      <MemoryRouter initialEntries={["/reading?source_id=epub%3Abook-one%3A0"]}>
        <ReadingMode />
      </MemoryRouter>
    </ToastProvider>,
  );

  expect(await screen.findByRole("heading", { name: "Chapter One" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Navigate chapter two" }));
  await user.click(screen.getByRole("button", { name: "Navigate chapter three" }));

  expect(await screen.findByRole("heading", { name: "Chapter Three" })).toBeVisible();
  act(() => chapterTwo.resolve(readingBundle(1, "Chapter Two")));
  await act(async () => Promise.resolve());

  expect(screen.queryByRole("heading", { name: "Chapter Two" })).toBeNull();
  expect(screen.getByTestId("reader-tracker-state")).toHaveTextContent("ready");
  expect(readingTrackerMocks.construct).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: "epub:book-one:2" }),
    expect.anything(),
  );
});
```

- [ ] **Step 7: Run the ReadingMode regression suite again**

Run:

```powershell
pnpm --filter @lumoralingo/web test:ui -- ReadingMode
```

Expected: PASS, including content-review mode where `trackerRef` intentionally remains absent.

- [ ] **Step 8: Commit the lifecycle fix**

```powershell
git add -- apps/web/src/components/reading/ReadingMode.tsx apps/web/src/components/reading/ReadingMode.behavior.test.tsx
git commit -m "fix: install reading tracker before chapter render"
```

### Task 4: Run the Web Verification Gate

**Files:**
- Verify only; no planned source changes.

**Interfaces:**
- Consumes: the completed TOC, renderer, and tracker-lifecycle tasks.
- Produces: evidence that focused regressions and the complete Web package gates pass.

- [ ] **Step 1: Run all focused reading regressions together**

Run:

```powershell
pnpm --filter @lumoralingo/web test -- ReadingVirtualizedRenderer ReadingTocPanel ReadingMode restoreSuppression
pnpm --filter @lumoralingo/web test:ui -- ReadingVirtualizedRenderer ReadingTocPanel ReadingMode
```

Expected: both commands PASS with no skipped tests.

- [ ] **Step 2: Run the complete Web logic and behavior suites**

Run:

```powershell
pnpm --filter @lumoralingo/web test
pnpm --filter @lumoralingo/web test:ui
```

Expected: both commands exit 0. Do not skip or quarantine any newly failing test.

- [ ] **Step 3: Run Web type and lint checks**

Run:

```powershell
pnpm --filter @lumoralingo/web typecheck
pnpm --filter @lumoralingo/web lint
```

Expected: both commands exit 0. Existing lint warnings are acceptable only if the command remains green; new warnings in touched files must be fixed.

- [ ] **Step 4: Inspect the final diff and worktree**

Run:

```powershell
git status --short
git diff --check
git diff HEAD~3 -- apps/web/src/components/reading
```

Expected: only the planned reading files differ from the pre-implementation state, `git diff --check` is silent, and no production data, backend, Mobile, or Electron files changed.

- [ ] **Step 5: Record acceptance evidence**

Confirm in the implementation summary:

```text
- No-scroll six-sentence geometry resolves to sentence index 5.
- Resume release republishes without a user scroll.
- A new article does not mount before its tracker is installed.
- Rapid navigation keeps the latest article/tracker pair.
- TOC active row requests centered alignment.
- Full Web test, behavior, typecheck, and lint commands exit 0.
```
