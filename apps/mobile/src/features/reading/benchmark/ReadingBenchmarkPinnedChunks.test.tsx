import React from "react";
import { StyleSheet } from "react-native";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
} from "@testing-library/react-native/pure";

import type { CollocationStore } from "@lumoralingo/shared";
import type {
  NativeParagraphNode,
  NormalizedArticleNodes,
} from "../native/types";

const paragraphBlockMock = vi.hoisted(() => ({
  render: vi.fn(),
}));

vi.mock("expo-router", () => ({
  useNavigation: () => ({
    isFocused: () => true,
    addListener: () => () => {},
  }),
}));

vi.mock("../native/NativeParagraphBlock", async () => {
  const React = await import("react");

  return {
    NativeParagraphBlock: (props: any) => {
      paragraphBlockMock.render(props);
      return React.createElement(
        "Pressable",
        {
          testID: `mock-paragraph-${props.itemIndex}`,
          onPress: () => {
            props.onBenchmarkEvent?.({
              type: "tap",
              phase: "commit",
              sentenceIndex: props.node.sentenceStartIndex,
              lookupText: "focused learner",
              wordIndex: 1,
              tokenIndex: 1,
              durationMs: null,
              movePx: null,
              isDragging: false,
              isMomentum: false,
              sinceScrollEndMs: null,
              sinceMomentumEndMs: null,
            });
            props.onBenchmarkEvent?.({
              type: "lookup-handler-start",
              sentenceIndex: props.node.sentenceStartIndex,
              lookupText: "focused learner",
              handlerDurationMs: null,
              isDragging: false,
              isMomentum: false,
              sinceScrollEndMs: null,
              sinceMomentumEndMs: null,
            });
            props.onBenchmarkEvent?.({
              type: "lookup-handler-end",
              sentenceIndex: props.node.sentenceStartIndex,
              lookupText: "focused learner",
              handlerDurationMs: 1,
              isDragging: false,
              isMomentum: false,
              sinceScrollEndMs: null,
              sinceMomentumEndMs: null,
            });
          },
        },
        React.createElement(
          "View",
          null,
          React.createElement(
            "Text",
            null,
            props.lightweight ? "lightweight" : "rich",
          ),
          React.createElement("Text", null, props.node.sentences.join(" ")),
        ),
      );
    },
  };
});

let ReadingBenchmarkPinnedChunks: typeof import("./ReadingBenchmarkPinnedChunks").ReadingBenchmarkPinnedChunks;
let NativePinnedReadingRenderer: typeof import("../native/NativePinnedReadingRenderer").NativePinnedReadingRenderer;

const makeParagraph = (
  nodeId: string,
  sentenceStartIndex: number,
): NativeParagraphNode => ({
  kind: "paragraph",
  nodeId,
  blockIndex: sentenceStartIndex,
  sentences: [
    `The focused learner ${sentenceStartIndex} noticed the hidden phrase.`,
  ],
  sentenceStartIndex,
  sentenceEndIndex: sentenceStartIndex,
});

const normalized: NormalizedArticleNodes = {
  nodes: [
    {
      kind: "article-header",
      nodeId: "header",
      blockIndex: -1,
      title: "Pinned Test",
    },
    ...Array.from({ length: 8 }, (_, index) =>
      makeParagraph(`p${index}`, index),
    ),
  ],
  sentenceToNodeIndex: Object.fromEntries(
    Array.from({ length: 8 }, (_, index) => [index, index + 1]),
  ),
  totalSentenceCount: 8,
};

const longNormalized: NormalizedArticleNodes = {
  nodes: [
    {
      kind: "article-header",
      nodeId: "long-header",
      blockIndex: -1,
      title: "Long Pinned Test",
    },
    ...Array.from({ length: 14 }, (_, index) =>
      makeParagraph(`long-p${index}`, index),
    ),
  ],
  sentenceToNodeIndex: Object.fromEntries(
    Array.from({ length: 14 }, (_, index) => [index, index + 1]),
  ),
  totalSentenceCount: 14,
};

const collocationStore: CollocationStore = {
  getCollocations: () => [
    {
      text: "hidden phrase",
      start_word_idx: 6,
      end_word_idx: 7,
      difficulty: 1,
      reasoning: "fixture",
    },
  ],
  getSentencesSnapshot: (sentences) => sentences.join("|"),
  subscribeSentences: () => () => undefined,
};

const createData = () =>
  ({
    sourceId: "benchmark:test",
    corpusVariant: "unit",
    renderArticle: {
      studyWordSet: new Set(["focused"]),
      studyPhraseSet: new Set(["hidden phrase"]),
      unclearSentenceMap: {},
    },
    masteredLookupTexts: new Set(),
  }) as any;

const flushPinnedChunkScheduler = async () => {
  act(() => {
    vi.advanceTimersByTime(0);
    vi.advanceTimersByTime(230);
  });
  await act(async () => {
    await Promise.resolve();
  });
};

describe("ReadingBenchmarkPinnedChunks", () => {
  beforeAll(async () => {
    const module = await import("./ReadingBenchmarkPinnedChunks");
    ({ ReadingBenchmarkPinnedChunks } = module);
    ({ NativePinnedReadingRenderer } =
      await import("../native/NativePinnedReadingRenderer"));
  });

  afterEach(() => {
    paragraphBlockMock.render.mockClear();
    vi.useRealTimers();
  });

  it("renders mounted chunks as rich paragraphs immediately", () => {
    const events: unknown[] = [];

    render(
      <ReadingBenchmarkPinnedChunks
        captureId="rb-test"
        data={createData()}
        normalized={normalized}
        collocationStore={collocationStore}
        highlightSet={new Set(["learner"])}
        onBenchmarkEvent={(event) => events.push(event)}
      />,
    );

    expect(screen.getByTestId("pinned-reading-renderer")).toBeTruthy();
    expect(screen.getByTestId("pinned-chunk-0")).toBeTruthy();
    expect(paragraphBlockMock.render).toHaveBeenCalled();
    expect(
      paragraphBlockMock.render.mock.calls.every(
        ([props]) => props.lightweight === false,
      ),
    ).toBe(true);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "pinned-chunk-append", chunkIndex: 0 }),
    );
  });

  it("appends prepared chunks near the bottom", async () => {
    const events: any[] = [];
    vi.useFakeTimers();

    render(
      <NativePinnedReadingRenderer
        nodes={longNormalized.nodes}
        sentenceToNodeIndex={longNormalized.sentenceToNodeIndex}
        collocationStore={collocationStore}
        highlightSet={new Set()}
        onBenchmarkEvent={(event) => events.push(event)}
        maxParagraphsPerChunk={4}
        initialChunkCount={2}
      />,
    );

    const renderer = screen.getByTestId("pinned-reading-renderer");
    act(() => {
      fireEvent.scroll(renderer, {
        nativeEvent: {
          contentOffset: { y: 900 },
          contentSize: { height: 1500 },
          layoutMeasurement: { height: 600 },
        },
      });
    });

    await flushPinnedChunkScheduler();

    expect(events).toContainEqual(
      expect.objectContaining({ type: "pinned-chunk-append", chunkIndex: 2 }),
    );
  });

  it("defers downward chunk append until after the scroll task yields", async () => {
    const events: any[] = [];
    vi.useFakeTimers();

    render(
      <NativePinnedReadingRenderer
        nodes={longNormalized.nodes}
        sentenceToNodeIndex={longNormalized.sentenceToNodeIndex}
        collocationStore={collocationStore}
        highlightSet={new Set()}
        onBenchmarkEvent={(event) => events.push(event)}
        maxParagraphsPerChunk={4}
        initialChunkCount={2}
      />,
    );

    act(() => {
      fireEvent.scroll(screen.getByTestId("pinned-reading-renderer"), {
        nativeEvent: {
          contentOffset: { y: 900 },
          contentSize: { height: 1500 },
          layoutMeasurement: { height: 600 },
        },
      });
    });

    expect(events).not.toContainEqual(
      expect.objectContaining({ type: "pinned-chunk-append", chunkIndex: 2 }),
    );

    await flushPinnedChunkScheduler();

    expect(events).toContainEqual(
      expect.objectContaining({ type: "pinned-chunk-append", chunkIndex: 2 }),
    );
  });

  it("waits for a scheduled chunk to commit before queuing another", async () => {
    const events: any[] = [];
    vi.useFakeTimers();

    render(
      <NativePinnedReadingRenderer
        nodes={longNormalized.nodes}
        sentenceToNodeIndex={longNormalized.sentenceToNodeIndex}
        collocationStore={collocationStore}
        highlightSet={new Set()}
        onBenchmarkEvent={(event) => events.push(event)}
        maxParagraphsPerChunk={2}
        initialChunkCount={1}
      />,
    );

    const renderer = screen.getByTestId("pinned-reading-renderer");
    const fireNearBottomScroll = () => {
      fireEvent.scroll(renderer, {
        nativeEvent: {
          contentOffset: { y: 900 },
          contentSize: { height: 1500 },
          layoutMeasurement: { height: 600 },
        },
      });
    };

    act(() => {
      fireNearBottomScroll();
      vi.advanceTimersByTime(230);
      fireNearBottomScroll();
      vi.advanceTimersByTime(230);
      fireNearBottomScroll();
      vi.advanceTimersByTime(230);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(
      events
        .filter(
          (event) =>
            event.type === "pinned-chunk-append" && event.chunkIndex > 0,
        )
        .map((event) => event.chunkIndex),
    ).toEqual([1]);
    expect(screen.getByTestId("pinned-chunk-1")).toBeTruthy();
    expect(screen.queryByTestId("pinned-chunk-2")).toBeNull();
  });

  it("does not chain appends from scroll events with stale content height", async () => {
    const events: any[] = [];
    vi.useFakeTimers();

    render(
      <NativePinnedReadingRenderer
        nodes={longNormalized.nodes}
        sentenceToNodeIndex={longNormalized.sentenceToNodeIndex}
        collocationStore={collocationStore}
        highlightSet={new Set()}
        onBenchmarkEvent={(event) => events.push(event)}
        maxParagraphsPerChunk={4}
        initialChunkCount={2}
      />,
    );

    const renderer = screen.getByTestId("pinned-reading-renderer");
    act(() => {
      fireEvent(renderer, "layout", {
        nativeEvent: { layout: { height: 600 } },
      });
      fireEvent(renderer, "contentSizeChange", 360, 1500);
      fireEvent.scroll(renderer, {
        nativeEvent: {
          contentOffset: { y: 900 },
          contentSize: { height: 1500 },
          layoutMeasurement: { height: 600 },
        },
      });
    });

    await flushPinnedChunkScheduler();
    expect(events).toContainEqual(
      expect.objectContaining({ type: "pinned-chunk-append", chunkIndex: 2 }),
    );

    act(() => {
      fireEvent(renderer, "contentSizeChange", 360, 2500);
      fireEvent.scroll(renderer, {
        nativeEvent: {
          contentOffset: { y: 900 },
          contentSize: { height: 1500 },
          layoutMeasurement: { height: 600 },
        },
      });
    });

    await flushPinnedChunkScheduler();
    expect(events).not.toContainEqual(
      expect.objectContaining({ type: "pinned-chunk-append", chunkIndex: 3 }),
    );
  });

  it("starts a resumed reader at the target chunk without mounting previous context", () => {
    render(
      <NativePinnedReadingRenderer
        nodes={longNormalized.nodes}
        sentenceToNodeIndex={longNormalized.sentenceToNodeIndex}
        collocationStore={collocationStore}
        highlightSet={new Set()}
        maxParagraphsPerChunk={4}
        initialChunkCount={2}
        initialSentenceIndex={9}
      />,
    );

    expect(screen.queryByTestId("pinned-chunk-0")).toBeNull();
    expect(screen.queryByTestId("pinned-chunk-1")).toBeNull();
    expect(screen.getByTestId("pinned-chunk-2")).toBeTruthy();
    expect(screen.getByTestId("pinned-chunk-3")).toBeTruthy();
  });

  it("prepends the previous rich chunk only after upward scroll near the top", () => {
    render(
      <NativePinnedReadingRenderer
        nodes={longNormalized.nodes}
        sentenceToNodeIndex={longNormalized.sentenceToNodeIndex}
        collocationStore={collocationStore}
        highlightSet={new Set()}
        maxParagraphsPerChunk={4}
        initialChunkCount={2}
        initialSentenceIndex={9}
      />,
    );

    expect(screen.queryByTestId("pinned-chunk-1")).toBeNull();

    act(() => {
      fireEvent.scroll(screen.getByTestId("pinned-reading-renderer"), {
        nativeEvent: {
          contentOffset: { y: 96 },
          contentSize: { height: 1300 },
          layoutMeasurement: { height: 500 },
        },
      });
    });

    expect(screen.queryByTestId("pinned-chunk-1")).toBeNull();

    act(() => {
      fireEvent.scroll(screen.getByTestId("pinned-reading-renderer"), {
        nativeEvent: {
          contentOffset: { y: 0 },
          contentSize: { height: 1300 },
          layoutMeasurement: { height: 500 },
        },
      });
    });

    expect(screen.getByTestId("pinned-chunk-1")).toBeTruthy();
    expect(
      paragraphBlockMock.render.mock.calls.some(
        ([props]) => props.itemIndex === 5 && props.lightweight === false,
      ),
    ).toBe(true);
  });

  it("does not recursively append chunks from content-size changes at the top", () => {
    const events: any[] = [];

    render(
      <NativePinnedReadingRenderer
        nodes={longNormalized.nodes}
        sentenceToNodeIndex={longNormalized.sentenceToNodeIndex}
        collocationStore={collocationStore}
        highlightSet={new Set()}
        onBenchmarkEvent={(event) => events.push(event)}
        maxParagraphsPerChunk={4}
        initialChunkCount={2}
      />,
    );

    act(() => {
      fireEvent(screen.getByTestId("pinned-reading-renderer"), "layout", {
        nativeEvent: { layout: { height: 700 } },
      });
      fireEvent(
        screen.getByTestId("pinned-reading-renderer"),
        "contentSizeChange",
        360,
        1500,
      );
      fireEvent(
        screen.getByTestId("pinned-reading-renderer"),
        "contentSizeChange",
        360,
        2200,
      );
    });

    expect(events).not.toContainEqual(
      expect.objectContaining({ type: "pinned-chunk-append", chunkIndex: 2 }),
    );
  });

  it("reports visible ranges from absolute node layouts across chunk wrappers", () => {
    const ranges: any[] = [];

    render(
      <NativePinnedReadingRenderer
        nodes={longNormalized.nodes}
        sentenceToNodeIndex={longNormalized.sentenceToNodeIndex}
        collocationStore={collocationStore}
        highlightSet={new Set()}
        onViewableItemRangeChange={(range) => ranges.push(range)}
        maxParagraphsPerChunk={4}
        initialChunkCount={2}
      />,
    );

    act(() => {
      fireEvent(screen.getByTestId("pinned-chunk-1"), "layout", {
        nativeEvent: { layout: { y: 980, height: 420 } },
      });
      fireEvent(screen.getByTestId("pinned-node-5"), "layout", {
        nativeEvent: { layout: { y: 40, height: 120 } },
      });
      fireEvent.scroll(screen.getByTestId("pinned-reading-renderer"), {
        nativeEvent: {
          contentOffset: { y: 960 },
          contentSize: { height: 1800 },
          layoutMeasurement: { height: 320 },
        },
      });
    });

    expect(ranges).toContainEqual(
      expect.objectContaining({ firstIndex: 5, lastIndex: 5 }),
    );
  });

  it("emits tap and lookup delivery events from mounted paragraphs", () => {
    const events: any[] = [];

    render(
      <ReadingBenchmarkPinnedChunks
        captureId="rb-test"
        data={createData()}
        normalized={normalized}
        collocationStore={collocationStore}
        highlightSet={new Set()}
        onBenchmarkEvent={(event) => events.push(event)}
      />,
    );

    fireEvent.press(screen.getByTestId("mock-paragraph-1"));

    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "tap", phase: "commit" }),
        expect.objectContaining({ type: "lookup-handler-start" }),
        expect.objectContaining({ type: "lookup-handler-end" }),
      ]),
    );
  });

  it("pre-appends through the target chunk before a jump", () => {
    const events: any[] = [];
    const ref = React.createRef<any>();

    render(
      <ReadingBenchmarkPinnedChunks
        ref={ref}
        captureId="rb-test"
        data={createData()}
        normalized={normalized}
        collocationStore={collocationStore}
        highlightSet={new Set()}
        onBenchmarkEvent={(event) => events.push(event)}
      />,
    );

    act(() => {
      ref.current?.jumpToSentence(7, { animated: false, align: "center" });
    });

    expect(events).toContainEqual(
      expect.objectContaining({ type: "pinned-chunk-append", chunkIndex: 1 }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({ type: "jump", phase: "requested" }),
    );
  });

  it("waits for absolute geometry and content growth before settling a jump into an unloaded chunk", () => {
    const events: any[] = [];
    const onSettled = vi.fn();
    const ref = React.createRef<any>();

    render(
      <NativePinnedReadingRenderer
        ref={ref}
        nodes={longNormalized.nodes}
        sentenceToNodeIndex={longNormalized.sentenceToNodeIndex}
        collocationStore={collocationStore}
        highlightSet={new Set()}
        onBenchmarkEvent={(event) => events.push(event)}
        maxParagraphsPerChunk={4}
        initialChunkCount={1}
      />,
    );

    act(() => {
      fireEvent(screen.getByTestId("pinned-reading-renderer"), "layout", {
        nativeEvent: { layout: { height: 400 } },
      });
      fireEvent(
        screen.getByTestId("pinned-reading-renderer"),
        "contentSizeChange",
        360,
        600,
      );
      ref.current?.jumpToSentence(12, {
        animated: false,
        align: "center",
        onSettled,
      });
    });

    const targetParagraphProps = [...paragraphBlockMock.render.mock.calls]
      .reverse()
      .find(([props]) => props.itemIndex === 13)?.[0];
    expect(targetParagraphProps).toBeDefined();

    act(() => {
      targetParagraphProps.onSentenceLayout(12, 24, 20);
    });

    expect(events).not.toContainEqual(
      expect.objectContaining({
        type: "jump",
        phase: "fine",
        sentenceIndex: 12,
      }),
    );
    expect(onSettled).not.toHaveBeenCalled();

    act(() => {
      fireEvent(screen.getByTestId("pinned-node-13"), "layout", {
        nativeEvent: { layout: { y: 120, height: 100 } },
      });
    });

    expect(onSettled).not.toHaveBeenCalled();

    act(() => {
      fireEvent(screen.getByTestId("pinned-chunk-3"), "layout", {
        nativeEvent: { layout: { y: 1600, height: 300 } },
      });
    });

    expect(events).not.toContainEqual(
      expect.objectContaining({
        type: "jump",
        phase: "fine",
        sentenceIndex: 12,
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "jump",
        phase: "coarse",
        sentenceIndex: 12,
        offsetY: 200,
      }),
    );
    expect(onSettled).not.toHaveBeenCalled();

    act(() => {
      fireEvent(
        screen.getByTestId("pinned-reading-renderer"),
        "contentSizeChange",
        360,
        1800,
      );
    });

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "jump",
        phase: "fine",
        sentenceIndex: 12,
        offsetY: 1400,
      }),
    );
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it("keeps the usual bottom clearance until the continuation is mounted", () => {
    render(
      <NativePinnedReadingRenderer
        nodes={normalized.nodes}
        sentenceToNodeIndex={normalized.sentenceToNodeIndex}
        collocationStore={collocationStore}
        highlightSet={new Set()}
        maxParagraphsPerChunk={4}
        initialChunkCount={1}
        nextSection={{ sourceId: "epub:book:1", title: "Next Chapter" }}
        onNavigateToSection={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("reading-next-section-trigger")).toBeNull();
    expect(
      StyleSheet.flatten(
        screen.getByTestId("pinned-reading-renderer").props
          .contentContainerStyle,
      ).paddingBottom,
    ).toBe(72);
  });

  it("navigates from the final pinned chunk without appending prose nodes", () => {
    const onNavigateToSection = vi.fn();
    render(
      <NativePinnedReadingRenderer
        nodes={normalized.nodes}
        sentenceToNodeIndex={normalized.sentenceToNodeIndex}
        collocationStore={collocationStore}
        highlightSet={new Set()}
        maxParagraphsPerChunk={4}
        initialChunkCount={10}
        nextSection={{ sourceId: "epub:book:1", title: "Next Chapter" }}
        onNavigateToSection={onNavigateToSection}
      />,
    );

    expect(screen.queryByText("Pull up to continue")).toBeNull();
    expect(screen.getByText("↑")).toBeTruthy();
    expect(screen.getByTestId("pinned-chunk-0")).toBeTruthy();
    expect(
      StyleSheet.flatten(
        screen.getByTestId("pinned-reading-renderer").props
          .contentContainerStyle,
      ).paddingBottom,
    ).toBe(24);

    fireEvent.press(screen.getByTestId("reading-next-section-trigger"));

    expect(onNavigateToSection).toHaveBeenCalledWith("epub:book:1");
  });
});
