import React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, describe, expect, it, vi } from "vitest";

let latestFlashListProps: any;
const flashListApi = {
  scrollToIndex: vi.fn(),
  scrollToOffset: vi.fn(),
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
      flatten: (style: any) => style,
    },
  };
});

vi.mock("@shopify/flash-list", async () => {
  const React = await import("react");

  const FlashList = React.forwardRef<any, any>((props, ref) => {
    latestFlashListProps = props;
    React.useImperativeHandle(ref, () => flashListApi);

    return React.createElement(
      "FlashList",
      { testID: "flash-list" },
      (props.data || []).map((item: any, index: number) => {
        const child = props.renderItem({ item, index });

        if (props.CellRendererComponent) {
          return React.createElement(props.CellRendererComponent, {
            key: item.nodeId || index,
            index,
            style: { top: index * 240 },
            children: child,
          });
        }

        return React.createElement(
          React.Fragment,
          { key: item.nodeId || index },
          child,
        );
      }),
    );
  });

  return { FlashList };
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const originalConsoleError = console.error;
const consoleErrorSpy = vi
  .spyOn(console, "error")
  .mockImplementation((...args: Parameters<typeof console.error>) => {
    if (
      typeof args[0] === "string" &&
      args[0].includes("react-test-renderer is deprecated")
    ) {
      return;
    }

    originalConsoleError(...args);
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
  let tree!: ReturnType<typeof create>;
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

    expect(latestFlashListProps.data[0]).toMatchObject({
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

  it("renders normalized nodes through FlashList and exposes visible sentence changes", () => {
    const onVisibleSentenceChange = vi.fn();

    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    expect(latestFlashListProps.data).toEqual(nodes);

    act(() => {
      latestFlashListProps.onViewableItemsChanged?.({
        viewableItems: [{ index: 1, item: nodes[1] }],
      });
    });

    expect(onVisibleSentenceChange).toHaveBeenCalledWith(0);
  });

  it("uses initialScrollIndex to open resumed articles near the target sentence on first paint", () => {
    renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        initialSentenceIndex={1}
        getCollocations={() => []}
      />,
    );

    expect(latestFlashListProps.initialScrollIndex).toBe(1);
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

    const sentenceZero = tree.root.find(
      (instance) => instance.props.testID === "sentence-0",
    );
    const sentenceOne = tree.root.find(
      (instance) => instance.props.testID === "sentence-1",
    );

    act(() => {
      sentenceZero.props.onLayout({ nativeEvent: { layout: { y: 0 } } });
      sentenceOne.props.onLayout({ nativeEvent: { layout: { y: 140 } } });
    });

    act(() => {
      latestFlashListProps.onScroll?.({
        nativeEvent: { contentOffset: { y: 345 } },
      });
    });

    expect(onVisibleSentenceChange).toHaveBeenLastCalledWith(1);
  });

  it("does not let paragraph viewability overwrite measured sentence progress", () => {
    const onVisibleSentenceChange = vi.fn();
    const tree = renderTree(
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 1, 1: 1 }}
        getCollocations={() => []}
        onVisibleSentenceChange={onVisibleSentenceChange}
      />,
    );

    const sentenceZero = tree.root.find(
      (instance) => instance.props.testID === "sentence-0",
    );
    const sentenceOne = tree.root.find(
      (instance) => instance.props.testID === "sentence-1",
    );

    act(() => {
      sentenceZero.props.onLayout({ nativeEvent: { layout: { y: 0 } } });
      sentenceOne.props.onLayout({ nativeEvent: { layout: { y: 140 } } });
    });

    act(() => {
      latestFlashListProps.onScroll?.({
        nativeEvent: { contentOffset: { y: 345 } },
      });
    });

    expect(onVisibleSentenceChange).toHaveBeenLastCalledWith(1);

    act(() => {
      latestFlashListProps.onViewableItemsChanged?.({
        viewableItems: [{ index: 1, item: nodes[1] }],
      });
    });

    expect(onVisibleSentenceChange).toHaveBeenLastCalledWith(1);
  });

  it("uses the sentence absolute offset for deferred sentence jumps once layout is known", () => {
    flashListApi.scrollToIndex.mockClear();
    flashListApi.scrollToOffset.mockClear();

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

    expect(flashListApi.scrollToIndex).toHaveBeenCalledWith({
      animated: true,
      index: 1,
      viewPosition: 0,
    });
    expect(flashListApi.scrollToOffset).not.toHaveBeenCalled();

    const sentence = tree.root.find(
      (instance) => instance.props.testID === "sentence-1",
    );

    act(() => {
      sentence.props.onLayout({ nativeEvent: { layout: { y: 88 } } });
    });

    expect(flashListApi.scrollToIndex).toHaveBeenCalledTimes(1);
    expect(flashListApi.scrollToOffset).toHaveBeenLastCalledWith({
      animated: false,
      offset: 328,
    });
  });

  it("uses the measured sentence absolute offset immediately when it is already known", () => {
    flashListApi.scrollToIndex.mockClear();
    flashListApi.scrollToOffset.mockClear();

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

    expect(flashListApi.scrollToIndex).not.toHaveBeenCalled();
    expect(flashListApi.scrollToOffset).toHaveBeenCalledWith({
      animated: true,
      offset: 328,
    });
  });
});
