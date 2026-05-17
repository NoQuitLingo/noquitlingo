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
    Animated: {
      View: createHostComponent("Animated.View"),
      Value: class {
        constructor(public value: number) {}

        interpolate(config: unknown) {
          return { type: "interpolation", config };
        }
      },
      loop: () => ({ start: vi.fn(), stop: vi.fn() }),
      sequence: () => ({}),
      timing: () => ({}),
    },
    StyleSheet: { create: (styles: unknown) => styles },
    Text: createHostComponent("Text"),
    View: createHostComponent("View"),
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

import {
  AudiobookSourcesLoadingSkeleton,
  NavHomeLoadingSkeleton,
  NavHomeCollectionLoadingSkeleton,
  ReadingSourcesLoadingSkeleton,
  VisualReadingSourcesLoadingSkeleton,
} from "./NavHomeSkeleton";

const renderTree = (element: React.ReactElement) => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(element);
  });
  return tree;
};

const visibleText = (tree: ReturnType<typeof create>) =>
  tree.root
    .findAllByType("Text")
    .map((node) =>
      node.children.filter((child) => typeof child === "string").join(""),
    )
    .join("\n");

describe("NavHomeSkeleton", () => {
  it("renders a full mobile home skeleton without visible loading copy", () => {
    const tree = renderTree(<NavHomeLoadingSkeleton contentWidth={360} />);
    const text = JSON.stringify(tree.toJSON());
    const copy = visibleText(tree);

    expect(text).toContain("Loading home dashboard");
    expect(copy).not.toContain("Loading home dashboard");
    expect(text).toContain("Continue Learning");
    expect(text).toContain("Explore Collections");
  });

  it("renders animated shimmer overlays on the full mobile home skeleton", () => {
    const tree = renderTree(<NavHomeLoadingSkeleton contentWidth={360} />);
    const shimmerNodes = tree.root.findAll(
      (node) => node.props.testID === "nav-home-skeleton-shimmer",
    );

    expect(shimmerNodes.length).toBeGreaterThan(0);
    expect(JSON.stringify(shimmerNodes[0].props.style)).toContain("translateX");
  });

  it("keeps shimmer overlays subtle instead of rendering a wide diagonal band", () => {
    const tree = renderTree(<NavHomeLoadingSkeleton contentWidth={360} />);
    const shimmerNode = tree.root.findAll(
      (node) => node.props.testID === "nav-home-skeleton-shimmer",
    )[0];
    const style = shimmerNode.props.style as Array<Record<string, unknown>>;
    const baseStyle = style[0] as { width?: number; backgroundColor?: string };
    const motionStyle = style[1] as {
      transform?: Array<Record<string, unknown>>;
    };

    expect(baseStyle.width).toBeLessThanOrEqual(32);
    expect(baseStyle.backgroundColor).not.toContain("0.56");
    expect(JSON.stringify(motionStyle.transform)).not.toContain("rotateZ");
  });

  it("renders home collection placeholders without visible loading copy or ActivityIndicator", () => {
    const tree = renderTree(<NavHomeCollectionLoadingSkeleton />);
    const copy = visibleText(tree);

    expect(tree.root.findAllByType("ActivityIndicator")).toHaveLength(0);
    expect(JSON.stringify(tree.toJSON())).toContain(
      "Loading source collections",
    );
    expect(copy).not.toContain("Loading source collections");
  });

  it.each([
    ["reading", ReadingSourcesLoadingSkeleton, "Loading reading sources"],
    ["audiobook", AudiobookSourcesLoadingSkeleton, "Loading audiobook sources"],
    [
      "visual reading",
      VisualReadingSourcesLoadingSkeleton,
      "Loading visual reading sources",
    ],
  ])(
    "renders %s placeholders with a collection-specific accessible label",
    (_name, SkeletonComponent, label) => {
      const tree = renderTree(<SkeletonComponent />);
      const text = JSON.stringify(tree.toJSON());
      const copy = visibleText(tree);

      expect(text).toContain(label);
      expect(text).not.toContain("Loading source collections");
      expect(copy).not.toContain(label);
      expect(
        tree.root.findAll(
          (node) => node.props.testID === "nav-source-grid-skeleton-card",
        ),
      ).not.toHaveLength(0);
      expect(
        tree.root.findAll(
          (node) => node.props.testID === "nav-home-collection-skeleton-card",
        ),
      ).toHaveLength(0);
    },
  );

  it("keeps home collection placeholders visually separate from source grid placeholders", () => {
    const tree = renderTree(<NavHomeCollectionLoadingSkeleton />);

    expect(
      tree.root.findAll(
        (node) => node.props.testID === "nav-home-collection-skeleton-card",
      ),
    ).not.toHaveLength(0);
    expect(
      tree.root.findAll(
        (node) => node.props.testID === "nav-source-grid-skeleton-card",
      ),
    ).toHaveLength(0);
  });

  it("renders animated shimmer overlays on source placeholders", () => {
    const tree = renderTree(<ReadingSourcesLoadingSkeleton />);
    const shimmerNodes = tree.root.findAll(
      (node) => node.props.testID === "nav-home-skeleton-shimmer",
    );

    expect(shimmerNodes.length).toBeGreaterThan(0);
  });
});
