import React from "react";
import { act, render, screen } from "@testing-library/react-native";

import { PlaybackSeekBar } from "./PlaybackSeekBar";

jest.mock("react-native-gesture-handler", () =>
  require("../../test/reactNativeGestureHandlerMock"),
);

jest.mock("react-native-reanimated", () => {
  const ReactRuntime = require("react") as typeof React;
  const { View } = require("react-native") as typeof import("react-native");

  return {
    __esModule: true,
    default: { View },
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
    withTiming: <T,>(value: T) => value,
  };
});

type MockSeekGesture = {
  __handlers: {
    onStart: (event: { x: number }) => void;
    onUpdate: (event: { x: number }) => void;
    onEnd: (event: { x: number }) => void;
    onFinalize: (event: unknown, success: boolean) => void;
  };
};

const layoutEvent = (width: number) =>
  ({ nativeEvent: { layout: { width } } }) as any;

type TestAnimatedStyle = {
  opacity?: number;
  transform: Array<{ scale?: number; translateX?: number }>;
};

function readAnimatedStyle(testID: string): TestAnimatedStyle {
  const styles = screen.getByTestId(testID).props.style as Array<{
    __animatedStyleFactory?: () => TestAnimatedStyle;
  }>;
  const animatedStyle = styles.find(
    (style) => typeof style?.__animatedStyleFactory === "function",
  );
  const resolvedStyle = animatedStyle?.__animatedStyleFactory?.();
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
  it("avoids a full fill and keeps the leading thumb visible before layout", () => {
    render(
      <PlaybackSeekBar
        accessibilityLabel="Seek test audio"
        durationMillis={1}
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

  it("accepts restored podcast progress during startup buffering", () => {
    const view = render(
      <PlaybackSeekBar
        accessibilityLabel="Seek test audio"
        durationMillis={1}
        onSeek={jest.fn()}
        positionMillis={0}
        syncBlocked
        testIDPrefix="test-seek-bar"
      />,
    );
    const target = screen.getByTestId("test-seek-bar-touch-target");

    act(() => {
      target.props.onLayout(layoutEvent(200));
    });
    expect(readFillTranslateX()).toBeCloseTo(-200);

    view.rerender(
      <PlaybackSeekBar
        accessibilityLabel="Seek test audio"
        durationMillis={120_000}
        onSeek={jest.fn()}
        positionMillis={90_000}
        syncBlocked
        testIDPrefix="test-seek-bar"
      />,
    );

    expect(readFillTranslateX()).toBeCloseTo(-50);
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
    const gesture = target.props.gesture as MockSeekGesture;

    act(() => {
      gesture.__handlers.onStart({ x: 40 });
      gesture.__handlers.onUpdate({ x: 150 });
      gesture.__handlers.onEnd({ x: 150 });
      gesture.__handlers.onFinalize({}, true);
    });

    expect(onSeek).toHaveBeenCalledTimes(1);
    expect(readFillTranslateX()).toBeCloseTo(-50);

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
    const gesture = target.props.gesture as MockSeekGesture;

    await act(async () => {
      gesture.__handlers.onStart({ x: 50 });
      gesture.__handlers.onUpdate({ x: 150 });
      gesture.__handlers.onEnd({ x: 150 });
      gesture.__handlers.onFinalize({}, true);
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
    const gesture = target.props.gesture as MockSeekGesture;

    await act(async () => {
      gesture.__handlers.onStart({ x: 50 });
      gesture.__handlers.onUpdate({ x: 150 });
      gesture.__handlers.onEnd({ x: 150 });
      gesture.__handlers.onFinalize({}, true);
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
      gesture.__handlers.onStart({ x: 150 });
      gesture.__handlers.onUpdate({ x: 50 });
      gesture.__handlers.onEnd({ x: 50 });
      gesture.__handlers.onFinalize({}, true);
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
