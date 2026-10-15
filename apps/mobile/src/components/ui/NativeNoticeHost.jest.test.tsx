import React from "react";
import { AccessibilityInfo, AppState, StyleSheet } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 24, left: 0 }),
}));

import { NativeNoticeHost } from "./NativeNoticeHost";
import {
  resetNativeNoticesForTests,
  showNativeNotice,
  showRefreshNotice,
} from "./nativeNotice";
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
    expect(root.props.entering).toBeDefined();
    expect(root.props.exiting).toBeDefined();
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
