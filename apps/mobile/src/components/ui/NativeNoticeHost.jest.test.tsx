import React from "react";
import { AccessibilityInfo, AppState, StyleSheet } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 24, left: 0 }),
}));

jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useSharedValue: (value: unknown) =>
    require("react").useRef({ value }).current,
  withTiming: jest.fn((value, _config, callback) => {
    callback?.(true);
    return value;
  }),
}));

import { withTiming } from "react-native-reanimated";
import { NativeNoticeHost } from "./NativeNoticeHost";
import {
  resetNativeNoticesForTests,
  showNativeNotice,
  showRefreshNotice,
} from "./nativeNotice";
import {
  colorTokensByTheme,
  radiusTokens,
  rgbaToken,
} from "../../styles/tokens";

describe("NativeNoticeHost", () => {
  const originalCurrentStateDescriptor = Object.getOwnPropertyDescriptor(
    AppState,
    "currentState",
  );

  beforeEach(() => {
    jest.useFakeTimers();
    resetNativeNoticesForTests();
    jest
      .spyOn(AccessibilityInfo, "isScreenReaderEnabled")
      .mockImplementation(() => new Promise(() => {}));
    Object.defineProperty(AppState, "currentState", {
      configurable: true,
      value: "active",
    });
    jest
      .spyOn(AppState, "addEventListener")
      .mockReturnValue({ remove: jest.fn() });
  });

  afterEach(() => {
    act(() => resetNativeNoticesForTests());
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  afterAll(() => {
    if (originalCurrentStateDescriptor) {
      Object.defineProperty(
        AppState,
        "currentState",
        originalCurrentStateDescriptor,
      );
    }
  });

  it("shows queued feedback and dismisses it after its duration", () => {
    render(<NativeNoticeHost />);
    act(() => {
      showNativeNotice({ message: "Saved", durationMs: 1200 });
    });

    expect(screen.getByText("Saved")).toBeTruthy();
    const root = screen.getByTestId("native-notice-root");
    expect(root.props.exiting).toBeUndefined();
    expect(withTiming).toHaveBeenCalledWith(
      1,
      expect.any(Object),
      expect.any(Function),
    );
    act(() => jest.advanceTimersByTime(1200));
    expect(screen.queryByText("Saved")).toBeNull();
  });

  it("keeps default notices readable for 4.5 seconds", () => {
    render(<NativeNoticeHost />);
    act(() => showNativeNotice({ message: "Audio unavailable" }));
    act(() => jest.advanceTimersByTime(4499));
    expect(screen.getByText("Audio unavailable")).toBeTruthy();
    act(() => jest.advanceTimersByTime(1));
    expect(screen.queryByText("Audio unavailable")).toBeNull();
  });

  it("retains the entire notice until its exit ends, then presents the next notice", () => {
    render(<NativeNoticeHost />);
    act(() => {
      showNativeNotice({ message: "Audio unavailable", tone: "warning" });
      showNativeNotice({ message: "Next notice" });
    });
    jest.mocked(withTiming).mockImplementationOnce((value) => value);
    fireEvent.press(screen.getByTestId("native-notice"));
    expect(screen.getByText("Audio unavailable")).toBeTruthy();
    expect(screen.queryByText("Next notice")).toBeNull();
    expect(screen.getByTestId("native-notice-root").props.pointerEvents).toBe(
      "none",
    );
    const finishExit = jest
      .mocked(withTiming)
      .mock.calls.findLast((call) => call[0] === 0)![2]!;
    act(() => finishExit(true));
    expect(screen.queryByText("Audio unavailable")).toBeNull();
    expect(screen.getByText("Next notice")).toBeTruthy();
  });

  it.each([null, "unknown"])(
    "shows notices while the native app state is still hydrating (%s)",
    (currentState) => {
      Object.defineProperty(AppState, "currentState", {
        configurable: true,
        value: currentState,
      });
      render(<NativeNoticeHost />);

      act(() => showNativeNotice({ message: "Downloading audio" }));

      expect(screen.getByText("Downloading audio")).toBeTruthy();
    },
  );

  it("keeps actionable recovery available with separate action and dismissal, without blocking queued notices", () => {
    const signIn = jest.fn();
    const dismiss = jest.fn();
    const notice = {
      id: -1,
      tone: "info" as const,
      durationMs: 0,
      title: "Sign in again",
      message: "Reconnect your account.",
      action: { label: "Sign in again", onPress: signIn },
    };
    const view = render(
      <NativeNoticeHost fallbackNotice={notice} onDismissFallback={dismiss} />,
    );
    act(() => jest.advanceTimersByTime(30_000));
    expect(screen.getByText("Reconnect your account.")).toBeTruthy();
    expect(
      StyleSheet.flatten(screen.getByTestId("native-notice").props.style)
        .backgroundColor,
    ).toBe(colorTokensByTheme.light.surface.card);

    act(() =>
      showNativeNotice({ message: "Transcription queued", durationMs: 1200 }),
    );
    expect(screen.getByText("Transcription queued")).toBeTruthy();
    act(() => jest.advanceTimersByTime(1200));
    expect(screen.getByText("Reconnect your account.")).toBeTruthy();
    fireEvent.press(
      screen.getByRole("button", { name: "Dismiss notification" }),
    );
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(signIn).not.toHaveBeenCalled();
    view.rerender(<NativeNoticeHost />);
    expect(screen.queryByText("Reconnect your account.")).toBeNull();

    view.rerender(
      <NativeNoticeHost fallbackNotice={notice} onDismissFallback={dismiss} />,
    );
    fireEvent.press(screen.getByRole("button", { name: "Sign in again" }));
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledTimes(2);
  });

  it("places one dismissible refresh notice above bottom chrome without moving the page", () => {
    render(<NativeNoticeHost bottomOffset={160} />);
    act(() => {
      showRefreshNotice("Couldn't refresh the library.");
      showRefreshNotice("Couldn't refresh the library.");
    });
    expect(screen.getAllByTestId("native-notice")).toHaveLength(1);
    expect(
      StyleSheet.flatten(screen.getByTestId("native-notice-root").props.style),
    ).toMatchObject({ position: "absolute", bottom: 160 });
    expect(
      StyleSheet.flatten(screen.getByTestId("native-notice-root").props.style)
        .top,
    ).toBeUndefined();
    fireEvent.press(screen.getByRole("button"));
    expect(screen.queryByTestId("native-notice")).toBeNull();
  });

  it("keeps screen-reader feedback available until dismissal", async () => {
    jest
      .mocked(AccessibilityInfo.isScreenReaderEnabled)
      .mockResolvedValue(true);
    render(<NativeNoticeHost />);
    await act(async () => {});
    act(() => showRefreshNotice("Couldn't refresh the library."));
    act(() => jest.advanceTimersByTime(30_000));
    expect(screen.getByText("Couldn't refresh the library.")).toBeTruthy();
    fireEvent.press(screen.getByRole("button"));
    expect(screen.queryByTestId("native-notice")).toBeNull();
  });

  it("uses a shadow-free surface with a neutral warning indicator", () => {
    render(<NativeNoticeHost />);
    act(() => showNativeNotice({ message: "Unavailable", tone: "warning" }));

    expect(
      StyleSheet.flatten(screen.getByTestId("native-notice-root").props.style),
    ).toMatchObject({ top: 20 });
    const noticeStyle = StyleSheet.flatten(
      screen.getByTestId("native-notice").props.style,
    );
    expect(noticeStyle).toMatchObject({
      backgroundColor: rgbaToken(
        colorTokensByTheme.light.surface.cardRgb,
        0.94,
      ),
      borderColor: colorTokensByTheme.light.border.default,
      borderRadius: radiusTokens.lg,
      borderWidth: 1,
    });
    for (const key of [
      "elevation",
      "shadowColor",
      "shadowOffset",
      "shadowOpacity",
      "shadowRadius",
      "boxShadow",
    ]) {
      expect(noticeStyle[key]).toBeUndefined();
    }
    expect(
      StyleSheet.flatten(
        screen.getByTestId("native-notice-indicator").props.style,
      ),
    ).toMatchObject({
      backgroundColor: colorTokensByTheme.light.action.secondaryBg,
    });
  });
});
