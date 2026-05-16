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
  CoverCard: ({ title }: { title: string }) =>
    React.createElement("CoverCard", { title }),
}));

vi.mock("../../../styles/nativeWindFallbacks", () => ({
  nativeWindFallbacks: {
    borderDefault: {},
  },
}));

import { NavSourceGrid } from "./NavSourceGrid";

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
    expect(latestFlatListProps.initialNumToRender).toBeLessThan(sources.length);
    expect(latestFlatListProps.maxToRenderPerBatch).toBeLessThan(sources.length);
    expect(latestFlatListProps.removeClippedSubviews).toBe(true);
  });
});
