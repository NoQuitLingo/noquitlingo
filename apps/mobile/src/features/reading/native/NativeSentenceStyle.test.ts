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
  it("keeps queried study-word highlights visible with an orange native border", () => {
    expect(getNativeSentenceTokenStyle("study-word")).toMatchObject({
      backgroundColor: "rgba(255, 192, 0, 0.1)",
      borderBottomColor: "#e6a817",
      borderBottomWidth: 1.5,
      borderRadius: 4,
      borderStyle: "solid",
      paddingHorizontal: 2,
    });
    expect(getNativeSentenceTokenStyle("study-word")).not.toHaveProperty(
      "textDecorationLine",
    );
  });

  it("keeps vocab and collocation emphasis distinct", () => {
    expect(getNativeSentenceTokenStyle("vocab")).toMatchObject({
      backgroundColor: "rgba(28, 28, 30, 0.05)",
      borderBottomColor: "rgba(28, 28, 30, 0.7)",
      borderBottomWidth: 1.5,
      borderRadius: 2,
      borderStyle: "dotted",
    });
    expect(getNativeSentenceTokenStyle("vocab")).not.toHaveProperty(
      "textDecorationLine",
    );

    expect(getNativeSentenceTokenStyle("collocation")).toMatchObject({
      borderBottomColor: "rgba(0, 0, 0, 0.7)",
      borderBottomWidth: 1.5,
      borderStyle: "solid",
      paddingHorizontal: 2,
    });
    expect(getNativeSentenceTokenStyle("collocation")).not.toHaveProperty(
      "textDecorationLine",
    );
    expect(getNativeSentenceTokenStyle("collocation")).not.toHaveProperty(
      "backgroundColor",
    );
  });

  it("allows multi-word interactive tokens to shrink instead of clipping trailing words", () => {
    expect(getNativeSentenceTokenStyle("collocation")).toMatchObject({
      flexShrink: 1,
      maxWidth: "100%",
    });
    expect(getNativeSentenceTokenStyle("study-phrase")).toMatchObject({
      flexShrink: 1,
      maxWidth: "100%",
    });
  });

  it("keeps queried phrase highlights visible with an orange native border", () => {
    expect(getNativeSentenceTokenStyle("study-phrase")).toMatchObject({
      paddingHorizontal: 4,
      paddingVertical: 2,
      backgroundColor: "rgba(255, 192, 0, 0.1)",
      borderBottomColor: "#e6a817",
      borderBottomWidth: 1.5,
      borderRadius: 4,
      borderStyle: "solid",
    });
    expect(getNativeSentenceTokenStyle("study-phrase")).not.toHaveProperty(
      "textDecorationLine",
    );
  });
});
