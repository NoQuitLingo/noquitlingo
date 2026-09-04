import React from "react";
import { AppState, StyleSheet } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 24, left: 0 }),
}));

import { NativeNoticeHost } from "./NativeNoticeHost";
import { resetNativeNoticesForTests, showNativeNotice } from "./nativeNotice";
import { floatingGlassSurfaceStylesByTheme } from "../../styles/surfaces";
import { colorTokensByTheme, radiusTokens } from "../../styles/tokens";

describe("NativeNoticeHost", () => {
  const originalCurrentStateDescriptor = Object.getOwnPropertyDescriptor(
    AppState,
    "currentState",
  );

  beforeEach(() => {
    jest.useFakeTimers();
    resetNativeNoticesForTests();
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
    act(() => jest.advanceTimersByTime(1200));
    expect(screen.queryByText("Saved")).toBeNull();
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

  it("allows a user to dismiss the active notice", () => {
    render(<NativeNoticeHost />);
    act(() => showNativeNotice({ message: "Transcription queued" }));

    fireEvent.press(screen.getByTestId("native-notice"));
    expect(screen.queryByText("Transcription queued")).toBeNull();
  });

  it("uses the podcast player's glass surface with a neutral warning indicator", () => {
    render(<NativeNoticeHost />);
    act(() => showNativeNotice({ message: "Unavailable", tone: "warning" }));

    expect(
      StyleSheet.flatten(screen.getByTestId("native-notice-root").props.style),
    ).toMatchObject({ top: 20 });
    expect(
      StyleSheet.flatten(screen.getByTestId("native-notice").props.style),
    ).toMatchObject({
      ...floatingGlassSurfaceStylesByTheme.light,
      borderRadius: radiusTokens.lg,
      borderWidth: 1,
    });
    expect(
      StyleSheet.flatten(
        screen.getByTestId("native-notice-indicator").props.style,
      ),
    ).toMatchObject({
      backgroundColor: colorTokensByTheme.light.action.secondaryBg,
    });
  });
});
