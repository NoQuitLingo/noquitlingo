import React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, describe, expect, it, vi } from "vitest";

import type { SourceCard } from "../navTypes";

let latestFlatListProps: any;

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

vi.mock("react-native", async () => {
  const React = await import("react");

  const createHostComponent = (name: string) => {
    const Component = React.forwardRef<any, any>((props, ref) =>
      React.createElement(name, { ...props, ref }, props.children),
    );
    Component.displayName = name;
    return Component;
  };

  const FlatList = React.forwardRef<any, any>((props, ref) => {
    latestFlatListProps = props;
    return React.createElement(
      "FlatList",
      { ...props, ref },
      (props.data || []).slice(0, props.initialNumToRender || 10).map(
        (item: SourceCard, index: number) =>
          React.createElement(
            React.Fragment,
            { key: props.keyExtractor?.(item) || item.id },
            props.renderItem({ item, index }),
          ),
      ),
    );
  });
  FlatList.displayName = "FlatList";

  return {
    FlatList,
    Image: createHostComponent("Image"),
    Text: createHostComponent("Text"),
    TouchableOpacity: createHostComponent("TouchableOpacity"),
    View: createHostComponent("View"),
    StyleSheet: {
      create: (styles: any) => styles,
      flatten: (style: any) => style,
    },
  };
});

vi.mock("../../../components/nav/NavCards", () => ({
  CoverCard: ({ modeBadge, title }: { modeBadge?: string; title: string }) =>
    React.createElement("CoverCard", { modeBadge, title }, modeBadge),
}));

vi.mock("../../../styles/nativeWindFallbacks", () => ({
  nativeWindFallbacks: {
    borderDefault: {},
    warningSoft: {},
  },
}));

import { NavSourceGrid } from "./NavSourceGrid";

const collectVisibleText = (node: unknown): string[] => {
  if (typeof node === "string") return [node];
  if (!node || typeof node !== "object") return [];
  const children = (node as { children?: unknown[] }).children;
  if (!Array.isArray(children)) return [];
  return children.flatMap(collectVisibleText);
};

const makeSource = (index: number): SourceCard => ({
  id: `epub:local:book-${index}`,
  sourceType: "epub",
  itemId: `book-${index}`,
  collectionId: "reading",
  title: `Book ${index}`,
  subtitle: "Local EPUB Library",
  summary: "Ready",
  stat: "Ready",
  coverGlyph: "BK",
  toneIndex: index,
});

describe("NavSourceGrid", () => {
  it("virtualizes source cards instead of rendering the entire collection eagerly", async () => {
    const sources = Array.from({ length: 80 }, (_, index) => makeSource(index));

    await act(async () => {
      create(
        <NavSourceGrid
          sources={sources}
          sourceCardWidth={160}
          resolveRenderCoverUri={(uri) => uri}
          onOpenSource={vi.fn()}
        />,
      );
    });

    expect(latestFlatListProps.data).toBe(sources);
    expect(latestFlatListProps.numColumns).toBe(2);
    expect(latestFlatListProps.columnWrapperStyle).toMatchObject({ columnGap: 14 });
    expect(latestFlatListProps.initialNumToRender).toBeLessThan(sources.length);
    expect(latestFlatListProps.maxToRenderPerBatch).toBeLessThan(sources.length);
    expect(latestFlatListProps.removeClippedSubviews).toBe(true);
  });

  it("uses a custom source card renderer without disabling FlatList virtualization", async () => {
    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        <NavSourceGrid
          sources={[makeSource(1)]}
          sourceCardWidth={160}
          resolveRenderCoverUri={(uri) => uri}
          onOpenSource={vi.fn()}
          renderSourceCard={({ source }) =>
            React.createElement("Text", null, `custom:${source.title}`)
          }
        />,
      );
    });

    expect(latestFlatListProps.numColumns).toBe(2);
    expect(latestFlatListProps.initialNumToRender).toBeLessThan(80);
    expect(latestFlatListProps.maxToRenderPerBatch).toBeLessThan(80);
    expect(collectVisibleText(tree.toJSON())).toContain("custom:Book 1");
  });

  it("keeps failed source details behind the cover badge tooltip", async () => {
    const source = {
      ...makeSource(1),
      isProblem: true,
      problemTitle: "Conversion failed",
      problemText: "AZW3 conversion failed. Import a DRM-free EPUB instead.",
    };

    let tree!: ReturnType<typeof create>;
    await act(async () => {
      tree = create(
        <NavSourceGrid
          sources={[source]}
          sourceCardWidth={160}
          resolveRenderCoverUri={(uri) => uri}
          onOpenSource={vi.fn()}
        />,
      );
    });

    let visibleText = collectVisibleText(tree.toJSON());
    expect(visibleText).toContain("FAILED");
    expect(visibleText).not.toContain("Conversion failed");
    expect(visibleText).not.toContain(
      "AZW3 conversion failed. Import a DRM-free EPUB instead.",
    );

    const failureBadge = tree.root.findByProps({
      testID: "source-problem-badge-epub-local-book-1",
    });
    expect(failureBadge.props.style).toMatchObject({ elevation: 6 });
    await act(async () => {
      failureBadge.props.onPress();
    });

    visibleText = collectVisibleText(tree.toJSON());
    expect(visibleText).toContain("Conversion failed");
    expect(visibleText).toContain(
      "AZW3 conversion failed. Import a DRM-free EPUB instead.",
    );
  });
});
