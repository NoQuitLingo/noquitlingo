import { act, renderHook } from "@testing-library/react-native";
import { withSpring } from "react-native-reanimated";
import { useReviewModePager } from "./useReviewModePager";

const mockRN: Array<() => void> = [];
const mockSprings: Array<(finished: boolean) => void> = [];
type Event = { translationX: number; velocityX: number };
type Handlers = {
  onStart: () => void;
  onUpdate: (event: Event) => void;
  onEnd: (event: Event) => void;
  onFinalize: () => void;
};
jest.mock("react-native-worklets", () => ({
  scheduleOnRN: (fn: (...args: unknown[]) => void, ...args: unknown[]) => {
    mockRN.push(() => fn(...args));
  },
}));
jest.mock("react-native-reanimated", () => ({
  useSharedValue: (value: unknown) =>
    require("react").useRef({ value }).current,
  useAnimatedStyle: (factory: () => unknown) => factory(),
  cancelAnimation: jest.fn(),
  runOnUI: (fn: unknown) => fn,
  withSpring: jest.fn(
    (
      target: number,
      _config: unknown,
      complete: (finished: boolean) => void,
    ) => {
      mockSprings.push(complete);
      return target;
    },
  ),
}));
jest.mock("react-native-gesture-handler", () => ({
  Gesture: {
    Pan: () => {
      const handlers: Record<string, unknown> = {};
      const gesture: Record<string, unknown> = { handlers };
      for (const name of [
        "activeOffsetX",
        "failOffsetY",
        "onStart",
        "onUpdate",
        "onEnd",
        "onFinalize",
      ]) {
        gesture[name] = (value: unknown) => {
          handlers[name] = value;
          return gesture;
        };
      }
      return gesture;
    },
  },
}));
const flushRN = () => {
  act(() => {
    while (mockRN.length) mockRN.shift()!();
  });
};
beforeEach(() => {
  mockRN.length = 0;
  mockSprings.length = 0;
  jest.clearAllMocks();
});
function mount(rtl = false) {
  const hook = renderHook(
    ({ width, isRtl }) => useReviewModePager(width, isRtl),
    { initialProps: { width: 320, isRtl: rtl } },
  );
  act(() => {
    hook.result.current.selectMode("sentence", false);
  });
  flushRN();
  return hook;
}
function gesture(model: ReturnType<typeof useReviewModePager>) {
  return (model.gesture as unknown as { handlers: Handlers }).handlers;
}
function swipe(
  model: ReturnType<typeof useReviewModePager>,
  translationX: number,
  velocityX = 0,
) {
  const pan = gesture(model);
  pan.onStart();
  pan.onUpdate({ translationX, velocityX });
  pan.onEnd({ translationX, velocityX });
  pan.onFinalize();
}

it("settles on the UI runtime before delayed React selection, without acknowledgment scroll commands", () => {
  const { result } = mount();
  swipe(result.current, -40);
  expect(result.current.position.value).toBe(1);
  expect(result.current.selectedMode).toBe("sentence");
  expect(withSpring).toHaveBeenCalledTimes(1);
  mockSprings[0](true);
  flushRN();
  expect(result.current.selectedMode).toBe("reading");
  expect(withSpring).toHaveBeenCalledTimes(1);
});

it("preserves A-to-B-to-A and repeated forward swipes while React is delayed", () => {
  const { result } = mount();
  swipe(result.current, -40);
  mockSprings[0](true); // A queued B acknowledgment must not defeat the return.
  swipe(result.current, 40);
  mockSprings[1](true);
  flushRN();
  expect(result.current.selectedMode).toBe("sentence");
  expect(result.current.position.value).toBe(0);
  swipe(result.current, -40);
  swipe(result.current, -40);
  mockSprings[2](true); // obsolete native completion
  mockSprings[3](true);
  flushRN();
  expect(result.current.selectedMode).toBe("podcast");
  expect(result.current.position.value).toBe(2);
});

it("starts reversals at the current visual offset and cancels superseded completions", () => {
  const { result } = mount();
  swipe(result.current, -40);
  result.current.position.value = 0.4; // interrupted spring's painted position
  const pan = gesture(result.current);
  pan.onStart();
  pan.onUpdate({ translationX: 32, velocityX: 0 });
  expect(result.current.position.value).toBeCloseTo(0.3);
  pan.onEnd({ translationX: 40, velocityX: 0 });
  mockSprings[0](true);
  mockSprings[1](true);
  flushRN();
  expect(result.current.selectedMode).toBe("sentence");
});

it("lets taps to the already-committed tab cancel queued selections and active drags", () => {
  const { result } = mount();
  swipe(result.current, -40);
  mockSprings[0](true);
  const pan = gesture(result.current);
  pan.onStart();
  act(() => {
    result.current.selectMode("sentence");
  });
  pan.onEnd({ translationX: -100, velocityX: -800 });
  mockSprings[1](true);
  flushRN();
  expect(result.current.position.value).toBe(0);
  expect(result.current.selectedMode).toBe("sentence");
  expect(withSpring).toHaveBeenCalledTimes(2);
});

it("supports RTL, velocity-only navigation, cancelled drags, and bounded edges", () => {
  const { result } = mount(true);
  swipe(result.current, 4, 600);
  mockSprings[0](true);
  flushRN();
  expect(result.current.selectedMode).toBe("reading");
  const pan = gesture(result.current);
  pan.onStart();
  pan.onUpdate({ translationX: 80, velocityX: 0 });
  pan.onFinalize();
  mockSprings[1](true);
  flushRN();
  expect(result.current.position.value).toBe(1);
  swipe(result.current, 40);
  swipe(result.current, 40);
  mockSprings[3](true);
  flushRN();
  expect(result.current.position.value).toBe(2);
  expect(result.current.selectedMode).toBe("podcast");
});

it("resizes to the native target rather than the delayed React selection", () => {
  const { result, rerender } = mount();
  swipe(result.current, -40);
  rerender({ width: 480, isRtl: false });
  mockSprings[0](true);
  flushRN();
  expect(result.current.position.value).toBe(1);
  expect(result.current.selectedMode).toBe("reading");
  // This adapter returns the worklet's style rather than a native style handle.
  const style = result.current.animatedStyle as unknown as {
    transform: Array<{ translateX: number }>;
  };
  expect(style.transform[0].translateX).toBe(-480);
});
