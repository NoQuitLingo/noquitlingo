import React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, describe, expect, it, vi } from "vitest";

let latestLegendListProps: any;
const positionAtIndex = vi.fn((index: number) => index * 240);
const legendListApi = {
  scrollToIndex: vi.fn(),
  scrollToOffset: vi.fn(),
  getState: vi.fn(() => ({
    positionAtIndex,
  })),
};

vi.mock("react-native", async () => {
  const React = await import("react");

  const createHostComponent = (name: string) => {
    const Component = React.forwardRef<any, any>((props, ref) =>
      React.createElement(name, { ...props, ref }, props.children),
    );
    Component.displayName = name;
    return Component;
  };

  return {
    View: createHostComponent("View"),
    Text: createHostComponent("Text"),
    Pressable: createHostComponent("Pressable"),
    Image: createHostComponent("Image"),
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

import {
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

  it("does not scan every list item position when viewability changes", () => {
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
    expect(positionAtIndex).not.toHaveBeenCalled();
  });

  it("does not read list item positions for every rendered sentence layout", () => {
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

    const tree = renderTree(
      <NativeReadingRenderer
        nodes={manyNodes}
        sentenceToNodeIndex={sentenceToNodeIndex}
        getCollocations={() => []}
      />,
    );

    positionAtIndex.mockClear();
    act(() => {
      for (let index = 0; index < manyNodes.length; index += 1) {
        tree.root
          .find((instance) => instance.props.testID === `sentence-${index}`)
          .props.onLayout({ nativeEvent: { layout: { y: index * 80 } } });
      }
    });

    expect(positionAtIndex).not.toHaveBeenCalled();
  });

  it("enables LegendList recycling and dynamic size estimates", () => {
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    expect(latestLegendListProps.recycleItems).toBe(true);
    expect(latestLegendListProps.getEstimatedItemSize(0, nodes[0], "heading")).toBeGreaterThan(0);
    expect(latestLegendListProps.getEstimatedItemSize(1, nodes[1], "paragraph")).toBeGreaterThan(0);
  });

  it("provides item types so heterogeneous reading cells recycle separately", () => {
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    expect(latestLegendListProps.getItemType(nodes[0], 0)).toBe("heading");
    expect(latestLegendListProps.getItemType(nodes[1], 1)).toBe("paragraph");
  });

  it("uses getCollocations as extraData so loaded underlines refresh visible cells", () => {
    const getCollocations = vi.fn(() => []);

    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={getCollocations}
      />,
    );

    expect(latestLegendListProps.extraData.getCollocations).toBe(getCollocations);
  });

  it("keeps draw distance bounded so first paint stays cheap", () => {
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
      />,
    );

    expect(latestLegendListProps.drawDistance).toBeGreaterThanOrEqual(1000);
    expect(latestLegendListProps.drawDistance).toBeLessThanOrEqual(2500);
  });

  it("updates visible sentence from the first viewable paragraph", () => {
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
    });

    expect(onVisibleSentenceChange).toHaveBeenLastCalledWith(0);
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

  it("uses the sentence absolute offset for deferred sentence jumps once layout is known", () => {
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

    expect(legendListApi.scrollToIndex).toHaveBeenCalledWith({
      animated: true,
      index: 1,
    });
    expect(legendListApi.scrollToOffset).not.toHaveBeenCalled();

    const sentence = tree.root.find(
      (instance) => instance.props.testID === "sentence-1",
    );

    act(() => {
      sentence.props.onLayout({ nativeEvent: { layout: { y: 88 } } });
    });

    expect(legendListApi.scrollToIndex).toHaveBeenCalledTimes(1);
    expect(legendListApi.scrollToOffset).toHaveBeenLastCalledWith({
      animated: false,
      offset: 328,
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
});
