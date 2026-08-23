import React from "react";
import { act, render, screen } from "@testing-library/react-native";

import { PodcastSeekBar } from "./PodcastSeekBar";

jest.mock("react-native-gesture-handler", () =>
  require("../../test/reactNativeGestureHandlerMock"),
);

const layoutEvent = (width: number) =>
  ({ nativeEvent: { layout: { width } } }) as any;

type MockSeekGesture = {
  __handlers: {
    onStart: (event: { x: number }) => void;
    onUpdate: (event: { x: number }) => void;
    onEnd: (event: { x: number }) => void;
    onFinalize?: (event: unknown, success: boolean) => void;
  };
};

describe("PodcastSeekBar under Jest", () => {
  it("commits the seek position from a horizontal drag", () => {
    const onSeek = jest.fn();

    render(
      <PodcastSeekBar
        positionMillis={30_000}
        durationMillis={120_000}
        onSeek={onSeek}
      />,
    );

    const target = screen.getByTestId("podcast-seek-bar-touch-target");

    act(() => {
      target.props.onLayout(layoutEvent(200));
    });

    const gesture = target.props.gesture as MockSeekGesture;

    act(() => {
      gesture.__handlers.onStart({ x: 40 });
      gesture.__handlers.onUpdate({ x: 100 });
      gesture.__handlers.onUpdate({ x: 150 });
    });
    expect(onSeek).not.toHaveBeenCalled();

    act(() => {
      gesture.__handlers.onEnd({ x: 150 });
      gesture.__handlers.onFinalize?.({}, true);
    });

    expect(onSeek).toHaveBeenCalledTimes(1);
    expect(onSeek).toHaveBeenCalledWith(90_000);
  });

  it("does not capture gestures when duration is unavailable", () => {
    const onSeek = jest.fn();

    render(
      <PodcastSeekBar positionMillis={0} durationMillis={1} onSeek={onSeek} />,
    );

    const target = screen.getByTestId("podcast-seek-bar-touch-target");

    act(() => {
      target.props.onLayout(layoutEvent(200));
    });

    expect(target.props.accessibilityState).toMatchObject({ disabled: true });
    expect(onSeek).not.toHaveBeenCalled();
  });
});
