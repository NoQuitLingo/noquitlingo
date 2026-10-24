import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  platform: { OS: "ios", Version: 18 },
  appState: { currentState: "active" },
  settings: { mobileHapticsEnabled: true },
  selectionAsync: vi.fn(),
  impactAsync: vi.fn(),
  notificationAsync: vi.fn(),
  performAndroidHapticsAsync: vi.fn(),
}));

vi.mock("react-native", () => ({
  Platform: mocks.platform,
  AppState: mocks.appState,
}));
vi.mock("@lumoralingo/store", () => ({
  useSettingsStore: {
    getState: () => ({
      ...mocks.settings,
      setMobileHapticsEnabled: (enabled: boolean) => {
        mocks.settings.mobileHapticsEnabled = enabled;
      },
    }),
  },
}));
vi.mock("expo-haptics", () => ({
  selectionAsync: mocks.selectionAsync,
  impactAsync: mocks.impactAsync,
  notificationAsync: mocks.notificationAsync,
  performAndroidHapticsAsync: mocks.performAndroidHapticsAsync,
  ImpactFeedbackStyle: { Light: "light" },
  NotificationFeedbackType: { Success: "success", Error: "error" },
  AndroidHaptics: {
    Reject: "reject",
    Long_Press: "long-press",
    Segment_Tick: "segment-tick",
    Clock_Tick: "clock-tick",
    Confirm: "confirm",
    Context_Click: "context-click",
  },
}));

import {
  getMobileHapticsEnabled,
  playMobileHaptic,
  setMobileHapticsEnabled,
  suppressMobileHaptics,
} from "./mobileHaptics";

const settle = () => vi.dynamicImportSettled();
const outputCount = () =>
  [
    mocks.selectionAsync,
    mocks.impactAsync,
    mocks.notificationAsync,
    mocks.performAndroidHapticsAsync,
  ].reduce((count, mock) => count + mock.mock.calls.length, 0);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.settings.mobileHapticsEnabled = true;
  mocks.platform.OS = "ios";
  mocks.platform.Version = 18;
  mocks.appState.currentState = "active";
});

describe("mobile haptics", () => {
  it("defaults on and honors the device preference", async () => {
    expect(getMobileHapticsEnabled()).toBe(true);
    setMobileHapticsEnabled(false);
    playMobileHaptic("complete");
    await settle();
    expect(getMobileHapticsEnabled()).toBe(false);
    expect(outputCount()).toBe(0);
    setMobileHapticsEnabled(true);
    playMobileHaptic("confirm");
    await settle();
    expect(mocks.impactAsync).toHaveBeenCalledWith("light");
  });

  it.each(["web", "background", "retired"])(
    "stays silent when %s",
    async (state) => {
      if (state === "web") mocks.platform.OS = "web";
      if (state === "background") mocks.appState.currentState = "background";
      playMobileHaptic("confirm", () => state !== "retired");
      await settle();
      expect(outputCount()).toBe(0);
    },
  );

  it("rechecks opt-out and owner retirement before deferred native delivery", async () => {
    playMobileHaptic("complete");
    setMobileHapticsEnabled(false);
    await settle();
    expect(outputCount()).toBe(0);
    setMobileHapticsEnabled(true);
    let current = true;
    playMobileHaptic("confirm", () => current);
    current = false;
    await settle();
    expect(outputCount()).toBe(0);
  });

  it.each(["complete", "celebrate"] as const)(
    "distinguishes a neutral selection from %s on iOS",
    async (cue) => {
      playMobileHaptic("selection");
      await settle();
      expect(mocks.selectionAsync).toHaveBeenCalledOnce();
      expect(mocks.notificationAsync).not.toHaveBeenCalled();
      playMobileHaptic(cue);
      await settle();
      expect(mocks.notificationAsync).toHaveBeenCalledWith("success");
    },
  );

  it.each([
    [24, "selection", "clock-tick"],
    [34, "selection", "segment-tick"],
    [29, "confirm", "context-click"],
    [30, "complete", "confirm"],
    [24, "gesture", "long-press"],
    [29, "error", null],
    [30, "error", "reject"],
  ] as const)(
    "uses supported Android semantics on API %s for %s",
    async (api, cue, effect) => {
      mocks.platform.OS = "android";
      mocks.platform.Version = api;
      playMobileHaptic(cue);
      await settle();
      if (effect)
        expect(mocks.performAndroidHapticsAsync).toHaveBeenCalledWith(effect);
      else expect(outputCount()).toBe(0);
      expect(mocks.impactAsync).not.toHaveBeenCalled();
      expect(mocks.notificationAsync).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["ios", "double-confirm"],
    ["android", "double-confirm"],
    ["android", "celebrate"],
  ] as const)(
    "separates %s %s into two guarded pulses",
    async (platform, cue) => {
      vi.useFakeTimers();
      try {
        mocks.platform.OS = platform;
        mocks.platform.Version = 34;
        let current = true;
        playMobileHaptic(cue, () => current);
        await settle();
        expect(outputCount()).toBe(1);
        await vi.advanceTimersByTimeAsync(150);
        expect(outputCount()).toBe(2);
        playMobileHaptic(cue, () => current);
        await settle();
        expect(outputCount()).toBe(3);
        current = false;
        await vi.advanceTimersByTimeAsync(150);
        expect(outputCount()).toBe(3);
      } finally {
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    },
  );

  it("keeps overlapping speech captures silent until each owner releases", async () => {
    const releaseFirst = suppressMobileHaptics();
    const releaseSecond = suppressMobileHaptics();
    try {
      playMobileHaptic("complete");
      await settle();
      releaseFirst();
      releaseFirst();
      playMobileHaptic("confirm");
      await settle();
      expect(outputCount()).toBe(0);
      releaseSecond();
      playMobileHaptic("confirm");
      await settle();
      expect(mocks.impactAsync).toHaveBeenCalledOnce();
    } finally {
      releaseFirst();
      releaseSecond();
    }
  });

  it("does not propagate missing-native or hardware failures", async () => {
    mocks.impactAsync.mockRejectedValueOnce(
      new Error("ExpoHaptics unavailable"),
    );
    expect(() => playMobileHaptic("confirm")).not.toThrow();
    await settle();
  });
});
