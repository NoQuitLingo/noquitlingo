import React from "react";
import { act, create } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";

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
    Pressable: createHostComponent("Pressable"),
    Text: createHostComponent("Text"),
    View: createHostComponent("View"),
  };
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

import { NativeSentence, getNativeSentenceTokenStyle } from "./NativeSentence";

const renderTree = (element: React.ReactElement) => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(element);
  });
  return tree;
};

const flattenStyle = (style: unknown): Record<string, unknown> => {
  if (Array.isArray(style)) {
    return Object.assign({}, ...style.filter(Boolean));
  }
  return (style || {}) as Record<string, unknown>;
};

describe("getNativeSentenceTokenStyle", () => {
  it("does not shrink collocation token wrappers inside wrapped text rows", () => {
    expect(getNativeSentenceTokenStyle("collocation")).not.toMatchObject({
      flexShrink: 1,
    });
  });

  it("keeps rich underlines close while reserving plain sentence line height", () => {
    const tree = renderTree(
      <>
        <NativeSentence
          text="Focus on clarity."
          sentenceIndex={0}
          rich={false}
          renderMode="plain"
        />
        <NativeSentence
          text="Focus on clarity."
          sentenceIndex={1}
          rich={true}
          renderMode="visualRich"
        />
      </>,
    );

    const plainSentence = tree.root.find(
      (instance) => instance.props?.testID === "sentence-0",
    );
    const richSentence = tree.root.find(
      (instance) => instance.props?.testID === "sentence-1",
    );
    const plainText = plainSentence.findByType("Text");
    const richToken = richSentence.findAllByType("Text")[0];
    const plainStyle = flattenStyle(plainText.props.style);
    const richTokenStyle = flattenStyle(richToken.props.style);

    expect(richTokenStyle.fontSize).toBe(plainStyle.fontSize);
    expect(richTokenStyle.lineHeight).toBeLessThan(plainStyle.lineHeight as number);
    expect(
      (richTokenStyle.lineHeight as number) +
        (richTokenStyle.marginBottom as number),
    ).toBe(plainStyle.lineHeight);
  });
});
