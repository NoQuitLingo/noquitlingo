import React from "react";
import { act, render, screen } from "@testing-library/react-native";

import { PodcastSeekBar } from "./PodcastSeekBar";

const layoutEvent = (width: number) =>
  ({ nativeEvent: { layout: { width } } }) as any;

const seekEvent = (locationX: number) =>
  ({ nativeEvent: { locationX } }) as any;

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

    expect(target.props.onStartShouldSetResponder()).toBe(true);

    act(() => {
      target.props.onResponderGrant(seekEvent(40));
      target.props.onResponderMove(seekEvent(150));
      target.props.onResponderRelease(seekEvent(150));
    });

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
      target.props.onResponderRelease(seekEvent(150));
    });

    expect(target.props.onStartShouldSetResponder()).toBe(false);
    expect(onSeek).not.toHaveBeenCalled();
  });
});
