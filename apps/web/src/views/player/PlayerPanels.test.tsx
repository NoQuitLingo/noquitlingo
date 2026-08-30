// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import {
  areStudyBasketPanelPropsEqual,
  getNearestStudyBasketItemKey,
  getStudyBasketAutoScrollItemKey,
  getStudyBasketActionButtonClass,
  getStudyBasketItemCardClass,
  getStudyBasketItemStyle,
  getStudyBasketSectionStyle,
  scheduleStudyBasketActionAfterPaint,
  setStudyBasketScrollMode,
  runStudyBasketSelection,
  scrollStudyBasketItemIntoView,
  StudyBasketPanel,
} from "./PlayerPanels";

afterEach(() => {
  cleanup();
});

const baseProps = {
  showStudySidebarDesktop: true,
  showStudySidebarMobile: false,
  setShowStudySidebarDesktop: () => {},
  closeStudySidebarMobile: () => {},
  lastJumpPosition: null,
  returnToLastJumpPosition: () => {},
  lookupItems: [],
  removeLookupItem: () => {},
  bookmarkedSentences: [],
  removeBookmarkedSentence: () => {},
  sortedUnclearMarks: [],
  focusTranscriptRevealOnDemand: false,
  revealedUnclearKeys: new Set<string>(),
  playUnclearMark: () => {},
  incrementUnclearMarkJump: () => {},
  removeUnclearMark: () => {},
  toggleRevealUnclearSentence: () => {},
  jumpToSentence: () => {},
  defaultUnclearMarkRewindSeconds: 2,
  openStudySidebarMobile: () => {},
  selectedStudyBasketItemKey: null,
  selectStudyBasketItem: () => {},
};

describe("StudyBasketPanel desktop drawer", () => {
  it("keeps desktop controls separate from the closed mobile drawer", () => {
    const html = renderToString(<StudyBasketPanel {...baseProps} />);
    const desktopDrawer = html.match(
      /<aside data-study-basket-panel="desktop"[\s\S]*?<\/aside>/,
    )?.[0];
    const mobileDrawer = html.match(
      /<aside data-study-basket-panel="mobile"[\s\S]*?<\/aside>/,
    )?.[0];

    expect(desktopDrawer).toContain("Study Basket");
    expect(desktopDrawer).not.toContain('aria-label="Close study basket"');
    expect(desktopDrawer).not.toContain("Add All to Review");
    expect(mobileDrawer).toContain('aria-hidden="true"');
    expect(mobileDrawer).toContain("inert");
  });

  it("keeps the desktop aside mounted even when collapsed", () => {
    const html = renderToString(
      <StudyBasketPanel
        {...baseProps}
        showStudySidebarDesktop={false}
        lookupItems={[
          {
            key: "lookup-closed",
            kind: "word",
            text: "closed",
            sentence: "The drawer is closed.",
            sentenceIndex: 1,
            sourceId: "podcast:1:1",
            count: 1,
          },
        ]}
      />,
    );

    expect(html).toContain('data-study-basket-panel="desktop"');
    expect(html).toContain("translate-x-full");
    expect(html).not.toContain(
      'data-study-basket-item-key="lookup:lookup-closed"',
    );
  });

  it("uses a solid desktop drawer surface and isolated scroll container for smoother scrolling", () => {
    const html = renderToString(<StudyBasketPanel {...baseProps} />);

    expect(html).not.toContain("backdrop-blur-xl flex-col overflow-hidden");
    expect(html).toContain("overflow-y-scroll");
    expect(html).toContain("custom-scrollbar");
    expect(html).toContain("scrollbar-gutter:stable");
    expect(html).toContain("overscroll-y-contain");
    expect(html).toContain("contain:layout paint");
  });

  it("renders collected study basket content in the mobile drawer", () => {
    const html = renderToString(
      <StudyBasketPanel
        {...baseProps}
        showStudySidebarDesktop={false}
        showStudySidebarMobile={true}
        lookupItems={[
          {
            key: "lookup-1",
            kind: "phrase",
            text: "pick up on",
            sentence: "I started to pick up on the pattern.",
            sentenceIndex: 3,
            sourceId: "podcast:1:3",
            count: 1,
          },
        ]}
        bookmarkedSentences={[
          {
            key: "sentence-1",
            sentence: "This sentence was saved for review.",
            sentenceIndex: 5,
            sourceId: "podcast:1:5",
          },
        ]}
        sortedUnclearMarks={[
          {
            key: "unclear-1",
            sentence: "The transcript line is difficult.",
            sentenceIndex: 7,
            sourceId: "podcast:1:7",
            startTime: 15,
            endTime: 18,
            markCount: 2,
            jumpCount: 5,
            lastMarkedAt: new Date(0).toISOString(),
            autoReplayCountUsed: 2,
          },
        ]}
      />,
    );

    expect(html).toContain("Lookups:");
    expect(html).toContain("pick up on");
    expect(html).toContain("This sentence was saved for review.");
    expect(html).toContain("The transcript line is difficult.");
    expect(
      html.split('data-study-basket-item-key="lookup:lookup-1"').length - 1,
    ).toBe(1);
    expect(
      html.split('data-study-basket-item-key="sentence:sentence-1"').length - 1,
    ).toBe(1);
    expect(
      html.split('data-study-basket-item-key="unclear:unclear-1"').length - 1,
    ).toBe(1);
    expect(html).toContain("jump x<!-- -->5");
  });

  it("mounts only one study basket content tree for the open desktop drawer", () => {
    const html = renderToString(
      <StudyBasketPanel
        {...baseProps}
        lookupItems={[
          {
            key: "lookup-1",
            kind: "word",
            text: "single tree",
            sentence: "Only the open drawer owns this row.",
            sentenceIndex: 3,
            sourceId: "podcast:1:3",
            count: 1,
          },
        ]}
      />,
    );

    expect(
      html.split('data-study-basket-item-key="lookup:lookup-1"').length - 1,
    ).toBe(1);
  });

  it("renders a persistent selected style for the chosen study basket item", () => {
    const html = renderToString(
      <StudyBasketPanel
        {...baseProps}
        lookupItems={[
          {
            key: "lookup-1",
            kind: "phrase",
            text: "pick up on",
            sentence: "I started to pick up on the pattern.",
            sentenceIndex: 3,
            sourceId: "podcast:1:3",
            count: 1,
          },
        ]}
        selectedStudyBasketItemKey="lookup:lookup-1"
      />,
    );

    expect(html).toContain('data-selected-study-basket-item="true"');
    expect(html).toContain("border-action-primary-bg/60");
  });

  it("chooses the study basket item nearest to the resumed playback position", () => {
    const key = getNearestStudyBasketItemKey({
      activeSegmentIndex: 91,
      currentTime: 930,
      lookupItems: [
        {
          key: "lookup-early",
          kind: "word",
          text: "early",
          sentence: "An earlier note.",
          sentenceIndex: 12,
          sourceId: "podcast:1:12",
          count: 1,
        },
      ],
      bookmarkedSentences: [
        {
          key: "sentence-near",
          sentence: "A nearby saved sentence.",
          sentenceIndex: 92,
          sourceId: "podcast:1:92",
        },
      ],
      sortedUnclearMarks: [
        {
          key: "unclear-late",
          sentence: "A later unclear mark.",
          sentenceIndex: 120,
          sourceId: "podcast:1:120",
          startTime: 1200,
          endTime: 1204,
          markCount: 1,
          jumpCount: 0,
          lastMarkedAt: new Date(0).toISOString(),
          autoReplayCountUsed: 2,
        },
      ],
    });

    expect(key).toBe("sentence:sentence-near");
  });

  it("falls back to unclear mark time when the active segment is not ready", () => {
    const key = getNearestStudyBasketItemKey({
      activeSegmentIndex: -1,
      currentTime: 930,
      lookupItems: [],
      bookmarkedSentences: [],
      sortedUnclearMarks: [
        {
          key: "unclear-early",
          sentence: "An earlier unclear mark.",
          sentenceIndex: 10,
          sourceId: "podcast:1:10",
          startTime: 300,
          endTime: 304,
          markCount: 1,
          jumpCount: 0,
          lastMarkedAt: new Date(0).toISOString(),
          autoReplayCountUsed: 2,
        },
        {
          key: "unclear-near",
          sentence: "A nearby unclear mark.",
          sentenceIndex: 20,
          sourceId: "podcast:1:20",
          startTime: 932,
          endTime: 936,
          markCount: 1,
          jumpCount: 0,
          lastMarkedAt: new Date(0).toISOString(),
          autoReplayCountUsed: 2,
        },
      ],
    });

    expect(key).toBe("unclear:unclear-near");
  });

  it("does not focus a far unclear mark as the current playback position", () => {
    const key = getNearestStudyBasketItemKey({
      activeSegmentIndex: -1,
      currentTime: 180,
      lookupItems: [],
      bookmarkedSentences: [],
      sortedUnclearMarks: [
        {
          key: "unclear-six-minute",
          sentence: "A later unclear mark.",
          sentenceIndex: 60,
          sourceId: "podcast:1:60",
          startTime: 360,
          endTime: 364,
          markCount: 1,
          jumpCount: 0,
          lastMarkedAt: new Date(0).toISOString(),
          autoReplayCountUsed: 2,
        },
      ],
    });

    expect(key).toBeNull();
  });

  it("keeps a far unclear mark as an auto-scroll target without selecting it", () => {
    const key = getStudyBasketAutoScrollItemKey({
      activeSegmentIndex: -1,
      currentTime: 180,
      lookupItems: [],
      bookmarkedSentences: [],
      sortedUnclearMarks: [
        {
          key: "unclear-six-minute",
          sentence: "A later unclear mark.",
          sentenceIndex: 60,
          sourceId: "podcast:1:60",
          startTime: 360,
          endTime: 364,
          markCount: 1,
          jumpCount: 0,
          lastMarkedAt: new Date(0).toISOString(),
          autoReplayCountUsed: 2,
        },
      ],
    });

    expect(key).toBe("unclear:unclear-six-minute");
  });

  it("scrolls to unclear marks instead of letting a lookup steal drawer-open focus", async () => {
    const originalRequestAnimationFrame = window.requestAnimationFrame;
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const scrollTargets: string[] = [];
    const lookupItems = [
      {
        key: "lookup-current",
        kind: "word" as const,
        text: "current",
        sentence: "A lookup near the active sentence.",
        sentenceIndex: 30,
        sourceId: "podcast:1:30",
        count: 1,
      },
    ];
    const sortedUnclearMarks = [
      {
        key: "unclear-six-minute",
        sentence: "A lower unclear mark.",
        sentenceIndex: 60,
        sourceId: "podcast:1:60",
        startTime: 360,
        endTime: 364,
        markCount: 1,
        jumpCount: 0,
        lastMarkedAt: new Date(0).toISOString(),
        autoReplayCountUsed: 2,
      },
    ];

    window.requestAnimationFrame = ((callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    }) as typeof window.requestAnimationFrame;
    HTMLElement.prototype.scrollIntoView = function () {
      scrollTargets.push(
        this.getAttribute("data-study-basket-item-key") ?? "missing-key",
      );
    };

    try {
      const { container, rerender } = render(
        <StudyBasketPanel
          {...baseProps}
          showStudySidebarDesktop={false}
          lookupItems={lookupItems}
          sortedUnclearMarks={sortedUnclearMarks}
          selectedStudyBasketItemKey={undefined}
          selectStudyBasketItem={undefined}
          activeSegmentIndex={30}
          currentTime={180}
        />,
      );

      await act(async () => {
        rerender(
          <StudyBasketPanel
            {...baseProps}
            showStudySidebarDesktop={true}
            lookupItems={lookupItems}
            sortedUnclearMarks={sortedUnclearMarks}
            selectedStudyBasketItemKey={undefined}
            selectStudyBasketItem={undefined}
            activeSegmentIndex={30}
            currentTime={180}
          />,
        );
      });

      expect(scrollTargets).toContain("unclear:unclear-six-minute");
      expect(scrollTargets).not.toContain("lookup:lookup-current");
      expect(
        container
          .querySelector('[data-study-basket-item-key="lookup:lookup-current"]')
          ?.getAttribute("data-selected-study-basket-item"),
      ).toBe("false");
    } finally {
      window.requestAnimationFrame = originalRequestAnimationFrame;
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it("uses playback time before stale segment focus for unclear marks", () => {
    const key = getNearestStudyBasketItemKey({
      activeSegmentIndex: 60,
      currentTime: 180,
      lookupItems: [],
      bookmarkedSentences: [],
      sortedUnclearMarks: [
        {
          key: "unclear-three-minute",
          sentence: "The current unclear mark.",
          sentenceIndex: 30,
          sourceId: "podcast:1:30",
          startTime: 178,
          endTime: 184,
          markCount: 1,
          jumpCount: 0,
          lastMarkedAt: new Date(0).toISOString(),
          autoReplayCountUsed: 2,
        },
        {
          key: "unclear-six-minute",
          sentence: "A later unclear mark.",
          sentenceIndex: 60,
          sourceId: "podcast:1:60",
          startTime: 360,
          endTime: 364,
          markCount: 1,
          jumpCount: 0,
          lastMarkedAt: new Date(0).toISOString(),
          autoReplayCountUsed: 2,
        },
      ],
    });

    expect(key).toBe("unclear:unclear-three-minute");
  });

  it("shows a right-edge mobile opener when the drawer is closed", () => {
    const html = renderToString(
      <StudyBasketPanel
        {...baseProps}
        showStudySidebarDesktop={false}
        showStudySidebarMobile={false}
      />,
    );

    expect(html).toContain("lg:hidden fixed right-0 top-1/2 -translate-y-1/2");
    expect(html).toContain("Open study basket");
  });

  it("hides the right-edge mobile opener when the drawer is open", () => {
    const html = renderToString(
      <StudyBasketPanel
        {...baseProps}
        showStudySidebarDesktop={false}
        showStudySidebarMobile={true}
      />,
    );

    expect(html).toContain("opacity-0 pointer-events-none");
  });

  it("memoizes the study basket panel to isolate it from player tick re-renders", () => {
    expect(
      (StudyBasketPanel as unknown as { $$typeof?: symbol }).$$typeof,
    ).toBe(Symbol.for("react.memo"));
  });

  it("ignores callback identity churn when visible study basket state is unchanged", () => {
    const prevProps = {
      ...baseProps,
      lookupItems: [
        {
          key: "lookup-1",
          kind: "phrase" as const,
          text: "pick up on",
          sentence: "I started to pick up on the pattern.",
          sentenceIndex: 3,
          sourceId: "podcast:1:3",
          count: 1,
        },
      ],
      selectedStudyBasketItemKey: "lookup:lookup-1",
    };
    const nextProps = {
      ...prevProps,
      openStudySidebarMobile: () => {},
      closeStudySidebarMobile: () => {},
      jumpToSentence: () => {},
      playUnclearMark: () => {},
      selectStudyBasketItem: () => {},
    };

    expect(areStudyBasketPanelPropsEqual(prevProps, nextProps)).toBe(true);
  });

  it("keeps playback clock and active-segment ticks out of the drawer tree", () => {
    const prevProps = {
      ...baseProps,
      activeSegmentIndex: 8,
      currentTime: 42.1,
    };
    const nextProps = {
      ...prevProps,
      activeSegmentIndex: 9,
      currentTime: 42.35,
    };

    expect(areStudyBasketPanelPropsEqual(prevProps, nextProps)).toBe(true);
  });

  it("queues selection before scheduling the playback jump", () => {
    const calls: string[] = [];

    runStudyBasketSelection(
      (key) => calls.push(`select:${key}`),
      "lookup:lookup-1",
      () => calls.push("jump"),
      (cb) => {
        calls.push("schedule");
        cb();
      },
    );

    expect(calls).toEqual(["select:lookup:lookup-1", "schedule", "jump"]);
  });

  it("waits one paint before running the study basket jump action", () => {
    const calls: string[] = [];
    const queued: Array<() => void> = [];

    scheduleStudyBasketActionAfterPaint(
      () => calls.push("jump"),
      (callback) => {
        calls.push("schedule");
        queued.push(callback);
      },
    );

    expect(calls).toEqual(["schedule"]);
    expect(queued).toHaveLength(1);

    const firstFrame = queued.shift();
    firstFrame?.();
    expect(calls).toEqual(["schedule", "schedule"]);
    expect(queued).toHaveLength(1);

    const secondFrame = queued.shift();
    secondFrame?.();
    expect(calls).toEqual(["schedule", "schedule", "jump"]);
  });

  it("marks the scroll container during active drawer scroll", () => {
    const scrollRoot = { dataset: {} } as HTMLElement;

    expect(setStudyBasketScrollMode(scrollRoot, true)).toBe(true);
    expect(scrollRoot.dataset.studyBasketScrolling).toBe("true");
    expect(setStudyBasketScrollMode(scrollRoot, true)).toBe(false);

    expect(setStudyBasketScrollMode(scrollRoot, false)).toBe(true);
    expect(scrollRoot.dataset.studyBasketScrolling).toBeUndefined();
    expect(setStudyBasketScrollMode(scrollRoot, false)).toBe(false);
  });

  it("uses smooth scrolling when keyboard navigation reveals an item", () => {
    const scrollRoot = document.createElement("div");
    const target = document.createElement("div");
    target.dataset.studyBasketItemKey = "lookup:lookup-1";
    target.scrollIntoView = vi.fn();
    scrollRoot.append(target);

    scrollStudyBasketItemIntoView(scrollRoot, "lookup:lookup-1");

    expect(target.scrollIntoView).toHaveBeenCalledWith({
      block: "center",
      behavior: "smooth",
    });
  });

  it("keeps per-item classes stable during drawer scroll", () => {
    expect(getStudyBasketItemCardClass(false, true)).toBe(
      getStudyBasketItemCardClass(false, false),
    );
    expect(getStudyBasketActionButtonClass(true)).toBe(
      getStudyBasketActionButtonClass(false),
    );
  });

  it("keeps section containment without estimating an entire long list", () => {
    expect(getStudyBasketSectionStyle()).toEqual({
      contain: "layout paint style",
    });
  });

  it("moves content visibility isolation down to individual rows", () => {
    expect(getStudyBasketItemStyle(148)).toEqual({
      contain: "layout paint style",
      contentVisibility: "auto",
      containIntrinsicSize: "auto 148px",
    });
  });
});
