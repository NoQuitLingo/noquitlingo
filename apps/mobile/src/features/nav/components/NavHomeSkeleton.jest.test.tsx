import React from "react";
import { Text } from "react-native";
import { render } from "@testing-library/react-native";

import {
  AudiobookSourcesLoadingSkeleton,
  NavHomeCollectionLoadingSkeleton,
  NavHomeLoadingSkeleton,
  ReadingSourcesLoadingSkeleton,
  VisualReadingSourcesLoadingSkeleton,
} from "./NavHomeSkeleton";

const visibleText = (view: ReturnType<typeof render>) =>
  view.root
    .findAllByType(Text)
    .map((node) =>
      node.children.filter((child) => typeof child === "string").join(""),
    )
    .join("\n");

describe("NavHomeSkeleton", () => {
  it("renders a full mobile home skeleton without visible loading copy", () => {
    const view = render(<NavHomeLoadingSkeleton contentWidth={360} />);
    const text = JSON.stringify(view.toJSON());
    const copy = visibleText(view);

    expect(text).toContain("Loading home dashboard");
    expect(copy).not.toContain("Loading home dashboard");
    expect(text).not.toContain("Continue Learning");
    expect(text).not.toContain("Explore Collections");
    expect(text).not.toContain("book-cover-points");
  });

  it("renders animated shimmer overlays on the full mobile home skeleton", () => {
    const view = render(<NavHomeLoadingSkeleton contentWidth={360} />);
    const shimmerNodes = view.UNSAFE_getAllByProps({
      testID: "nav-home-skeleton-shimmer",
    });

    expect(shimmerNodes.length).toBeGreaterThan(0);
    expect(JSON.stringify(shimmerNodes[0].props.style)).toContain("translateX");
  });

  it("keeps shimmer overlays subtle instead of rendering a wide diagonal band", () => {
    const view = render(<NavHomeLoadingSkeleton contentWidth={360} />);
    const shimmerNode = view.UNSAFE_getAllByProps({
      testID: "nav-home-skeleton-shimmer",
    })[0];
    const style = shimmerNode.props.style as Array<Record<string, unknown>>;
    const baseStyle = style[0] as { width?: number; backgroundColor?: string };
    const motionStyle = style[1] as {
      transform?: Array<Record<string, unknown>>;
    };

    expect(baseStyle.width).toBeLessThanOrEqual(32);
    expect(baseStyle.backgroundColor).not.toContain("0.56");
    expect(JSON.stringify(motionStyle.transform)).not.toContain("rotateZ");
  });

  it("renders home collection placeholders without visible loading copy", () => {
    const view = render(<NavHomeCollectionLoadingSkeleton />);
    const copy = visibleText(view);

    expect(JSON.stringify(view.toJSON())).toContain(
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
      const view = render(<SkeletonComponent />);
      const text = JSON.stringify(view.toJSON());
      const copy = visibleText(view);

      expect(text).toContain(label);
      expect(text).not.toContain("Loading source collections");
      expect(copy).not.toContain(label);
      expect(
        view.UNSAFE_getAllByProps({ testID: "nav-source-grid-skeleton-card" }),
      ).not.toHaveLength(0);
      expect(
        view.UNSAFE_queryAllByProps({
          testID: "nav-home-collection-skeleton-card",
        }),
      ).toHaveLength(0);
    },
  );

  it("keeps home collection placeholders visually separate from source grid placeholders", () => {
    const view = render(<NavHomeCollectionLoadingSkeleton />);
    const collectionPlaceholders = view.UNSAFE_getAllByProps({
      testID: "nav-home-collection-skeleton-card",
    });

    expect(collectionPlaceholders).not.toHaveLength(0);
    expect(collectionPlaceholders[0].props.className).toContain("border-t");
    expect(collectionPlaceholders[0].props.className).not.toContain(
      "rounded-2xl",
    );
    expect(
      view.UNSAFE_queryAllByProps({ testID: "nav-source-grid-skeleton-card" }),
    ).toHaveLength(0);
  });
});
