import React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const { mockImageGetSize } = vi.hoisted(() => ({
  mockImageGetSize: vi.fn(),
}));

vi.mock("react-native", async () => {
  const React = await import("react");

  const createHostComponent = (name: string) => {
    const Component = React.forwardRef<any, any>((props, ref) =>
      React.createElement(name, { ...props, ref }, props.children),
    );
    Component.displayName = name;
    return Component;
  };

  const Image = createHostComponent("Image") as any;
  Image.getSize = mockImageGetSize;

    return {
      View: createHostComponent("View"),
      Text: createHostComponent("Text"),
      Pressable: createHostComponent("Pressable"),
      InteractionManager: {
        runAfterInteractions: (callback: () => void) => {
          const timer = setTimeout(callback, 0);
          return { cancel: () => clearTimeout(timer) };
        },
      },
      Image,
    };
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

beforeEach(() => {
  mockImageGetSize.mockReset();
});

import { NativeImageBlock } from "./NativeImageBlock";
import { NativeParagraphBlock } from "./NativeParagraphBlock";
import type { NativeImageNode, NativeParagraphNode } from "./types";

const renderTree = (element: React.ReactElement) => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(element);
  });
  return tree;
};

const flattenStyle = (style: unknown): Record<string, unknown> => {
  if (Array.isArray(style)) {
    return Object.assign({}, ...style.map(flattenStyle));
  }
  return (style || {}) as Record<string, unknown>;
};

const paragraphNode: NativeParagraphNode = {
  kind: "paragraph",
  nodeId: "paragraph:1",
  blockIndex: 1,
  sentenceStartIndex: 4,
  sentenceEndIndex: 5,
  sentences: ["Focus on clarity.", "Big deal thinking matters."],
};

const imageNode: NativeImageNode = {
  kind: "image",
  nodeId: "image:2",
  blockIndex: 2,
  imagePath: "images/cover.jpg",
  alt: "Cover",
  caption: "Caption",
};

describe("NativeParagraphBlock", () => {
  it("renders sentences in order and reports layout by sentence index", () => {
    const onSentenceLayout = vi.fn();

    const tree = renderTree(
      <NativeParagraphBlock
        node={paragraphNode}
        showHighlights={true}
        getCollocations={() => []}
        onSentenceLayout={onSentenceLayout}
        onWordPress={vi.fn()}
      />,
    );

    const sentenceNodes = tree.root.findAll(
      (instance) =>
        (instance.type === "View" || instance.type === "Pressable") &&
        typeof instance.props.testID === "string" &&
        instance.props.testID.startsWith("sentence-"),
    );

    expect(sentenceNodes.map((instance) => instance.props.testID)).toEqual([
      "sentence-4",
      "sentence-5",
    ]);

    act(() => {
      sentenceNodes[0].props.onLayout({
        nativeEvent: { layout: { y: 32 } },
      });
    });

    expect(onSentenceLayout).toHaveBeenCalledWith(4, 32, undefined);
  });

  it("emits the selected word together with its source sentence", async () => {
    vi.useFakeTimers();
    const onWordPress = vi.fn();
    try {
      const tree = renderTree(
        <NativeParagraphBlock
          node={paragraphNode}
          showHighlights={true}
          getCollocations={() => []}
          onSentenceLayout={vi.fn()}
          onWordPress={onWordPress}
          studyWordSet={new Set(["focus"])}
        />,
      );

      const token = tree.root.find(
        (instance) => instance.props.testID === "token-4-focus",
      );

      act(() => {
        token.props.onPress();
      });

      expect(onWordPress).toHaveBeenCalledWith("focus", "Focus on clarity.", 4);
      await act(async () => {
        vi.runAllTimers();
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps highlighted token decoration attached to the text span", () => {
    const tree = renderTree(
      <NativeParagraphBlock
        node={paragraphNode}
        showHighlights={true}
        getCollocations={() => []}
        onSentenceLayout={vi.fn()}
        onWordPress={vi.fn()}
        studyWordSet={new Set(["focus"])}
      />,
    );

    const token = tree.root.find(
      (instance) => instance.props.testID === "token-4-focus",
    );

    expect(flattenStyle(token.props.style)).toMatchObject({
      backgroundColor: "rgba(255, 192, 0, 0.1)",
    });
  });

  it("expands token touch targets so marker taps are reliable", () => {
    const tree = renderTree(
      <NativeParagraphBlock
        node={paragraphNode}
        showHighlights={true}
        getCollocations={() => []}
        onSentenceLayout={vi.fn()}
        onWordPress={vi.fn()}
      />,
    );

    const token = tree.root.find(
      (instance) => instance.props.testID === "token-4-focus",
    );

    expect(token.props.pressRetentionOffset).toMatchObject({
      bottom: 8,
      left: 4,
      right: 4,
      top: 8,
    });
  });

  it("keeps the tapped marker highlight synchronous while deferring cross-sentence highlights", async () => {
    vi.useFakeTimers();
    try {
      const tree = renderTree(
        <NativeParagraphBlock
          node={{
            ...paragraphNode,
            sentences: ["Focus on clarity.", "Focus helps memory."],
          }}
          showHighlights={true}
          getCollocations={() => []}
          onSentenceLayout={vi.fn()}
          onWordPress={vi.fn()}
        />,
      );

      const sourceToken = tree.root.find(
        (instance) => instance.props.testID === "token-4-focus",
      );
      const matchingToken = tree.root.find(
        (instance) => instance.props.testID === "token-5-focus",
      );

      act(() => {
        sourceToken.props.onPress();
      });

      expect(flattenStyle(sourceToken.props.style)).toMatchObject({
        backgroundColor: "rgba(255, 192, 0, 0.1)",
      });
      expect(flattenStyle(matchingToken.props.style)).not.toMatchObject({
        backgroundColor: "rgba(255, 192, 0, 0.1)",
      });

      await act(async () => {
        vi.runAllTimers();
      });

      expect(flattenStyle(matchingToken.props.style)).toMatchObject({
        backgroundColor: "rgba(255, 192, 0, 0.1)",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not wire sentence-level taps unless the sentence is marked unclear", () => {
    const tree = renderTree(
      <NativeParagraphBlock
        node={paragraphNode}
        showHighlights={true}
        getCollocations={() => []}
        onSentenceLayout={vi.fn()}
        onWordPress={vi.fn()}
        onSentencePress={vi.fn()}
      />,
    );

    const sentence = tree.root.find(
      (instance) => instance.type === "View" && instance.props.testID === "sentence-4",
    );

    expect(sentence.props.onPress).toBeUndefined();
  });

  it("passes unclear sentence info through sentence-level taps", () => {
    const onSentencePress = vi.fn();
    const unclearInfo = { unclear_choice: "grammar", sentence_index: 4 };

    const tree = renderTree(
      <NativeParagraphBlock
        node={paragraphNode}
        showHighlights={true}
        getCollocations={() => []}
        onSentenceLayout={vi.fn()}
        onWordPress={vi.fn()}
        onSentencePress={onSentencePress}
        unclearSentenceMap={{ 4: unclearInfo }}
      />,
    );

    const sentence = tree.root.find(
      (instance) => instance.type === "Pressable" && instance.props.testID === "sentence-4",
    );

    act(() => {
      sentence.props.onPress();
    });

    expect(onSentencePress).toHaveBeenCalledWith(
      "Focus on clarity.",
      4,
      unclearInfo,
    );
  });
});

describe("NativeImageBlock", () => {
  it("renders the provided mobile image asset url", () => {
    const tree = renderTree(
      <NativeImageBlock
        node={imageNode}
        imageUrl="https://cdn.example.com/cover.jpg"
      />,
    );

    const image = tree.root.findByType("Image");
    expect(image.props.source).toEqual({
      uri: "https://cdn.example.com/cover.jpg",
    });
  });

  it("passes image alt and caption into lightbox presses", () => {
    const onPressImage = vi.fn();
    const tree = renderTree(
      <NativeImageBlock
        node={imageNode}
        imageUrl="https://cdn.example.com/cover.jpg"
        onPressImage={onPressImage}
      />,
    );

    const pressable = tree.root.find(
      (instance) => instance.type === "Pressable" && instance.props.testID === "image-2",
    );

    act(() => {
      pressable.props.onPress();
    });

    expect(onPressImage).toHaveBeenCalledWith(
      "https://cdn.example.com/cover.jpg",
      "Cover",
      "Caption",
    );
  });

  it("uses remote image dimensions when backend metadata is missing", async () => {
    const tree = renderTree(
      <NativeImageBlock
        node={imageNode}
        imageUrl="https://cdn.example.com/page.jpg"
      />,
    );

    expect(mockImageGetSize).toHaveBeenCalledWith(
      "https://cdn.example.com/page.jpg",
      expect.any(Function),
      expect.any(Function),
    );

    await act(async () => {
      const [, onSuccess] = mockImageGetSize.mock.calls[0];
      onSuccess(900, 1600);
    });

    const image = tree.root.findByType("Image");
    expect(image.props.style).toMatchObject({ aspectRatio: 900 / 1600 });
  });

  it("keeps fallback dimensions when remote size resolution is disabled", async () => {
    const tree = renderTree(
      <NativeImageBlock
        node={imageNode}
        imageUrl="https://cdn.example.com/page.jpg"
        fallbackAspectRatio={1.4}
        resolveMissingDimensions={false}
      />,
    );

    expect(mockImageGetSize).not.toHaveBeenCalled();

    const image = tree.root.findByType("Image");
    expect(image.props.style).toMatchObject({ aspectRatio: 1.4 });
  });
});
