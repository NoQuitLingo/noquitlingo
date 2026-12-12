import type { PropsWithChildren } from "react";
import { act, renderHook, screen } from "@testing-library/react-native";
import { Platform, StyleSheet, type View, type ViewStyle } from "react-native";
import type { AnimatedRef } from "react-native-reanimated";
import * as Worklets from "react-native-worklets";
import { authService, type PodcastEpisode } from "@lumoralingo/api";
import { usePodcastStore } from "@lumoralingo/store";
import {
  PlayerCoverTransitionProvider,
  PlayerSurfaceHost,
  usePlayerCoverTransition,
} from "./PlayerCoverTransition";

const pendingRN: Array<() => void> = [];
const mockTimings: Array<(finished: boolean) => void> = [];

type Bounds = { x: number; y: number; width: number; height: number };

jest.mock("expo-router", () => ({ useIsFocused: () => true }));
jest.mock("../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => "scope-a",
}));
jest.mock("../podcast/CurrentPodcastArtwork", () => ({
  CurrentPodcastArtworkImage: ({ onDisplay }: { onDisplay(): void }) => {
    require("react").useEffect(onDisplay, [onDisplay]);
    return null;
  },
}));
jest.mock("react-native-reanimated", () => {
  const React = require("react");
  return {
    ...require("react-native-reanimated/mock"),
    useReducedMotion: () => false,
    // The default mock does not interpolate; these fades use clamped ranges.
    interpolate: (
      value: number,
      [start, end]: number[],
      [from, to]: number[],
    ) =>
      from +
      (to - from) * Math.max(0, Math.min(1, (value - start) / (end - start))),
    useSharedValue: (value: unknown) => React.useRef({ value }).current,
    useAnimatedRef: () =>
      React.useMemo(
        () =>
          Object.assign(
            (node?: unknown) => (node === undefined ? 1 : undefined),
            { current: null },
          ),
        [],
      ),
    measure: (ref: { bounds?: Bounds }) => ({
      pageX: ref.bounds?.x ?? 0,
      pageY: ref.bounds?.y ?? 0,
      width: ref.bounds?.width ?? 390,
      height: ref.bounds?.height ?? 844,
    }),
    withTiming: jest.fn(
      (
        target: number,
        _config: unknown,
        complete?: (finished: boolean) => void,
      ) => {
        if (complete) mockTimings.push(complete);
        // Hold each animation at its starting value: flight at zero, landing
        // fade at one. React cleanup must not hard-cut that pending paint.
        return target === 0 ? 1 : 0;
      },
    ),
  };
});

function targetRef(bounds: Bounds): AnimatedRef<View> {
  return Object.assign(() => 1, {
    bounds,
    current: {
      measureInWindow: (callback: (...values: number[]) => void) =>
        callback(bounds.x, bounds.y, bounds.width, bounds.height),
    },
  }) as unknown as AnimatedRef<View>;
}

function wrapper({ children }: PropsWithChildren) {
  return (
    <PlayerCoverTransitionProvider>
      {children}
      <PlayerSurfaceHost />
    </PlayerCoverTransitionProvider>
  );
}

beforeEach(() => {
  pendingRN.length = 0;
  mockTimings.length = 0;
  jest.replaceProperty(Platform, "OS", "android");
  jest.spyOn(authService, "captureRuntimeGuard").mockReturnValue(() => true);
  jest.spyOn(Worklets, "scheduleOnRN").mockImplementation((fn, ...args) => {
    pendingRN.push(() => fn(...args));
  });
  act(() => {
    usePodcastStore.getState().reset();
    usePodcastStore.getState().setEpisode({
      id: 42,
      title: "Current episode",
      audio_url: "https://example.com/episode.mp3",
    } as PodcastEpisode);
  });
});
afterEach(() => jest.restoreAllMocks());

async function prepareReturn() {
  const hook = renderHook(() => usePlayerCoverTransition()!, { wrapper });
  const mini = {
    mediaKey: "podcast:42",
    view: targetRef({ x: 16, y: 700, width: 50, height: 50 }),
    visible: false,
    circular: false,
    cornerRadiusRatio: 12 / 50,
    layoutKey: "mini",
  };
  const full = {
    mediaKey: "podcast:42",
    // A 390pt phone leaves a borderless 350pt face between the 20pt insets.
    view: targetRef({ x: 20, y: 201, width: 350, height: 350 }),
    cornerRadius: 14,
    visible: true,
    circular: false,
    layoutKey: "full",
    ready: true,
  };
  await act(async () => {
    hook.result.current.registerTarget(mini);
    hook.result.current.registerFullTarget(full);
  });
  return { ...hook, mini, full };
}

function floatingStyle() {
  return StyleSheet.flatten(
    screen.getByTestId("normal-player-cover-flight", {
      includeHiddenElements: true,
    }).props.style,
  );
}

function floatingOpacity() {
  return floatingStyle().opacity;
}

it.each(["android", "ios"] as const)(
  "keeps the full-player fade ordered with native mounts on %s",
  async (platform) => {
    jest.replaceProperty(Platform, "OS", platform);
    const { result, mini, rerender } = await prepareReturn();
    const owner = {};
    act(() => result.current.updateSurface(owner, null, true));
    act(() => result.current.returnToMiniPlayer("podcast:42", jest.fn()));
    act(() => pendingRN.shift()!());
    await act(async () => {
      result.current.removeSurface(owner);
      result.current.registerTarget({ ...mini, visible: true });
    });
    act(() => {
      result.current.handoff.progress.value = 0.6;
    });
    rerender(undefined);

    // The route has gone, but the outgoing surface remains during cover motion.
    // Assert the update grouping: a separate static prop cannot keep opacity
    // out of Reanimated's synchronous path. Native pixels require device checks.
    const fadeUpdate = screen
      .getByTestId("normal-player-surface", {
        includeHiddenElements: true,
      })
      .props.style.flat(Infinity)
      .find((update: ViewStyle) => update?.opacity !== undefined);
    expect(fadeUpdate.opacity).toBe(0);
    if (platform === "android") {
      expect(fadeUpdate.backfaceVisibility).toBe("visible");
    } else {
      expect(fadeUpdate).not.toHaveProperty("backfaceVisibility");
    }
    expect(floatingStyle()).not.toHaveProperty("backfaceVisibility");
  },
);

it("lands the opening cover on the full image face with matching corners", async () => {
  const { result, mini, full, rerender } = await prepareReturn();
  const owner = {};
  await act(async () => {
    result.current.updateSurface(owner, null, false);
    result.current.registerTarget({ ...mini, visible: true });
    result.current.registerFullTarget({ ...full, visible: false });
  });
  const navigate = jest.fn();
  act(() => result.current.openFullPlayer("podcast:42", navigate));
  rerender(undefined);
  expect(result.current.handoff.active.value).toBe(true);
  expect(navigate).not.toHaveBeenCalled();
  const size = floatingStyle().width;
  expect(floatingStyle().borderRadius * (50 / size)).toBeCloseTo(12);
  expect(floatingStyle().transform).toEqual([
    { translateX: 16 },
    { translateY: 700 },
    { scaleX: 50 / size },
    { scaleY: 50 / size },
  ]);

  act(() => {
    result.current.handoff.progress.value = 1;
    mockTimings[0](true);
  });
  rerender(undefined);
  expect(floatingStyle().borderRadius * (350 / size)).toBeCloseTo(14);
  expect(floatingStyle().transform).toEqual([
    { translateX: 20 },
    { translateY: 201 },
    { scaleX: 350 / size },
    { scaleY: 350 / size },
  ]);
  act(() => pendingRN.shift()!());
  expect(navigate).toHaveBeenCalledTimes(1);
  await act(async () => {
    result.current.updateSurface(owner, null, true);
    result.current.registerFullTarget(full);
  });
  rerender(undefined);
  expect(result.current.handoff.active.value).toBe(false);
  // Native detail paint may trail onDisplay: retain the landed cover during
  // the same short blend used when returning to the mini player.
  expect(floatingOpacity()).toBe(1);
});

it("starts opening at destination layout without waiting for its image decode", async () => {
  const { result, rerender } = renderHook(() => usePlayerCoverTransition()!, {
    wrapper,
  });
  await act(async () => {
    result.current.registerTarget({
      mediaKey: "podcast:42",
      view: targetRef({ x: 13, y: 700, width: 56, height: 56 }),
      visible: true,
      circular: false,
      cornerRadiusRatio: 15 / 56,
      layoutKey: "mini",
    });
  });
  const navigate = jest.fn();
  act(() => result.current.openFullPlayer("podcast:42", navigate));
  rerender(undefined);
  expect(result.current.handoff.active.value).toBe(true);
  expect(result.current.handoff.preparing?.value).toBe(true);
  expect(floatingOpacity()).toBe(0);
  const size = floatingStyle().width;
  expect(floatingStyle().transform).toContainEqual({ scaleX: 56 / size });
  act(() => pendingRN.shift()!());
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(mockTimings).toHaveLength(0);

  const full = {
    mediaKey: "podcast:42",
    view: targetRef({ x: 36, y: 201, width: 318, height: 318 }),
    visible: true,
    circular: false,
    layoutKey: "new-full",
    ready: false,
  };
  await act(async () => {
    result.current.updateSurface({}, null, true);
    result.current.registerFullTarget(full);
  });
  expect(mockTimings).toHaveLength(1);
  expect(result.current.handoff.preparing?.value).toBe(false);
  act(() => {
    result.current.handoff.progress.value = 1;
    mockTimings[0](true);
  });
  rerender(undefined);
  expect(floatingStyle().transform).toContainEqual({ scaleX: 318 / size });
  expect(result.current.handoff.active.value).toBe(true);
  expect(floatingOpacity()).toBe(1);
  act(() => pendingRN.shift()!());
  rerender(undefined);
  expect(result.current.handoff.active.value).toBe(true);
  // The destination's late decode affects only the final paint handoff.
  await act(async () => {
    result.current.registerFullTarget({ ...full, ready: true });
  });
  rerender(undefined);
  expect(result.current.handoff.active.value).toBe(false);
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(floatingOpacity()).toBe(1);
});

it("retires a pending open when its episode changes before the destination mounts", async () => {
  const { result, mini, rerender } = await prepareReturn();
  await act(async () => {
    result.current.registerTarget({ ...mini, visible: true });
  });
  const navigate = jest.fn();
  act(() => result.current.openFullPlayer("podcast:42", navigate));
  act(() => {
    usePodcastStore.getState().setEpisode({
      id: 43,
      title: "Replacement",
      audio_url: "https://example.com/replacement.mp3",
    } as PodcastEpisode);
  });
  act(() => {
    while (pendingRN.length) pendingRN.shift()!();
  });
  rerender(undefined);
  expect(navigate).not.toHaveBeenCalled();
  expect(result.current.handoff.active.value).toBe(false);
  expect(floatingOpacity()).toBe(0);
  expect(mockTimings).toHaveLength(0);
});

it("unlocks on UI arrival while keeping the landed cover through RN cleanup", async () => {
  const { result, mini, rerender } = await prepareReturn();
  const navigate = jest.fn();
  act(() => result.current.returnToMiniPlayer("podcast:42", navigate));
  expect(result.current.handoff.active.value).toBe(true);
  expect(mockTimings).toHaveLength(0);
  // A deliberately delayed RN callback models navigation taking time. Keep
  // that work before motion instead of parking an untappable cover after it.
  act(() => pendingRN.shift()!());
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(mockTimings).toHaveLength(0);
  await act(async () => {
    result.current.registerTarget({ ...mini, visible: true });
  });
  expect(mockTimings).toHaveLength(1);
  act(() => {
    result.current.handoff.progress.value = 1;
    mockTimings[0](true);
  });
  // Input is ready before RN cleanup, but native paint must remain over the
  // destination while its renderer catches up. These lifetimes are distinct.
  rerender(undefined);
  expect(pendingRN).toHaveLength(1);
  expect(result.current.handoff.active.value).toBe(false);
  expect(floatingOpacity()).toBe(1);
  expect(navigate).toHaveBeenCalledTimes(1);
  act(() => pendingRN.shift()!());
  rerender(undefined);
  expect(floatingOpacity()).toBe(1);
  expect(result.current.handoff.active.value).toBe(false);
});

it.each([false, true])(
  "honors the first reopen and retires landing paint (RN cleanup done: %s)",
  async (cleanupDone) => {
    const { result, mini, rerender } = await prepareReturn();
    act(() => result.current.returnToMiniPlayer("podcast:42", jest.fn()));
    act(() => pendingRN.shift()!());
    await act(async () => {
      result.current.registerTarget({ ...mini, visible: true });
    });
    act(() => {
      result.current.handoff.progress.value = 1;
      mockTimings[0](true);
    });
    if (cleanupDone) act(() => pendingRN.shift()!());
    const reopen = jest.fn();
    act(() => result.current.openFullPlayer("podcast:42", reopen));
    rerender(undefined);
    // The native mini remains visible during preparation; don't leave the old
    // floating copy behind or drop the first intent before RN cleanup.
    expect(floatingOpacity()).toBe(0);
    expect(result.current.handoff.preparing?.value).toBe(true);
    act(() => {
      while (pendingRN.length) pendingRN.shift()!();
    });
    expect(reopen).toHaveBeenCalledTimes(1);
    expect(result.current.handoff.active.value).toBe(true);
  },
);
