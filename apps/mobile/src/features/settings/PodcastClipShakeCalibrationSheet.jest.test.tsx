import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import type { PodcastClipShakeStrength } from "@lumoralingo/shared";
import { Accelerometer } from "expo-sensors";
import { useState } from "react";
import { AppState } from "react-native";

import { playMobileHaptic } from "../../lib/mobileHaptics";
import { PodcastClipShakeCalibrationSheet } from "./PodcastClipShakeCalibrationSheet";

jest.mock(
  "react-native-safe-area-context",
  () => require("react-native-safe-area-context/jest/mock").default,
);
jest.mock("@expo/ui", () => {
  const { View } = jest.requireActual("react-native");
  return { Host: View, Slider: View };
});
jest.mock("@expo/ui/jetpack-compose/modifiers", () => ({
  semantics: jest.fn(),
}));
jest.mock("@expo/ui/swift-ui/modifiers", () => ({
  accessibilityLabel: jest.fn(),
  tint: jest.fn(),
}));
jest.mock("../../components/ui/NativeBottomSheet", () => ({
  NativeBottomSheet: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("../../lib/mobileHaptics", () => ({
  playMobileHaptic: jest.fn(),
}));
jest.mock("expo-sensors", () => ({
  Accelerometer: {
    addListener: jest.fn(),
    isAvailableAsync: jest.fn(async () => true),
    setUpdateInterval: jest.fn(),
  },
}));

it("uses the edited level for repeatable test shakes and stops previewing when closed", async () => {
  const previousAppState = AppState.currentState;
  AppState.currentState = "active";
  const remove = jest.fn();
  jest.mocked(Accelerometer.addListener).mockReturnValue({ remove });

  function Calibration() {
    const [open, setOpen] = useState(true);
    const [strength, setStrength] = useState<PodcastClipShakeStrength>(3);
    return open ? (
      <PodcastClipShakeCalibrationSheet
        strength={strength}
        onStrengthChange={setStrength}
        onDismiss={() => setOpen(false)}
        canUse={() => true}
      />
    ) : null;
  }

  const simulateShake = async (
    subscription: number,
    pulse: number,
    start = 0,
  ) => {
    const listener = jest.mocked(Accelerometer.addListener).mock.calls[
      subscription
    ][0];
    await act(async () => {
      [0, pulse, pulse, -pulse, -pulse, 0].forEach((x, index) =>
        listener({ x, y: 0, z: 1, timestamp: start + index * 0.02 }),
      );
    });
  };

  try {
    await render(<Calibration />);
    expect(screen.getByText("Default")).toBeTruthy();
    await waitFor(() =>
      expect(Accelerometer.addListener).toHaveBeenCalledTimes(1),
    );
    await simulateShake(0, 2.15);
    expect(screen.queryByTestId("podcast-shake-detected")).toBeNull();
    expect(playMobileHaptic).not.toHaveBeenCalled();

    await fireEvent(
      screen.getByTestId("podcast-shake-strength-slider"),
      "valueChange",
      2,
    );
    await waitFor(() =>
      expect(Accelerometer.addListener).toHaveBeenCalledTimes(2),
    );
    jest.useFakeTimers();
    await simulateShake(1, 2.15);
    expect(screen.getByTestId("podcast-shake-detected")).toBeTruthy();
    expect(playMobileHaptic).toHaveBeenCalledTimes(1);

    // A new level should be testable immediately, before the old cooldown ends.
    await fireEvent(
      screen.getByTestId("podcast-shake-strength-slider"),
      "valueChange",
      3,
    );
    await waitFor(() =>
      expect(Accelerometer.addListener).toHaveBeenCalledTimes(3),
    );
    expect(screen.queryByTestId("podcast-shake-detected")).toBeNull();
    await simulateShake(2, 3);
    expect(screen.getByTestId("podcast-shake-detected")).toBeTruthy();
    expect(playMobileHaptic).toHaveBeenCalledTimes(2);

    await act(async () => jest.advanceTimersByTime(2000));
    expect(screen.queryByTestId("podcast-shake-detected")).toBeNull();
    await simulateShake(2, 3, 2);
    expect(screen.getByTestId("podcast-shake-detected")).toBeTruthy();
    expect(playMobileHaptic).toHaveBeenCalledTimes(3);

    await fireEvent.press(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByText("Default")).toBeNull();
    expect(remove).toHaveBeenCalledTimes(3);
  } finally {
    jest.useRealTimers();
    AppState.currentState = previousAppState;
  }
});
