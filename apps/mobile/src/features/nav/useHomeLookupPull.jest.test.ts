import { act, renderHook } from "@testing-library/react-native";
import * as worklets from "react-native-worklets";
import { withTiming } from "react-native-reanimated";
import { playMobileHaptic } from "../../lib/mobileHaptics";
import { useHomeLookupPull } from "./useHomeLookupPull";

jest.mock("../../lib/mobileHaptics", () => ({ playMobileHaptic: jest.fn() }));

jest.mock("react-native-gesture-handler", () =>
  require("../../test/reactNativeGestureHandlerMock"),
);
jest.mock("react-native-reanimated", () => {
  const upstream = require("react-native-reanimated/mock");
  return {
    ...upstream,
    useSharedValue: (initial: unknown) =>
      require("react").useRef(upstream.useSharedValue(initial)).current,
    useAnimatedScrollHandler: (handler: (event: unknown) => void) => handler,
    withTiming: jest.fn((value: number) => value),
  };
});
type MockGesture = {
  __type: string;
  __gestures: MockGesture[];
  __handlers: Record<string, (...args: any[]) => void>;
};
const touch = (x: number, y: number) => ({
  numberOfTouches: 1,
  allTouches: [{ absoluteX: x, absoluteY: y }],
});
let queued: Array<() => void>;
beforeEach(() => {
  jest.clearAllMocks();
  queued = [];
  jest
    .spyOn(worklets, "scheduleOnRN")
    .mockImplementation((callback, ...args) => {
      queued.push(() => callback(...args));
    });
});
afterEach(() => jest.restoreAllMocks());
function setup() {
  const open = jest.fn();
  const hook = renderHook(
    ({ enabled }) => useHomeLookupPull({ enabled, onOpen: open }),
    { initialProps: { enabled: true } },
  );
  const handlers = () =>
    (hook.result.current.gesture as unknown as MockGesture).__gestures.find(
      (g) => g.__type === "Pan",
    )!.__handlers;
  const begin = () => {
    const manager = { activate: jest.fn(), fail: jest.fn() };
    handlers().onTouchesDown(touch(20, 50), manager);
    return manager;
  };
  const scroll = (y: number) =>
    (hook.result.current.onScroll as unknown as (event: unknown) => void)({
      contentOffset: { y },
      contentInset: { top: 0 },
    });
  return { ...hook, open, handlers, begin, scroll };
}

// Native adapter semantics only. Interpolation/arbitration/frame timing require
// the recorded real-device acceptance path; these mocks do not prove smoothness.
it("holds the committed circle and navigates once with one readiness haptic", () => {
  const f = setup();
  act(() => {
    const manager = f.begin();
    f.handlers().onTouchesMove(touch(20, 200), manager);
    expect(manager.activate).toHaveBeenCalledTimes(1);
    f.handlers().onUpdate({ translationX: 0, translationY: 150 });
    f.handlers().onEnd({ translationX: 0, translationY: 150 }, true);
    f.handlers().onEnd({ translationX: 0, translationY: 150 }, true);
    f.handlers().onFinalize({ velocityY: 0 });
  });
  expect(f.result.current.pullProgress.get()).toBe(1);
  expect(queued).toHaveLength(2);
  act(() => {
    queued.splice(0).forEach((run) => run());
    f.result.current.open();
  });
  expect(f.open).toHaveBeenCalledTimes(1);
  expect(playMobileHaptic).toHaveBeenCalledTimes(1);
  expect(playMobileHaptic).toHaveBeenCalledWith("gesture");
});

it("rejects a pull that began away from the top and horizontal intent", () => {
  const f = setup();
  act(() => {
    f.scroll(80);
    const scrolled = f.begin();
    expect(scrolled.fail).toHaveBeenCalled();
    f.scroll(0);
    f.handlers().onEnd({ translationX: 0, translationY: 150 }, true);
    const horizontal = f.begin();
    f.handlers().onTouchesMove(touch(100, 60), horizontal);
    expect(horizontal.fail).toHaveBeenCalled();
    f.handlers().onEnd({ translationX: 80, translationY: 10 }, true);
  });
  expect(queued).toHaveLength(0);
  expect(f.open).not.toHaveBeenCalled();
});

it("uses Reading's progress distance and reset timing, without committing a reversal", () => {
  const f = setup();
  act(() => {
    f.begin();
    f.handlers().onUpdate({ translationX: 0, translationY: 10 });
    expect(f.result.current.pullProgress.get()).toBe(0);
    f.handlers().onUpdate({ translationX: 0, translationY: 48 });
    expect(f.result.current.pullProgress.get()).toBe(0.5);
    f.handlers().onEnd({ translationX: 0, translationY: 48 }, true);
    f.handlers().onFinalize({ velocityY: 0 });
    expect(queued).toHaveLength(0);
    expect(withTiming).toHaveBeenLastCalledWith(
      0,
      expect.objectContaining({ duration: 160 }),
    );
    f.begin();
    f.handlers().onUpdate({ translationX: 0, translationY: 86 });
    expect(f.result.current.pullProgress.get()).toBe(1);
    f.handlers().onUpdate({ translationX: 0, translationY: 150 });
    expect(f.result.current.pullProgress.get()).toBe(1);
    f.handlers().onUpdate({ translationX: 0, translationY: 20 });
    f.handlers().onEnd({ translationX: 0, translationY: 20 }, true);
    f.handlers().onFinalize({ velocityY: -20 });
    queued.splice(0).forEach((run) => run());
  });
  expect(f.result.current.pullProgress.get()).toBe(0);
  expect(f.open).not.toHaveBeenCalled();
  expect(playMobileHaptic).toHaveBeenCalledTimes(1);
});

it("retires a queued handoff on blur and admits an accessible action on return", () => {
  const f = setup();
  act(() => {
    f.begin();
    f.handlers().onUpdate({ translationX: 0, translationY: 150 });
    f.handlers().onEnd({ translationX: 0, translationY: 150 }, true);
  });
  f.rerender({ enabled: false });
  f.rerender({ enabled: true });
  act(() => queued.splice(0).forEach((run) => run()));
  expect(f.open).not.toHaveBeenCalled();
  expect(playMobileHaptic).not.toHaveBeenCalled();
  act(() => f.result.current.open());
  expect(f.open).toHaveBeenCalledTimes(1);
});
