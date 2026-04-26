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
    Modal: createHostComponent("Modal"),
    View: createHostComponent("View"),
    Text: createHostComponent("Text"),
    Image: createHostComponent("Image"),
    TouchableOpacity: createHostComponent("TouchableOpacity"),
    Dimensions: { get: () => ({ width: 390, height: 844 }) },
  };
});

vi.mock("lucide-react-native", () => ({
  X: (props: unknown) => React.createElement("X", props),
}));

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

import ImageLightbox from "./ImageLightbox";

const renderTree = (element: React.ReactElement) => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(element);
  });
  return tree;
};

describe("ImageLightbox", () => {
  it("renders caption and accessibility label for opened reading images", () => {
    const tree = renderTree(
      <ImageLightbox
        visible={true}
        imageUrl="https://cdn.example.com/image.jpg"
        altText="Map of London"
        caption="A historical map."
        onClose={vi.fn()}
      />,
    );

    const image = tree.root.findByType("Image");
    expect(image.props.accessibilityLabel).toBe("Map of London");
    expect(
      tree.root.find(
        (instance) =>
          instance.type === "Text" && instance.children.includes("A historical map."),
      ),
    ).toBeTruthy();
  });
});
