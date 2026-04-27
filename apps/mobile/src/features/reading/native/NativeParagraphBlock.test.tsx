import React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, describe, expect, it, vi } from "vitest";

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
        instance.type === "Pressable" &&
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

    expect(onSentenceLayout).toHaveBeenCalledWith(4, 32);
  });

  it("emits the selected word together with its source sentence", () => {
    const onWordPress = vi.fn();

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
  });

  it("keeps token borders visually close to highlighted text", () => {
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
    const tokenText = token.findByType("Text");

    expect(token.props.style).toMatchObject({
      borderBottomColor: "#e6a817",
      borderBottomWidth: 1.5,
    });
    expect(tokenText.props.style).toMatchObject({
      fontSize: 18,
      lineHeight: 26,
    });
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
      (instance) => instance.type === "Pressable" && instance.props.testID === "sentence-4",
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
});
