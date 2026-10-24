import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
} from "@testing-library/react-native/pure";
import { beforeEach, describe, expect, it, vi } from "vitest";

const finale = vi.hoisted(() => ({
  pan: null as any,
  action: null as null | {
    pullProgress: { value: number };
    active: boolean;
    finish: () => void;
    registerPanGesture: (gesture: unknown) => void;
  },
}));
vi.mock("./ReadingFinalePull", () => ({
  useReadingFinale: () => finale.action,
}));
const haptics = vi.hoisted(() => ({ play: vi.fn() }));
vi.mock("../../../lib/mobileHaptics", () => ({
  playMobileHaptic: haptics.play,
}));

vi.mock("react-native", async () => {
  const React = await import("react");
  const { createReactNativeMock } =
    await import("../../../test/reactNativeTestingMocks");
  return createReactNativeMock(React);
});

vi.mock("react-native-gesture-handler", async () => {
  return await import("../../../test/reactNativeGestureHandlerMock");
});

vi.mock("react-native-reanimated", async () => {
  const React = await import("react");
  const { Text, View } = await import("react-native");
  return {
    default: {
      Text,
      View,
      createAnimatedComponent: (component: unknown) => component,
    },
    runOnJS: (callback: (...args: unknown[]) => unknown) => callback,
    useAnimatedProps: (factory: () => Record<string, unknown>) => ({
      ...factory(),
      __animatedPropsFactory: factory,
    }),
    useAnimatedStyle: (factory: () => unknown) => factory(),
    useSharedValue: (value: unknown) => React.useRef({ value }).current,
    withTiming: (value: unknown) => value,
  };
});

import { GestureDetector } from "react-native-gesture-handler";
import { StyleSheet, View } from "react-native";
import {
  ReadingContinuationFooter,
  useReadingContinuation,
} from "./ReadingContinuation";

let latestContinuation: ReturnType<typeof useReadingContinuation>;

function Harness({
  onNavigateToSection,
  finalChapter = false,
  allowFinale = true,
}: {
  onNavigateToSection: (sourceId: string) => void | Promise<void>;
  finalChapter?: boolean;
  allowFinale?: boolean;
}) {
  const continuation = useReadingContinuation({
    contentKey: "chapter-1",
    allowFinale,
    nextSection: finalChapter
      ? null
      : { sourceId: "epub:book:2", title: "Next Chapter" },
    onNavigateToSection,
  });
  latestContinuation = continuation;

  return (
    <GestureDetector gesture={continuation.gesture}>
      <View testID="continuation-gesture-surface">
        <ReadingContinuationFooter
          nextSection={{ sourceId: "epub:book:2", title: "Next Chapter" }}
          pullProgress={continuation.pullProgress}
          requestNextSection={continuation.requestNextSection}
          status={continuation.status}
        />
      </View>
    </GestureDetector>
  );
}

const getPanGesture = () => {
  if (finale.pan) return finale.pan;
  const simultaneousGesture = screen.getByTestId("continuation-gesture-surface")
    .props.gesture;
  const panGesture = simultaneousGesture?.__gestures?.find(
    (gesture: any) => gesture?.__type === "Pan",
  );
  if (!panGesture) {
    throw new Error("Continuation pan gesture was not registered");
  }
  return panGesture;
};

beforeEach(() => {
  latestContinuation = undefined as never;
  haptics.play.mockClear();
  finale.action = null;
  finale.pan = null;
});

describe("ReadingContinuation", () => {
  it("fills the chapter-pull circle before releasing to start the finale", async () => {
    const finish = vi.fn();
    const navigate = vi.fn();
    finale.action = {
      pullProgress: { value: 0 },
      active: false,
      finish,
      registerPanGesture: (gesture) => {
        finale.pan = gesture;
      },
    };
    render(<Harness finalChapter onNavigateToSection={navigate} />);
    const pan = getPanGesture();
    expect(pan.__calls).toContainEqual({ method: "enabled", args: [true] });
    act(() => {
      latestContinuation.updateScrollGeometry({
        contentHeight: 1200,
        offsetY: 0,
        viewportHeight: 600,
      });
      pan.__handlers.onBegin();
      pan.__handlers.onUpdate({ translationX: 0, translationY: -120 });
      pan.__handlers.onEnd({}, true);
      pan.__handlers.onFinalize();
    });
    expect(finish).not.toHaveBeenCalled();
    await act(async () => {
      latestContinuation.updateScrollGeometry({
        contentHeight: 1200,
        offsetY: 600,
        viewportHeight: 600,
      });
      pan.__handlers.onBegin();
      pan.__handlers.onUpdate({ translationX: 0, translationY: -50 });
      expect(finale.action!.pullProgress.value).toBeGreaterThan(0);
      expect(finale.action!.pullProgress.value).toBeLessThan(1);
      pan.__handlers.onEnd({}, true);
      pan.__handlers.onFinalize();
      expect(finale.action!.pullProgress.value).toBe(0);
      expect(finish).not.toHaveBeenCalled();
      pan.__handlers.onBegin();
      pan.__handlers.onUpdate({ translationX: 0, translationY: -110 });
      expect(finale.action!.pullProgress.value).toBe(1);
      pan.__handlers.onUpdate({ translationX: 0, translationY: -240 });
      expect(finale.action!.pullProgress.value).toBe(1);
      expect(finish).not.toHaveBeenCalled();
      pan.__handlers.onEnd({}, true);
      expect(finale.action!.pullProgress.value).toBe(1);
      pan.__handlers.onFinalize();
      await Promise.resolve();
    });
    expect(finish).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
    expect(latestContinuation.status).toBe("idle");
  });

  it("keeps terminal pulls disabled without final-book confirmation or before the final pinned chunk", () => {
    const navigate = vi.fn();
    const { rerender } = render(
      <Harness finalChapter onNavigateToSection={navigate} />,
    );
    expect(getPanGesture().__calls).toContainEqual({
      method: "enabled",
      args: [false],
    });
    finale.action = {
      pullProgress: { value: 0 },
      active: false,
      finish: vi.fn(),
      registerPanGesture: (gesture) => {
        finale.pan = gesture;
      },
    };
    rerender(
      <Harness
        finalChapter
        allowFinale={false}
        onNavigateToSection={navigate}
      />,
    );
    expect(getPanGesture().__calls).toContainEqual({
      method: "enabled",
      args: [false],
    });
  });

  it("navigates after an extra upward pull when prose content fits the viewport", async () => {
    const onNavigateToSection = vi.fn();
    render(<Harness onNavigateToSection={onNavigateToSection} />);

    expect(screen.queryByText("Pull up to continue")).toBeNull();
    expect(screen.queryByText("Release to continue")).toBeNull();
    expect(
      StyleSheet.flatten(
        screen.getByTestId("reading-next-section-pull-affordance").props.style,
      ).opacity,
    ).toBeGreaterThan(0);
    expect(screen.getByText("↑")).toBeTruthy();
    expect(screen.getByText("Next section")).toBeTruthy();
    // Keep the arrow horizontally centered above the chapter copy.
    expect(
      StyleSheet.flatten(
        screen.getByTestId("reading-next-section-card").props.style,
      ),
    ).toMatchObject({ alignItems: "center", flexDirection: "column" });

    act(() => {
      latestContinuation.setViewportHeight(700);
      latestContinuation.setContentHeight(640);
    });

    const panGesture = getPanGesture();
    await act(async () => {
      panGesture.__handlers.onBegin?.();
      panGesture.__handlers.onUpdate?.({
        translationX: 0,
        translationY: -110,
      });
      // Oscillation around readiness must not produce a vibration storm.
      panGesture.__handlers.onUpdate?.({ translationX: 0, translationY: -60 });
      panGesture.__handlers.onUpdate?.({ translationX: 0, translationY: -120 });
      panGesture.__handlers.onEnd?.({}, true);
      panGesture.__handlers.onFinalize?.();
      await Promise.resolve();
    });

    expect(onNavigateToSection).toHaveBeenCalledWith("epub:book:2");
    expect(haptics.play).toHaveBeenCalledExactlyOnceWith("gesture");
    expect(screen.getByText("Opening next section…")).toBeTruthy();
  });

  it("resets a genuinely canceled pan without navigating", () => {
    const onNavigateToSection = vi.fn();
    render(<Harness onNavigateToSection={onNavigateToSection} />);
    act(() => {
      latestContinuation.setViewportHeight(700);
      latestContinuation.setContentHeight(640);
    });

    const panGesture = getPanGesture();
    act(() => {
      panGesture.__handlers.onBegin?.();
      panGesture.__handlers.onUpdate?.({ translationX: 0, translationY: -110 });
    });
    expect(latestContinuation.pullProgress.value).toBe(1);

    act(() => {
      panGesture.__handlers.onEnd?.({}, false);
      panGesture.__handlers.onFinalize?.();
    });
    expect(latestContinuation.pullProgress.value).toBe(0);
    expect(onNavigateToSection).not.toHaveBeenCalled();
  });

  it("does not trigger below the threshold and allows tap retry after failure", async () => {
    const onNavigateToSection = vi
      .fn<(sourceId: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error("navigation failed"))
      .mockResolvedValueOnce(undefined);
    render(<Harness onNavigateToSection={onNavigateToSection} />);
    act(() => {
      latestContinuation.updateScrollGeometry({
        contentHeight: 1000,
        offsetY: 400,
        viewportHeight: 600,
      });
    });

    const panGesture = getPanGesture();
    act(() => {
      panGesture.__handlers.onBegin?.();
      panGesture.__handlers.onUpdate?.({
        translationX: 0,
        translationY: -48,
      });
      panGesture.__handlers.onEnd?.({}, true);
      panGesture.__handlers.onFinalize?.();
    });
    expect(onNavigateToSection).not.toHaveBeenCalled();
    expect(haptics.play).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.press(screen.getByTestId("reading-next-section-trigger"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText("Couldn’t open next section")).toBeTruthy();

    fireEvent.press(screen.getByTestId("reading-next-section-trigger"));
    expect(onNavigateToSection).toHaveBeenCalledTimes(2);
  });
});
