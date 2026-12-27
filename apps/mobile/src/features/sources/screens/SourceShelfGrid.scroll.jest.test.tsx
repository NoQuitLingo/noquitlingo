import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { SourceShelfItem } from "@noquitlingo/api";
import { SourceShelfGrid } from "./SourceShelfGrid";

const mockScrollToOffset = jest.fn();

// This test isolates imperative scroll ownership. The separate native-list
// suite exercises real LegendList layout, recycling and atomic shelf withdrawal.
jest.mock("@legendapp/list/react-native", () => {
  const React = require("react");
  const { View } = require("react-native");
  return {
    LegendList: React.forwardRef((props: any, ref: any) => {
      React.useImperativeHandle(ref, () => ({
        scrollToOffset: mockScrollToOffset,
      }));
      return (
        <View {...props}>
          {props.data.map((item: any) => (
            <React.Fragment key={props.keyExtractor(item)}>
              {props.renderItem({ item })}
            </React.Fragment>
          ))}
        </View>
      );
    }),
  };
});
jest.mock("./SourceShelfItemCard", () => ({
  SourceShelfItemCard: ({ item }: { item: SourceShelfItem }) => {
    const { Text } = require("react-native");
    return <Text>{item.title}</Text>;
  },
}));
jest.mock("./SourceShelfSkeleton", () => ({
  SourceShelfSkeletonRow: () => null,
}));

const books = Array.from({ length: 72 }, (_, index) => ({
  item_db_id: index + 1,
  item_id: `book-${index + 1}`,
  title: `Book ${index + 1}`,
})) as SourceShelfItem[];
const shelf = (
  initialScrollOffset: number,
  items = books.slice(0, 36),
  shelfIdentity = "all",
  onScrollOffsetChange = jest.fn(),
) => (
  <SourceShelfGrid
    imageAuthToken={null}
    isLoading={items.length === 0}
    items={items}
    initialScrollOffset={initialScrollOffset}
    shelfIdentity={shelfIdentity}
    onScrollOffsetChange={onScrollOffsetChange}
    onSelectItem={jest.fn()}
  />
);

beforeEach(() => mockScrollToOffset.mockClear());

it("does not turn live scroll offsets, page appends or load callbacks into momentum-cancelling commands", () => {
  const onScrollOffsetChange = jest.fn();
  const { rerender } = render(
    shelf(0, books.slice(0, 36), "all", onScrollOffsetChange),
  );
  const list = screen.getByTestId("source-shelf-grid");
  expect(list.props.initialScrollOffset).toBeUndefined();
  fireEvent.scroll(list, { nativeEvent: { contentOffset: { y: 800 } } });
  expect(onScrollOffsetChange).toHaveBeenLastCalledWith(800);

  rerender(shelf(800, books.slice(0, 36), "all", onScrollOffsetChange));
  rerender(shelf(1600, books, "all", onScrollOffsetChange));
  act(() => screen.getByTestId("source-shelf-grid").props.onLoad());

  expect(screen.getByTestId("source-shelf-grid")).toBe(list);
  expect(screen.getByText("Book 72")).toBeTruthy();
  expect(mockScrollToOffset).not.toHaveBeenCalled();
});

it("restores saved position once after real rows arrive, not against skeletons or every page", () => {
  const { rerender } = render(shelf(2200, []));
  expect(
    screen.getByTestId("source-shelf-grid").props.initialScrollOffset,
  ).toBeUndefined();
  act(() => screen.getByTestId("source-shelf-grid").props.onLoad());
  expect(mockScrollToOffset).not.toHaveBeenCalled();

  rerender(shelf(2200));
  expect(mockScrollToOffset.mock.calls).toEqual([
    [{ animated: false, offset: 2200 }],
  ]);
  act(() => screen.getByTestId("source-shelf-grid").props.onLoad());
  rerender(shelf(3000, books));
  expect(mockScrollToOffset).toHaveBeenCalledTimes(1);
});

it("resets only on an actual collection selection and never replays the original saved offset", () => {
  const { rerender } = render(shelf(2200));
  const list = screen.getByTestId("source-shelf-grid");
  rerender(shelf(2200, [], "collection"));
  rerender(shelf(2200, books.slice(0, 36), "collection"));
  act(() => screen.getByTestId("source-shelf-grid").props.onLoad());
  expect(screen.getByTestId("source-shelf-grid")).toBe(list);
  expect(mockScrollToOffset.mock.calls).toEqual([
    [{ animated: false, offset: 2200 }],
    [{ animated: false, offset: 0 }],
  ]);

  rerender(shelf(2200, books, "all"));
  expect(mockScrollToOffset.mock.calls.at(-1)).toEqual([
    { animated: false, offset: 0 },
  ]);
  expect(mockScrollToOffset).toHaveBeenCalledTimes(3);
});

it("a real route remount can restore the newly saved position", () => {
  const first = render(shelf(2200));
  first.unmount();
  render(shelf(3000));
  expect(mockScrollToOffset.mock.calls).toEqual([
    [{ animated: false, offset: 2200 }],
    [{ animated: false, offset: 3000 }],
  ]);
});
