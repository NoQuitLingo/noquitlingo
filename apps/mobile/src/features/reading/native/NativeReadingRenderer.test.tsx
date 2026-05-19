import React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

let latestLegendListProps: any;
const positionAtIndex = vi.fn((index: number) => index * 240);
const legendListApi = {
  scrollToIndex: vi.fn(),
  scrollToOffset: vi.fn(),
  getState: vi.fn(() => ({
    positionAtIndex,
  })),
};

const performanceMarkMocks = vi.hoisted(() => ({
  markMobilePerformance: vi.fn(),
  measureMobilePerformance: vi.fn(),
}));

vi.mock("../../../utils/mobilePerformanceMarks", () => performanceMarkMocks);

vi.mock("react-native", async () => {
  const React = await import("react");

  const createHostComponent = (name: string) => {
    const Component = React.forwardRef<any, any>((props, ref) =>
      React.createElement(name, { ...props, ref }, props.children),
    );
    Component.displayName = name;
    return Component;
  };

  const FlatList = React.forwardRef<any, any>((props, ref) => {
    latestLegendListProps = props;
    React.useImperativeHandle(ref, () => legendListApi);

    return React.createElement(
      "FlatList",
      { testID: "reading-list" },
      (props.data || []).map((item: any, index: number) => {
        const child = props.renderItem({ item, index });
        return React.createElement(
          React.Fragment,
          { key: item.nodeId || index },
          child,
        );
      }),
    );
  });

  return {
    View: createHostComponent("View"),
    Text: createHostComponent("Text"),
    Pressable: createHostComponent("Pressable"),
    FlatList,
    Image: createHostComponent("Image"),
    Platform: { OS: "ios" },
    InteractionManager: {
      runAfterInteractions: (callback: () => void) => {
        const timer = setTimeout(callback, 0);
        return { cancel: () => clearTimeout(timer) };
      },
    },
    StyleSheet: {
      create: (styles: any) => styles,
      flatten: (style: any) => style,
    },
  };
});

vi.mock("./LegendListAdapter", async () => {
  const React = await import("react");

  const LegendList = React.forwardRef<any, any>((props, ref) => {
    latestLegendListProps = props;
    React.useImperativeHandle(ref, () => legendListApi);

    return React.createElement(
      "LegendList",
      { testID: "legend-list" },
      (props.data || []).map((item: any, index: number) => {
        const child = props.renderItem({ item, index });
        return React.createElement(
          React.Fragment,
          { key: item.nodeId || index },
          child,
        );
      }),
    );
  });

  return { LegendList };
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const originalConsoleError = console.error;
const consoleErrorSpy = vi
  .spyOn(console, "error")
  .mockImplementation((...args: unknown[]) => {
    if (
      typeof args[0] === "string" &&
      args[0].includes("react-test-renderer is deprecated")
    ) {
      return;
    }

    originalConsoleError(...(args as any[]));
  });

afterAll(() => {
  consoleErrorSpy.mockRestore();
});

afterEach(() => {
  vi.clearAllMocks();
});

import {
  getBoundedReadingRetentionRange,
  NativeReadingRenderer,
  type NativeReadingRendererHandle,
} from "./NativeReadingRenderer";
import type { NativeReadingNode } from "./types";

const renderTree = (element: React.ReactElement) => {
  let tree!: any;
  act(() => {
    tree = create(element);
  });
  return tree;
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
    const tree = renderTree(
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

    expect(latestLegendListProps.data[0]).toMatchObject({
      kind: "article-header",
      title: "Reading Title",
    });
    expect(
      tree.root.findAll(
        (instance) =>
          instance.type === "Text" &&
          instance.props.children === "Reading Title",
      ),
    ).toHaveLength(1);
    expect(
      tree.root.findAll(
        (instance) =>
          instance.type === "Text" &&
          instance.props.children === "demo.epub · 3 sentences",
      ),
    ).toHaveLength(1);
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

    expect(latestLegendListProps.data).toEqual(nodes);

    act(() => {
      latestLegendListProps.onViewableItemsChanged?.({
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
      latestLegendListProps.onScrollBeginDrag?.();
      latestLegendListProps.onMomentumScrollEnd?.();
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
      const tree = renderTree(
        <NativeReadingRenderer
          nodes={nodes}
          sentenceToNodeIndex={{ 0: 1, 1: 1 }}
          getCollocations={() => []}
          onWordPress={vi.fn()}
        />,
      );
      const token = tree.root.find(
        (instance) => instance.props.testID === "token-0-focus",
      );
      const pressEvent = {
        stopPropagation: vi.fn(),
        nativeEvent: { pageX: 10, pageY: 20 },
      };

      await act(async () => {
        token.props.onPressIn(pressEvent);
        token.props.onPressOut(pressEvent);
        vi.runOnlyPendingTimers();
      });

      expect(performanceMarkMocks.markMobilePerformance).toHaveBeenCalledWith(
        "reading:lookup:start",
      );
      expect(performanceMarkMocks.markMobilePerformance).toHaveBeenCalledWith(
        "reading:lookup:end",
      );
      expect(performanceMarkMocks.measureMobilePerformance).toHaveBeenCalledWith(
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
      latestLegendListProps.onViewableItemsChanged?.({
        viewableItems: [{ index: 10, item: manyNodes[10] }],
      });
    });

    expect(onVisibleSentenceChange).toHaveBeenCalledWith(10);
    expect(positionAtIndex).toHaveBeenCalledTimes(1);
    expect(positionAtIndex).toHaveBeenCalledWith(10);
  });

  it("hydrates a paragraph item offset once for multiple sentence layouts", () => {
    const tree = renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    positionAtIndex.mockClear();
    act(() => {
      tree.root
        .find((instance) => instance.props.testID === "sentence-0")
        .props.onLayout({ nativeEvent: { layout: { y: 0 } } });
      tree.root
        .find((instance) => instance.props.testID === "sentence-1")
        .props.onLayout({ nativeEvent: { layout: { y: 88, height: 34 } } });
    });

    expect(positionAtIndex).toHaveBeenCalledTimes(1);
    expect(positionAtIndex).toHaveBeenCalledWith(1);
  });

  it("refreshes viewable item offsets after rich sentence layout changes", () => {
    const tree = renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    act(() => {
      tree.root
        .find((instance) => instance.props.testID === "sentence-0")
        .props.onLayout({ nativeEvent: { layout: { y: 0 } } });
    });
    expect(positionAtIndex).toHaveBeenCalledWith(1);

    positionAtIndex.mockClear();
    act(() => {
      latestLegendListProps.onViewableItemsChanged?.({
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

    expect(latestLegendListProps.removeClippedSubviews).toBe(false);
    expect(latestLegendListProps.initialNumToRender).toBe(1);
    expect(latestLegendListProps.maxToRenderPerBatch).toBe(1);
    expect(latestLegendListProps.updateCellsBatchingPeriod).toBe(100);
    expect(latestLegendListProps.windowSize).toBe(5);
    expect(latestLegendListProps.getItemLayout).toBeUndefined();
  });

  it("keys heterogeneous reading cells by stable node id", () => {
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    expect(latestLegendListProps.keyExtractor(nodes[0])).toBe("heading:0");
    expect(latestLegendListProps.keyExtractor(nodes[1])).toBe("paragraph:1");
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

    expect(latestLegendListProps.extraData.legacyGetCollocations).toBe(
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

    expect(latestLegendListProps.extraData.collocationStore).toBe(collocationStore);
    expect(latestLegendListProps.extraData.legacyGetCollocations).toBeUndefined();
    expect(latestLegendListProps.extraData.legacyCollocationVersion).toBeUndefined();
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

    const tree = renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        collocationStore={collocationStore}
      />,
    );
    const getFocusTextStyles = () =>
      tree.root
        .findAll(
          (instance) =>
            instance.type === "Text" &&
            typeof instance.props.children === "string" &&
            instance.props.children.toLowerCase().includes("focus"),
        )
        .map((instance) => JSON.stringify(instance.props.style));

    expect(getFocusTextStyles().length).toBeGreaterThan(0);

    try {
      act(() => {
        latestLegendListProps.onScrollBeginDrag?.();
        published = true;
        listeners.forEach((listener) => listener());
      });

      expect(getFocusTextStyles().join("|")).not.toContain(
        "rgba(0, 0, 0, 0.7)",
      );

      act(() => {
        latestLegendListProps.onMomentumScrollEnd?.();
      });

      expect(getFocusTextStyles().join("|")).not.toContain(
        "rgba(0, 0, 0, 0.7)",
      );

      act(() => {
        vi.runOnlyPendingTimers();
      });

      expect(getFocusTextStyles().join("|")).toContain(
        "rgba(0, 0, 0, 0.7)",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps newly rendered unmeasured paragraphs tokenized during active scroll", () => {
    const tree = renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    expect(
      tree.root.findAll((instance) => instance.props.testID === "token-0-focus"),
    ).not.toHaveLength(0);

    act(() => {
      latestLegendListProps.onScrollBeginDrag?.();
    });
    act(() => {
      tree.update(
        <NativeReadingRenderer
          nodes={nodes}
          sentenceToNodeIndex={{ 0: 1, 1: 1 }}
          getCollocations={() => []}
        />,
      );
    });

    expect(
      tree.root.findAll((instance) => instance.props.testID === "token-0-focus"),
    ).not.toHaveLength(0);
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
      const cell = latestLegendListProps.CellRendererComponent({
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
      latestLegendListProps.onLayout?.({
        nativeEvent: { layout: { height: 300 } },
      });
      latestLegendListProps.onScroll?.({
        nativeEvent: {
          contentOffset: { y: 1000 },
          contentSize: { height: 7000 },
          layoutMeasurement: { height: 300 },
        },
      });
      measureCell(0);
      measureCell(24);
      latestLegendListProps.onViewableItemsChanged?.({
        viewableItems: [{ index: 12, item: manyNodes[12] }],
      });
      latestLegendListProps.onScrollBeginDrag?.();
    });

    act(() => {
      tree.update(
        <NativeReadingRenderer
          nodes={manyNodes}
          sentenceToNodeIndex={sentenceToNodeIndex}
          getCollocations={() => []}
        />,
      );
    });

    expect(
      tree.root.findAll((instance) => instance.props.testID === "token-0-focus"),
    ).not.toHaveLength(0);
    expect(
      tree.root.findAll((instance) => instance.props.testID === "token-24-focus"),
    ).toHaveLength(0);
  });

  it("keeps prose clipping disabled so dynamic heights stay stable", () => {
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    expect(latestLegendListProps.removeClippedSubviews).toBe(false);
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

      const tree = renderTree(
        <NativeReadingRenderer
          nodes={paragraphNodes}
          sentenceToNodeIndex={{ 0: 0, 1: 1, 8: 2 }}
          richSentenceWindow={{ centerIndex: 1, before: 1, after: 8 }}
          interactiveSentenceIndex={1}
          getCollocations={() => []}
          onWordPress={onWordPress}
        />,
      );

      const nearbyToken = tree.root.find(
        (instance) => instance.props.testID === "token-0-focus",
      );
      const distantToken = tree.root.find(
        (instance) => instance.props.testID === "token-8-focus",
      );

      const activeToken = tree.root.find(
        (instance) => instance.props.testID === "token-1-focus",
      );

      act(() => {
        activeToken.props.onPress({ stopPropagation: vi.fn() });
      });

      expect(onWordPress).toHaveBeenCalledWith(
        "focus",
        "Focus helps memory.",
        1,
      );

      act(() => {
        nearbyToken.props.onPress({ stopPropagation: vi.fn() });
      });

      expect(onWordPress).toHaveBeenCalledWith(
        "focus",
        "Focus on clarity.",
        0,
      );

      act(() => {
        distantToken.props.onPress({ stopPropagation: vi.fn() });
      });

      expect(onWordPress).toHaveBeenCalledWith(
        "focus",
        "Focus returns later.",
        8,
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
    const firstExtraData = latestLegendListProps.extraData;

    act(() => {
      tree.update(
        <NativeReadingRenderer
          nodes={paragraphNodes}
          sentenceToNodeIndex={sentenceToNodeIndex}
          interactiveSentenceIndex={1}
          getCollocations={getCollocations}
        />,
      );
    });

    expect(latestLegendListProps.extraData).toBe(firstExtraData);
  });

  it("updates visible sentence from measured sentence anchors during scroll", () => {
    const onVisibleSentenceChange = vi.fn();
    const tree = renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    act(() => {
      tree.root
        .find((instance) => instance.props.testID === "sentence-0")
        .props.onLayout({ nativeEvent: { layout: { y: 0 } } });
      tree.root
        .find((instance) => instance.props.testID === "sentence-1")
        .props.onLayout({ nativeEvent: { layout: { y: 88, height: 34 } } });
    });

    act(() => {
      latestLegendListProps.onScroll?.({
        nativeEvent: { contentOffset: { y: 295 } },
      });
    });

    expect(onVisibleSentenceChange).toHaveBeenLastCalledWith(1);
  });

  it("uses the sentence near the viewport center as the saved anchor", () => {
    const onVisibleSentenceChange = vi.fn();
    const tree = renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    act(() => {
      tree.root
        .find((instance) => instance.props.testID === "sentence-0")
        .props.onLayout({ nativeEvent: { layout: { y: 0 } } });
      tree.root
        .find((instance) => instance.props.testID === "sentence-1")
        .props.onLayout({ nativeEvent: { layout: { y: 88 } } });
    });
    onVisibleSentenceChange.mockClear();

    act(() => {
      latestLegendListProps.onScroll?.({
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
    const tree = renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    act(() => {
      tree.root
        .find((instance) => instance.props.testID === "sentence-0")
        .props.onLayout({ nativeEvent: { layout: { y: 0, height: 140 } } });
      tree.root
        .find((instance) => instance.props.testID === "sentence-1")
        .props.onLayout({ nativeEvent: { layout: { y: 160, height: 40 } } });
    });
    onVisibleSentenceChange.mockClear();

    act(() => {
      latestLegendListProps.onScroll?.({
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
    const tree = renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    act(() => {
      tree.root
        .find((instance) => instance.props.testID === "sentence-0")
        .props.onLayout({ nativeEvent: { layout: { y: 0 } } });
      tree.root
        .find((instance) => instance.props.testID === "sentence-1")
        .props.onLayout({ nativeEvent: { layout: { y: 88, height: 34 } } });
    });
    onVisibleSentenceChange.mockClear();

    act(() => {
      latestLegendListProps.onScroll?.({
        nativeEvent: { contentOffset: { y: 295 } },
      });
      latestLegendListProps.onScroll?.({
        nativeEvent: { contentOffset: { y: 296 } },
      });
    });

    expect(onVisibleSentenceChange).toHaveBeenCalledTimes(1);
    expect(onVisibleSentenceChange).toHaveBeenCalledWith(1);
  });

  it("does not let viewability overwrite measured sentence progress with paragraph start", () => {
    const onVisibleSentenceChange = vi.fn();
    const tree = renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    act(() => {
      tree.root
        .find((instance) => instance.props.testID === "sentence-0")
        .props.onLayout({ nativeEvent: { layout: { y: 0 } } });
      tree.root
        .find((instance) => instance.props.testID === "sentence-1")
        .props.onLayout({ nativeEvent: { layout: { y: 88 } } });
      latestLegendListProps.onScroll?.({
        nativeEvent: { contentOffset: { y: 295 } },
      });
    });

    expect(onVisibleSentenceChange).toHaveBeenLastCalledWith(1);
    onVisibleSentenceChange.mockClear();

    act(() => {
      latestLegendListProps.onViewableItemsChanged?.({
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
    const tree = renderTree(
      <NativeReadingRenderer
        nodes={bottomNodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1, 2: 1 }}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    act(() => {
      tree.root
        .find((instance) => instance.props.testID === "sentence-0")
        .props.onLayout({ nativeEvent: { layout: { y: 0 } } });
      tree.root
        .find((instance) => instance.props.testID === "sentence-1")
        .props.onLayout({ nativeEvent: { layout: { y: 88 } } });
      tree.root
        .find((instance) => instance.props.testID === "sentence-2")
        .props.onLayout({ nativeEvent: { layout: { y: 176 } } });
      latestLegendListProps.onScroll?.({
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
    const tree = renderTree(
      <NativeReadingRenderer
        nodes={noScrollNodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1, 2: 1 }}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    act(() => {
      latestLegendListProps.onLayout?.({
        nativeEvent: { layout: { height: 600 } },
      });
      latestLegendListProps.onContentSizeChange?.(0, 200);
      tree.root
        .find((instance) => instance.props.testID === "sentence-0")
        .props.onLayout({ nativeEvent: { layout: { y: 0, height: 40 } } });
      tree.root
        .find((instance) => instance.props.testID === "sentence-1")
        .props.onLayout({ nativeEvent: { layout: { y: 50, height: 40 } } });
      tree.root
        .find((instance) => instance.props.testID === "sentence-2")
        .props.onLayout({ nativeEvent: { layout: { y: 100, height: 40 } } });
    });

    expect(onVisibleSentenceChange).toHaveBeenLastCalledWith(2);
  });

  it("does not regress the bottom case after the no-scroll fix", () => {
    const onVisibleSentenceChange = vi.fn();
    const tree = renderTree(
      <NativeReadingRenderer
        nodes={[
          nodes[0],
          {
            kind: "paragraph",
            nodeId: "paragraph:bottom",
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
      tree.root
        .find((instance) => instance.props.testID === "sentence-0")
        .props.onLayout({ nativeEvent: { layout: { y: 0 } } });
      tree.root
        .find((instance) => instance.props.testID === "sentence-1")
        .props.onLayout({ nativeEvent: { layout: { y: 88 } } });
      tree.root
        .find((instance) => instance.props.testID === "sentence-2")
        .props.onLayout({ nativeEvent: { layout: { y: 176 } } });
      latestLegendListProps.onScroll?.({
        nativeEvent: {
          contentOffset: { y: 250 },
          contentSize: { height: 550 },
          layoutMeasurement: { height: 300 },
        },
      });
    });

    expect(onVisibleSentenceChange).toHaveBeenLastCalledWith(2);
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
      latestLegendListProps.onViewableItemsChanged?.({
        viewableItems: [{ index: 1, item: nodes[1] }],
      });
      latestLegendListProps.onViewableItemsChanged?.({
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
    const tree = renderTree(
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

    const sentence = tree.root.find(
      (instance) => instance.props.testID === "sentence-1",
    );

    act(() => {
      sentence.props.onLayout({ nativeEvent: { layout: { y: 88 } } });
    });

    expect(legendListApi.scrollToIndex).not.toHaveBeenCalled();
    expect(legendListApi.scrollToOffset).toHaveBeenLastCalledWith({
      animated: false,
      offset: 328,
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

  it("starts restored readers at the sentence owner item", () => {
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
        initialSentenceIndex={1}
      />,
    );

    expect(latestLegendListProps.initialScrollIndex).toBe(1);
    expect(latestLegendListProps.getItemLayout(null, 1)).toEqual({
      length: 176,
      offset: 92,
      index: 1,
    });
  });

  it("notifies restored jumps only after a measured fine adjustment", () => {
    legendListApi.scrollToIndex.mockClear();
    legendListApi.scrollToOffset.mockClear();
    const onSettled = vi.fn();

    const rendererRef = React.createRef<NativeReadingRendererHandle>();
    const tree = renderTree(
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
      tree.root
        .find((instance) => instance.props.testID === "sentence-1")
        .props.onLayout({ nativeEvent: { layout: { y: 88, height: 34 } } });
    });

    expect(onSettled).toHaveBeenCalledTimes(1);

    act(() => {
      latestLegendListProps.onContentSizeChange?.(360, 1400);
    });

    expect(onSettled).toHaveBeenCalledTimes(1);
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
      latestLegendListProps.onContentSizeChange?.(360, 1400);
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
    const tree = renderTree(
      <NativeReadingRenderer
        ref={rendererRef}
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    const sentence = tree.root.find(
      (instance) => instance.props.testID === "sentence-1",
    );

    act(() => {
      sentence.props.onLayout({ nativeEvent: { layout: { y: 88 } } });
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
    const tree = renderTree(
      <NativeReadingRenderer
        ref={rendererRef}
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    act(() => {
      latestLegendListProps.onLayout?.({
        nativeEvent: { layout: { height: 300 } },
      });
      tree.root
        .find((instance) => instance.props.testID === "sentence-1")
        .props.onLayout({ nativeEvent: { layout: { y: 88, height: 34 } } });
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
    const tree = renderTree(
      <NativeReadingRenderer
        ref={rendererRef}
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    act(() => {
      latestLegendListProps.onLayout?.({
        nativeEvent: { layout: { height: 300 } },
      });
      tree.root
        .find((instance) => instance.props.testID === "sentence-1")
        .props.onLayout({ nativeEvent: { layout: { y: 88, height: 34 } } });
    });

    act(() => {
      rendererRef.current?.jumpToSentence(1, {
        animated: false,
        align: "center",
      });
    });

    act(() => {
      latestLegendListProps.onContentSizeChange?.(360, 1400);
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

  it("keeps a recent sentence jump aligned when the target layout changes", () => {
    legendListApi.scrollToIndex.mockClear();
    legendListApi.scrollToOffset.mockClear();
    positionAtIndex
      .mockImplementationOnce((index: number) => index * 240)
      .mockImplementationOnce((index: number) => index * 260);

    const rendererRef = React.createRef<NativeReadingRendererHandle>();
    const tree = renderTree(
      <NativeReadingRenderer
        ref={rendererRef}
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    const sentence = tree.root.find(
      (instance) => instance.props.testID === "sentence-1",
    );

    act(() => {
      sentence.props.onLayout({ nativeEvent: { layout: { y: 88 } } });
    });

    act(() => {
      rendererRef.current?.jumpToSentence(1, { animated: false });
    });

    act(() => {
      sentence.props.onLayout({ nativeEvent: { layout: { y: 104 } } });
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
