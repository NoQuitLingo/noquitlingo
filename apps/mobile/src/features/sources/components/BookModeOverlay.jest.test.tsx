import React from "react";
import * as ReactNative from "react-native";
import {
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import type { SourceShelfItem } from "@lumoralingo/api";
import { message as describeMessage } from "@lumoralingo/i18n";
import { renderWithProviders as render } from "../../../test/renderWithProviders";
import { BookModeOverlay, type BookModeOverlayProps } from "./BookModeOverlay";

jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true,
  default: jest.fn(),
}));
// Intentionally never reports artwork readiness. Actions must not wait for it.
jest.mock("./AnimatedBook", () => ({ AnimatedBook: () => null }));
jest.mock("react-native-gesture-handler", () => ({
  GestureHandlerRootView: require("react-native").View,
}));
jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useSharedValue: (value: unknown) =>
    require("react").useRef({ value }).current,
  useReducedMotion: () => false,
  // Native animation/paint is verified on device, not with a JS animation mock.
  useAnimatedStyle: () => ({}),
}));
jest.mock("lucide-react-native", () => ({
  BookOpen: () => null,
  Headphones: () => null,
  Images: () => null,
  Target: () => null,
}));

const book = {
  item_db_id: 1,
  item_id: "example.epub",
  item_type: "book",
  source_format: "epub",
  title: "Example Book",
  index_status: "indexed",
  mode_capabilities: {
    sentence_study: "native",
    reading: "native",
    audiobook_casual: "unsupported",
  },
} as SourceShelfItem;

function props(
  overrides: Partial<BookModeOverlayProps> = {},
): BookModeOverlayProps {
  return {
    item: book,
    activeSourceType: "reading",
    imageAuthToken: null,
    closing: null,
    pendingMode: null,
    error: null,
    onOpen: jest.fn(),
    onRequestClose: jest.fn(),
    onHidden: jest.fn(),
    onBackground: jest.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  jest.mocked(ReactNative.useWindowDimensions).mockReturnValue({
    width: 393,
    height: 852,
    scale: 3,
    fontScale: 1,
  });
});
afterEach(() => jest.restoreAllMocks());

it("opens supported modes before cover readiness and shows only the selected busy action", async () => {
  const initial = props();
  const view = render(<BookModeOverlay {...initial} />);
  await waitFor(() => expect(screen.getByText(book.title)).toBeVisible());
  // The test renderer never sends the native cover-row measurement.
  fireEvent(
    screen.getByTestId("book-mode-cover-row", { includeHiddenElements: true }),
    "layout",
    { nativeEvent: { layout: { y: 56 } } },
  );
  expect(screen.getByTestId("book-mode-lower-panel")).toBeVisible();
  expect(screen.queryByText("On this shelf")).toBeNull();
  expect(
    screen.queryByRole("button", { name: /More options|Remove|Close/ }),
  ).toBeNull();
  fireEvent.press(
    screen.getByTestId("book-mode-backdrop", { includeHiddenElements: true }),
  );
  expect(initial.onRequestClose).toHaveBeenCalledTimes(1);
  expect(
    within(screen.getByTestId("book-mode-actions"))
      .getAllByRole("button")
      .map((button) => button.props.accessibilityLabel),
  ).toEqual(["Reading", "Sentence Study"]);
  expect(screen.getByTestId("book-mode-actions")).toHaveStyle({
    flexDirection: "row",
  });
  fireEvent.press(screen.getByRole("button", { name: "Reading" }));
  expect(initial.onOpen).toHaveBeenCalledWith(book, "reading");

  view.rerender(<BookModeOverlay {...initial} pendingMode="reading" />);
  const reading = screen.getByRole("button", { name: "Reading" });
  const study = screen.getByRole("button", { name: "Sentence Study" });
  expect(reading).toBeDisabled();
  expect(study).toBeDisabled();
  expect(reading.props.accessibilityState.busy).toBe(true);
  expect(study.props.accessibilityState.busy).toBe(false);
  fireEvent.press(study);
  expect(initial.onOpen).toHaveBeenCalledTimes(1);

  view.rerender(
    <BookModeOverlay
      {...initial}
      error={describeMessage("sources:library.errors.modeMessage")}
    />,
  );
  expect(screen.getByRole("alert")).toBeVisible();
  fireEvent.press(screen.getByRole("button", { name: "Sentence Study" }));
  expect(initial.onOpen).toHaveBeenLastCalledWith(book, "sentence_study");
});

it("centers the single PDF action without adding unsupported learning modes", async () => {
  const pdf: SourceShelfItem = {
    ...book,
    item_id: "example.pdf",
    source_format: "pdf",
    mode_capabilities: { pdf: "native", sentence_study: "unsupported" },
  };
  const initial = props({ item: pdf });
  render(<BookModeOverlay {...initial} />);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Open PDF" })).toBeVisible(),
  );
  expect(
    within(screen.getByTestId("book-mode-actions")).getAllByRole("button"),
  ).toHaveLength(1);
  expect(screen.getByTestId("book-mode-actions")).toHaveStyle({
    alignSelf: "center",
    maxWidth: 280,
  });
  fireEvent.press(screen.getByRole("button", { name: "Open PDF" }));
  expect(initial.onOpen).toHaveBeenCalledWith(pdf, "pdf");
});

it("stacks large-text actions and retains temporarily unavailable modes", async () => {
  jest.mocked(ReactNative.useWindowDimensions).mockReturnValue({
    width: 393,
    height: 852,
    scale: 3,
    fontScale: 1.6,
  });
  const preparing = { ...book, index_status: "indexing" };
  const initial = props({ item: preparing });
  const view = render(<BookModeOverlay {...initial} />);
  await waitFor(() => expect(screen.getByText(book.title)).toBeVisible());
  expect(screen.getByTestId("book-mode-actions")).not.toHaveStyle({
    flexDirection: "row",
  });
  for (const button of within(
    screen.getByTestId("book-mode-actions"),
  ).getAllByRole("button")) {
    expect(button).toBeDisabled();
    fireEvent.press(button);
  }
  expect(initial.onOpen).not.toHaveBeenCalled();
  view.rerender(<BookModeOverlay {...initial} item={book} />);
  expect(screen.getByRole("button", { name: "Reading" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Sentence Study" })).toBeEnabled();
});
