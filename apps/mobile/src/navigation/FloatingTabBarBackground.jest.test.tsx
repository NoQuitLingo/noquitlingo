import React from "react";
import { AccessibilityInfo, Platform } from "react-native";
import { act, render, screen } from "@testing-library/react-native";
import {
  isGlassEffectAPIAvailable,
  isLiquidGlassAvailable,
} from "expo-glass-effect";

import { getMobileTheme } from "../theme/mobileTheme";
import { MobileThemeContext } from "../theme/mobileThemeContext";
import { FloatingTabBarBackground } from "./FloatingTabBarBackground";
import { FloatingBarMaterial } from "./FloatingBarMaterial";

jest.mock("../../modules/mini-player-edge", () => ({
  MiniPlayerScrollEdgeView: jest.requireActual("react-native").View,
}));

jest.mock("expo-glass-effect", () => ({
  GlassView: jest.requireActual("react-native").View,
  isGlassEffectAPIAvailable: jest.fn(),
  isLiquidGlassAvailable: jest.fn(),
}));
jest.mock("expo-blur", () => ({
  BlurView: jest.requireActual("react-native").View,
}));

let changeTransparency: (enabled: boolean) => void;
const removeListener = jest.fn();
const hidden = { includeHiddenElements: true };

beforeEach(() => {
  jest.replaceProperty(Platform, "OS", "ios");
  jest.mocked(isLiquidGlassAvailable).mockReturnValue(true);
  jest.mocked(isGlassEffectAPIAvailable).mockReturnValue(true);
  jest
    .spyOn(AccessibilityInfo, "isReduceTransparencyEnabled")
    .mockResolvedValue(false);
  jest
    .spyOn(AccessibilityInfo, "addEventListener")
    .mockImplementation((_event, listener) => {
      changeTransparency = listener as unknown as (enabled: boolean) => void;
      return { remove: removeListener } as unknown as ReturnType<
        typeof AccessibilityInfo.addEventListener
      >;
    });
  removeListener.mockClear();
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it("uses native glass with the app theme and responds to reduced transparency", async () => {
  const view = render(
    <MobileThemeContext.Provider value={getMobileTheme("dark")}>
      <FloatingTabBarBackground />
    </MobileThemeContext.Provider>,
  );
  expect(
    (await screen.findByTestId("mobile-tab-bar-glass", hidden)).props
      .colorScheme,
  ).toBe("dark");
  expect(
    screen.getByTestId("mobile-tab-bar-glass", hidden).props.tintColor,
  ).toBe("rgba(12, 12, 15, 0.22)");
  view.rerender(
    <MobileThemeContext.Provider value={getMobileTheme("light")}>
      <FloatingTabBarBackground />
    </MobileThemeContext.Provider>,
  );
  const lightGlass = screen.getByTestId("mobile-tab-bar-glass", hidden);
  expect(lightGlass.props.colorScheme).toBe("light");
  expect(lightGlass.props.tintColor).toBe("rgba(255, 255, 255, 0.22)");

  act(() => changeTransparency(true));
  expect(screen.getByTestId("mobile-tab-bar-solid", hidden)).toBeOnTheScreen();
  expect(screen.queryByTestId("mobile-tab-bar-glass", hidden)).toBeNull();

  act(() => changeTransparency(false));
  expect(screen.getByTestId("mobile-tab-bar-glass", hidden)).toBeOnTheScreen();
  view.unmount();
  expect(removeListener).toHaveBeenCalledTimes(1);
});

it("connects the podcast to the active route but removes its glass for Reduce Transparency", async () => {
  render(
    <FloatingBarMaterial
      cornerRadius={15}
      testID="player"
      scrollEdgeRoute="/podcast"
    />,
  );
  const glass = await screen.findByTestId("player-glass", hidden);
  expect(glass.props.activeRoute).toBe("/podcast");
  expect(glass.props.pointerEvents).toBe("none");
  act(() => changeTransparency(true));
  expect(screen.getByTestId("player-solid", hidden)).toBeOnTheScreen();
  expect(screen.queryByTestId("player-glass", hidden)).toBeNull();
});

it.each([
  [false, true],
  [true, false],
])(
  "uses frosted blur when native glass support is %s and its API is %s",
  async (available, apiAvailable) => {
    jest.mocked(isLiquidGlassAvailable).mockReturnValue(available);
    jest.mocked(isGlassEffectAPIAvailable).mockReturnValue(apiAvailable);
    render(<FloatingTabBarBackground />);
    expect(
      await screen.findByTestId("mobile-tab-bar-blur", hidden),
    ).toBeOnTheScreen();
    expect(screen.queryByTestId("mobile-tab-bar-glass", hidden)).toBeNull();
  },
);

it("does not let a late preference read undo a newer accessibility change", async () => {
  let resolvePreference!: (enabled: boolean) => void;
  jest.mocked(AccessibilityInfo.isReduceTransparencyEnabled).mockReturnValue(
    new Promise<boolean>((resolve) => {
      resolvePreference = resolve;
    }),
  );
  render(<FloatingTabBarBackground />);
  expect(screen.getByTestId("mobile-tab-bar-solid", hidden)).toBeOnTheScreen();
  act(() => changeTransparency(true));
  await act(async () => resolvePreference(false));
  expect(screen.getByTestId("mobile-tab-bar-solid", hidden)).toBeOnTheScreen();
  expect(screen.queryByTestId("mobile-tab-bar-glass", hidden)).toBeNull();
});

it("uses the lightweight web fallback without querying iOS glass", () => {
  jest.replaceProperty(Platform, "OS", "web");
  render(<FloatingTabBarBackground />);
  expect(screen.getByTestId("mobile-tab-bar-solid", hidden)).toBeOnTheScreen();
  expect(isLiquidGlassAvailable).not.toHaveBeenCalled();
  expect(AccessibilityInfo.isReduceTransparencyEnabled).not.toHaveBeenCalled();
});
