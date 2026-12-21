import React from "react";
import { AppState, type AppStateStatus } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import { act, render, screen } from "@testing-library/react-native";

import { PlaybackSeekBar } from "./PlaybackSeekBar";

const mockHaptic = jest.fn();
const mockWithTiming = jest.fn((value: number) => value);
jest.mock("../../lib/mobileHaptics", () => ({
  playMobileHaptic: (...args: unknown[]) => mockHaptic(...args),
}));

jest.mock("react-native-gesture-handler", () =>
  require("../../test/reactNativeGestureHandlerMock"),
);

jest.mock("react-native-reanimated", () => {
  const ReactRuntime = require("react") as typeof React;
  const { View } = require("react-native") as typeof import("react-native");

  return {
    __esModule: true,
    default: {
      View: (props: React.ComponentProps<typeof View>) => {
        // Reanimated's PropsFilter captures these values on native-view mount.
        // If background suspension misses the settled-props handoff, registry
        // eviction exposes this initial React style on the next native commit.
        const initialStyle = ReactRuntime.useRef<unknown>(undefined);
        if (initialStyle.current === undefined) {
          initialStyle.current = mockResolveAnimatedStyle(props.style);
        }
        return ReactRuntime.createElement(View, {
          ...props,
          ...{ __restoredNativeStyle: initialStyle.current },
        });
      },
    },
    cancelAnimation: () => undefined,
    useAnimatedReaction: (
      prepare: () => unknown,
      react: (current: unknown, previous: unknown) => void,
    ) => {
      const previousRef = ReactRuntime.useRef<unknown>(null);
      ReactRuntime.useEffect(() => {
        const current = prepare();
        react(current, previousRef.current);
        previousRef.current = current;
      });
    },
    useAnimatedStyle: (factory: () => unknown) => ({
      __animatedStyleFactory: factory,
    }),
    useSharedValue: <T,>(initialValue: T) =>
      ReactRuntime.useRef({ value: initialValue }).current,
    withTiming: (value: number) => mockWithTiming(value),
  };
});

type MockSeekGesture = {
  __handlers: {
    onStart: (event: { x: number }) => void;
    onUpdate: (event: { x: number }) => void;
    onEnd: (event: { x: number }, success: boolean) => void;
    onFinalize: (event: unknown, success: boolean) => void;
  };
};

const layoutEvent = (width: number) =>
  ({ nativeEvent: { layout: { width } } }) as any;

type TestAnimatedStyle = {
  opacity?: number;
  transform: Array<{ scale?: number; translateX?: number }>;
};

function mockResolveAnimatedStyle(
  style: unknown,
): TestAnimatedStyle | undefined {
  // The track nests the animated bounds and transform inside a style array.
  const parts = [style].flat(Infinity).flatMap((entry) => {
    const factory = (
      entry as {
        __animatedStyleFactory?: () => Partial<TestAnimatedStyle>;
      } | null
    )?.__animatedStyleFactory;
    return factory ? [factory()] : [];
  });
  return parts.length ? Object.assign({}, ...parts) : undefined;
}

function readAnimatedStyle(testID: string): TestAnimatedStyle {
  const resolvedStyle = mockResolveAnimatedStyle(
    screen.getByTestId(testID).props.style,
  );
  if (!resolvedStyle) {
    throw new Error(`Missing animated style for ${testID}`);
  }
  return resolvedStyle;
}

function readFillTranslateX() {
  const translateX =
    readAnimatedStyle("test-seek-bar-fill").transform[0].translateX;
  if (typeof translateX !== "number") {
    throw new Error("Missing fill translateX");
  }
  return translateX;
}

describe("PlaybackSeekBar under Jest", () => {
  let appStateListeners: Set<(state: AppStateStatus) => void>;

  const changeAppState = (state: AppStateStatus) => {
    act(() => {
      appStateListeners.forEach((listener) => listener(state));
    });
  };

  beforeEach(() => {
    mockHaptic.mockClear();
    appStateListeners = new Set();
    jest
      .spyOn(AppState, "addEventListener")
      .mockImplementation((_event, listener) => {
        appStateListeners.add(listener);
        return { remove: () => appStateListeners.delete(listener) };
      });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each(["background", "inactive"] as const)(
    "restores paused progress after %s eviction of native animated styles",
    (hiddenState) => {
      const onSeek = jest.fn();
      const view = render(
        <PlaybackSeekBar
          accessibilityLabel="Seek test audio"
          durationMillis={120_000}
          onSeek={onSeek}
          positionMillis={90_000}
          testIDPrefix="test-seek-bar"
        />,
      );
      act(() => {
        screen
          .getByTestId("test-seek-bar-touch-target")
          .props.onLayout(layoutEvent(200));
      });

      expect(readAnimatedStyle("test-seek-bar-thumb").transform[0]).toEqual({
        translateX: 144,
      });
      changeAppState(hiddenState);
      changeAppState("active");

      // No play/seek and no new position prop: a native React commit must already
      // have the paused position even if the old animation entry was evicted.
      expect(
        screen.getByTestId("test-seek-bar-thumb").props.__restoredNativeStyle,
      ).toMatchObject({ transform: [{ translateX: 144 }, { scale: 1 }] });
      expect(
        screen.getByTestId("test-seek-bar-fill").props.__restoredNativeStyle,
      ).toMatchObject({ opacity: 1, transform: [{ translateX: -50 }] });
      expect(onSeek).not.toHaveBeenCalled();

      const restoredThumb = screen.getByTestId("test-seek-bar-thumb");
      changeAppState("active");
      expect(screen.getByTestId("test-seek-bar-thumb")).toBe(restoredThumb);
      view.unmount();
      expect(appStateListeners.size).toBe(0);
    },
  );

  it.each([0, 90_000])(
    "restores the latest live position %s instead of a stale position prop",
    (liveMillis) => {
      const livePositionMillis = { value: 30_000 } as SharedValue<number>;
      const seekBar = (
        <PlaybackSeekBar
          accessibilityLabel="Seek test audio"
          durationMillis={120_000}
          livePositionMillis={livePositionMillis}
          onSeek={jest.fn()}
          positionMillis={30_000}
          testIDPrefix="test-seek-bar"
        />
      );
      const view = render(seekBar);
      act(() => {
        screen
          .getByTestId("test-seek-bar-touch-target")
          .props.onLayout(layoutEvent(200));
      });
      changeAppState("background");
      livePositionMillis.value = liveMillis;
      // Run the mocked UI reaction while hidden; native reactions run directly
      // from shared-value changes without an RN component render.
      view.rerender(React.cloneElement(seekBar));
      changeAppState("active");

      expect(
        screen.getByTestId("test-seek-bar-thumb").props.__restoredNativeStyle,
      ).toMatchObject({
        transform: [{ translateX: liveMillis === 0 ? 0 : 144 }, { scale: 1 }],
      });
    },
  );

  it("avoids a full fill and keeps the leading thumb visible before layout", () => {
    render(
      <PlaybackSeekBar
        accessibilityLabel="Seek test audio"
        durationMillis={120_000}
        onSeek={jest.fn()}
        positionMillis={0}
        testIDPrefix="test-seek-bar"
      />,
    );

    expect(readAnimatedStyle("test-seek-bar-fill")).toMatchObject({
      opacity: 0,
      transform: [{ translateX: -0 }],
    });
    expect(readAnimatedStyle("test-seek-bar-thumb")).toMatchObject({
      opacity: 1,
      transform: [{ translateX: 0 }, { scale: 1 }],
    });

    const target = screen.getByTestId("test-seek-bar-touch-target");
    act(() => {
      target.props.onLayout(layoutEvent(200));
    });

    expect(readAnimatedStyle("test-seek-bar-fill")).toMatchObject({
      opacity: 1,
      transform: [{ translateX: -200 }],
    });
    expect(readAnimatedStyle("test-seek-bar-thumb")).toMatchObject({
      opacity: 1,
      transform: [{ translateX: 0 }, { scale: 1 }],
    });
  });

  it("does not paint a resumed thumb at zero before measuring the track", () => {
    render(
      <PlaybackSeekBar
        accessibilityLabel="Seek test audio"
        durationMillis={120_000}
        onSeek={jest.fn()}
        positionMillis={90_000}
        testIDPrefix="test-seek-bar"
      />,
    );
    expect(readAnimatedStyle("test-seek-bar-thumb").opacity).toBe(0);
    act(() => {
      screen
        .getByTestId("test-seek-bar-touch-target")
        .props.onLayout(layoutEvent(200));
    });
    expect(readAnimatedStyle("test-seek-bar-thumb")).toMatchObject({
      opacity: 1,
      transform: [{ translateX: 144 }, { scale: 1 }],
    });
  });

  it("keeps restored podcast progress neutral until its duration is known", () => {
    const onSeek = jest.fn();
    const seekBar = (positionMillis: number, durationMillis: number) => (
      <PlaybackSeekBar
        accessibilityLabel="Seek test audio"
        durationMillis={durationMillis}
        onSeek={onSeek}
        positionMillis={positionMillis}
        syncBlocked
        testIDPrefix="test-seek-bar"
      />
    );
    const view = render(seekBar(0, 1));
    const target = screen.getByTestId("test-seek-bar-touch-target");

    act(() => {
      target.props.onLayout(layoutEvent(200));
    });
    view.rerender(seekBar(30_000, 1));

    expect(target).toBeDisabled();
    expect(readAnimatedStyle("test-seek-bar-thumb").opacity).toBe(0);
    expect(readFillTranslateX()).toBeCloseTo(-200);

    mockWithTiming.mockClear();
    view.rerender(seekBar(30_000, 120_000));

    // A 30-second resume in a 2-minute episode fills one quarter of the rail.
    expect(readFillTranslateX()).toBeCloseTo(-150);
    expect(mockWithTiming).not.toHaveBeenCalled();
  });

  it("restores the playhead without seeking when a drag is canceled", () => {
    const onSeek = jest.fn();
    render(
      <PlaybackSeekBar
        accessibilityLabel="Seek test audio"
        durationMillis={120_000}
        onSeek={onSeek}
        positionMillis={30_000}
        testIDPrefix="test-seek-bar"
      />,
    );
    const target = screen.getByTestId("test-seek-bar-touch-target");
    const pan = target.props.gesture.__gestures[0] as MockSeekGesture;
    act(() => {
      target.props.onLayout(layoutEvent(200));
      pan.__handlers.onStart({ x: 50 });
      pan.__handlers.onUpdate({ x: 150 });
    });
    expect(readFillTranslateX()).toBeCloseTo(-50);
    expect(readAnimatedStyle("test-seek-bar-thumb").transform).toContainEqual({
      scale: 1.2,
    });

    act(() => {
      pan.__handlers.onEnd({ x: 150 }, false);
      pan.__handlers.onFinalize({}, false);
    });
    expect(onSeek).not.toHaveBeenCalled();
    expect(readFillTranslateX()).toBeCloseTo(-150);
    expect(readAnimatedStyle("test-seek-bar-thumb").transform).toContainEqual({
      scale: 1,
    });
  });

  it("holds the released preview while the native seek is pending", async () => {
    let resolveSeek: (() => void) | undefined;
    const onSeek = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveSeek = resolve;
        }),
    );
    const view = render(
      <PlaybackSeekBar
        accessibilityLabel="Seek test audio"
        durationMillis={120_000}
        onSeek={onSeek}
        positionMillis={30_000}
        testIDPrefix="test-seek-bar"
      />,
    );
    const target = screen.getByTestId("test-seek-bar-touch-target");

    act(() => {
      target.props.onLayout(layoutEvent(200));
    });
    const pan = target.props.gesture.__gestures[0] as MockSeekGesture;

    act(() => {
      pan.__handlers.onStart({ x: 40 });
      pan.__handlers.onUpdate({ x: 150 });
      pan.__handlers.onEnd({ x: 150 }, true);
      pan.__handlers.onFinalize({}, true);
    });

    expect(onSeek).toHaveBeenCalledTimes(1);
    expect(mockHaptic).not.toHaveBeenCalled();
    expect(readFillTranslateX()).toBeCloseTo(-50);

    changeAppState("background");
    changeAppState("active");
    expect(
      screen.getByTestId("test-seek-bar-thumb").props.__restoredNativeStyle,
    ).toMatchObject({ transform: [{ translateX: 144 }, { scale: 1 }] });
    expect(onSeek).toHaveBeenCalledTimes(1);

    view.rerender(
      <PlaybackSeekBar
        accessibilityLabel="Seek test audio"
        durationMillis={120_000}
        onSeek={onSeek}
        positionMillis={31_000}
        testIDPrefix="test-seek-bar"
      />,
    );

    expect(readFillTranslateX()).toBeCloseTo(-50);

    await act(async () => {
      resolveSeek?.();
      await Promise.resolve();
    });
    expect(mockHaptic).toHaveBeenCalledTimes(1);
    expect(mockHaptic).toHaveBeenCalledWith("selection");

    view.rerender(
      <PlaybackSeekBar
        accessibilityLabel="Seek test audio"
        durationMillis={120_000}
        onSeek={onSeek}
        positionMillis={60_000}
        testIDPrefix="test-seek-bar"
      />,
    );
    expect(readFillTranslateX()).toBeCloseTo(-100);
  });

  it("holds the released target while buffering reports the old position", async () => {
    const onSeek = jest.fn().mockResolvedValue(undefined);
    const view = render(
      <PlaybackSeekBar
        accessibilityLabel="Seek test audio"
        durationMillis={120_000}
        onSeek={onSeek}
        positionMillis={30_000}
        testIDPrefix="test-seek-bar"
      />,
    );
    const target = screen.getByTestId("test-seek-bar-touch-target");

    act(() => {
      target.props.onLayout(layoutEvent(200));
    });
    const pan = target.props.gesture.__gestures[0] as MockSeekGesture;

    await act(async () => {
      pan.__handlers.onStart({ x: 50 });
      pan.__handlers.onUpdate({ x: 150 });
      pan.__handlers.onEnd({ x: 150 }, true);
      pan.__handlers.onFinalize({}, true);
      await Promise.resolve();
    });

    expect(onSeek).toHaveBeenCalledWith(90_000);
    expect(readFillTranslateX()).toBeCloseTo(-50);

    view.rerender(
      <PlaybackSeekBar
        accessibilityLabel="Seek test audio"
        durationMillis={120_000}
        onSeek={onSeek}
        positionMillis={31_000}
        syncBlocked
        testIDPrefix="test-seek-bar"
      />,
    );

    expect(readFillTranslateX()).toBeCloseTo(-50);

    view.rerender(
      <PlaybackSeekBar
        accessibilityLabel="Seek test audio"
        durationMillis={120_000}
        onSeek={onSeek}
        positionMillis={90_000}
        syncBlocked={false}
        testIDPrefix="test-seek-bar"
      />,
    );

    expect(readFillTranslateX()).toBeCloseTo(-50);
  });

  it("keeps a second backward seek stable through stale progress", async () => {
    const onSeek = jest.fn().mockResolvedValue(undefined);
    const view = render(
      <PlaybackSeekBar
        accessibilityLabel="Seek test audio"
        durationMillis={120_000}
        onSeek={onSeek}
        positionMillis={30_000}
        testIDPrefix="test-seek-bar"
      />,
    );
    const target = screen.getByTestId("test-seek-bar-touch-target");

    act(() => {
      target.props.onLayout(layoutEvent(200));
    });
    const pan = target.props.gesture.__gestures[0] as MockSeekGesture;

    await act(async () => {
      pan.__handlers.onStart({ x: 50 });
      pan.__handlers.onUpdate({ x: 150 });
      pan.__handlers.onEnd({ x: 150 }, true);
      pan.__handlers.onFinalize({}, true);
      await Promise.resolve();
    });

    expect(onSeek).toHaveBeenNthCalledWith(1, 90_000);
    expect(readFillTranslateX()).toBeCloseTo(-50);

    view.rerender(
      <PlaybackSeekBar
        accessibilityLabel="Seek test audio"
        durationMillis={120_000}
        onSeek={onSeek}
        positionMillis={90_000}
        testIDPrefix="test-seek-bar"
      />,
    );

    await act(async () => {
      pan.__handlers.onStart({ x: 150 });
      pan.__handlers.onUpdate({ x: 50 });
      pan.__handlers.onEnd({ x: 50 }, true);
      pan.__handlers.onFinalize({}, true);
      await Promise.resolve();
    });

    expect(onSeek).toHaveBeenNthCalledWith(2, 30_000);
    expect(readFillTranslateX()).toBeCloseTo(-150);

    view.rerender(
      <PlaybackSeekBar
        accessibilityLabel="Seek test audio"
        durationMillis={120_000}
        onSeek={onSeek}
        positionMillis={90_750}
        syncBlocked
        testIDPrefix="test-seek-bar"
      />,
    );

    expect(readFillTranslateX()).toBeCloseTo(-150);

    view.rerender(
      <PlaybackSeekBar
        accessibilityLabel="Seek test audio"
        durationMillis={120_000}
        onSeek={onSeek}
        positionMillis={30_000}
        syncBlocked={false}
        testIDPrefix="test-seek-bar"
      />,
    );

    expect(readFillTranslateX()).toBeCloseTo(-150);
  });
});
