import { describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import type { ReactNode } from "react";

vi.mock("react-virtuoso", () => ({
  Virtuoso: ({
    className,
    components,
    itemContent,
  }: {
    className?: string;
    components: { Header?: () => ReactNode; Footer?: () => ReactNode };
    itemContent: (index: number) => ReactNode;
  }) => (
    <div data-testid="virtuoso-scroller" className={className}>
      {components.Header?.()}
      {itemContent(0)}
      {components.Footer?.()}
    </div>
  ),
}));

import {
  attachScrollAnchorPublisher,
  getTopSentenceIndexFromContainer,
} from "./ReadingVirtualizedRenderer";
import ReadingVirtualizedRenderer from "./ReadingVirtualizedRenderer";

function fakeContainer(
  top: number,
  bottom: number,
  items: Array<{ index: number; top: number; bottom: number }>,
  scrollState?: {
    scrollTop: number;
    scrollHeight: number;
    clientHeight: number;
  },
) {
  return {
    scrollTop: scrollState?.scrollTop ?? 0,
    scrollHeight: scrollState?.scrollHeight ?? bottom - top,
    clientHeight: scrollState?.clientHeight ?? bottom - top,
    getBoundingClientRect: () => ({ top, bottom }),
    querySelectorAll: () =>
      items.map((item) => ({
        dataset: { sentenceIdx: String(item.index) },
        getBoundingClientRect: () => ({ top: item.top, bottom: item.bottom }),
      })),
  } as unknown as HTMLElement;
}

describe("getTopSentenceIndexFromContainer", () => {
  it("uses the first sentence starting at or below the viewport top", () => {
    const container = fakeContainer(
      100,
      500,
      [
        { index: 4, top: 80, bottom: 120 },
        { index: 5, top: 130, bottom: 160 },
        { index: 6, top: 180, bottom: 220 },
      ],
      { scrollTop: 200, scrollHeight: 1000, clientHeight: 400 },
    );

    expect(getTopSentenceIndexFromContainer(container)).toBe(5);
  });

  it("falls back to the last visible sentence before the viewport top", () => {
    const container = fakeContainer(100, 500, [
      { index: 4, top: 40, bottom: 110 },
      { index: 5, top: 50, bottom: 120 },
    ]);

    expect(getTopSentenceIndexFromContainer(container)).toBe(5);
  });

  it("uses the last visible sentence when scrolled to the bottom", () => {
    const container = fakeContainer(
      100,
      500,
      [
        { index: 18, top: 40, bottom: 130 },
        { index: 19, top: 150, bottom: 220 },
        { index: 20, top: 240, bottom: 330 },
        { index: 21, top: 350, bottom: 430 },
        { index: 22, top: 450, bottom: 490 },
      ],
      { scrollTop: 600, scrollHeight: 1000, clientHeight: 400 },
    );

    expect(getTopSentenceIndexFromContainer(container)).toBe(22);
  });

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

  it("publishes top sentence anchors on ordinary scroll events", () => {
    const listeners: Record<string, EventListener> = {};
    const scroller = {
      addEventListener: (
        type: string,
        listener: EventListener,
        _options?: AddEventListenerOptions,
      ) => {
        listeners[type] = listener;
      },
      removeEventListener: (type: string, listener: EventListener) => {
        if (listeners[type] === listener) {
          delete listeners[type];
        }
      },
    } as unknown as HTMLElement;
    const calls: string[] = [];

    const cleanup = attachScrollAnchorPublisher(scroller, () => {
      calls.push("publish");
    });
    listeners.scroll?.(new Event("scroll"));

    expect(calls).toEqual(["publish"]);

    cleanup();
    listeners.scroll?.(new Event("scroll"));

    expect(calls).toEqual(["publish"]);
  });
});

describe("ReadingVirtualizedRenderer layout", () => {
  it("uses the wider readable measure for the header and text", () => {
    const html = renderToString(
      <ReadingVirtualizedRenderer
        articleId="epub:book:0"
        title="Test Article"
        filename="test.epub"
        sentenceCount={1}
        blocks={[{ type: "paragraph", sentences: ["A short sentence."] }]}
        selectedWord={null}
        onWordClick={() => undefined}
        onImageClick={() => undefined}
      />,
    );

    expect(html.match(/max-w-3xl/g)).toHaveLength(2);
    expect(html).not.toContain("max-w-2xl");
  });

  it("keeps horizontal reader gutter outside the Virtuoso scroller", () => {
    const html = renderToString(
      <ReadingVirtualizedRenderer
        articleId="epub:book:0"
        title="Test Article"
        filename="test.epub"
        sentenceCount={1}
        blocks={[{ type: "paragraph", sentences: ["A short sentence."] }]}
        selectedWord={null}
        onWordClick={() => undefined}
        onImageClick={() => undefined}
      />,
    );

    const scrollerClass =
      html.match(/data-testid="virtuoso-scroller" class="([^"]*)"/)?.[1] || "";

    expect(html).toContain('class="h-full px-4"');
    expect(scrollerClass).not.toContain("px-4");
  });

  it("reserves the fixed review sidebar rail outside the Virtuoso scroller", () => {
    const html = renderToString(
      <ReadingVirtualizedRenderer
        articleId="epub:book:0"
        title="Test Article"
        filename="test.epub"
        sentenceCount={1}
        blocks={[{ type: "paragraph", sentences: ["A short sentence."] }]}
        selectedWord={null}
        onWordClick={() => undefined}
        onImageClick={() => undefined}
        reserveReviewChromeSpace
      />,
    );

    const scrollerClass =
      html.match(/data-testid="virtuoso-scroller" class="([^"]*)"/)?.[1] || "";

    expect(html).toContain("lg:ps-[20rem]");
    expect(html).not.toContain("lg:pe-[21rem]");
    expect(html).not.toContain("xl:pe-[23rem]");
    expect(scrollerClass).not.toContain("lg:ps-[20rem]");
  });
});
