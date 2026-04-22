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
    View: createHostComponent("View"),
    Text: createHostComponent("Text"),
    Pressable: createHostComponent("Pressable"),
  };
});

import { getNativeSentenceTokenStyle } from "./NativeSentence";

describe("getNativeSentenceTokenStyle", () => {
  it("keeps study highlights visually aligned with the legacy reading renderer", () => {
    expect(getNativeSentenceTokenStyle("study-word")).toMatchObject({
      backgroundColor: "rgba(255, 192, 0, 0.1)",
      textDecorationColor: "#e6a817",
      textDecorationLine: "underline",
      borderRadius: 2,
      paddingHorizontal: 2,
    });
  });

  it("keeps vocab and collocation emphasis distinct", () => {
    expect(getNativeSentenceTokenStyle("vocab")).toMatchObject({
      backgroundColor: "rgba(28, 28, 30, 0.05)",
      textDecorationColor: "rgba(28, 28, 30, 0.7)",
      textDecorationLine: "underline",
      textDecorationStyle: "dotted",
      borderRadius: 2,
    });

    expect(getNativeSentenceTokenStyle("collocation")).toMatchObject({
      textDecorationColor: "rgba(0, 0, 0, 0.7)",
      textDecorationLine: "underline",
      paddingHorizontal: 2,
    });
    expect(getNativeSentenceTokenStyle("collocation")).not.toHaveProperty(
      "backgroundColor",
    );
  });

  it("gives studied phrases a slightly roomier pill than single-word study highlights", () => {
    expect(getNativeSentenceTokenStyle("study-phrase")).toMatchObject({
      paddingHorizontal: 4,
      paddingVertical: 1,
      backgroundColor: "rgba(255, 192, 0, 0.1)",
      textDecorationColor: "#e6a817",
      textDecorationLine: "underline",
    });
  });
});
