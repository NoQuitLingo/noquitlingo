import React from "react";
import { render, screen } from "@testing-library/react-native/pure";
import { describe, expect, it, vi } from "vitest";
import type { SourceShelfItem } from "@lumoralingo/api";

const flatListState = vi.hoisted(() => ({
  latestProps: null as Record<string, unknown> | null,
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

  const View = createHostComponent("View");
  const Text = createHostComponent("Text");
  const TouchableOpacity = createHostComponent("TouchableOpacity");
  const ActivityIndicator = createHostComponent("ActivityIndicator");
  const ScrollView = createHostComponent("ScrollView");
  const Image = createHostComponent("ReactNativeImage");

  const FlatList = React.forwardRef<any, any>((props, ref) => {
    flatListState.latestProps = props;

    return React.createElement(
      "FlatList",
      { testID: "source-shelf-flat-list", ref },
      props.ListHeaderComponent
        ? React.createElement(props.ListHeaderComponent)
        : null,
      (props.data || []).map((item: unknown, index: number) =>
        React.createElement(
          React.Fragment,
          { key: props.keyExtractor?.(item, index) ?? index },
          props.renderItem({ item, index }),
        ),
      ),
      props.data?.length === 0 && props.ListEmptyComponent
        ? React.createElement(props.ListEmptyComponent)
        : null,
    );
  });
  FlatList.displayName = "FlatList";

  return {
    ActivityIndicator,
    FlatList,
    Image,
    ScrollView,
    StyleSheet: {
      absoluteFillObject: {
        position: "absolute",
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
      },
      create: (styles: unknown) => styles,
      flatten: (style: unknown) => style,
    },
    Text,
    TouchableOpacity,
    View,
  };
});

vi.mock("expo-image", async () => {
  const React = await import("react");
  return {
    Image: (props: Record<string, unknown>) =>
      React.createElement("ExpoImage", { ...props, testID: "source-cover-image" }),
  };
});

vi.mock("lucide-react-native", async () => {
  const React = await import("react");
  const Icon = (props: Record<string, unknown>) =>
    React.createElement("Icon", props);
  return {
    BookOpen: Icon,
    Check: Icon,
    Download: Icon,
    Headphones: Icon,
    MoreHorizontal: Icon,
    ShieldCheck: Icon,
    Trash2: Icon,
  };
});

vi.mock("../sourceCoverImage", () => ({
  buildSourceCoverImageSource: (uri?: string) => (uri ? { uri } : undefined),
}));

vi.mock("../../../utils/navHelpers", () => ({
  resolveAssetUrl: (value?: string | null) => value?.trim() || undefined,
}));

import { SourceShelfGrid } from "./SourceShelfGrid";

const makeItem = (id: number): SourceShelfItem =>
  ({
    item_db_id: id,
    item_id: `book-${id}`,
    title: `Book ${id}`,
    cover_url: `https://example.com/book-${id}.jpg`,
    summary: null,
    item_type: "book",
    published_at: null,
    updated_at: "2026-01-01T00:00:00Z",
    mode_capabilities: {
      reading: "native",
    },
    resources: {
      native: [],
    },
  }) as SourceShelfItem;

describe("SourceShelfGrid", () => {
  it("renders source shelf items through a virtualized two-column list", () => {
    const rendered = render(
      <SourceShelfGrid
        activeSourceType="reading"
        downloadByItemId={new Map()}
        imageAuthToken={null}
        isLoading={false}
        items={[makeItem(1), makeItem(2)]}
        openDownloadMenuItemId={null}
        startingDownloadItemIds={new Set()}
        onDeleteDownload={vi.fn()}
        onOpenItem={vi.fn()}
        onStartDownload={vi.fn()}
        onToggleDownloadMenu={vi.fn()}
        onVerifyDownload={vi.fn()}
      />,
    );

    expect(screen.getByTestId("source-shelf-flat-list")).toBeTruthy();
    expect(flatListState.latestProps?.numColumns).toBe(2);
    expect(flatListState.latestProps?.data).toHaveLength(2);
    expect(rendered.UNSAFE_queryByType("ScrollView" as never)).toBeNull();
  });

  it("uses expo-image for rendered shelf covers", () => {
    render(
      <SourceShelfGrid
        activeSourceType="reading"
        downloadByItemId={new Map()}
        imageAuthToken={null}
        isLoading={false}
        items={[makeItem(1)]}
        openDownloadMenuItemId={null}
        startingDownloadItemIds={new Set()}
        onDeleteDownload={vi.fn()}
        onOpenItem={vi.fn()}
        onStartDownload={vi.fn()}
        onToggleDownloadMenu={vi.fn()}
        onVerifyDownload={vi.fn()}
      />,
    );

    expect(screen.getByTestId("source-cover-image")).toBeTruthy();
  });

  it("renders shelf cover thumbnails before original cover images", () => {
    const item = {
      ...makeItem(1),
      cover_url: "https://example.com/original.jpg",
      thumbnail_url: "https://example.com/flat-thumb.jpg",
      cover: {
        thumbnail_url: "https://example.com/structured-thumb.jpg",
      },
    } as SourceShelfItem;

    render(
      <SourceShelfGrid
        activeSourceType="reading"
        downloadByItemId={new Map()}
        imageAuthToken={null}
        isLoading={false}
        items={[item]}
        openDownloadMenuItemId={null}
        startingDownloadItemIds={new Set()}
        onDeleteDownload={vi.fn()}
        onOpenItem={vi.fn()}
        onStartDownload={vi.fn()}
        onToggleDownloadMenu={vi.fn()}
        onVerifyDownload={vi.fn()}
      />,
    );

    expect(screen.getByTestId("source-cover-image").props.source).toEqual({
      uri: "https://example.com/structured-thumb.jpg",
    });
  });
});
