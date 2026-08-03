import type { ComponentType, ReactNode } from "react";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ListRange, VirtuosoHandle } from "react-virtuoso";

import type { ReadingTrackerRef } from "../content/types";

interface MockVirtuosoProps {
  components: {
    Header?: ComponentType;
    Footer?: ComponentType;
  };
  itemContent: (index: number) => ReactNode;
  rangeChanged?: (range: ListRange) => void;
  scrollerRef?: (ref: HTMLElement | Window | null) => void;
  totalCount: number;
}

const virtuosoMock = vi.hoisted(() => ({
  rangeChanged: null as ((range: ListRange) => void) | null,
}));

vi.mock("react-virtuoso", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  return {
    Virtuoso: React.forwardRef<VirtuosoHandle, MockVirtuosoProps>(
      function MockVirtuoso(props, ref) {
        const {
          components: { Footer, Header },
          itemContent,
          rangeChanged,
          scrollerRef,
          totalCount,
        } = props;
        React.useImperativeHandle(
          ref,
          () =>
            ({ scrollToIndex: () => undefined }) as unknown as VirtuosoHandle,
        );
        React.useLayoutEffect(() => {
          virtuosoMock.rangeChanged = rangeChanged ?? null;
          return () => {
            virtuosoMock.rangeChanged = null;
          };
        }, [rangeChanged]);
        const setScrollerElement = React.useCallback(
          (node: HTMLDivElement | null) => scrollerRef?.(node),
          [scrollerRef],
        );

        return React.createElement(
          "div",
          { ref: setScrollerElement, "data-testid": "virtuoso-scroller" },
          Header ? React.createElement(Header) : null,
          ...Array.from({ length: totalCount }, (_, index) =>
            React.createElement(
              React.Fragment,
              { key: index },
              itemContent(index),
            ),
          ),
          Footer ? React.createElement(Footer) : null,
        );
      },
    ),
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

  it("renders list markers while keeping sentence anchors", () => {
    render(
      <ReadingVirtualizedRenderer
        articleId="epub:book:list"
        title="List Chapter"
        sentenceCount={1}
        blocks={[
          {
            type: "paragraph",
            sentences: ["A nested ordered item."],
            list_kind: "ordered",
            list_level: 1,
            list_index: 3,
          },
        ]}
        trackerRef={{ current: null }}
        onWordClick={() => undefined}
        onImageClick={() => undefined}
      />,
    );

    const marker = screen.getByText("3.");
    const item = marker.closest("[data-list-kind='ordered']");
    if (!item) throw new Error("Expected ordered list item wrapper");
    expect(item).toHaveAttribute("data-list-level", "1");
    expect(item.querySelector("[data-sentence-idx='0']")).not.toBeNull();
    expect(item).toHaveClass("mb-1");
    expect(item.querySelector("[data-sentence-idx='0'] p")).toHaveClass("mb-1");
  });

  it("republishes the final visible anchor after resume settles without scrolling", () => {
    const tracker: ReadingTrackerRef = {
      setAnchor: vi.fn(),
      setProgressSuppressed: vi.fn(),
      flushProgress: vi.fn().mockResolvedValue(undefined),
      flushActivity: vi.fn().mockResolvedValue(undefined),
      onSentenceView: vi.fn(),
      recordInteraction: vi.fn(),
      onWordClick: vi.fn(),
      onInteraction: vi.fn(),
    };
    const trackerRef = { current: tracker };
    const onInitialPositionReady = vi.fn();

    render(
      <ReadingVirtualizedRenderer
        articleId="epub:book:110"
        title="Short Chapter"
        sentenceCount={2}
        blocks={[{ type: "paragraph", sentences: ["First.", "Final."] }]}
        initialSentenceIndex={1}
        trackerRef={trackerRef}
        onInitialPositionReady={onInitialPositionReady}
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
    Array.from(
      scroller.querySelectorAll<HTMLElement>("[data-sentence-idx]"),
    ).forEach((element, index) => {
      vi.spyOn(element, "getBoundingClientRect").mockReturnValue({
        top: 100 + index * 60,
        bottom: 140 + index * 60,
      } as DOMRect);
    });

    act(() => {
      virtuosoMock.rangeChanged?.({ startIndex: 0, endIndex: 0 });
      flushFrames();
    });
    expect(tracker.setAnchor).not.toHaveBeenCalled();
    expect(onInitialPositionReady).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(180);
      flushFrames();
    });

    expect(tracker.setProgressSuppressed).toHaveBeenCalledWith(false);
    expect(onInitialPositionReady).toHaveBeenCalledTimes(1);
    expect(tracker.setAnchor).toHaveBeenLastCalledWith({
      kind: "sentence",
      index: 1,
    });
  });
});
