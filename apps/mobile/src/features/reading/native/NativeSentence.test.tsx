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

  it("keeps semantic token underlines close while preserving sentence line height", () => {
    const tree = renderTree(
      <NativeSentence text="Focus on clarity." sentenceIndex={0} />,
    );

    const sentence = tree.root.find(
      (instance) => instance.props?.testID === "sentence-0",
    );
    const token = sentence.findAllByType("Text")[0];
    const tokenStyle = flattenStyle(token.props.style);

    expect(tokenStyle.fontSize).toBe(18);
    expect(tokenStyle.lineHeight).toBe(22);
    expect(
      (tokenStyle.lineHeight as number) + (tokenStyle.marginBottom as number),
    ).toBe(34);
  });
});
