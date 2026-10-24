import React from "react";
import { Pressable, Text } from "react-native";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { renderWithProviders as render } from "../../../test/renderWithProviders";
import { ReadingFinale } from "./ReadingFinale";
import { useReadingFinale } from "./ReadingFinalePull";
import { playMobileHaptic } from "../../../lib/mobileHaptics";

jest.mock("../../sources/components/AnimatedBook", () => ({
  AnimatedBook: () => null,
}));
jest.mock("../../../lib/mobileHaptics", () => ({
  playMobileHaptic: jest.fn(),
}));
jest.mock("react-native-fast-confetti", () => {
  const Cannon = () => null;
  Cannon.Origin = () => null;
  Cannon.Flake = () => null;
  return { CannonConfetti: Cannon };
});
jest.mock("react-native-gesture-handler", () => ({
  Gesture: {
    Pan: () => ({
      enabled() {
        return this;
      },
    }),
  },
  GestureDetector: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useSharedValue: (value: unknown) =>
    require("react").useRef({ value }).current,
  useDerivedValue: (value: () => unknown) => ({
    get value() {
      return value();
    },
  }),
  useReducedMotion: () => false,
  withTiming: (
    value: number,
    _config: unknown,
    done?: (finished: boolean) => void,
  ) => {
    done?.(true);
    return value;
  },
}));
const book = {
  item_db_id: 1,
  item_id: "book.epub",
  item_type: "epub",
  title: "The actual book",
  mode_capabilities: {},
};
function Page() {
  const finale = useReadingFinale();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Finish reading"
      onPress={() => finale?.finish()}
    >
      <Text>Last paragraph</Text>
    </Pressable>
  );
}
function mount(exitReader = true) {
  const onExit = jest.fn();
  function Route({ enabled = true }: { enabled?: boolean }) {
    const [reading, setReading] = React.useState(true);
    return reading ? (
      <ReadingFinale
        enabled={enabled}
        item={book}
        imageAuthToken={null}
        onExit={() => {
          onExit();
          if (exitReader) setReading(false);
        }}
      >
        <Page />
      </ReadingFinale>
    ) : (
      <Text>Book chapters</Text>
    );
  }
  const view = render(<Route />);
  return {
    ...view,
    onExit,
    setEnabled: (enabled: boolean) =>
      view.rerender(<Route enabled={enabled} />),
  };
}
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
});
afterEach(() => jest.useRealTimers());
it("celebrates with haptics, then exits reading after three seconds", async () => {
  const { onExit } = mount();
  await act(async () => {});
  expect(playMobileHaptic).not.toHaveBeenCalled();
  fireEvent.press(screen.getByRole("button", { name: "Finish reading" }));
  expect(screen.getByRole("header", { name: book.title })).toBeVisible();
  expect(playMobileHaptic).toHaveBeenCalledTimes(1);
  expect(playMobileHaptic).toHaveBeenCalledWith(
    "celebrate",
    expect.any(Function),
  );
  const isCurrent = jest.mocked(playMobileHaptic).mock.calls[0][1]!;
  expect(isCurrent()).toBe(true);
  expect(screen.queryByText("Last paragraph")).toBeNull();
  expect(screen.queryByText("Open book again")).toBeNull();
  expect(
    screen.getByTestId("reading-finale-sheet", { includeHiddenElements: true }),
  ).toBeTruthy();
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(
    screen.getByRole("button", { name: "Dismiss book cover" }),
  ).toBeVisible();
  act(() => jest.advanceTimersByTime(2999));
  expect(screen.getByTestId("reading-finale-dismiss")).toBeTruthy();
  act(() => jest.advanceTimersByTime(1));
  expect(onExit).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Book chapters")).toBeVisible();
  expect(screen.queryByTestId("reading-finale-stage")).toBeNull();
  expect(isCurrent()).toBe(false);
});
it("exits once without reopening while the owner navigates; unmount retires timers", async () => {
  const view = mount(false);
  await act(async () => {});
  fireEvent.press(screen.getByRole("button", { name: "Finish reading" }));
  act(() => jest.advanceTimersByTime(1000));
  fireEvent.press(screen.getByTestId("reading-finale-dismiss"));
  fireEvent.press(screen.getByTestId("reading-finale-dismiss"));
  act(() => jest.advanceTimersByTime(5000));
  expect(view.onExit).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Last paragraph")).toBeNull();
  view.setEnabled(false);
  expect(
    screen.getByTestId("reading-finale-backdrop", {
      includeHiddenElements: true,
    }),
  ).toHaveStyle({ opacity: 1 });
  view.unmount();

  const next = mount();
  await act(async () => {});
  fireEvent.press(screen.getByRole("button", { name: "Finish reading" }));
  next.unmount();
  act(() => jest.advanceTimersByTime(5000));
  expect(next.onExit).not.toHaveBeenCalled();
});
