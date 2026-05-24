import React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.stubGlobal("React", React);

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
    StyleSheet: { create: (styles: unknown) => styles, absoluteFillObject: {} },
    Text: createHostComponent("Text"),
    TouchableOpacity: createHostComponent("TouchableOpacity"),
    View: createHostComponent("View"),
  };
});

vi.mock("expo-image", async () => {
  const React = await import("react");
  return {
    Image: (props: Record<string, unknown>) =>
      React.createElement("ExpoImage", props),
  };
});

vi.mock("lucide-react-native", () => ({
  ArrowRight: () => null,
  Compass: () => null,
}));

vi.mock("../../utils/navHelpers", () => ({
  buildImageSource: (uri: string) => ({ uri }),
  withTone: (index: number) => ({
    base: `base-${index}`,
    orb: `orb-${index}`,
  }),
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

import { CoverCard, MiniCoverStack } from "./NavCards";

const renderTree = (element: React.ReactElement) => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(element);
  });
  return tree;
};

describe("MiniCoverStack", () => {
  it("does not synthesize collection fallback covers when there are no sources", () => {
    const tree = renderTree(<MiniCoverStack sources={[]} />);

    expect(JSON.stringify(tree.toJSON())).not.toContain("VR");
  });

  it("renders only actual source covers instead of padding to three covers", () => {
    const tree = renderTree(
      <MiniCoverStack
        sources={[
          {
            toneIndex: 1,
            coverGlyph: "AB",
          },
        ]}
      />,
    );
    const text = JSON.stringify(tree.toJSON());

    expect(text).toContain("AB");
    expect(text).not.toContain("AS");
  });
});

describe("CoverCard", () => {
  it("renders a failed badge when a problem label is provided", () => {
    const tree = renderTree(
      <CoverCard
        title="Dragon Ball Volume 1"
        subtitle="Local EPUB Library"
        coverGlyph="DB"
        toneIndex={0}
        typeLabel="EPUB"
        problemLabel="FAILED"
      />,
    );

    expect(JSON.stringify(tree.toJSON())).toContain("FAILED");
  });
});
