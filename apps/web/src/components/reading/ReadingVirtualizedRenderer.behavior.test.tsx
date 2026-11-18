import { createRef, type ComponentType, type ReactNode } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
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
  initialTopMostItemIndex?: number | { index: number; align: string };
}

const virtuosoMock = vi.hoisted(() => ({
  rangeChanged: null as ((range: ListRange) => void) | null,
  initialPosition: undefined as MockVirtuosoProps["initialTopMostItemIndex"],
}));

vi.mock("react-virtuoso", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  return {
    Virtuoso: React.forwardRef<VirtuosoHandle, MockVirtuosoProps>(
      function MockVirtuoso(props, ref) {
        virtuosoMock.initialPosition = props.initialTopMostItemIndex;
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

import ReadingVirtualizedRenderer, {
  type ReadingVirtualizedRendererHandle,
} from "./ReadingVirtualizedRenderer";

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

  it("renders source heading alignment and unique sentence anchors with Review help", () => {
    const select = vi.fn();
    const { container } = render(
      <ReadingVirtualizedRenderer
        articleId="epub:book:typography"
        title="Source typography"
        sentenceCount={4}
        selectedHelpSentenceIndex={1}
        onSentenceSelect={select}
        blocks={[
          { type: "heading", text: "I", text_align: "center" },
          {
            type: "paragraph",
            sentences: ["One.", "Two.", "Three.", "Four."],
            first_line_indent_em: 2,
            text_align: "justify",
          },
        ]}
        onWordClick={() => undefined}
        onImageClick={() => undefined}
      />,
    );
    expect(screen.getByText("I").style.textAlign).toBe("center");
    const first = container.querySelector<HTMLElement>(
      '[data-sentence-idx="0"]',
    )!.parentElement!;
    const next = container.querySelector<HTMLElement>(
      '[data-sentence-idx="3"]',
    )!.parentElement!;
    expect(first.style.textIndent).toContain("2em");
    expect(first.style.textAlign).toBe("justify");
    expect(["0", "0px"]).toContain(
      container.querySelector<HTMLElement>('[data-sentence-idx="1"]')!.style
        .textIndent,
    );
    expect(["0", "0px"]).toContain(next.style.textIndent);
    expect(container.querySelectorAll("[data-sentence-idx]")).toHaveLength(4);
    expect(container.querySelector("[data-sentence-idx] p")).toBeNull();
    expect(first).toHaveClass("!mb-0");
    expect(next).not.toHaveClass("!mb-0");
    fireEvent.click(screen.getByRole("button", { name: "Sentence help" }));
    expect(select).toHaveBeenCalledWith("Two.", 1, true);
  });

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
    expect(item.querySelector("[data-sentence-idx='0'] p")).toBeNull();
  });

  it("does not open lookup when clicking Han text", () => {
    const onWordClick = vi.fn();

    render(
      <ReadingVirtualizedRenderer
        articleId="epub:book:han"
        title="Han Chapter"
        sentenceCount={1}
        blocks={[{ type: "paragraph", sentences: ["甲，乙丙，丁"] }]}
        trackerRef={{ current: null }}
        onWordClick={onWordClick}
        onImageClick={() => undefined}
      />,
    );

    fireEvent.click(screen.getByText("乙丙"));

    expect(onWordClick).not.toHaveBeenCalled();
  });

  it("queries only the Latin run when it is adjacent to Han text", () => {
    const text = "使用ChatGPT生成";
    const onWordClick = vi.fn();

    render(
      <ReadingVirtualizedRenderer
        articleId="epub:book:mixed-script"
        title="Mixed Script Chapter"
        sentenceCount={1}
        blocks={[{ type: "paragraph", sentences: [text] }]}
        trackerRef={{ current: null }}
        onWordClick={onWordClick}
        onImageClick={() => undefined}
      />,
    );

    fireEvent.click(screen.getByText("ChatGPT"));

    expect(onWordClick).toHaveBeenCalledWith("chatgpt", text, undefined, 0);
  });

  it("queries only visible highlights in highlighted lookup scope", () => {
    const text = "This opaque rule was a big deal.";
    const onWordClick = vi.fn();

    render(
      <ReadingVirtualizedRenderer
        articleId="epub:book:review"
        title="Review Chapter"
        sentenceCount={1}
        blocks={[{ type: "paragraph", sentences: [text] }]}
        studyWordSet={new Set(["opaque"])}
        getCollocations={() => [
          {
            text: "big deal",
            key_word: "deal",
            start_word_idx: 5,
            end_word_idx: 6,
          },
        ]}
        interactiveLookupScope="highlighted"
        trackerRef={{ current: null }}
        onWordClick={onWordClick}
        onImageClick={() => undefined}
      />,
    );

    fireEvent.click(screen.getByText("This"));
    expect(onWordClick).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("opaque"));
    fireEvent.click(screen.getByText("big deal"));

    expect(onWordClick).toHaveBeenNthCalledWith(
      1,
      "opaque",
      text,
      undefined,
      0,
    );
    expect(onWordClick).toHaveBeenNthCalledWith(2, "big deal", text, "deal", 0);
  });

  it("queries only the Latin word inside a studied mixed-script phrase", () => {
    const text = "使用 ChatGPT 生成";
    const onWordClick = vi.fn();
    const { container } = render(
      <ReadingVirtualizedRenderer
        articleId="epub:book:mixed-study-phrase"
        title="Mixed Study Phrase Chapter"
        sentenceCount={1}
        blocks={[{ type: "paragraph", sentences: [text] }]}
        studyPhraseSet={new Set(["使用 ChatGPT 生成"])}
        trackerRef={{ current: null }}
        onWordClick={onWordClick}
        onImageClick={() => undefined}
      />,
    );

    const phrase = container.querySelector("[data-study-phrase='true']");
    expect(phrase).not.toHaveAttribute("data-word");
    expect(phrase).not.toHaveClass("cursor-pointer");

    fireEvent.click(screen.getByText("使用"));
    expect(onWordClick).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("ChatGPT"));
    expect(onWordClick).toHaveBeenCalledWith("chatgpt", text, undefined, 0);
  });

  it("keeps a mixed-script collocation highlight while only Latin is clickable", () => {
    const text = "中文 ChatGPT";
    const onWordClick = vi.fn();
    const { container } = render(
      <ReadingVirtualizedRenderer
        articleId="epub:book:mixed-collocation"
        title="Mixed Collocation Chapter"
        sentenceCount={1}
        blocks={[{ type: "paragraph", sentences: [text] }]}
        getCollocations={() => [
          {
            text,
            key_word: "ChatGPT",
            start_word_idx: 0,
            end_word_idx: 1,
          },
        ]}
        trackerRef={{ current: null }}
        onWordClick={onWordClick}
        onImageClick={() => undefined}
      />,
    );

    const collocation = container.querySelector("[data-collocation='true']");
    expect(collocation).not.toHaveAttribute("data-word");
    expect(collocation).not.toHaveClass("cursor-pointer");

    fireEvent.click(screen.getByText("中文"));
    expect(onWordClick).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("ChatGPT"));
    expect(onWordClick).toHaveBeenCalledWith("chatgpt", text, "ChatGPT", 0);
  });

  it("keeps punctuation inside a pure-Latin collocation lookup", () => {
    const text = "rock & roll";
    const onWordClick = vi.fn();
    const { container } = render(
      <ReadingVirtualizedRenderer
        articleId="epub:book:punctuated-collocation"
        title="Punctuated Collocation Chapter"
        sentenceCount={1}
        blocks={[{ type: "paragraph", sentences: [text] }]}
        getCollocations={() => [
          {
            text,
            key_word: "roll",
            start_word_idx: 0,
            end_word_idx: 1,
          },
        ]}
        trackerRef={{ current: null }}
        onWordClick={onWordClick}
        onImageClick={() => undefined}
      />,
    );

    fireEvent.click(container.querySelector("[data-collocation='true']")!);

    expect(onWordClick).toHaveBeenCalledWith("rock & roll", text, "roll", 0);
  });

  it("resolves a mixed-script Latin target through rich inline markup", () => {
    const text = "使用ChatGPT生成";
    const onWordClick = vi.fn();
    const onSentenceClick = vi.fn();
    render(
      <ReadingVirtualizedRenderer
        articleId="epub:book:rich-mixed-script"
        title="Rich Mixed Script Chapter"
        sentenceCount={1}
        blocks={[
          {
            type: "paragraph",
            text,
            sentences: [text],
            sentence_spans: [{ start: 0, end: text.length }],
            inline_spans: [{ kind: "strong", start: 2, end: 9 }],
          },
        ]}
        unclearSentenceMap={{
          0: { sentence_index: 0, unclear_choice: "vocabulary" },
        }}
        trackerRef={{ current: null }}
        onWordClick={onWordClick}
        onSentenceClick={onSentenceClick}
        onImageClick={() => undefined}
      />,
    );

    const formattedTarget = screen.getByText("ChatGPT");
    expect(formattedTarget.tagName).toBe("STRONG");
    fireEvent.click(formattedTarget);

    expect(onWordClick).toHaveBeenCalledWith("chatgpt", text, undefined, 0);
    expect(onSentenceClick).not.toHaveBeenCalled();
  });

  it.each(["wheel", "touch", "keyboard", "scrollbar", "jump", "top"])(
    "preserves the restored bookmark until intentional %s navigation",
    (navigation) => {
      const reader = createRef<ReadingVirtualizedRendererHandle>();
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
          ref={reader}
          articleId="epub:book:110"
          title="Restored Chapter"
          sentenceCount={2}
          blocks={[{ type: "paragraph", sentences: ["First.", "Final."] }]}
          initialSentenceIndex={1}
          trackerRef={trackerRef}
          onInitialPositionReady={onInitialPositionReady}
          onWordClick={() => undefined}
          onImageClick={() => undefined}
        />,
      );

      expect(virtuosoMock.initialPosition).toEqual({
        index: 0,
        align: "center",
      });
      const scroller = screen.getByTestId("virtuoso-scroller");
      Object.defineProperties(scroller, {
        scrollTop: { configurable: true, value: 0 },
        scrollHeight: { configurable: true, value: 1000 },
        clientHeight: { configurable: true, value: 600 },
        clientWidth: { configurable: true, value: 580 },
        clientLeft: { configurable: true, value: 0 },
      });
      vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue({
        top: 0,
        bottom: 600,
        left: 0,
        right: 600,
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
      // Centered restoration can expose an earlier sentence. Neither settling,
      // later virtual-list layout, nor a plain programmatic scroll is navigation.
      act(() => {
        virtuosoMock.rangeChanged?.({ startIndex: 0, endIndex: 0 });
        fireEvent.scroll(scroller);
        flushFrames();
      });
      expect(tracker.setAnchor).not.toHaveBeenCalled();

      act(() => {
        if (navigation === "wheel") fireEvent.wheel(scroller, { deltaY: -100 });
        if (navigation === "touch") fireEvent.touchMove(scroller);
        if (navigation === "keyboard")
          fireEvent.keyDown(scroller, { key: "PageUp" });
        if (navigation === "scrollbar")
          fireEvent.pointerDown(scroller, { button: 0, clientX: 590 });
        if (navigation === "jump")
          reader.current?.scrollToSentence(0, "start", "auto");
        if (navigation === "top") reader.current?.scrollToTop();
        fireEvent.scroll(scroller);
        flushFrames();
      });
      // A deliberate backward move is valid; do not mask this bug with max(index).
      expect(tracker.setAnchor).toHaveBeenLastCalledWith({
        kind: "sentence",
        index: 0,
      });
    },
  );
});
