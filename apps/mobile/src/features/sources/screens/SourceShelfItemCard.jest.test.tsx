import React from "react";
import { I18nManager, StyleSheet, View } from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import {
  ReduceMotion,
  useReducedMotion,
  withTiming,
} from "react-native-reanimated";
import type { SourceShelfItem } from "@lumoralingo/api";
import { motionTokens } from "../../../styles/tokens";
import { SourceShelfItemCard } from "./SourceShelfItemCard";
import * as shelfHelpers from "./SourcesScreen.helpers";
import type { MountedBookCover } from "../components/bookCoverAnchor";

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
  // The stock mock allocates a new value on every render; the native hook keeps
  // one per mount. Preserve that contract when checking animation replay.
  useSharedValue: (value: number) => require("react").useRef({ value }).current,
  useReducedMotion: jest.fn(() => false),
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
const recycledCard = (item: SourceShelfItem) => (
  <View>
    <SourceShelfItemCard
      activeSourceType="reading"
      imageAuthToken={null}
      item={item}
      onSelectItem={jest.fn()}
    />
  </View>
);
const placeholder = () =>
  screen.getByTestId("source-shelf-cover-placeholder", {
    includeHiddenElements: true,
  });

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(useReducedMotion).mockReturnValue(false);
});

it("confines the placeholder to artwork and exposes metadata/actions before native display", () => {
  const onSelectItem = jest.fn();
  render(
    <SourceShelfItemCard
      activeSourceType="reading"
      imageAuthToken={null}
      item={book(1)}
      onSelectItem={onSelectItem}
    />,
  );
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
  expect(image.props.transition).toBe(motionTokens.duration.standard);
  // Native paint must not wait for the display callback to retire an overlay.
  expect(
    screen.getAllByTestId(
      /^(source-shelf-cover-placeholder|shelf-native-cover)$/,
      {
        includeHiddenElements: true,
      },
    ),
  ).toEqual([placeholder(), image]);
  expect(withTiming).not.toHaveBeenCalled();
  expect(screen.getByText("Book 1")).toBeVisible();
  // The absolute-fill placeholder shares only the image's cover parent, not
  // the metadata parent. An indefinitely pending native image cannot cover text.
  const cover = within(screen.getByTestId("source-shelf-card-cover"));
  expect(
    cover.getByTestId("source-shelf-cover-placeholder", {
      includeHiddenElements: true,
    }),
  ).toBeTruthy();
  expect(
    cover.queryByText("Book 1", { includeHiddenElements: true }),
  ).toBeNull();
  const action = screen.getByRole("button", { name: "Open Book 1 details" });
  fireEvent(action, "pressIn");
  expect(action).toHaveStyle({ opacity: 0.84 });
  fireEvent(action, "pressOut");
  expect(action).toHaveStyle({ opacity: 1 });
  fireEvent.press(action);
  expect(onSelectItem).toHaveBeenCalledWith(book(1));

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

it("keeps cover readiness updates local while metadata and actions stay current", () => {
  const formatTime = jest.spyOn(shelfHelpers, "formatShelfItemTime");
  const onSelectItem = jest.fn();
  const updatedSelectItem = jest.fn();
  const item = book(1);
  try {
    const { rerender } = render(
      <SourceShelfItemCard
        activeSourceType="reading"
        imageAuthToken={null}
        item={item}
        onSelectItem={onSelectItem}
      />,
    );
    expect(formatTime).toHaveBeenCalled();
    const initialMetadataWork = formatTime.mock.calls.length;
    const image = screen.getByTestId("shelf-native-cover");

    fireEvent(image, "settled");
    fireEvent(image, "display");
    fireEvent(image, "unavailable");

    expect(formatTime).toHaveBeenCalledTimes(initialMetadataWork);
    expect(screen.getByTestId("shelf-native-cover")).toBe(image);
    expect(
      screen.getByLabelText("Generated cover for Book 1, Book"),
    ).toBeTruthy();

    const updated = { ...item, title: "Updated book" };
    rerender(
      <SourceShelfItemCard
        activeSourceType="reading"
        imageAuthToken={null}
        item={updated}
        onSelectItem={updatedSelectItem}
      />,
    );
    expect(formatTime.mock.calls.length).toBeGreaterThan(initialMetadataWork);
    fireEvent.press(
      screen.getByRole("button", { name: "Open Updated book details" }),
    );
    expect(updatedSelectItem).toHaveBeenCalledWith(updated);
    expect(onSelectItem).not.toHaveBeenCalled();
  } finally {
    formatTime.mockRestore();
  }
});

it("keeps the registered artwork reader live until the card identity retires", () => {
  const unregister = jest.fn();
  const register = jest.fn((_cover: MountedBookCover) => unregister);
  const registry = {
    register,
    invalidate: jest.fn(),
    measure: jest.fn(),
    restoreFocus: jest.fn(),
  };
  const trackedCard = (item: SourceShelfItem) => (
    <SourceShelfItemCard
      activeSourceType="reading"
      imageAuthToken={null}
      item={item}
      coverRegistry={registry}
      onSelectItem={jest.fn()}
    />
  );
  const { rerender, unmount } = render(trackedCard(book(1)));
  expect(register).toHaveBeenCalledTimes(1);
  const first = register.mock.calls[0][0];
  expect(first.artwork()).toBeNull();

  const image = screen.getByTestId("shelf-native-cover");
  fireEvent(image, "display");
  expect(first.artwork()).toBe("image");
  fireEvent(image, "unavailable");
  expect(first.artwork()).toBe("generated");
  expect(register).toHaveBeenCalledTimes(1);
  expect(unregister).not.toHaveBeenCalled();

  rerender(trackedCard(book(2)));
  expect(unregister).toHaveBeenCalledTimes(1);
  expect(register).toHaveBeenCalledTimes(2);
  const next = register.mock.calls[1][0];
  expect(next.itemId).toBe(2);
  expect(next.artwork()).toBeNull();
  unmount();
  expect(unregister).toHaveBeenCalledTimes(2);
});

it("disables the native cover fade for reduced motion", () => {
  jest.mocked(useReducedMotion).mockReturnValue(true);
  render(card(book(1)));
  expect(screen.getByTestId("shelf-native-cover").props.transition).toBe(0);
});

it.each([false, true])(
  "fades slow covers in place without a slide or zoom (RTL: %s)",
  (rtl) => {
    jest.useFakeTimers();
    const originalRTL = I18nManager.isRTL;
    I18nManager.isRTL = rtl;
    const expectStationary = () => {
      expect(
        StyleSheet.flatten(
          screen.getByTestId("source-shelf-card-content").props.style,
        )?.transform,
      ).toBeUndefined();
      expect(
        StyleSheet.flatten(placeholder().props.style)?.transform,
      ).toBeUndefined();
    };
    try {
      const { rerender } = render(recycledCard(book(1)));
      const image = screen.getByTestId("shelf-native-cover");
      expectStationary();
      expect(placeholder()).toHaveStyle({ opacity: 1 });
      act(() => jest.advanceTimersByTime(1500));
      // Metadata and token updates must not consume an image-ready fade.
      rerender(
        <View>
          <SourceShelfItemCard
            activeSourceType="reading"
            imageAuthToken="refreshed-token"
            item={book(1)}
            onSelectItem={jest.fn()}
          />
        </View>,
      );
      expectStationary();
      expect(withTiming).not.toHaveBeenCalled();
      expect(screen.getByTestId("shelf-native-cover")).toBe(image);
      fireEvent(image, "display");
      expect(withTiming).toHaveBeenCalledWith(
        0,
        expect.objectContaining({
          duration: motionTokens.duration.standard,
          reduceMotion: ReduceMotion.System,
        }),
      );
      rerender(recycledCard(book(1)));
      expect(placeholder()).toHaveStyle({ opacity: 0 });
      expectStationary();
      expect(withTiming).toHaveBeenCalledTimes(1);
    } finally {
      I18nManager.isRTL = originalRTL;
      jest.useRealTimers();
    }
  },
);

it("animates generated covers too and does not replay for unchanged metadata", () => {
  const item = { ...book(1), cover_url: null };
  const { rerender } = render(recycledCard(item));
  expect(
    screen.getByLabelText("Generated cover for Book 1, Book"),
  ).toBeTruthy();
  expect(withTiming).toHaveBeenCalledTimes(1);
  expect(withTiming).toHaveBeenCalledWith(
    0,
    expect.objectContaining({ reduceMotion: ReduceMotion.System }),
  );
  rerender(recycledCard({ ...item }));
  expect(withTiming).toHaveBeenCalledTimes(1);
});

it.each([false, true])(
  "settles terminal unavailability to a generated cover (previously displayed: %s)",
  (displayed) => {
    render(card(book(1)));
    expect(
      screen.queryByLabelText("Generated cover for Book 1, Book"),
    ).toBeNull();
    if (displayed)
      fireEvent(screen.getByTestId("shelf-native-cover"), "display");
    fireEvent(screen.getByTestId("shelf-native-cover"), "unavailable");
    expect(
      screen.getByLabelText("Generated cover for Book 1, Book"),
    ).toBeTruthy();
    expect(withTiming).toHaveBeenCalledTimes(1);
  },
);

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

it("resets cover readiness when the virtualized row reuses the same card component", () => {
  const { rerender } = render(recycledCard(book(1)));
  fireEvent(screen.getByTestId("shelf-native-cover"), "display");
  expect(withTiming).toHaveBeenCalledTimes(1);
  jest.mocked(withTiming).mockClear();
  const oldDisplay = screen.getByTestId("shelf-native-cover").props.onDisplay;

  rerender(recycledCard(book(2)));

  expect(placeholder()).toHaveStyle({ opacity: 1 });
  jest.mocked(withTiming).mockClear();
  act(() => oldDisplay());
  expect(withTiming).not.toHaveBeenCalled();
  fireEvent(screen.getByTestId("shelf-native-cover"), "display");
  expect(withTiming).toHaveBeenCalledTimes(1);
});
