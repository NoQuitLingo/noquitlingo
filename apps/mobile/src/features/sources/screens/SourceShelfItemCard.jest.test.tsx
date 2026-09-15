import React from "react";
import { View } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { ReduceMotion, withTiming } from "react-native-reanimated";
import type { SourceShelfItem } from "@lumoralingo/api";
import { motionTokens } from "../../../styles/tokens";
import { SourceShelfItemCard } from "./SourceShelfItemCard";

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
jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  withTiming: jest.fn((value) => value),
}));

const book = (id: number) =>
  ({
    item_db_id: id,
    item_id: `book-${id}`,
    title: `Book ${id}`,
    cover_url: `https://example.com/${id}.jpg`,
    item_type: "book",
    source_format: "epub",
    index_status: "indexed",
  }) as SourceShelfItem;
const card = (item: SourceShelfItem) => (
  <View>
    <SourceShelfItemCard
      key={JSON.stringify([item.item_db_id, item.cover_url])}
      activeSourceType="reading"
      imageAuthToken={null}
      item={item}
      onSelectItem={jest.fn()}
    />
  </View>
);
const placeholder = () =>
  screen.getByTestId("source-shelf-card-placeholder", {
    includeHiddenElements: true,
  });

beforeEach(() => jest.clearAllMocks());

it("sizes the mounted image and full-card placeholder, then reveals once native display completes", () => {
  render(card(book(1)));
  const image = screen.getByTestId("shelf-native-cover");
  expect(image).toHaveStyle({
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
  });
  expect(placeholder()).toHaveStyle({
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    opacity: 1,
  });
  expect(image.props.transition).toBe(0);
  expect(withTiming).not.toHaveBeenCalled();
  // Layout and metadata exist under the same opaque card overlay, not in a
  // separately revealed title layer while the native bitmap is still absent.
  expect(screen.getByText("Book 1")).toHaveStyle({ minHeight: 40 });

  fireEvent(image, "display");
  expect(withTiming).toHaveBeenCalledTimes(1);
  expect(withTiming).toHaveBeenCalledWith(
    0,
    expect.objectContaining({
      duration: motionTokens.duration.standard,
      reduceMotion: ReduceMotion.System,
    }),
  );
  expect(screen.getByTestId("shelf-native-cover")).toBe(image);
});

it("settles terminal unavailability to a local generated cover and reveals the card", () => {
  render(card(book(1)));
  expect(
    screen.queryByLabelText("Generated cover for Book 1, Book"),
  ).toBeNull();
  fireEvent(screen.getByTestId("shelf-native-cover"), "settled");
  expect(
    screen.getByLabelText("Generated cover for Book 1, Book"),
  ).toBeTruthy();
  expect(withTiming).toHaveBeenCalledTimes(1);
});

it("resets a recycled card and ignores the previous image's late display callback", () => {
  const { rerender } = render(card(book(1)));
  const oldDisplay = screen.getByTestId("shelf-native-cover").props.onDisplay;
  rerender(card(book(2)));
  act(() => oldDisplay());
  expect(withTiming).not.toHaveBeenCalled();
  expect(placeholder()).toHaveStyle({ opacity: 1 });
  fireEvent(screen.getByTestId("shelf-native-cover"), "display");
  expect(withTiming).toHaveBeenCalledTimes(1);
  expect(
    screen.getByRole("button", { name: "Open Book 2 details" }),
  ).toBeTruthy();
});
