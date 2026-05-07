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

import { getNativeSentenceTokenStyle } from "./NativeSentence";

describe("getNativeSentenceTokenStyle", () => {
  it("does not shrink collocation token wrappers inside wrapped text rows", () => {
    expect(getNativeSentenceTokenStyle("collocation")).not.toMatchObject({
      flexShrink: 1,
    });
  });
});
