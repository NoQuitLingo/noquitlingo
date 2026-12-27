import React, { useEffect, useLayoutEffect } from "react";
import { Pressable, Text } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { SourceShelfItem } from "@noquitlingo/api";
import { SourceShelfGrid } from "./SourceShelfGrid";

// Keep the real native LegendList: a synchronous data.map mock cannot reproduce
// its separate header commit and recycled cell publication during a switch.
jest.mock("../../../components/CachedCoverImage", () => ({
  CachedCoverImage: (props: Record<string, unknown>) => {
    const { View } = require("react-native");
    return <View {...props} testID="shelf-native-cover" />;
  },
}));
jest.mock("lucide-react-native", () => ({
  BookOpen: () => null,
  FileText: () => null,
  Headphones: () => null,
  Images: () => null,
  Radio: () => null,
}));
jest.mock("../sourceCoverUrl", () => ({
  resolveSourceListCoverUrl: (item: SourceShelfItem) => item.cover_url,
}));
jest.mock("../../../utils/navHelpers", () => ({
  isProtectedAssetUrl: () => false,
}));
jest.mock("react-native-gesture-handler", () => ({
  GestureDetector: ({ children }: { children: React.ReactNode }) => children,
  Gesture: {
    Pan: () => {
      const gesture: Record<string, unknown> = {};
      [
        "enabled",
        "shouldCancelWhenOutside",
        "activeOffsetX",
        "failOffsetY",
        "onEnd",
      ].forEach((method) => {
        gesture[method] = () => gesture;
      });
      return gesture;
    },
  },
}));

const item = (id: number, title: string) =>
  ({
    item_db_id: id,
    item_id: title,
    title,
    cover_url: `https://fixture.test/${id}.jpg`,
    item_type: "book",
    index_status: "indexed",
  }) as SourceShelfItem;
const shelves = {
  books: {
    id: "builtin:reading:local",
    type: "reading" as const,
    items: Array.from({ length: 36 }, (_, i) => item(i + 1, `Book ${i + 1}`)),
  },
  comics: {
    id: "builtin:visual-reading:local",
    type: "visual-reading" as const,
    items: [item(101, "Comic 1"), item(102, "Comic 2")],
  },
};
type ShelfName = keyof typeof shelves;

function ShelfHeader({
  source,
  onCommit,
  onMount,
}: {
  source: string;
  onCommit?: () => void;
  onMount?: () => void;
}) {
  useLayoutEffect(() => {
    onCommit?.();
  });
  useEffect(() => {
    onMount?.();
  }, [onMount]);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={source}>
      <Text>{source}</Text>
    </Pressable>
  );
}

function Shelf({
  source,
  loading = false,
  refreshing = false,
  onHeaderCommit,
  onHeaderMount,
}: {
  source: ShelfName;
  loading?: boolean;
  refreshing?: boolean;
  onHeaderCommit?: () => void;
  onHeaderMount?: () => void;
}) {
  const shelf = shelves[source];
  return (
    <SourceShelfGrid
      activeSourceType={shelf.type}
      shelfIdentity={JSON.stringify([shelf.id, null])}
      imageAuthToken={null}
      isLoading={loading || refreshing}
      items={loading ? [] : shelf.items}
      onSelectItem={jest.fn()}
      ListHeaderComponent={
        <ShelfHeader
          source={source}
          onCommit={onHeaderCommit}
          onMount={onHeaderMount}
        />
      }
    />
  );
}

async function layoutList() {
  fireEvent(screen.getByTestId("source-shelf-grid"), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 844 } },
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(100);
  });
}

function oldShelfSnapshot(source: ShelfName) {
  const oldUris = new Set(
    shelves[source].items.map((entry) => entry.cover_url),
  );
  return {
    images: screen
      .queryAllByTestId("shelf-native-cover")
      .filter((image) => oldUris.has(image.props.source?.uri)).length,
    actions: screen.queryAllByRole("button", {
      name: new RegExp(`^Open ${source === "books" ? "Book" : "Comic"} `),
    }).length,
  };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it("exercises the native list implementation, not its web entry or a list mock", () => {
  expect(require.resolve("@legendapp/list/react-native")).not.toContain(
    ".web.",
  );
});

it("retains the current shelf and its header during same-source refresh", async () => {
  const onHeaderMount = jest.fn();
  const { rerender } = render(
    <Shelf source="books" onHeaderMount={onHeaderMount} />,
  );
  await layoutList();
  const images = screen.getAllByTestId("shelf-native-cover");
  const snapshots: number[] = [];
  rerender(
    <Shelf
      source="books"
      refreshing
      onHeaderMount={onHeaderMount}
      onHeaderCommit={() =>
        snapshots.push(screen.queryAllByTestId("shelf-native-cover").length)
      }
    />,
  );
  expect(snapshots.length).toBeGreaterThan(0);
  expect(snapshots.every((count) => count === images.length)).toBe(true);
  expect(screen.getAllByTestId("shelf-native-cover")[0]).toBe(images[0]);
  expect(screen.queryAllByRole("progressbar")).toHaveLength(0);
  expect(onHeaderMount).toHaveBeenCalledTimes(1);
});

it.each([
  ["books", "comics", true],
  ["comics", "books", true],
  ["books", "comics", false],
  ["comics", "books", false],
] as const)(
  "withdraws %s covers in the first %s header commit (waiting for data: %s)",
  async (from, to, loading) => {
    const onHeaderMount = jest.fn();
    const { rerender } = render(
      <Shelf source={from} onHeaderMount={onHeaderMount} />,
    );
    await layoutList();
    expect(oldShelfSnapshot(from).images).toBeGreaterThan(0);
    const oldDisplays = screen
      .getAllByTestId("shelf-native-cover")
      .map((image) => image.props.onDisplay);
    act(() => oldDisplays.forEach((display) => display()));

    const snapshots: ReturnType<typeof oldShelfSnapshot>[] = [];
    const observeCommit = () => {
      // Inspect the native host tree during the new header's layout effect,
      // BEFORE LegendList publishes its new recycled data. Checking only after
      // rerender/act settles missed the visible stale-cover commit.
      expect(screen.getByRole("button", { name: to })).toBeTruthy();
      snapshots.push(oldShelfSnapshot(from));
    };
    rerender(
      <Shelf
        source={to}
        loading={loading}
        onHeaderMount={onHeaderMount}
        onHeaderCommit={observeCommit}
      />,
    );

    expect(snapshots.length).toBeGreaterThan(0);
    snapshots.forEach((snapshot) =>
      expect(snapshot).toEqual({ images: 0, actions: 0 }),
    );
    expect(oldShelfSnapshot(from)).toEqual({ images: 0, actions: 0 });
    if (loading) {
      expect(screen.queryAllByTestId("shelf-native-cover")).toHaveLength(0);
      expect(screen.getAllByRole("progressbar").length).toBeGreaterThan(0);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(1500);
      });
      rerender(
        <Shelf
          source={to}
          onHeaderMount={onHeaderMount}
          onHeaderCommit={observeCommit}
        />,
      );
    }

    act(() => oldDisplays.forEach((display) => display()));
    expect(oldShelfSnapshot(from)).toEqual({ images: 0, actions: 0 });
    expect(oldShelfSnapshot(to).images).toBeGreaterThan(0);
    snapshots.forEach((snapshot) =>
      expect(snapshot).toEqual({ images: 0, actions: 0 }),
    );
    expect(onHeaderMount).toHaveBeenCalledTimes(1);
  },
);
