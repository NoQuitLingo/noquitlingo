import React, { useEffect } from "react";
import { AppState, Text, type AppStateStatus } from "react-native";
import { act, render, screen } from "@testing-library/react-native";
import {
  cancelAnimation,
  ReduceMotion,
  withTiming,
} from "react-native-reanimated";

import { motionTokens } from "../../styles/tokens";
import { NavigationContentEntrance } from "./NavigationContentEntrance";

const mockInitialValues: number[] = [];
const mockAnimatedStyles: Array<
  () => {
    opacity: number;
    transform: Array<{ translateY: number }>;
  }
> = [];
let mockFinishTiming = false;

// Control the native animation clock: timing may be suspended while Android
// retains the screen. The real component still owns focus/AppState effects and
// the style updater. This is a lifecycle adapter test, not native paint coverage.
jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useSharedValue: (initial: number) => {
    const { useRef } = require("react");
    const ref = useRef(null);
    if (!ref.current) {
      ref.current = { value: initial };
      mockInitialValues.push(initial);
    }
    return ref.current;
  },
  useAnimatedStyle: (updater: () => unknown) => {
    mockAnimatedStyles.push(updater as never);
    return updater();
  },
  withTiming: jest.fn((target: number) => (mockFinishTiming ? target : 0)),
  cancelAnimation: jest.fn(),
}));

const appStateListeners = new Set<(state: AppStateStatus) => void>();
const originalAppState = AppState.currentState;

function changeAppState(state: AppStateStatus) {
  act(() => {
    AppState.currentState = state;
    appStateListeners.forEach((listener) => listener(state));
  });
}

function expectSettledStyles() {
  expect(mockAnimatedStyles.length).toBeGreaterThan(0);
  for (const updater of mockAnimatedStyles) {
    expect(updater()).toEqual({
      opacity: 1,
      transform: [{ translateY: 0 }],
    });
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  mockInitialValues.length = 0;
  mockAnimatedStyles.length = 0;
  mockFinishTiming = false;
  AppState.currentState = "active";
  appStateListeners.clear();
  jest
    .spyOn(AppState, "addEventListener")
    .mockImplementation((event, listener) => {
      expect(event).toBe("change");
      const callback = listener as (state: AppStateStatus) => void;
      appStateListeners.add(callback);
      return { remove: () => appStateListeners.delete(callback) };
    });
});

afterEach(() => {
  AppState.currentState = originalAppState;
  jest.restoreAllMocks();
});

it("keeps retained, unfocused content visible rather than parking it at zero opacity", () => {
  render(
    <NavigationContentEntrance active={false}>
      <Text>Home content</Text>
    </NavigationContentEntrance>,
  );

  expect(screen.getByText("Home content")).toBeTruthy();
  expectSettledStyles();
  expect(withTiming).not.toHaveBeenCalled();
});

it("uses a visible native initial style even when the entrance clock stalls", () => {
  render(
    <NavigationContentEntrance active>
      <Text>Home content</Text>
    </NavigationContentEntrance>,
  );

  // Fabric must not restore an initial opacity of zero after the UI is retained.
  expect(mockInitialValues).toEqual([1]);
  expect(withTiming).toHaveBeenCalledWith(1, {
    duration: motionTokens.duration.standard,
    easing: expect.any(Function),
    reduceMotion: ReduceMotion.System,
  });
});

it("settles both Home sections across background/resume without a tab switch or remount", () => {
  const mounted = jest.fn();
  const unmounted = jest.fn();
  function Card() {
    useEffect(() => {
      mounted();
      return unmounted;
    }, []);
    return <Text>Retained card</Text>;
  }
  render(
    <>
      <NavigationContentEntrance active>
        <Card />
      </NavigationContentEntrance>
      <NavigationContentEntrance active>
        <Text>Collections</Text>
      </NavigationContentEntrance>
    </>,
  );
  expect(mockAnimatedStyles.every((updater) => updater().opacity === 0)).toBe(
    true,
  );

  changeAppState("inactive");
  changeAppState("background");
  expectSettledStyles();
  changeAppState("active");
  expectSettledStyles();
  expect(withTiming).toHaveBeenCalledTimes(2);
  expect(mounted).toHaveBeenCalledTimes(1);
  expect(unmounted).not.toHaveBeenCalled();
});

it("recovers on foreground even if the background callback was missed", () => {
  render(
    <NavigationContentEntrance active>
      <Text>Home content</Text>
    </NavigationContentEntrance>,
  );
  expect(mockAnimatedStyles[0]().opacity).toBe(0);
  changeAppState("active");
  expectSettledStyles();
  expect(withTiming).toHaveBeenCalledTimes(1);
});

it("does not start an invisible entrance when mounted while the app is backgrounded", () => {
  AppState.currentState = "background";
  render(
    <NavigationContentEntrance active>
      <Text>Late content</Text>
    </NavigationContentEntrance>,
  );
  expectSettledStyles();
  expect(withTiming).not.toHaveBeenCalled();
  changeAppState("active");
  expectSettledStyles();
  expect(withTiming).not.toHaveBeenCalled();
});

it("replays only on navigation focus, not ordinary content refreshes", () => {
  const content = (active: boolean, title: string) => (
    <NavigationContentEntrance active={active}>
      <Text>{title}</Text>
    </NavigationContentEntrance>
  );
  const { rerender } = render(content(true, "Original"));
  rerender(content(true, "Refreshed"));
  expect(withTiming).toHaveBeenCalledTimes(1);
  rerender(content(false, "Refreshed"));
  expectSettledStyles();
  rerender(content(true, "Refreshed"));
  expect(withTiming).toHaveBeenCalledTimes(2);
  changeAppState("background");
  changeAppState("active");
  expectSettledStyles();
  expect(withTiming).toHaveBeenCalledTimes(2);
});

it("settles immediately with reduced motion and removes its lifecycle listener on unmount", () => {
  mockFinishTiming = true;
  const { unmount } = render(
    <NavigationContentEntrance active>
      <Text>Home content</Text>
    </NavigationContentEntrance>,
  );
  expectSettledStyles();
  expect(appStateListeners.size).toBe(1);
  unmount();
  expect(appStateListeners.size).toBe(0);
  expect(cancelAnimation).toHaveBeenCalled();
});
