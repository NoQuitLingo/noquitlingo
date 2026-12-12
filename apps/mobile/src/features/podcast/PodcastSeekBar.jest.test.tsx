import React from "react";
import { MobileThemeScope } from "../../theme/MobileThemeScope";
import { getMobileTheme } from "../../theme/mobileTheme";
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
    onEnd: (event: { x: number }, success: boolean) => void;
    onFinalize?: (event: unknown, success: boolean) => void;
  };
};

describe("PodcastSeekBar under Jest", () => {
  it.each(["light", "dark"] as const)(
    "renders the fine line and a full-size touch target in %s mode",
    (theme) => {
      render(
        <MobileThemeScope theme={theme}>
          <PodcastSeekBar
            positionMillis={30_000}
            durationMillis={120_000}
            onSeek={jest.fn()}
          />
        </MobileThemeScope>,
      );
      const colors = getMobileTheme(theme).colors;
      expect(screen.getByTestId("podcast-seek-bar-track")).toHaveStyle({
        height: 3,
        backgroundColor: colors.border.default,
      });
      expect(screen.getByTestId("podcast-seek-bar-fill")).toHaveStyle({
        height: 4,
        backgroundColor: colors.action.primaryBg,
      });
      expect(screen.getByTestId("podcast-seek-bar-thumb")).toHaveStyle({
        width: 12,
        height: 12,
        borderRadius: 6,
        backgroundColor: colors.action.primaryBg,
      });
      expect(screen.getByTestId("podcast-seek-bar-touch-target")).toHaveStyle({
        height: 44,
      });
    },
  );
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

    const pan = target.props.gesture.__gestures[0] as MockSeekGesture;

    act(() => {
      pan.__handlers.onStart({ x: 40 });
      pan.__handlers.onUpdate({ x: 100 });
      pan.__handlers.onUpdate({ x: 150 });
    });
    expect(onSeek).not.toHaveBeenCalled();

    act(() => {
      pan.__handlers.onEnd({ x: 150 }, true);
      pan.__handlers.onFinalize?.({}, true);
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
