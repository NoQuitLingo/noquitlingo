import React from "react";
import { AccessibilityInfo, AppState, StyleSheet } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Check } from "lucide-react-native";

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

const mockPush = jest.fn();
const mockRouter = { push: mockPush };
jest.mock("expo-router", () => ({
  usePathname: () => "/nav",
  useRouter: () => mockRouter,
}));

jest.mock("@noquitlingo/shared", () => ({
  useReauthenticationEpisode: () => 1,
}));

jest.mock("@noquitlingo/store", () => ({
  ...jest.requireActual("@noquitlingo/store"),
  useAuthStore: () => true,
}));

import { withTiming } from "react-native-reanimated";
import { authService } from "@noquitlingo/api";
import { mobileRoutes } from "../../navigation/routes";
import { NativeNoticeCard, NativeNoticeHost } from "./NativeNoticeHost";
import { ReauthenticationNoticeHost } from "../../features/auth/reauthentication-notice-host";
import {
  resetNativeNoticesForTests,
  showNativeNotice,
  showRefreshNotice,
} from "./nativeNotice";
import { colorTokensByTheme, radiusTokens } from "../../styles/tokens";
import { getMobileTheme } from "../../theme/mobileTheme";
import { MobileThemeContext } from "../../theme/mobileThemeContext";

describe("NativeNoticeHost", () => {
  const originalCurrentStateDescriptor = Object.getOwnPropertyDescriptor(
    AppState,
    "currentState",
  );

  beforeEach(() => {
    jest.useFakeTimers();
    resetNativeNoticesForTests();
    mockPush.mockClear();
    jest.spyOn(authService, "getReauthenticationEpisode").mockReturnValue(1);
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

  it("centers wrapped feedback without adding an action or close button", () => {
    const message = "Hints unavailable. Highlights unchanged.";
    render(<NativeNoticeHost />);
    act(() =>
      showNativeNotice({
        message,
        tone: "warning",
        layout: "centered",
        durationMs: 6000,
      }),
    );

    const [noticeText] = screen.getAllByRole("text", { name: message });
    expect(noticeText).toHaveStyle({ textAlign: "center" });
    expect(screen.getByRole("button")).toHaveAccessibleName(message);
    act(() => jest.advanceTimersByTime(6000));
    expect(screen.queryByText(message)).toBeNull();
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
    ).toBe(colorTokensByTheme.light.surface.inverse);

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

  it.each(["light", "dark"] as const)(
    "presents concise reauthentication feedback in the %s theme",
    (themeId) => {
      render(
        <MobileThemeContext.Provider value={getMobileTheme(themeId)}>
          <ReauthenticationNoticeHost bottomOffset={16} />
        </MobileThemeContext.Provider>,
      );

      expect(screen.getByText("Session expired. Tap to sign in.")).toBeTruthy();
      expect(screen.queryByText("Tap to reconnect your account.")).toBeNull();
      const noticeStyle = StyleSheet.flatten(
        screen.getByTestId("native-notice").props.style,
      );
      expect(noticeStyle.width).toBeUndefined();
      expect(noticeStyle.backgroundColor).toBe(
        colorTokensByTheme[themeId].surface.inverse,
      );
      expect(
        screen.queryByRole("button", { name: "Dismiss notification" }),
      ).toBeNull();
    },
  );

  it("automatically hides the current reauthentication episode after eight seconds", () => {
    render(<ReauthenticationNoticeHost bottomOffset={16} />);

    act(() => jest.advanceTimersByTime(7999));
    expect(screen.getByText("Session expired. Tap to sign in.")).toBeTruthy();
    act(() => jest.advanceTimersByTime(1));
    expect(screen.queryByTestId("native-notice")).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();

    act(() => showNativeNotice({ message: "Saved", durationMs: 1200 }));
    act(() => jest.advanceTimersByTime(1200));
    expect(screen.queryByTestId("native-notice")).toBeNull();
  });

  it("opens reauthentication when the timed capsule is tapped", () => {
    render(<ReauthenticationNoticeHost bottomOffset={16} />);

    fireEvent.press(
      screen.getByRole("button", { name: "Session expired. Tap to sign in." }),
    );

    expect(mockPush).toHaveBeenCalledWith(mobileRoutes.authReauthenticate());
    expect(screen.queryByTestId("native-notice")).toBeNull();
    act(() => jest.advanceTimersByTime(8000));
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it("places one dismissible refresh notice below the header without moving the page", () => {
    render(<NativeNoticeHost bottomOffset={160} />);
    act(() => {
      showRefreshNotice("Couldn't refresh the library.");
      showRefreshNotice("Couldn't refresh the library.");
    });
    expect(screen.getAllByTestId("native-notice")).toHaveLength(1);
    expect(
      StyleSheet.flatten(screen.getByTestId("native-notice-root").props.style),
    ).toMatchObject({ position: "absolute", top: 64 });
    expect(
      StyleSheet.flatten(screen.getByTestId("native-notice-root").props.style)
        .bottom,
    ).toBeUndefined();
    fireEvent.press(screen.getByRole("button"));
    expect(screen.queryByTestId("native-notice")).toBeNull();
  });

  it.each(["refresh", "reauthentication"] as const)(
    "keeps screen-reader %s feedback available until acted on",
    async (kind) => {
      jest
        .mocked(AccessibilityInfo.isScreenReaderEnabled)
        .mockResolvedValue(true);
      render(
        kind === "refresh" ? (
          <NativeNoticeHost />
        ) : (
          <ReauthenticationNoticeHost bottomOffset={16} />
        ),
      );
      await act(async () => {});
      if (kind === "refresh")
        act(() => showRefreshNotice("Couldn't refresh the library."));
      act(() => jest.advanceTimersByTime(30_000));
      expect(screen.getByTestId("native-notice")).toBeTruthy();
      fireEvent.press(screen.getByRole("button"));
      expect(screen.queryByTestId("native-notice")).toBeNull();
    },
  );

  it.each(["light", "dark"] as const)(
    "keeps success feedback text-only in the compact %s theme capsule",
    (themeId) => {
      render(
        <MobileThemeContext.Provider value={getMobileTheme(themeId)}>
          <NativeNoticeHost />
        </MobileThemeContext.Provider>,
      );
      act(() =>
        showNativeNotice({ message: "Added to playlist", tone: "success" }),
      );

      const capsule = screen.getByRole("button", { name: "Added to playlist" });
      const noticeStyle = StyleSheet.flatten(capsule.props.style);
      expect(noticeStyle).toMatchObject({
        backgroundColor: colorTokensByTheme[themeId].surface.inverse,
        borderRadius: radiusTokens.xxl,
        borderWidth: 0,
        minHeight: 48,
        maxWidth: 390,
      });
      expect(noticeStyle.width).toBeUndefined();
      expect(screen.UNSAFE_queryByType(Check)).toBeNull();
      expect(screen.getAllByRole("button")).toHaveLength(1);
      fireEvent.press(capsule);
      expect(screen.queryByText("Added to playlist")).toBeNull();
    },
  );

  it("limits the full notice text to one line only on request", () => {
    const notice = { title: "Download", message: "Please wait" };
    const view = render(<NativeNoticeCard notice={notice} />);
    const noticeText = "Download · Please wait";

    expect(screen.getByText(noticeText).props.numberOfLines).toBeUndefined();
    view.rerender(
      <NativeNoticeCard notice={{ ...notice, singleLine: true }} />,
    );
    expect(screen.getByText(noticeText).props.numberOfLines).toBe(1);
  });

  it("keeps titled notices in the readable card treatment", () => {
    render(<NativeNoticeHost />);
    act(() =>
      showNativeNotice({
        title: "Download failed",
        message: "Check your connection and try again.",
        tone: "warning",
      }),
    );

    const noticeStyle = StyleSheet.flatten(
      screen.getByTestId("native-notice").props.style,
    );
    expect(noticeStyle).toMatchObject({
      backgroundColor: colorTokensByTheme.light.surface.card,
      borderColor: colorTokensByTheme.light.border.default,
      borderRadius: radiusTokens.xxl,
      borderWidth: 1,
    });
    expect(screen.getByText("Download failed")).toBeTruthy();
    expect(
      screen.getByText("Check your connection and try again."),
    ).toBeTruthy();
  });
});
