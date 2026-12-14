import React from "react";
import { Platform, StyleSheet, Text } from "react-native";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react-native/pure";
import { afterEach, describe, expect, it, vi } from "vitest";

const flatListHarness = vi.hoisted(() => {
  let latestProps: any;
  let renderCount = 0;
  const positionAtIndex = vi.fn((index: number) => index * 240);
  const api = {
    scrollToIndex: vi.fn(),
    scrollToOffset: vi.fn(),
    getState: vi.fn(() => ({
      positionAtIndex,
    })),
  };

  return {
    api,
    positionAtIndex,
    getLatestProps: () => latestProps,
    getRenderCount: () => renderCount,
    recordRender: () => {
      renderCount += 1;
    },
    resetRenderCount: () => {
      renderCount = 0;
    },
    setLatestProps: (props: any) => {
      latestProps = props;
    },
  };
});

const { api: legendListApi, positionAtIndex } = flatListHarness;
const latestFlatListProps = () => flatListHarness.getLatestProps();

const performanceMarkMocks = vi.hoisted(() => ({
  markMobilePerformance: vi.fn(),
  measureMobilePerformance: vi.fn(),
}));

vi.mock("expo-router", () => ({
  useNavigation: () => ({
    isFocused: () => true,
    addListener: () => () => {},
  }),
}));

vi.mock("../../../utils/mobilePerformanceMarks", () => performanceMarkMocks);

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  const React = await import("react");

  const FlatList = React.forwardRef<any, any>((props, ref) => {
    flatListHarness.recordRender();
    flatListHarness.setLatestProps(props);
    React.useImperativeHandle(ref, () => legendListApi);

    const footer = props.ListFooterComponent
      ? React.isValidElement(props.ListFooterComponent)
        ? props.ListFooterComponent
        : React.createElement(props.ListFooterComponent)
      : null;

    return React.createElement(
      actual.View,
      { testID: "reading-list" },
      (props.data || []).map((item: any, index: number) => {
        const child = props.renderItem({ item, index });
        return React.createElement(
          React.Fragment,
          { key: item.nodeId || index },
          child,
        );
      }),
      footer,
    );
  });

  return {
    ...actual,
    FlatList,
    Platform: { ...actual.Platform, OS: "ios" },
  };
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  flatListHarness.resetRenderCount();
  positionAtIndex.mockReset();
  positionAtIndex.mockImplementation((index: number) => index * 240);
});

import {
  getBoundedReadingRetentionRange,
  NativeReadingRenderer,
  type NativeReadingRendererHandle,
  type NativeReadingReviewPosition,
} from "./NativeReadingRenderer";
import type { NativeReadingNode } from "./types";

const renderTree = (element: React.ReactElement) => {
  return render(element);
};

const focusUnderlines = () =>
  screen.queryAllByTestId("collocation-underlines-0", {
    includeHiddenElements: true,
  });

const fireSentenceLayout = (
  testID: string,
  layout: { y: number; height?: number },
) => {
  fireEvent(screen.getByTestId(testID), "layout", {
    nativeEvent: { layout },
  });
};

const nodes: NativeReadingNode[] = [
  {
    kind: "heading",
    nodeId: "heading:0",
    blockIndex: 0,
    text: "Heading",
    level: 2,
  },
  {
    kind: "paragraph",
    nodeId: "paragraph:1",
    blockIndex: 1,
    sentenceStartIndex: 0,
    sentenceEndIndex: 1,
    sentences: ["Focus on clarity.", "Big deal thinking matters."],
  },
];

describe("NativeReadingRenderer", () => {
  it("skips article rerenders when parent state changes with stable props", () => {
    const sentenceToNodeIndex = { 0: 1, 1: 1 };
    const getCollocations = () => [];
    const nextSection = { title: "Next section", sourceId: "next" };
    const Harness = ({ tick }: { tick: number }) => (
      <>
        <Text>{tick}</Text>
        <NativeReadingRenderer
          nodes={nodes}
          sentenceToNodeIndex={sentenceToNodeIndex}
          getCollocations={getCollocations}
          nextSection={nextSection}
        />
      </>
    );

    const view = renderTree(<Harness tick={0} />);
    const initialRenderCount = flatListHarness.getRenderCount();

    view.rerender(<Harness tick={1} />);

    expect(flatListHarness.getRenderCount()).toBe(initialRenderCount);
  });

  it("derives a bounded retained item range behind the current scroll direction", () => {
    expect(
      getBoundedReadingRetentionRange({
        firstIndex: 15,
        lastIndex: 17,
        direction: "down",
        nodeCount: 50,
        retainedBehindCount: 12,
        preparedAheadCount: 6,
      }),
    ).toEqual({ firstIndex: 3, lastIndex: 23 });

    expect(
      getBoundedReadingRetentionRange({
        firstIndex: 15,
        lastIndex: 17,
        direction: "up",
        nodeCount: 50,
        retainedBehindCount: 12,
        preparedAheadCount: 6,
      }),
    ).toEqual({ firstIndex: 9, lastIndex: 29 });
  });

  it("renders article headers as part of the scrollable list", () => {
    renderTree(
      <NativeReadingRenderer
        nodes={[
          {
            kind: "article-header",
            nodeId: "article-header",
            blockIndex: -1,
            title: "Reading Title",
            metaLine: "demo.epub · 3 sentences",
          } as any,
          ...nodes,
        ]}
        sentenceToNodeIndex={{ 0: 2, 1: 2 }}
        getCollocations={() => []}
      />,
    );

    expect(latestFlatListProps().data[0]).toMatchObject({
      kind: "article-header",
      title: "Reading Title",
    });
    expect(screen.getAllByText("Reading Title")).toHaveLength(1);
    expect(screen.getAllByText("demo.epub · 3 sentences")).toHaveLength(1);
  });

  it("renders normalized nodes through LegendList and exposes visible sentence changes", () => {
    const onVisibleSentenceChange = vi.fn();

    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    expect(latestFlatListProps().data).toEqual(nodes);

    act(() => {
      latestFlatListProps().onViewableItemsChanged?.({
        viewableItems: [{ index: 1, item: nodes[1] }],
      });
    });

    expect(onVisibleSentenceChange).toHaveBeenCalledWith(0);
  });

  it("emits performance marks around scroll activity", () => {
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    act(() => {
      latestFlatListProps().onScrollBeginDrag?.();
      latestFlatListProps().onMomentumScrollEnd?.();
    });

    expect(performanceMarkMocks.markMobilePerformance).toHaveBeenCalledWith(
      "reading:scroll:start",
    );
    expect(performanceMarkMocks.markMobilePerformance).toHaveBeenCalledWith(
      "reading:scroll:end",
    );
    expect(performanceMarkMocks.measureMobilePerformance).toHaveBeenCalledWith(
      "reading:scroll:active",
      "reading:scroll:start",
      "reading:scroll:end",
    );
  });

  it("emits performance marks around committed lookup taps", async () => {
    vi.useFakeTimers();
    try {
      renderTree(
        <NativeReadingRenderer
          nodes={nodes}
          sentenceToNodeIndex={{ 0: 1, 1: 1 }}
          getCollocations={() => []}
          onWordPress={vi.fn()}
        />,
      );
      const token = screen.getByTestId("token-0-focus");
      const pressEvent = {
        stopPropagation: vi.fn(),
        nativeEvent: { pageX: 10, pageY: 20 },
      };

      await act(async () => {
        fireEvent(token, "pressIn", pressEvent);
        fireEvent(token, "pressOut", pressEvent);
        vi.runOnlyPendingTimers();
      });

      expect(performanceMarkMocks.markMobilePerformance).toHaveBeenCalledWith(
        "reading:lookup:start",
      );
      expect(performanceMarkMocks.markMobilePerformance).toHaveBeenCalledWith(
        "reading:lookup:end",
      );
      expect(
        performanceMarkMocks.measureMobilePerformance,
      ).toHaveBeenCalledWith(
        "reading:lookup:latency",
        "reading:lookup:start",
        "reading:lookup:end",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("hydrates only the viewable item offset when viewability changes", () => {
    const manyNodes: NativeReadingNode[] = Array.from(
      { length: 24 },
      (_, index) => ({
        kind: "paragraph",
        nodeId: `paragraph:${index}`,
        blockIndex: index,
        sentenceStartIndex: index,
        sentenceEndIndex: index,
        sentences: [`Sentence ${index}.`],
      }),
    );
    const sentenceToNodeIndex = Object.fromEntries(
      manyNodes.map((node, index) => [
        String(node.kind === "paragraph" ? node.sentenceStartIndex : index),
        index,
      ]),
    );
    const onVisibleSentenceChange = vi.fn();

    positionAtIndex.mockClear();
    renderTree(
      <NativeReadingRenderer
        nodes={manyNodes}
        sentenceToNodeIndex={sentenceToNodeIndex}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    act(() => {
      latestFlatListProps().onViewableItemsChanged?.({
        viewableItems: [{ index: 10, item: manyNodes[10] }],
      });
    });

    expect(onVisibleSentenceChange).toHaveBeenCalledWith(10);
    expect(positionAtIndex).toHaveBeenCalledTimes(1);
    expect(positionAtIndex).toHaveBeenCalledWith(10);
  });

  it("hydrates a paragraph item offset once for multiple sentence layouts", () => {
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    positionAtIndex.mockClear();
    act(() => {
      fireSentenceLayout("sentence-0", { y: 0 });
      fireSentenceLayout("sentence-1", { y: 88, height: 34 });
    });

    expect(positionAtIndex).toHaveBeenCalledTimes(1);
    expect(positionAtIndex).toHaveBeenCalledWith(1);
  });

  it("refreshes viewable item offsets after rich sentence layout changes", () => {
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    act(() => {
      fireSentenceLayout("sentence-0", { y: 0 });
    });
    expect(positionAtIndex).toHaveBeenCalledWith(1);

    positionAtIndex.mockClear();
    act(() => {
      latestFlatListProps().onViewableItemsChanged?.({
        viewableItems: [{ index: 1, item: nodes[1] }],
      });
    });

    expect(positionAtIndex).toHaveBeenCalledTimes(1);
    expect(positionAtIndex).toHaveBeenCalledWith(1);
  });

  it("uses conservative FlatList settings for dynamic prose cells", () => {
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    expect(latestFlatListProps().removeClippedSubviews).toBe(false);
    expect(latestFlatListProps().initialNumToRender).toBe(1);
    expect(latestFlatListProps().maxToRenderPerBatch).toBe(1);
    expect(latestFlatListProps().updateCellsBatchingPeriod).toBe(100);
    expect(latestFlatListProps().windowSize).toBe(5);
    expect(latestFlatListProps().getItemLayout).toBeUndefined();
  });

  it("keys heterogeneous reading cells by stable node id", () => {
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    expect(latestFlatListProps().keyExtractor(nodes[0])).toBe("heading:0");
    expect(latestFlatListProps().keyExtractor(nodes[1])).toBe("paragraph:1");
  });

  it("keeps legacy getCollocations in extraData only when no collocation store is provided", () => {
    const getCollocations = vi.fn(() => []);

    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={getCollocations}
      />,
    );

    expect(latestFlatListProps().extraData.legacyGetCollocations).toBe(
      getCollocations,
    );
  });

  it("keeps batch-backed collocation versions out of LegendList extraData", () => {
    const getCollocations = vi.fn(() => []);
    const collocationStore = {
      getCollocations,
      getSentencesSnapshot: () => "",
      subscribeSentences: () => () => {},
    };

    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        collocationStore={collocationStore}
        collocationVersion={3}
        getCollocations={getCollocations}
      />,
    );

    expect(latestFlatListProps().extraData.collocationStore).toBe(
      collocationStore,
    );
    expect(
      latestFlatListProps().extraData.legacyGetCollocations,
    ).toBeUndefined();
    expect(
      latestFlatListProps().extraData.legacyCollocationVersion,
    ).toBeUndefined();
  });

  it("defers mounted paragraph collocation updates while scroll is active", () => {
    vi.useFakeTimers();
    const listeners = new Set<() => void>();
    let published = false;
    const collocationStore = {
      getCollocations: () =>
        published
          ? [
              {
                text: "focus helps",
                start_word_idx: 0,
                end_word_idx: 1,
              },
            ]
          : [],
      getSentencesSnapshot: () => (published ? "published" : "pending"),
      subscribeSentences: (_sentences: string[], listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };

    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        collocationStore={collocationStore}
        criticalSentenceRange={{ startIndex: 0, endIndex: 1 }}
      />,
    );
    expect(screen.getAllByTestId("token-0-focus").length).toBeGreaterThan(0);

    try {
      act(() => {
        latestFlatListProps().onScrollBeginDrag?.();
        published = true;
        listeners.forEach((listener) => listener());
      });

      expect(focusUnderlines()).toHaveLength(0);

      act(() => {
        latestFlatListProps().onMomentumScrollEnd?.();
      });

      expect(focusUnderlines()).toHaveLength(0);

      act(() => {
        vi.runOnlyPendingTimers();
      });

      expect(focusUnderlines()).not.toHaveLength(0);
      // The overlay is the only visible stroke; the tappable box keeps its inset.
      expect(
        StyleSheet.flatten(screen.getByText("Focus").props.style),
      ).toMatchObject({
        borderBottomColor: "transparent",
        borderBottomWidth: 1.5,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps collocation hydration behind the restore layout lock", () => {
    const listeners = new Set<() => void>();
    let published = false;
    const collocationStore = {
      getCollocations: () =>
        published
          ? [
              {
                text: "focus helps",
                start_word_idx: 0,
                end_word_idx: 1,
              },
            ]
          : [],
      getSentencesSnapshot: () => (published ? "published" : "pending"),
      subscribeSentences: (_sentences: string[], listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const renderReader = (
      restoreLayoutLockRange: {
        startIndex: number;
        endIndex: number;
      } | null,
    ) => (
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        collocationStore={collocationStore}
        restoreLayoutLockRange={restoreLayoutLockRange}
      />
    );
    const tree = renderTree(renderReader({ startIndex: 0, endIndex: 1 }));
    act(() => {
      published = true;
      listeners.forEach((listener) => listener());
    });
    expect(focusUnderlines()).toHaveLength(0);

    act(() => {
      tree.rerender(renderReader(null));
    });
    expect(focusUnderlines()).not.toHaveLength(0);
  });

  it("keeps newly rendered unmeasured paragraphs tokenized during active scroll", () => {
    const tree = renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    expect(screen.queryAllByTestId("token-0-focus")).not.toHaveLength(0);

    act(() => {
      latestFlatListProps().onScrollBeginDrag?.();
    });
    act(() => {
      tree.rerender(
        <NativeReadingRenderer
          nodes={nodes}
          sentenceToNodeIndex={{ 0: 1, 1: 1 }}
          getCollocations={() => []}
        />,
      );
    });

    expect(screen.queryAllByTestId("token-0-focus")).not.toHaveLength(0);
  });

  it("keeps retained rows rich while far measured rows can stay lightweight during active scroll", () => {
    const manyNodes: NativeReadingNode[] = Array.from(
      { length: 25 },
      (_, index) => ({
        kind: "paragraph",
        nodeId: `paragraph:${index}`,
        blockIndex: index,
        sentenceStartIndex: index,
        sentenceEndIndex: index,
        sentences: [`Focus sentence ${index}.`],
      }),
    );
    const sentenceToNodeIndex = Object.fromEntries(
      manyNodes.map((_node, index) => [String(index), index]),
    );

    const tree = renderTree(
      <NativeReadingRenderer
        nodes={manyNodes}
        sentenceToNodeIndex={sentenceToNodeIndex}
        getCollocations={() => []}
      />,
    );

    const measureCell = (index: number) => {
      const cell = latestFlatListProps().CellRendererComponent({
        children: null,
        index,
        onLayout: vi.fn(),
        style: null,
      });
      cell.props.onLayout({
        nativeEvent: { layout: { y: index * 260, height: 120 } },
      });
    };

    act(() => {
      latestFlatListProps().onLayout?.({
        nativeEvent: { layout: { height: 300 } },
      });
      latestFlatListProps().onScroll?.({
        nativeEvent: {
          contentOffset: { y: 1000 },
          contentSize: { height: 7000 },
          layoutMeasurement: { height: 300 },
        },
      });
      measureCell(0);
      measureCell(24);
      latestFlatListProps().onViewableItemsChanged?.({
        viewableItems: [{ index: 12, item: manyNodes[12] }],
      });
      latestFlatListProps().onScrollBeginDrag?.();
    });

    act(() => {
      tree.rerender(
        <NativeReadingRenderer
          nodes={manyNodes}
          sentenceToNodeIndex={sentenceToNodeIndex}
          getCollocations={() => []}
        />,
      );
    });

    expect(screen.queryAllByTestId("token-0-focus")).not.toHaveLength(0);
    expect(screen.queryAllByTestId("token-24-focus")).toHaveLength(0);
  });

  it("keeps prose clipping disabled so dynamic heights stay stable", () => {
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    expect(latestFlatListProps().removeClippedSubviews).toBe(false);
  });

  it("limits article-review lookup to visible highlights", () => {
    const text = "This opaque rule was a big deal.";
    const onWordPress = vi.fn();
    const paragraphNodes: NativeReadingNode[] = [
      {
        kind: "paragraph",
        nodeId: "paragraph:review",
        blockIndex: 0,
        sentenceStartIndex: 0,
        sentenceEndIndex: 0,
        sentences: [text],
      },
    ];

    renderTree(
      <NativeReadingRenderer
        nodes={paragraphNodes}
        sentenceToNodeIndex={{ 0: 0 }}
        richSentenceWindow={{ centerIndex: 0, before: 0, after: 0 }}
        interactiveSentenceIndex={0}
        interactiveLookupScope="highlighted"
        studyWordSet={new Set(["opaque"])}
        getCollocations={() => [
          {
            text: "big deal",
            key_word: "deal",
            start_word_idx: 5,
            end_word_idx: 6,
          },
        ]}
        onWordPress={onWordPress}
      />,
    );

    expect(screen.queryByTestId("token-0-this")).toBeNull();
    fireEvent.press(screen.getByText("This"));
    expect(onWordPress).not.toHaveBeenCalled();

    fireEvent.press(screen.getByTestId("token-0-opaque"));
    fireEvent.press(screen.getAllByTestId("token-0-big deal")[0]);

    expect(onWordPress).toHaveBeenNthCalledWith(
      1,
      "opaque",
      text,
      0,
      undefined,
    );
    expect(onWordPress).toHaveBeenNthCalledWith(2, "big deal", text, 0, "deal");
  });

  it("uses plain text for article-review sentences without lookup highlights", () => {
    const text = "Ordinary review prose stays non-interactive.";
    const paragraphNodes: NativeReadingNode[] = [
      {
        kind: "paragraph",
        nodeId: "paragraph:review-plain",
        blockIndex: 0,
        sentenceStartIndex: 0,
        sentenceEndIndex: 0,
        sentences: [text],
      },
    ];

    renderTree(
      <NativeReadingRenderer
        nodes={paragraphNodes}
        sentenceToNodeIndex={{ 0: 0 }}
        interactiveLookupScope="highlighted"
        getCollocations={() => []}
      />,
    );

    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByTestId("native-review-plain-flow-0")).toBeTruthy();
    expect(screen.queryByTestId("native-token-row-0")).toBeNull();
  });

  it("keeps every mounted paragraph tokenized and tappable", async () => {
    vi.useFakeTimers();
    const onWordPress = vi.fn();
    try {
      const paragraphNodes: NativeReadingNode[] = [
        {
          kind: "paragraph",
          nodeId: "paragraph:0",
          blockIndex: 0,
          sentenceStartIndex: 0,
          sentenceEndIndex: 0,
          sentences: ["Focus on clarity."],
        },
        {
          kind: "paragraph",
          nodeId: "paragraph:1",
          blockIndex: 1,
          sentenceStartIndex: 1,
          sentenceEndIndex: 1,
          sentences: ["Focus helps memory."],
        },
        {
          kind: "paragraph",
          nodeId: "paragraph:8",
          blockIndex: 8,
          sentenceStartIndex: 8,
          sentenceEndIndex: 8,
          sentences: ["Focus returns later."],
        },
      ];

      renderTree(
        <NativeReadingRenderer
          nodes={paragraphNodes}
          sentenceToNodeIndex={{ 0: 0, 1: 1, 8: 2 }}
          richSentenceWindow={{ centerIndex: 1, before: 1, after: 8 }}
          interactiveSentenceIndex={1}
          getCollocations={() => []}
          onWordPress={onWordPress}
        />,
      );

      const nearbyToken = screen.getByTestId("token-0-focus");
      const distantToken = screen.getByTestId("token-8-focus");
      const activeToken = screen.getByTestId("token-1-focus");

      act(() => {
        fireEvent.press(activeToken, { stopPropagation: vi.fn() });
      });

      expect(onWordPress).toHaveBeenCalledWith(
        "Focus",
        "Focus helps memory.",
        1,
        undefined,
      );

      act(() => {
        fireEvent.press(nearbyToken, { stopPropagation: vi.fn() });
      });

      expect(onWordPress).toHaveBeenCalledWith(
        "Focus",
        "Focus on clarity.",
        0,
        undefined,
      );

      act(() => {
        fireEvent.press(distantToken, { stopPropagation: vi.fn() });
      });

      expect(onWordPress).toHaveBeenCalledWith(
        "Focus",
        "Focus returns later.",
        8,
        undefined,
      );

      await act(async () => {
        vi.runAllTimers();
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps list extraData stable when the active sentence moves within the same paragraph", () => {
    const paragraphNodes: NativeReadingNode[] = [
      {
        kind: "paragraph",
        nodeId: "paragraph:0",
        blockIndex: 0,
        sentenceStartIndex: 0,
        sentenceEndIndex: 1,
        sentences: ["Focus on clarity.", "Focus helps memory."],
      },
    ];
    const sentenceToNodeIndex = { 0: 0, 1: 0 };
    const getCollocations = () => [];

    const tree = renderTree(
      <NativeReadingRenderer
        nodes={paragraphNodes}
        sentenceToNodeIndex={sentenceToNodeIndex}
        interactiveSentenceIndex={0}
        getCollocations={getCollocations}
      />,
    );
    const firstExtraData = latestFlatListProps().extraData;

    act(() => {
      tree.rerender(
        <NativeReadingRenderer
          nodes={paragraphNodes}
          sentenceToNodeIndex={sentenceToNodeIndex}
          interactiveSentenceIndex={1}
          getCollocations={getCollocations}
        />,
      );
    });

    expect(latestFlatListProps().extraData).toBe(firstExtraData);
  });

  it("updates visible sentence from measured sentence anchors during scroll", () => {
    const onVisibleSentenceChange = vi.fn();
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    act(() => {
      fireSentenceLayout("sentence-0", { y: 0 });
      fireSentenceLayout("sentence-1", { y: 88, height: 34 });
    });

    act(() => {
      latestFlatListProps().onScroll?.({
        nativeEvent: { contentOffset: { y: 295 } },
      });
    });

    expect(onVisibleSentenceChange).toHaveBeenLastCalledWith(1);
  });

  it("uses the sentence near the viewport center as the saved anchor", () => {
    const onVisibleSentenceChange = vi.fn();
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    act(() => {
      fireSentenceLayout("sentence-0", { y: 0 });
      fireSentenceLayout("sentence-1", { y: 88 });
    });
    onVisibleSentenceChange.mockClear();

    act(() => {
      latestFlatListProps().onScroll?.({
        nativeEvent: {
          contentOffset: { y: 240 },
          layoutMeasurement: { height: 300 },
        },
      });
    });

    expect(onVisibleSentenceChange).toHaveBeenLastCalledWith(1);
  });

  it("uses the sentence containing the viewport center before the next sentence top", () => {
    const onVisibleSentenceChange = vi.fn();
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    act(() => {
      fireSentenceLayout("sentence-0", { y: 0, height: 140 });
      fireSentenceLayout("sentence-1", { y: 160, height: 40 });
    });
    onVisibleSentenceChange.mockClear();

    act(() => {
      latestFlatListProps().onScroll?.({
        nativeEvent: {
          contentOffset: { y: 100 },
          layoutMeasurement: { height: 300 },
        },
      });
    });

    expect(onVisibleSentenceChange).toHaveBeenLastCalledWith(0);
  });

  it("throttles repeated active sentence reports during rapid scroll", () => {
    const onVisibleSentenceChange = vi.fn();
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    act(() => {
      fireSentenceLayout("sentence-0", { y: 0 });
      fireSentenceLayout("sentence-1", { y: 88, height: 34 });
    });
    onVisibleSentenceChange.mockClear();

    act(() => {
      latestFlatListProps().onScroll?.({
        nativeEvent: { contentOffset: { y: 295 } },
      });
      latestFlatListProps().onScroll?.({
        nativeEvent: { contentOffset: { y: 296 } },
      });
    });

    expect(onVisibleSentenceChange).toHaveBeenCalledTimes(1);
    expect(onVisibleSentenceChange).toHaveBeenCalledWith(1);
  });

  it("does not let viewability overwrite measured sentence progress with paragraph start", () => {
    const onVisibleSentenceChange = vi.fn();
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    act(() => {
      fireSentenceLayout("sentence-0", { y: 0 });
      fireSentenceLayout("sentence-1", { y: 88 });
      latestFlatListProps().onScroll?.({
        nativeEvent: { contentOffset: { y: 295 } },
      });
    });

    expect(onVisibleSentenceChange).toHaveBeenLastCalledWith(1);
    onVisibleSentenceChange.mockClear();

    act(() => {
      latestFlatListProps().onViewableItemsChanged?.({
        viewableItems: [{ index: 1, item: nodes[1] }],
      });
    });

    expect(onVisibleSentenceChange).not.toHaveBeenCalled();
  });

  it("reports the last visible sentence when scrolled to the bottom like web", () => {
    const bottomNodes: NativeReadingNode[] = [
      nodes[0],
      {
        kind: "paragraph",
        nodeId: "paragraph:bottom",
        blockIndex: 1,
        sentenceStartIndex: 0,
        sentenceEndIndex: 2,
        sentences: ["First sentence.", "Middle sentence.", "Final sentence."],
      },
    ];
    const onVisibleSentenceChange = vi.fn();
    renderTree(
      <NativeReadingRenderer
        nodes={bottomNodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1, 2: 1 }}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    act(() => {
      fireSentenceLayout("sentence-0", { y: 0 });
      fireSentenceLayout("sentence-1", { y: 88 });
      fireSentenceLayout("sentence-2", { y: 176 });
      latestFlatListProps().onScroll?.({
        nativeEvent: {
          contentOffset: { y: 250 },
          contentSize: { height: 550 },
          layoutMeasurement: { height: 300 },
        },
      });
    });

    expect(onVisibleSentenceChange).toHaveBeenLastCalledWith(2);
  });

  it("reports the final sentence when an entire chapter fits one viewport with no scrolling", () => {
    const noScrollNodes: NativeReadingNode[] = [
      nodes[0],
      {
        kind: "paragraph",
        nodeId: "paragraph:short",
        blockIndex: 1,
        sentenceStartIndex: 0,
        sentenceEndIndex: 2,
        sentences: ["First.", "Middle.", "Final."],
      },
    ];
    const onVisibleSentenceChange = vi.fn();
    renderTree(
      <NativeReadingRenderer
        nodes={noScrollNodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1, 2: 1 }}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    act(() => {
      latestFlatListProps().onLayout?.({
        nativeEvent: { layout: { height: 600 } },
      });
      latestFlatListProps().onContentSizeChange?.(0, 200);
      fireSentenceLayout("sentence-0", { y: 0, height: 40 });
      fireSentenceLayout("sentence-1", { y: 50, height: 40 });
      fireSentenceLayout("sentence-2", { y: 100, height: 40 });
    });

    expect(onVisibleSentenceChange).toHaveBeenLastCalledWith(2);
  });

  it("preserves the usual bottom clearance without a continuation", () => {
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    expect(
      StyleSheet.flatten(latestFlatListProps().contentContainerStyle)
        .paddingBottom,
    ).toBe(72);
  });

  it("renders an accessible next-section continuation inside prose reading", () => {
    const onNavigateToSection = vi.fn();
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
        nextSection={{
          sourceId: "epub:book:1",
          title: "The Next Chapter",
        }}
        onNavigateToSection={onNavigateToSection}
      />,
    );

    expect(screen.queryByText("Pull up to continue")).toBeNull();
    expect(screen.getByText("↑")).toBeTruthy();
    expect(screen.getByText("Next section")).toBeTruthy();
    expect(screen.getByText("The Next Chapter")).toBeTruthy();
    expect(
      StyleSheet.flatten(latestFlatListProps().contentContainerStyle)
        .paddingBottom,
    ).toBe(24);
    expect(
      screen.queryByText("At the end, swipe up once more — or tap here."),
    ).toBeNull();
    fireEvent.press(screen.getByTestId("reading-next-section-trigger"));

    expect(onNavigateToSection).toHaveBeenCalledWith("epub:book:1");
  });

  it("keeps a held continuation pull ready until the pan gesture releases", async () => {
    vi.useFakeTimers();
    try {
      const onNavigateToSection = vi.fn();
      renderTree(
        <NativeReadingRenderer
          nodes={nodes}
          sentenceToNodeIndex={{ 0: 1, 1: 1 }}
          getCollocations={() => []}
          nextSection={{ sourceId: "epub:book:1", title: "The Next Chapter" }}
          onNavigateToSection={onNavigateToSection}
        />,
      );

      act(() => {
        latestFlatListProps().onLayout({
          nativeEvent: { layout: { height: 600 } },
        });
        latestFlatListProps().onContentSizeChange(0, 1000);
        latestFlatListProps().onScroll({
          nativeEvent: {
            contentOffset: { y: 400 },
            contentSize: { height: 1000 },
            layoutMeasurement: { height: 600 },
          },
        });
      });

      const panGesture = latestFlatListProps().gesture.__gestures.find(
        (gesture: any) => gesture.__type === "Pan",
      );
      const getRingState = () =>
        screen
          .getByTestId("reading-next-section-pull-progress-ring")
          .props.animatedProps.__animatedPropsFactory();

      act(() => {
        panGesture.__handlers.onBegin();
        panGesture.__handlers.onUpdate({ translationX: 0, translationY: -110 });
      });
      expect(getRingState()).toMatchObject({ opacity: 1, strokeDashoffset: 0 });

      // The native recognizer may cancel the JS responder without ending the pan.
      act(() => {
        latestFlatListProps().onTouchCancel?.();
        vi.advanceTimersByTime(1200);
      });

      expect(getRingState()).toMatchObject({ opacity: 1, strokeDashoffset: 0 });
      expect(onNavigateToSection).not.toHaveBeenCalled();

      await act(async () => {
        panGesture.__handlers.onEnd({}, true);
        panGesture.__handlers.onFinalize();
        await Promise.resolve();
      });
      expect(onNavigateToSection).toHaveBeenCalledExactlyOnceWith(
        "epub:book:1",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports the final sentence when sentence layouts arrive before container geometry", () => {
    const onVisibleSentenceChange = vi.fn();
    renderTree(
      <NativeReadingRenderer
        nodes={[
          nodes[0],
          {
            kind: "paragraph",
            nodeId: "paragraph:layout-first",
            blockIndex: 1,
            sentenceStartIndex: 0,
            sentenceEndIndex: 2,
            sentences: ["First.", "Middle.", "Final."],
          },
        ]}
        sentenceToNodeIndex={{ 0: 1, 1: 1, 2: 1 }}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    act(() => {
      fireSentenceLayout("sentence-0", { y: 0, height: 40 });
      fireSentenceLayout("sentence-1", { y: 50, height: 40 });
      fireSentenceLayout("sentence-2", { y: 100, height: 40 });
      latestFlatListProps().onContentSizeChange?.(0, 200);
      latestFlatListProps().onLayout?.({
        nativeEvent: { layout: { height: 600 } },
      });
    });

    expect(onVisibleSentenceChange).toHaveBeenLastCalledWith(2);
  });

  it("force publishes the current measured anchor through its imperative handle", () => {
    const rendererRef = React.createRef<NativeReadingRendererHandle>();
    const onVisibleSentenceChange = vi.fn();
    renderTree(
      <NativeReadingRenderer
        ref={rendererRef}
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    act(() => {
      latestFlatListProps().onLayout?.({
        nativeEvent: { layout: { height: 600 } },
      });
      latestFlatListProps().onContentSizeChange?.(0, 200);
      fireSentenceLayout("sentence-0", { y: 0, height: 40 });
      fireSentenceLayout("sentence-1", { y: 50, height: 40 });
    });
    expect(onVisibleSentenceChange).toHaveBeenLastCalledWith(1);
    onVisibleSentenceChange.mockClear();

    act(() => {
      rendererRef.current?.publishCurrentAnchor();
    });

    expect(onVisibleSentenceChange).toHaveBeenCalledOnce();
    expect(onVisibleSentenceChange).toHaveBeenCalledWith(1);
  });

  it("does not report the same viewable paragraph twice", () => {
    const onVisibleSentenceChange = vi.fn();
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    act(() => {
      latestFlatListProps().onViewableItemsChanged?.({
        viewableItems: [{ index: 1, item: nodes[1] }],
      });
      latestFlatListProps().onViewableItemsChanged?.({
        viewableItems: [{ index: 1, item: nodes[1] }],
      });
    });

    expect(onVisibleSentenceChange).toHaveBeenCalledTimes(1);
    expect(onVisibleSentenceChange).toHaveBeenLastCalledWith(0);
  });

  it("uses an item offset for coarse sentence jumps until sentence layout is known", () => {
    legendListApi.scrollToIndex.mockClear();
    legendListApi.scrollToOffset.mockClear();

    const rendererRef = React.createRef<NativeReadingRendererHandle>();
    renderTree(
      <NativeReadingRenderer
        ref={rendererRef}
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    act(() => {
      rendererRef.current?.jumpToSentence(1);
    });

    expect(legendListApi.scrollToIndex).not.toHaveBeenCalled();
    expect(legendListApi.scrollToOffset).toHaveBeenCalledWith({
      animated: true,
      offset: 240,
    });

    act(() => {
      fireSentenceLayout("sentence-1", { y: 88 });
    });

    expect(legendListApi.scrollToIndex).not.toHaveBeenCalled();
    expect(legendListApi.scrollToOffset).toHaveBeenLastCalledWith({
      animated: false,
      offset: 328,
    });
  });

  it("uses measured corrections when jumping into an unmounted review row", () => {
    positionAtIndex.mockImplementation(() => undefined as any);
    legendListApi.scrollToOffset.mockClear();
    const rendererRef = React.createRef<NativeReadingRendererHandle>();
    const jumpNodes: NativeReadingNode[] = [
      {
        kind: "heading",
        nodeId: "heading:measured",
        blockIndex: 0,
        text: "Measured heading",
        level: 2,
      },
      {
        kind: "paragraph",
        nodeId: "paragraph:near",
        blockIndex: 1,
        sentenceStartIndex: 0,
        sentenceEndIndex: 0,
        sentences: ["Near sentence."],
      },
      {
        kind: "paragraph",
        nodeId: "paragraph:review-target",
        blockIndex: 2,
        sentenceStartIndex: 1,
        sentenceEndIndex: 1,
        sentences: ["Unmounted review target."],
      },
    ];

    renderTree(
      <NativeReadingRenderer
        ref={rendererRef}
        nodes={jumpNodes}
        sentenceToNodeIndex={{ 0: 1, 1: 2 }}
        getCollocations={() => []}
      />,
    );

    const CellRenderer = latestFlatListProps().CellRendererComponent;
    const measuredCell = CellRenderer({ index: 0, children: null });
    act(() => {
      measuredCell.props.onLayout({
        nativeEvent: { layout: { y: 0, height: 500 } },
      });
      rendererRef.current?.jumpToSentence(1);
    });

    // Raw estimates place item 2 at 196. Preserve the measured +408 height
    // correction so the coarse jump lands near enough to mount its sentence.
    expect(legendListApi.scrollToOffset).toHaveBeenCalledWith({
      animated: true,
      offset: 604,
    });

    act(() => {
      latestFlatListProps().onLayout?.({
        nativeEvent: { layout: { height: 300 } },
      });
      rendererRef.current?.jumpToSentence(1, {
        align: "center",
        preferItemIndex: true,
      });
    });
    legendListApi.scrollToOffset.mockClear();

    act(() => {
      latestFlatListProps().onScrollToIndexFailed?.({
        averageItemLength: 100,
        index: 2,
      });
    });

    // FlatList can reject an index outside its measured window. Its fallback
    // must keep the same adaptive correction and requested center alignment.
    expect(legendListApi.scrollToOffset).toHaveBeenCalledWith({
      animated: false,
      offset: 454,
    });
  });

  it("can prefer list item index for restored sentence jumps", () => {
    legendListApi.scrollToIndex.mockClear();
    legendListApi.scrollToOffset.mockClear();

    const rendererRef = React.createRef<NativeReadingRendererHandle>();
    renderTree(
      <NativeReadingRenderer
        ref={rendererRef}
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    act(() => {
      rendererRef.current?.jumpToSentence(1, {
        animated: false,
        align: "center",
        preferItemIndex: true,
      });
    });

    expect(legendListApi.scrollToIndex).toHaveBeenCalledWith({
      index: 1,
      animated: false,
      viewPosition: 0.5,
    });
    expect(legendListApi.scrollToOffset).not.toHaveBeenCalled();
  });

  it("prefills rows before the restored sentence owner item", () => {
    const restoredNodes: NativeReadingNode[] = [
      {
        kind: "heading",
        nodeId: "heading:leading-0",
        blockIndex: -4,
        text: "Leading zero",
        level: 2,
      },
      {
        kind: "heading",
        nodeId: "heading:leading-1",
        blockIndex: -3,
        text: "Leading one",
        level: 2,
      },
      {
        kind: "heading",
        nodeId: "heading:leading-2",
        blockIndex: -2,
        text: "Leading two",
        level: 2,
      },
      {
        kind: "heading",
        nodeId: "heading:leading-3",
        blockIndex: -1,
        text: "Leading three",
        level: 2,
      },
      ...nodes,
    ];
    renderTree(
      <NativeReadingRenderer
        nodes={restoredNodes}
        sentenceToNodeIndex={{ 0: 5, 1: 5 }}
        getCollocations={() => []}
        initialSentenceIndex={1}
      />,
    );

    expect(latestFlatListProps().initialScrollIndex).toBe(2);
    expect(latestFlatListProps().initialNumToRender).toBe(7);
    expect(latestFlatListProps().maxToRenderPerBatch).toBe(4);
  });

  it("keeps restored FlatList geometry after a transient initial anchor clears", () => {
    const restoredNodes: NativeReadingNode[] = [
      {
        kind: "heading",
        nodeId: "heading:leading-0",
        blockIndex: -4,
        text: "Leading zero",
        level: 2,
      },
      {
        kind: "heading",
        nodeId: "heading:leading-1",
        blockIndex: -3,
        text: "Leading one",
        level: 2,
      },
      {
        kind: "heading",
        nodeId: "heading:leading-2",
        blockIndex: -2,
        text: "Leading two",
        level: 2,
      },
      {
        kind: "heading",
        nodeId: "heading:leading-3",
        blockIndex: -1,
        text: "Leading three",
        level: 2,
      },
      ...nodes,
    ];
    const renderReader = (initialSentenceIndex?: number) => (
      <NativeReadingRenderer
        nodes={restoredNodes}
        sentenceToNodeIndex={{ 0: 5, 1: 5 }}
        getCollocations={() => []}
        initialSentenceIndex={initialSentenceIndex}
      />
    );
    const tree = renderTree(renderReader(1));
    const restoredGetItemLayout = latestFlatListProps().getItemLayout;

    act(() => {
      tree.rerender(renderReader());
    });

    expect(latestFlatListProps().initialScrollIndex).toBe(2);
    expect(latestFlatListProps().getItemLayout).toBe(restoredGetItemLayout);
    expect(latestFlatListProps().initialNumToRender).toBe(7);
    expect(latestFlatListProps().maxToRenderPerBatch).toBe(4);
  });

  it("reuses measured geometry when restored rows leave the render window", () => {
    const restoredNodes: NativeReadingNode[] = [
      {
        kind: "heading",
        nodeId: "heading:leading-0",
        blockIndex: -4,
        text: "Leading zero",
        level: 2,
      },
      {
        kind: "heading",
        nodeId: "heading:leading-1",
        blockIndex: -3,
        text: "Leading one",
        level: 2,
      },
      {
        kind: "heading",
        nodeId: "heading:leading-2",
        blockIndex: -2,
        text: "Leading two",
        level: 2,
      },
      {
        kind: "heading",
        nodeId: "heading:leading-3",
        blockIndex: -1,
        text: "Leading three",
        level: 2,
      },
      ...nodes,
    ];
    renderTree(
      <NativeReadingRenderer
        nodes={restoredNodes}
        sentenceToNodeIndex={{ 0: 5, 1: 5 }}
        getCollocations={() => []}
        initialSentenceIndex={1}
      />,
    );

    const getItemLayout = latestFlatListProps().getItemLayout;
    expect(getItemLayout(restoredNodes, 5)).toEqual({
      index: 5,
      length: 176,
      offset: 460,
    });

    const CellRenderer = latestFlatListProps().CellRendererComponent;
    const measuredCell = CellRenderer({ index: 5, children: null });
    act(() => {
      measuredCell.props.onLayout({
        nativeEvent: { layout: { y: 7500, height: 255 } },
      });
    });

    expect(getItemLayout(restoredNodes, 5)).toEqual({
      index: 5,
      length: 255,
      offset: 460,
    });

    const previousMeasuredCell = CellRenderer({ index: 4, children: null });
    act(() => {
      previousMeasuredCell.props.onLayout({
        nativeEvent: { layout: { y: 7245, height: 171 } },
      });
    });

    expect(getItemLayout(restoredNodes, 5)).toEqual({
      index: 5,
      length: 255,
      offset: 539,
    });
  });

  it("keeps measured anchors when refreshed sentence ownership is equivalent", () => {
    legendListApi.scrollToOffset.mockClear();
    const rendererRef = React.createRef<NativeReadingRendererHandle>();
    const renderReader = (sentenceToNodeIndex: Record<number, number>) => (
      <NativeReadingRenderer
        ref={rendererRef}
        nodes={nodes}
        sentenceToNodeIndex={sentenceToNodeIndex}
        getCollocations={() => []}
      />
    );
    const tree = renderTree(renderReader({ 0: 1, 1: 1 }));

    act(() => {
      fireSentenceLayout("sentence-1", { y: 88, height: 34 });
    });
    legendListApi.scrollToOffset.mockClear();

    act(() => {
      tree.rerender(renderReader({ 0: 1, 1: 1 }));
    });
    act(() => {
      rendererRef.current?.jumpToSentence(1, {
        animated: false,
        align: "center",
        waitForTargetLayout: true,
      });
    });

    expect(legendListApi.scrollToOffset).toHaveBeenCalledWith({
      animated: false,
      offset: 345,
    });
  });

  it("waits for target layout instead of issuing a redundant coarse restore", () => {
    legendListApi.scrollToIndex.mockClear();
    legendListApi.scrollToOffset.mockClear();

    const rendererRef = React.createRef<NativeReadingRendererHandle>();
    renderTree(
      <NativeReadingRenderer
        ref={rendererRef}
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    act(() => {
      rendererRef.current?.jumpToSentence(1, {
        animated: false,
        align: "center",
        waitForTargetLayout: true,
      });
    });

    expect(legendListApi.scrollToIndex).not.toHaveBeenCalled();
    expect(legendListApi.scrollToOffset).not.toHaveBeenCalled();

    act(() => {
      fireSentenceLayout("sentence-1", { y: 88, height: 34 });
    });

    expect(legendListApi.scrollToOffset).toHaveBeenCalledWith({
      animated: false,
      offset: 345,
    });
  });

  it("hands a pending restore to the user when dragging begins", () => {
    legendListApi.scrollToOffset.mockClear();
    const onUserScrollBegin = vi.fn();
    const rendererRef = React.createRef<NativeReadingRendererHandle>();
    renderTree(
      <NativeReadingRenderer
        ref={rendererRef}
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
        onUserScrollBegin={onUserScrollBegin}
      />,
    );

    act(() => {
      rendererRef.current?.jumpToSentence(1);
    });
    expect(legendListApi.scrollToOffset).toHaveBeenCalledTimes(1);

    act(() => {
      latestFlatListProps().onScrollBeginDrag?.();
      latestFlatListProps().onContentSizeChange?.(360, 1400);
    });

    expect(onUserScrollBegin).toHaveBeenCalledTimes(1);
    expect(legendListApi.scrollToOffset).toHaveBeenCalledTimes(1);
  });

  it.each(["reflow", "drag"])(
    "hands off an Android bookmark after the last queued %s",
    (event) => {
      const previousOS = Platform.OS;
      Object.assign(Platform, { OS: "android" });
      vi.useFakeTimers();
      vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
        setTimeout(() => callback(Date.now()), 16),
      );
      try {
        const onSettled = vi.fn();
        const rendererRef = React.createRef<NativeReadingRendererHandle>();
        renderTree(
          <NativeReadingRenderer
            ref={rendererRef}
            nodes={nodes}
            sentenceToNodeIndex={{ 0: 1, 1: 1 }}
            preparingResume
          />,
        );
        const layoutCell = (y: number) => {
          const Cell = latestFlatListProps().CellRendererComponent;
          Cell({ index: 1, children: null }).props.onLayout({
            nativeEvent: { layout: { y, height: 200 } },
          });
        };
        const scroll = (y: number) =>
          latestFlatListProps().onScroll({
            nativeEvent: { contentOffset: { y } },
          });
        act(() => {
          latestFlatListProps().onLayout({
            nativeEvent: { layout: { height: 300 } },
          });
          latestFlatListProps().onContentSizeChange(360, 1600);
          layoutCell(500);
          fireSentenceLayout("sentence-1", { y: 80, height: 40 });
          rendererRef.current?.jumpToSentence(1, {
            animated: false,
            align: "center",
            waitForTargetLayout: true,
            onSettled,
          });
          scroll(450);
          vi.advanceTimersByTime(500);
        });
        // The original offset was reached, but a Fabric batch is still queued.
        expect(onSettled).not.toHaveBeenCalled();
        legendListApi.scrollToOffset.mockClear();
        act(() => {
          if (event === "drag") latestFlatListProps().onScrollBeginDrag();
          layoutCell(850);
          vi.advanceTimersByTime(32);
        });
        if (event === "drag") {
          expect(legendListApi.scrollToOffset).not.toHaveBeenCalled();
        } else {
          expect(legendListApi.scrollToOffset).toHaveBeenLastCalledWith({
            animated: false,
            offset: 800,
          });
          expect(onSettled).not.toHaveBeenCalled();
          act(() => {
            scroll(800);
            vi.advanceTimersByTime(600);
          });
        }
        expect(onSettled).toHaveBeenCalledTimes(1);
      } finally {
        vi.unstubAllGlobals();
        vi.useRealTimers();
        Object.assign(Platform, { OS: previousOS });
      }
    },
  );

  it("notifies restored jumps only after measured geometry stays quiet", () => {
    vi.useFakeTimers();
    try {
      legendListApi.scrollToIndex.mockClear();
      legendListApi.scrollToOffset.mockClear();
      const onSettled = vi.fn();

      const rendererRef = React.createRef<NativeReadingRendererHandle>();
      renderTree(
        <NativeReadingRenderer
          ref={rendererRef}
          nodes={nodes}
          sentenceToNodeIndex={{ 0: 1, 1: 1 }}
          getCollocations={() => []}
        />,
      );

      act(() => {
        rendererRef.current?.jumpToSentence(1, {
          animated: false,
          align: "center",
          preferItemIndex: true,
          onSettled,
        });
      });

      expect(onSettled).not.toHaveBeenCalled();

      act(() => {
        fireSentenceLayout("sentence-1", { y: 88, height: 34 });
        vi.advanceTimersByTime(400);
      });
      expect(onSettled).not.toHaveBeenCalled();

      act(() => {
        latestFlatListProps().onContentSizeChange?.(360, 1400);
        vi.advanceTimersByTime(499);
      });
      expect(onSettled).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(onSettled).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("defers publishing a pending restore target until positioning settles", () => {
    vi.useFakeTimers();
    try {
      const onSettled = vi.fn();
      const onVisibleSentenceChange = vi.fn();
      const rendererRef = React.createRef<NativeReadingRendererHandle>();
      renderTree(
        <NativeReadingRenderer
          ref={rendererRef}
          nodes={nodes}
          sentenceToNodeIndex={{ 0: 1, 1: 1 }}
          getCollocations={() => []}
          onVisibleSentenceChange={onVisibleSentenceChange}
        />,
      );

      act(() => {
        latestFlatListProps().onLayout?.({
          nativeEvent: { layout: { height: 100 } },
        });
        const CellRenderer = latestFlatListProps().CellRendererComponent;
        CellRenderer({ index: 1, children: null }).props.onLayout({
          nativeEvent: { layout: { y: 0, height: 176 } },
        });
        fireSentenceLayout("sentence-1", { y: 10, height: 34 });
        latestFlatListProps().onContentSizeChange?.(360, 1400);
      });
      onVisibleSentenceChange.mockClear();

      act(() => {
        rendererRef.current?.jumpToSentence(1, {
          animated: false,
          align: "center",
          onSettled,
        });
        latestFlatListProps().onViewableItemsChanged?.({
          viewableItems: [{ index: 1, item: nodes[1] }],
        });
      });

      expect(onVisibleSentenceChange).not.toHaveBeenCalledWith(1);
      expect(onSettled).not.toHaveBeenCalled();

      act(() => {
        vi.advanceTimersByTime(500);
      });

      expect(onSettled).toHaveBeenCalledTimes(1);
      expect(onVisibleSentenceChange).toHaveBeenCalledWith(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the opening Review covered until the measured target is in the viewport", () => {
    vi.useFakeTimers();
    try {
      const sentence = "Big deal thinking matters.";
      const position: NativeReadingReviewPosition = {
        sentenceIndex: 1,
        target: {
          kind: "sentence",
          text: sentence,
          sentenceText: sentence,
          range: null,
        },
        isVisible: () => false,
        onVisibilityChange: vi.fn(),
      };
      const onSettled = vi.fn();
      renderTree(
        <NativeReadingRenderer
          nodes={nodes}
          sentenceToNodeIndex={{ 0: 1, 1: 1 }}
          reviewPosition={position}
          onOpeningReviewPositionSettled={onSettled}
        />,
      );
      const scroll = (y: number) =>
        latestFlatListProps().onScroll({
          nativeEvent: {
            contentOffset: { y },
            layoutMeasurement: { width: 360, height: 160 },
            contentSize: { width: 360, height: 900 },
          },
        });
      act(() => {
        scroll(0);
        const Cell = latestFlatListProps().CellRendererComponent;
        Cell({ index: 1, children: null }).props.onLayout({
          nativeEvent: { layout: { y: 280, height: 160 } },
        });
        fireSentenceLayout("sentence-1", { y: 30, height: 40 });
        latestFlatListProps().onViewableItemsChanged({
          viewableItems: [{ index: 1, item: nodes[1] }],
        });
        vi.advanceTimersByTime(850);
      });
      expect(onSettled).not.toHaveBeenCalled();

      act(() => {
        // A sentence centered at y=330 needs scroll offset 250 in a 160pt viewport.
        scroll(250);
        vi.advanceTimersByTime(200);
      });
      expect(position.isVisible()).toBe(true);
      expect(onSettled).toHaveBeenCalledExactlyOnceWith(position);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries coarse sentence jumps as dynamic content size grows before target layout mounts", () => {
    legendListApi.scrollToIndex.mockClear();
    legendListApi.scrollToOffset.mockClear();

    const rendererRef = React.createRef<NativeReadingRendererHandle>();
    renderTree(
      <NativeReadingRenderer
        ref={rendererRef}
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    act(() => {
      rendererRef.current?.jumpToSentence(1);
    });

    act(() => {
      latestFlatListProps().onContentSizeChange?.(360, 1400);
    });

    expect(legendListApi.scrollToIndex).not.toHaveBeenCalled();
    expect(legendListApi.scrollToOffset).toHaveBeenNthCalledWith(1, {
      animated: true,
      offset: 240,
    });
    expect(legendListApi.scrollToOffset).toHaveBeenNthCalledWith(2, {
      animated: false,
      offset: 240,
    });
  });

  it("uses the measured sentence absolute offset immediately when it is already known", () => {
    legendListApi.scrollToIndex.mockClear();
    legendListApi.scrollToOffset.mockClear();

    const rendererRef = React.createRef<NativeReadingRendererHandle>();
    renderTree(
      <NativeReadingRenderer
        ref={rendererRef}
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    act(() => {
      fireSentenceLayout("sentence-1", { y: 88 });
    });

    act(() => {
      rendererRef.current?.jumpToSentence(1);
    });

    expect(legendListApi.scrollToIndex).not.toHaveBeenCalled();
    expect(legendListApi.scrollToOffset).toHaveBeenCalledWith({
      animated: true,
      offset: 328,
    });
  });

  it("centers restored sentence jumps when requested and viewport height is known", () => {
    legendListApi.scrollToIndex.mockClear();
    legendListApi.scrollToOffset.mockClear();

    const rendererRef = React.createRef<NativeReadingRendererHandle>();
    renderTree(
      <NativeReadingRenderer
        ref={rendererRef}
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    act(() => {
      latestFlatListProps().onLayout?.({
        nativeEvent: { layout: { height: 300 } },
      });
      fireSentenceLayout("sentence-1", { y: 88, height: 34 });
    });

    act(() => {
      rendererRef.current?.jumpToSentence(1, {
        animated: false,
        align: "center",
      });
    });

    expect(legendListApi.scrollToIndex).not.toHaveBeenCalled();
    expect(legendListApi.scrollToOffset).toHaveBeenCalledWith({
      animated: false,
      offset: 195,
    });
  });

  it("realigns a pending centered restore after content size changes above the target", () => {
    legendListApi.scrollToIndex.mockClear();
    legendListApi.scrollToOffset.mockClear();
    positionAtIndex
      .mockImplementationOnce((index: number) => index * 240)
      .mockImplementationOnce((index: number) => index * 260);

    const rendererRef = React.createRef<NativeReadingRendererHandle>();
    renderTree(
      <NativeReadingRenderer
        ref={rendererRef}
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    act(() => {
      latestFlatListProps().onLayout?.({
        nativeEvent: { layout: { height: 300 } },
      });
      fireSentenceLayout("sentence-1", { y: 88, height: 34 });
    });

    act(() => {
      rendererRef.current?.jumpToSentence(1, {
        animated: false,
        align: "center",
      });
    });

    act(() => {
      latestFlatListProps().onContentSizeChange?.(360, 1400);
    });

    expect(legendListApi.scrollToIndex).not.toHaveBeenCalled();
    expect(legendListApi.scrollToOffset).toHaveBeenNthCalledWith(1, {
      animated: false,
      offset: 195,
    });
    expect(legendListApi.scrollToOffset).toHaveBeenNthCalledWith(2, {
      animated: false,
      offset: 215,
    });
  });

  it("keeps measured target cell geometry authoritative during corrections", () => {
    legendListApi.scrollToOffset.mockClear();
    const rendererRef = React.createRef<NativeReadingRendererHandle>();
    renderTree(
      <NativeReadingRenderer
        ref={rendererRef}
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    act(() => {
      latestFlatListProps().onLayout?.({
        nativeEvent: { layout: { height: 300 } },
      });
      const CellRenderer = latestFlatListProps().CellRendererComponent;
      CellRenderer({ index: 1, children: null }).props.onLayout({
        nativeEvent: { layout: { y: 500, height: 176 } },
      });
      fireSentenceLayout("sentence-1", { y: 88, height: 34 });
      rendererRef.current?.jumpToSentence(1, {
        animated: false,
        align: "center",
      });
    });

    positionAtIndex.mockReturnValue(260);
    act(() => {
      latestFlatListProps().onContentSizeChange?.(360, 1400);
    });
    act(() => {
      const CellRenderer = latestFlatListProps().CellRendererComponent;
      CellRenderer({ index: 1, children: null }).props.onLayout({
        nativeEvent: { layout: { y: 520, height: 176 } },
      });
    });

    expect(legendListApi.scrollToOffset).toHaveBeenNthCalledWith(1, {
      animated: false,
      offset: 455,
    });
    expect(legendListApi.scrollToOffset).toHaveBeenNthCalledWith(2, {
      animated: false,
      offset: 455,
    });
    expect(legendListApi.scrollToOffset).toHaveBeenNthCalledWith(3, {
      animated: false,
      offset: 475,
    });
  });

  it("keeps a jump pending through more than four geometry corrections", () => {
    legendListApi.scrollToOffset.mockClear();
    const rendererRef = React.createRef<NativeReadingRendererHandle>();
    renderTree(
      <NativeReadingRenderer
        ref={rendererRef}
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    act(() => {
      fireSentenceLayout("sentence-1", { y: 88, height: 34 });
      rendererRef.current?.jumpToSentence(1, {
        animated: false,
        align: "center",
      });
    });

    act(() => {
      for (let index = 0; index < 5; index += 1) {
        latestFlatListProps().onContentSizeChange?.(360, 1400 + index);
      }
    });

    expect(legendListApi.scrollToOffset).toHaveBeenCalledTimes(6);
  });

  it("keeps a recent sentence jump aligned when the target layout changes", () => {
    legendListApi.scrollToIndex.mockClear();
    legendListApi.scrollToOffset.mockClear();
    positionAtIndex
      .mockImplementationOnce((index: number) => index * 240)
      .mockImplementationOnce((index: number) => index * 260);

    const rendererRef = React.createRef<NativeReadingRendererHandle>();
    renderTree(
      <NativeReadingRenderer
        ref={rendererRef}
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    act(() => {
      fireSentenceLayout("sentence-1", { y: 88 });
    });

    act(() => {
      rendererRef.current?.jumpToSentence(1, { animated: false });
    });

    act(() => {
      fireSentenceLayout("sentence-1", { y: 104 });
    });

    expect(legendListApi.scrollToIndex).not.toHaveBeenCalled();
    expect(legendListApi.scrollToOffset).toHaveBeenNthCalledWith(1, {
      animated: false,
      offset: 328,
    });
    expect(legendListApi.scrollToOffset).toHaveBeenNthCalledWith(2, {
      animated: false,
      offset: 364,
    });
  });
});
