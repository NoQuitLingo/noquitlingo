import React from "react";
import { Pressable, Text } from "react-native";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { renderWithProviders as render } from "../../../test/renderWithProviders";
import { ReadingFinale } from "./ReadingFinale";
import { useReadingFinale } from "./ReadingFinalePull";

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
  useAnimatedStyle: () => ({}),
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
function mount() {
  return render(
    <ReadingFinale enabled item={book} imageAuthToken={null}>
      <Page />
    </ReadingFinale>,
  );
}
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());
it("shows only the real title, keeps the reader mounted, and dismisses after three seconds", async () => {
  mount();
  await act(async () => {});
  fireEvent.press(screen.getByRole("button", { name: "Finish reading" }));
  expect(screen.getByRole("header", { name: book.title })).toBeVisible();
  expect(screen.queryByText("Last paragraph")).toBeNull();
  expect(screen.queryByText("Open book again")).toBeNull();
  act(() => jest.advanceTimersByTime(2999));
  expect(screen.getByTestId("reading-finale-dismiss")).toBeTruthy();
  act(() => jest.advanceTimersByTime(1));
  expect(screen.getByText("Last paragraph")).toBeVisible();
  expect(screen.queryByTestId("reading-finale-dismiss")).toBeNull();
});
it("outside dismissal cancels the old timer; unmount retires callbacks", async () => {
  const view = mount();
  await act(async () => {});
  fireEvent.press(screen.getByRole("button", { name: "Finish reading" }));
  act(() => jest.advanceTimersByTime(1000));
  fireEvent.press(screen.getByTestId("reading-finale-dismiss"));
  fireEvent.press(screen.getByRole("button", { name: "Finish reading" }));
  act(() => jest.advanceTimersByTime(2000));
  expect(screen.getByRole("header", { name: book.title })).toBeVisible();
  view.unmount();
  act(() => jest.advanceTimersByTime(5000));
  expect(view.toJSON()).toBeNull();
});
