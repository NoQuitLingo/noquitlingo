import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native/pure";
import { describe, expect, it, vi } from "vitest";

import { colorTokens, rgbaToken } from "../../../styles/tokens";
import type { SourceCard } from "../navTypes";

const flatListState = vi.hoisted(() => ({
  latestProps: null as Record<string, any> | null,
}));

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
    flatListState.latestProps = props;
    return React.createElement("FlatList", { ...props, ref });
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
    warningSoft: {},
  },
}));

vi.mock("lucide-react-native", async () => {
  const ReactModule = (await import("react")).default;
  return {
    MoreHorizontal: (props: Record<string, unknown>) =>
      ReactModule.createElement("MoreHorizontal", props),
  };
});

import { NavSourceGrid, SourceGridCard } from "./NavSourceGrid";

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

describe("NavSourceGrid virtualization contract", () => {
  it("passes source cards to a virtualized two-column FlatList", () => {
    const sources = Array.from({ length: 80 }, (_, index) => makeSource(index));

    render(
      <NavSourceGrid
        sources={sources}
        sourceCardWidth={160}
        resolveRenderCoverUri={(uri) => uri}
        onOpenSource={vi.fn()}
      />,
    );

    expect(flatListState.latestProps?.data).toBe(sources);
    expect(flatListState.latestProps?.numColumns).toBe(2);
    expect(flatListState.latestProps?.columnWrapperStyle).toMatchObject({
      columnGap: 14,
    });
    expect(flatListState.latestProps?.initialNumToRender).toBeLessThan(
      sources.length,
    );
    expect(flatListState.latestProps?.maxToRenderPerBatch).toBeLessThan(
      sources.length,
    );
    expect(flatListState.latestProps?.windowSize).toBe(5);
    expect(flatListState.latestProps?.removeClippedSubviews).toBe(true);
  });

  it("shows a single source action directly on the cover", () => {
    const source = makeSource(1);
    render(
      <SourceGridCard
        source={source}
        cellStyle={null}
        sourceCardWidth={160}
        resolveRenderCoverUri={(uri) => uri}
        onOpenSource={vi.fn()}
        renderCoverActions={() => React.createElement("Text", null, "Download")}
      />,
    );

    expect(screen.getByText("Download")).toBeTruthy();
    expect(screen.queryByLabelText("Actions for Book 1")).toBeNull();
  });
});
