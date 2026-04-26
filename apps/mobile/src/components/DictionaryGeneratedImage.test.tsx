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
    Image: createHostComponent("Image"),
    StyleSheet: { create: (styles: unknown) => styles },
  };
});

import { DictionaryGeneratedImage } from "./DictionaryGeneratedImage";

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

const renderTree = (element: React.ReactElement) => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(element);
  });
  return tree;
};

describe("DictionaryGeneratedImage", () => {
  it("renders generated image data as an image source", () => {
    const tree = renderTree(
      <DictionaryGeneratedImage
        imageUrl="data:image/png;base64,abc"
        altText="AI visualization for clarity"
      />,
    );

    const image = tree.root.find(
      (instance) => instance.props.testID === "dictionary-generated-image",
    );
    expect(image.props.source).toEqual({ uri: "data:image/png;base64,abc" });
    expect(image.props.accessibilityLabel).toBe("AI visualization for clarity");
  });
});
