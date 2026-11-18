import React from "react";
import { Pressable, Text, View } from "react-native";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { renderWithProviders as render } from "../../../test/renderWithProviders";
import { ReadingFinale } from "./ReadingFinale";
import { BookFinaleProvider } from "./BookFinaleProvider";
import { useReadingFinale } from "./ReadingFinalePull";
import { playMobileHaptic } from "../../../lib/mobileHaptics";

let mockAdmission = { scope: "account-a", epoch: 0 };
const mockListeners = new Set<() => void>();
const mockCache = {
  getAdmission: () => mockAdmission,
  subscribe: (listener: () => void) => {
    mockListeners.add(listener);
    return () => mockListeners.delete(listener);
  },
};
jest.mock("../../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));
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
  GestureHandlerRootView: ({ children }: { children: React.ReactNode }) =>
    children,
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
function mount(exitAfter?: Promise<void>) {
  const onExit = jest.fn();
  function Route() {
    const [reading, setReading] = React.useState(true);
    return reading ? (
      <ReadingFinale
        enabled
        item={book}
        imageAuthToken={null}
        onExit={() => {
          onExit();
          if (exitAfter) return exitAfter.then(() => setReading(false));
          setReading(false);
        }}
      >
        <Page />
      </ReadingFinale>
    ) : (
      <View>
        <Text>Actual Home screen</Text>
      </View>
    );
  }
  return {
    ...render(
      <BookFinaleProvider>
        <Route />
      </BookFinaleProvider>,
    ),
    onExit,
  };
}
async function celebrate() {
  fireEvent.press(screen.getByRole("button", { name: "Finish reading" }));
  await act(async () => {
    fireEvent(screen.getByTestId("book-finale-overlay"), "show");
  });
}
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockAdmission = { scope: "account-a", epoch: 0 };
  mockListeners.clear();
});
afterEach(() => jest.useRealTimers());
it("keeps a transparent celebration over the real destination, then only removes the modal", async () => {
  const { onExit } = mount();
  await act(async () => {});
  expect(playMobileHaptic).not.toHaveBeenCalled();
  await celebrate();
  const modal = screen.getByTestId("book-finale-overlay");
  expect(modal.props.transparent).toBe(true);
  expect(modal.props.presentationStyle).toBe("overFullScreen");
  expect(screen.getByRole("header", { name: book.title })).toBeVisible();
  expect(
    screen.queryByTestId("reading-finale-stage", {
      includeHiddenElements: true,
    }),
  ).toBeNull();
  const destination = screen.getByText("Actual Home screen", {
    includeHiddenElements: true,
  });
  expect(destination).toBeOnTheScreen();
  expect(
    screen.getByTestId("book-finale-underlay", { includeHiddenElements: true })
      .props.pointerEvents,
  ).toBe("none");
  expect(onExit).toHaveBeenCalledTimes(1);
  expect(playMobileHaptic).toHaveBeenCalledWith(
    "celebrate",
    expect.any(Function),
  );
  const isCurrent = jest.mocked(playMobileHaptic).mock.calls[0][1]!;
  expect(isCurrent()).toBe(true);
  expect(screen.getAllByRole("button")).toHaveLength(1);
  act(() => jest.advanceTimersByTime(2999));
  expect(screen.getByTestId("book-finale-overlay")).toBeTruthy();
  act(() => jest.advanceTimersByTime(1));
  expect(screen.queryByTestId("book-finale-overlay")).toBeNull();
  expect(screen.getByText("Actual Home screen")).toBe(destination);
  expect(screen.getByTestId("book-finale-underlay").props.pointerEvents).toBe(
    "auto",
  );
  expect(onExit).toHaveBeenCalledTimes(1);
  expect(isCurrent()).toBe(false);
});
it("outside dismissal leaves the destination in place without another Back action", async () => {
  const { onExit } = mount();
  await act(async () => {});
  await celebrate();
  fireEvent.press(screen.getByTestId("reading-finale-dismiss"));
  act(() => jest.advanceTimersByTime(5000));
  expect(screen.getByText("Actual Home screen")).toBeVisible();
  expect(screen.queryByTestId("book-finale-overlay")).toBeNull();
  expect(onExit).toHaveBeenCalledTimes(1);
});
it("does not reveal Reading if dismissed before the exit has finished", async () => {
  let finish!: () => void;
  const flush = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const { onExit } = mount(flush);
  await act(async () => {});
  await celebrate();
  fireEvent.press(screen.getByTestId("reading-finale-dismiss"));
  expect(screen.getByTestId("book-finale-overlay")).toBeTruthy();
  await act(async () => finish());
  expect(screen.queryByTestId("book-finale-overlay")).toBeNull();
  expect(screen.getByText("Actual Home screen")).toBeVisible();
  expect(onExit).toHaveBeenCalledTimes(1);
  expect(playMobileHaptic).not.toHaveBeenCalled();
});
it("withdraws the global artwork and queued haptics across account epochs", async () => {
  const { onExit, unmount } = mount();
  await act(async () => {});
  await celebrate();
  const isCurrent = jest.mocked(playMobileHaptic).mock.calls[0][1]!;
  act(() => {
    mockAdmission = { scope: "account-a", epoch: 2 };
    mockListeners.forEach((listener) => listener());
  });
  expect(screen.queryByTestId("book-finale-overlay")).toBeNull();
  expect(isCurrent()).toBe(false);
  unmount();
  act(() => jest.advanceTimersByTime(5000));
  expect(onExit).toHaveBeenCalledTimes(1);
});
