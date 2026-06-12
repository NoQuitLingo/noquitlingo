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

  it("uses Source Library translucent styling for cover action buttons", () => {
    const source = makeSource(1);
    render(
      <NavSourceGrid
        sources={[source]}
        sourceCardWidth={160}
        resolveRenderCoverUri={(uri) => uri}
        onOpenSource={vi.fn()}
        renderCoverActions={() => React.createElement("Text", null, "Download")}
      />,
    );

    const renderedItem = flatListState.latestProps?.renderItem?.({
      item: source,
      index: 0,
    });
    render(renderedItem);

    const actionButton = screen.getByLabelText("Actions for Book 1");

    expect(actionButton.props.style).toMatchObject({
      backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.66),
      borderColor: rgbaToken(colorTokens.surface.cardRgb, 0.32),
      borderRadius: 999,
      borderWidth: 1,
    });
    expect(
      actionButton.findByProps({ color: colorTokens.text.inverse, size: 16 }),
    ).toBeTruthy();

    fireEvent.press(actionButton);

    const closeButton = screen.getByLabelText("Close actions for Book 1");
    expect(
      screen.getByTestId(`source-cover-action-menu-${source.id}`).props.style,
    ).toMatchObject({
      backgroundColor: "transparent",
      borderWidth: 0,
      elevation: 0,
    });
    expect(closeButton.props.style).toMatchObject({
      backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.66),
      borderColor: rgbaToken(colorTokens.surface.cardRgb, 0.32),
      borderRadius: 999,
      borderWidth: 1,
    });
    expect(
      closeButton.findByProps({ color: colorTokens.text.inverse, size: 16 }),
    ).toBeTruthy();
  });
});
