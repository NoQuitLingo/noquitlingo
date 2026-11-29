import React from "react";
import { AppState } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { ReduceMotion, withTiming } from "react-native-reanimated";

import { motionTokens } from "../../styles/tokens";
import { ComicLibraryCard } from "./ComicLibraryParts";

const mockHaptic = jest.fn();
jest.mock("../../lib/mobileHaptics", () => ({
  playMobileHaptic: (...args: unknown[]) => mockHaptic(...args),
}));

jest.mock("../../components/CachedCoverImage", () => ({
  CachedCoverImage: require("expo-image").Image,
}));
jest.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (value?: string | null) => value || undefined,
  isProtectedAssetUrl: () => true,
}));
jest.mock("lucide-react-native", () => ({
  AlertTriangle: () => null,
  Images: () => null,
  MoreHorizontal: () => null,
  ScanText: () => null,
  Trash2: () => null,
}));
jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useSharedValue: (value: number) => require("react").useRef({ value }).current,
  withTiming: jest.fn((value) => value),
}));

const comic = {
  id: "comic-one",
  title: "First Comic",
  page_count: 8,
  thumbnail_url: "https://example.com/first.jpg",
};
const placeholder = () =>
  screen.getByTestId("comic-cover-placeholder", {
    includeHiddenElements: true,
  });
const expectLibraryFade = () => {
  expect(withTiming).toHaveBeenCalledTimes(1);
  expect(withTiming).toHaveBeenCalledWith(
    0,
    expect.objectContaining({
      duration: motionTokens.duration.standard,
      reduceMotion: ReduceMotion.System,
    }),
    expect.any(Function),
  );
};

const originalAppState = AppState.currentState;

beforeEach(() => {
  jest.clearAllMocks();
  AppState.currentState = "active";
});

afterEach(() => {
  AppState.currentState = originalAppState;
});

it("reveals only the comic artwork after display while metadata and controls remain usable", () => {
  const onOpen = jest.fn();
  const onStartOcrJob = jest.fn();
  const props = {
    imageAuthToken: null,
    onOpen,
    onStartOcrJob,
    onRemove: jest.fn(),
  };
  const view = render(<ComicLibraryCard item={comic} {...props} />);
  const image = screen.getByTestId("comic-cover-image");
  expect(placeholder()).toHaveStyle({ position: "absolute", opacity: 1 });
  expect(placeholder().props.pointerEvents).toBe("none");
  expect(image.props.transition).toBe(0);
  expect(withTiming).not.toHaveBeenCalled();
  expect(screen.getByText("ZIP")).toBeVisible();
  expect(screen.queryByLabelText("Start OCR for First Comic")).toBeNull();
  expect(
    screen.queryByRole("button", { name: /Remove First Comic/ }),
  ).toBeNull();
  fireEvent.press(
    screen.getByRole("button", { name: "More options for First Comic" }),
  );
  const ocr = screen.getByLabelText("Start OCR for First Comic");
  const remove = screen.getByRole("button", { name: /Remove First Comic/ });
  expect(screen.getAllByRole("button").slice(-2)).toEqual([ocr, remove]);
  expect(ocr).toHaveStyle({ height: 44, width: 44 });
  expect(remove).toHaveStyle({ height: 44, width: 44 });
  expect(ocr).toBeEnabled();
  fireEvent.press(ocr, { stopPropagation: jest.fn() });
  expect(onStartOcrJob).toHaveBeenCalledWith(comic);
  expect(screen.queryByLabelText("Start OCR for First Comic")).toBeNull();
  expect(onOpen).not.toHaveBeenCalled();
  expect(mockHaptic).not.toHaveBeenCalled();
  fireEvent.press(screen.getByLabelText("First Comic"));
  expect(onOpen).toHaveBeenCalledWith(comic);
  expect(mockHaptic).toHaveBeenCalledTimes(1);
  expect(mockHaptic).toHaveBeenCalledWith("selection");

  fireEvent(image, "display");
  expectLibraryFade();
  view.rerender(
    <ComicLibraryCard
      item={{ ...comic, page_count: 9 }}
      {...props}
      imageAuthToken="updated-token"
    />,
  );
  expect(screen.getByTestId("comic-cover-image")).toBe(image);
  expectLibraryFade();
});

it("disables a busy Scan without disabling removal or opening the reader", () => {
  const onStartOcrJob = jest.fn();
  const onOpen = jest.fn();
  const onRemove = jest.fn();
  render(
    <ComicLibraryCard
      item={comic}
      imageAuthToken={null}
      isStartingOcrJob
      onOpen={onOpen}
      onStartOcrJob={onStartOcrJob}
      onRemove={onRemove}
    />,
  );
  fireEvent.press(
    screen.getByRole("button", { name: "More options for First Comic" }),
  );
  const scan = screen.getByLabelText("Start OCR for First Comic");
  expect(scan).toBeDisabled();
  fireEvent.press(scan);
  expect(onStartOcrJob).not.toHaveBeenCalled();
  const remove = screen.getByRole("button", { name: /Remove First Comic/ });
  expect(remove).toBeEnabled();
  fireEvent.press(remove);
  expect(onRemove).toHaveBeenCalledWith(comic);
  expect(onOpen).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("button", { name: /Remove First Comic/ }),
  ).toBeNull();
});

it.each(["missing", "unavailable"])(
  "reveals the local fallback for %s comic artwork",
  (state) => {
    render(
      <ComicLibraryCard
        item={
          state === "missing" ? { ...comic, thumbnail_url: undefined } : comic
        }
        imageAuthToken={null}
        onOpen={jest.fn()}
        onStartOcrJob={jest.fn()}
      />,
    );
    if (state === "unavailable") {
      fireEvent(screen.getByTestId("comic-cover-image"), "settled");
    }
    expect(screen.getAllByText("First Comic").length).toBeGreaterThan(0);
    expectLibraryFade();
  },
);

it("resets a reused comic card without accepting its previous cover's late display", () => {
  const props = {
    imageAuthToken: null,
    onOpen: jest.fn(),
    onStartOcrJob: jest.fn(),
  };
  const view = render(<ComicLibraryCard item={comic} {...props} />);
  const oldDisplay = screen.getByTestId("comic-cover-image").props.onDisplay;
  fireEvent(screen.getByTestId("comic-cover-image"), "display");
  expectLibraryFade();
  jest.mocked(withTiming).mockClear();

  view.rerender(
    <ComicLibraryCard
      item={{
        ...comic,
        id: "comic-two",
        thumbnail_url: "https://example.com/second.jpg",
      }}
      {...props}
    />,
  );
  expect(placeholder()).toHaveStyle({ opacity: 1 });
  act(() => oldDisplay());
  expect(withTiming).not.toHaveBeenCalled();
  fireEvent(screen.getByTestId("comic-cover-image"), "display");
  expectLibraryFade();
});
