import { useState } from "react";
import { act, renderHook } from "@testing-library/react-native";
import { Platform } from "react-native";
import { useSharedValue, withSpring } from "react-native-reanimated";
import * as Worklets from "react-native-worklets";
import { useMiniPlayerMotion } from "./useMiniPlayerMotion";

const pendingRN: Array<() => void> = [];
const mockSprings: Array<(finished: boolean) => void> = [];

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 24, right: 0, bottom: 24, left: 0 }),
}));
jest.mock("react-native-reanimated", () => {
  const React = require("react");
  return {
    ...require("react-native-reanimated/mock"),
    useReducedMotion: () => false,
    // Reanimated's mock leaves interpolation as a no-op. This hook uses only
    // clamped two-point ranges, which must remain numeric in the fade checks.
    interpolate: (
      value: number,
      [start, end]: number[],
      [from, to]: number[],
    ) =>
      from +
      (to - from) * Math.max(0, Math.min(1, (value - start) / (end - start))),
    useSharedValue: (value: unknown) => React.useRef({ value }).current,
    useDerivedValue: (compute: () => unknown) => ({
      get value() {
        return compute();
      },
    }),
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
  };
});

beforeEach(() => {
  pendingRN.length = 0;
  mockSprings.length = 0;
  jest.clearAllMocks();
  jest.spyOn(Worklets, "scheduleOnRN").mockImplementation((fn, ...args) => {
    pendingRN.push(() => fn(...args));
  });
});
afterEach(() => jest.restoreAllMocks());

function flushRN() {
  // Separate RN deliveries may commit separately while the UI thread keeps
  // handling input. Do not hide the race by batching every delivery together.
  while (pendingRN.length) act(() => pendingRN.shift()!());
}
function controlledPlayer() {
  return renderHook(() => {
    const [collapsed, onCollapsedChange] = useState(false);
    return useMiniPlayerMotion({
      edgeDocking: true,
      collapsed,
      onCollapsedChange,
    });
  });
}
function handlers(motion: ReturnType<typeof useMiniPlayerMotion>) {
  // Only these pan payload fields are consumed by the hook. Keep the actual
  // Gesture callbacks, rather than simulating the motion with a separate model.
  return motion.gesture.handlers as unknown as {
    onStart(event: { translationX: number }): void;
    onUpdate(event: { translationX: number; velocityX: number }): void;
    onEnd(
      event: { translationX: number; velocityX: number },
      success: boolean,
    ): void;
  };
}
function fold(motion: ReturnType<typeof useMiniPlayerMotion>) {
  const pan = handlers(motion);
  act(() => {
    pan.onStart({ translationX: 4 });
    pan.onUpdate({ translationX: 100, velocityX: 800 });
    pan.onEnd({ translationX: 100, velocityX: 800 }, true);
  });
}

it("keeps a reversed drag in place when the previous release reaches React late", () => {
  const { result } = controlledPlayer();
  fold(result.current);
  const pan = handlers(result.current);
  act(() => {
    pan.onStart({ translationX: -4 });
    pan.onUpdate({ translationX: -100, velocityX: -800 });
    pan.onEnd({ translationX: -100, velocityX: -800 }, true);
  });
  expect(withSpring).toHaveBeenCalledTimes(2);
  flushRN();
  // A late fold acknowledgement must not add a trip back to the right before
  // the unfold acknowledgement sends the cover left again.
  expect(withSpring).toHaveBeenCalledTimes(2);
  expect(result.current.isMoving).toBe(true);

  act(() => {
    mockSprings[0](false);
    mockSprings[1](true);
  });
  flushRN();
  expect(result.current.collapsed).toBe(false);
  expect(result.current.isMoving).toBe(false);
  expect(result.current.dockPose.value.progress).toBe(0);
});

it("ignores a completed spring's queued acknowledgement after a newer drag starts", () => {
  const { result } = controlledPlayer();
  fold(result.current);
  act(() => mockSprings[0](true));
  const pan = handlers(result.current);
  act(() => {
    pan.onStart({ translationX: -4 });
    pan.onUpdate({ translationX: -34, velocityX: -600 });
  });
  const pulledProgress = result.current.dockPose.value.progress;
  flushRN();
  expect(result.current.dockPose.value.progress).toBe(pulledProgress);
  expect(result.current.collapsed).toBe(false);
  expect(result.current.isMoving).toBe(true);
  expect(withSpring).toHaveBeenCalledTimes(1);
});

it("does not acknowledge a fold when the swipe is canceled", () => {
  const onCollapsedChange = jest.fn();
  const { result } = renderHook(() =>
    useMiniPlayerMotion({ edgeDocking: true, onCollapsedChange }),
  );
  const pan = handlers(result.current);
  act(() => {
    pan.onStart({ translationX: 4 });
    pan.onUpdate({ translationX: 100, velocityX: 800 });
    pan.onEnd({ translationX: 100, velocityX: 800 }, false);
    mockSprings[0](true);
  });
  flushRN();
  expect(result.current.collapsed).toBe(false);
  expect(onCollapsedChange).not.toHaveBeenCalled();
});

it("acknowledges only the settled destination without replacing its pan or restarting the spring", () => {
  const { result } = controlledPlayer();
  const gesture = result.current.gesture;
  fold(result.current);
  flushRN();
  expect(result.current.collapsed).toBe(false);
  act(() => mockSprings[0](true));
  flushRN();
  expect(result.current.collapsed).toBe(true);
  expect(result.current.isMoving).toBe(false);
  expect(result.current.gesture).toBe(gesture);
  expect(withSpring).toHaveBeenCalledTimes(1);
  expect(withSpring).toHaveBeenLastCalledWith(
    1,
    expect.objectContaining({ overshootClamping: true }),
    expect.any(Function),
  );

  act(() => result.current.expand());
  expect(withSpring).toHaveBeenCalledTimes(2);
  act(() => mockSprings[1](true));
  flushRN();
  expect(result.current.collapsed).toBe(false);
  expect(result.current.dockPose.value.progress).toBe(0);
  expect(result.current.gesture).toBe(gesture);
});

it.each([
  { velocity: -1200, clamped: false },
  { velocity: 0, clamped: true },
])(
  "uses leftward rebound only for an inward flick ($velocity pt/s)",
  ({ velocity, clamped }) => {
    const { result } = renderHook(() =>
      useMiniPlayerMotion({ collapsed: true, edgeDocking: true }),
    );
    const pan = handlers(result.current);
    act(() => {
      pan.onStart({ translationX: -4 });
      pan.onUpdate({ translationX: -100, velocityX: velocity });
      pan.onEnd({ translationX: -100, velocityX: velocity }, true);
    });
    expect(withSpring).toHaveBeenLastCalledWith(
      0,
      expect.objectContaining({ overshootClamping: clamped }),
      expect.any(Function),
    );
  },
);

it("shows the expanded controls on arrival before the rebound finishes", () => {
  const { result } = renderHook(() => {
    const [collapsed, onCollapsedChange] = useState(true);
    return useMiniPlayerMotion({
      edgeDocking: true,
      collapsed,
      onCollapsedChange,
    });
  });
  const pan = handlers(result.current);
  act(() => {
    pan.onStart({ translationX: -4 });
    pan.onUpdate({ translationX: -100, velocityX: -1200 });
    pan.onEnd({ translationX: -100, velocityX: -1200 }, true);
  });
  flushRN();
  // The mock has reached the destination but deliberately hasn't completed the
  // spring. Visual arrival must not wait for the reflected collapsed mode.
  expect(result.current.isMoving).toBe(true);
  expect(result.current.collapsed).toBe(true);
  // Reanimated's Jest mock materializes the style instead of a native handle.
  const backing = result.current.backingStyle as unknown as { opacity: number };
  const details = result.current.detailsStyle as unknown as { opacity: number };
  expect(backing.opacity).toBe(1);
  expect(details.opacity).toBe(1);
});

it("reveals the returning plate and chrome without a late material handoff", () => {
  const { result, rerender } = renderHook(
    ({ visible }) => {
      const handoff = {
        active: useSharedValue(true),
        destination: useSharedValue<"mini" | "full">("mini"),
        progress: useSharedValue(0.75),
      };
      return {
        handoff,
        motion: useMiniPlayerMotion({ edgeDocking: true, visible, handoff }),
      };
    },
    { initialProps: { visible: false } },
  );
  // A stale route-hidden flag must not suppress a returning bar. Its canvas
  // can already supply the plate/shadow, without duplicating the flying cover.
  act(() => {
    result.current.motion.edgeArtworkReady.value = true;
  });
  rerender({ visible: false });
  const fading = result.current.motion.visibilityStyle as unknown as {
    opacity: number;
  };
  expect(fading.opacity).toBeGreaterThan(0);
  expect(fading.opacity).toBeLessThan(1);
  expect(result.current.motion.detailsStyle).toHaveProperty("opacity", 1);
  expect(result.current.motion.edgeCanvasStyle).toHaveProperty("opacity", 1);
  expect(result.current.motion.backingStyle).toHaveProperty("opacity", 0);
  expect(result.current.motion.edgeCoverOpacity.value).toBe(0);
  expect(result.current.motion.interactionProps).toHaveProperty(
    "pointerEvents",
    "none",
  );
  act(() => {
    result.current.handoff.progress.value = 1;
  });
  rerender({ visible: false });
  expect(result.current.motion.visibilityStyle).toHaveProperty("opacity", 1);
  expect(result.current.motion.detailsStyle).toHaveProperty("opacity", 1);
  // Arrival changes cover/input ownership, not the already-painted plate.
  act(() => {
    result.current.handoff.active.value = false;
  });
  rerender({ visible: true });
  expect(result.current.motion.detailsStyle).toHaveProperty("opacity", 1);
  expect(result.current.motion.edgeCanvasStyle).toHaveProperty("opacity", 1);
  expect(result.current.motion.backingStyle).toHaveProperty("opacity", 0);
  expect(result.current.motion.edgeCoverOpacity.value).toBe(1);
  expect(result.current.motion.interactionProps).toHaveProperty(
    "pointerEvents",
    "box-none",
  );
});

it("keeps an ordinarily hidden player suppressed", () => {
  const { result } = renderHook(() =>
    useMiniPlayerMotion({ edgeDocking: true, visible: false }),
  );
  expect(result.current.detailsStyle).toHaveProperty("opacity", 0);
  expect(result.current.visibilityStyle).toHaveProperty("opacity", 0);
});

it("keeps the complete mini through route preparation and fades it only with flight progress", () => {
  const { result, rerender } = renderHook(() => {
    const handoff = {
      active: useSharedValue(true),
      preparing: useSharedValue(true),
      destination: useSharedValue<"mini" | "full">("full"),
      progress: useSharedValue(0),
    };
    // Navigation has already hidden the mini by route; preparation owns paint.
    const motion = useMiniPlayerMotion({
      edgeDocking: true,
      visible: false,
      handoff,
    });
    return { handoff, motion };
  });
  act(() => {
    result.current.motion.edgeArtworkReady.value = true;
  });
  rerender({});
  expect(result.current.motion.visibilityStyle).toHaveProperty("opacity", 1);
  expect(result.current.motion.detailsStyle).toHaveProperty("opacity", 1);
  expect(result.current.motion.edgeCanvasStyle).toHaveProperty("opacity", 1);
  expect(result.current.motion.backingStyle).toHaveProperty("opacity", 0);
  expect(result.current.motion.edgeCoverOpacity.value).toBe(1);
  expect(result.current.motion.interactionProps).toHaveProperty(
    "pointerEvents",
    "none",
  );
  act(() => {
    result.current.handoff.preparing.value = false;
    result.current.handoff.progress.value = 0.15;
  });
  rerender({});
  expect(result.current.motion.visibilityStyle).toHaveProperty("opacity", 0.5);
  expect(result.current.motion.detailsStyle).toHaveProperty("opacity", 1);
  expect(result.current.motion.edgeCanvasStyle).toHaveProperty("opacity", 1);
  expect(result.current.motion.edgeCoverOpacity.value).toBe(0);
  act(() => {
    result.current.handoff.progress.value = 1;
    result.current.handoff.active.value = false;
  });
  rerender({});
  expect(result.current.motion.visibilityStyle).toHaveProperty("opacity", 0);
});

it("gives admitted artwork the glass and shadow while retaining native fallback and handoff", () => {
  const { result, rerender } = renderHook(() => {
    const handoff = {
      active: useSharedValue(false),
      destination: useSharedValue<"mini" | "full">("full"),
      progress: useSharedValue(0),
    };
    const motion = useMiniPlayerMotion({
      edgeDocking: true,
      collapsed: true,
      handoff,
    });
    return { handoff, motion };
  });
  expect(result.current.motion.backingStyle).toHaveProperty("opacity", 1);
  expect(result.current.motion.artworkShadowStyle).toHaveProperty("opacity", 1);
  act(() => {
    result.current.motion.edgeArtworkReady.value = true;
  });
  rerender({});
  expect(result.current.motion.backingStyle).toHaveProperty("opacity", 0);
  expect(result.current.motion.artworkShadowStyle).toHaveProperty("opacity", 0);
  act(() => {
    result.current.handoff.active.value = true;
  });
  rerender({});
  expect(result.current.motion.backingStyle).toHaveProperty("opacity", 0);
  expect(result.current.motion.artworkShadowStyle).toHaveProperty("opacity", 0);
  act(() => {
    result.current.handoff.active.value = false;
    result.current.motion.edgeArtworkReady.value = false;
  });
  rerender({});
  expect(result.current.motion.backingStyle).toHaveProperty("opacity", 1);
  expect(result.current.motion.artworkShadowStyle).toHaveProperty("opacity", 1);
});

it.each(["android", "ios"] as const)(
  "keeps only Android chrome fades on the ordered Fabric path (%s)",
  (platform) => {
    jest.replaceProperty(Platform, "OS", platform);
    const { result } = renderHook(() =>
      useMiniPlayerMotion({ edgeDocking: true }),
    );
    // The non-fast-path prop must share each opacity update, rather than being
    // moved to a static layout style. This is a routing contract, not a native
    // flicker test; the before/after recording verifies actual presentation.
    for (const style of [
      result.current.backingStyle,
      result.current.detailsStyle,
    ]) {
      expect(style).toHaveProperty("opacity", 1);
      if (platform === "android") {
        expect(style).toHaveProperty("backfaceVisibility", "visible");
      } else {
        expect(style).not.toHaveProperty("backfaceVisibility");
      }
    }
    expect(result.current.surfaceStyle).not.toHaveProperty(
      "backfaceVisibility",
    );
  },
);

it("keeps the cover's elastic position when a new drag picks it up left of rest", () => {
  const { result } = controlledPlayer();
  const pan = handlers(result.current);
  act(() => {
    pan.onStart({ translationX: 0 });
    pan.onUpdate({ translationX: -20, velocityX: -500 });
  });
  const heldX = result.current.dockPose.value.x;
  expect(heldX).toBeLessThan(41);
  act(() => {
    pan.onStart({ translationX: 0 });
    pan.onUpdate({ translationX: 0, velocityX: 0 });
  });
  expect(result.current.dockPose.value.x).toBe(heldX);
});
