import React from "react";
import { Platform } from "react-native";
import { Stack } from "expo-router";
import { render } from "@testing-library/react-native";
import DictionaryScreen from "../../app/dictionary";

let mockColorScheme: "light" | "dark" = "light";

// This is the native-stack option boundary, not native status-bar rendering.
jest.mock("expo-router", () => ({
  Stack: { Screen: jest.fn(() => null) },
  useLocalSearchParams: () => ({}),
  useRouter: () => ({}),
}));
jest.mock("../theme/mobileThemeContext", () => ({
  useMobileTheme: () => ({ colorScheme: mockColorScheme }),
}));
jest.mock("../features/dictionary/StandaloneLookupScreen", () => ({
  StandaloneLookupScreen: () => null,
}));

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

it.each([
  { platform: "ios", colorScheme: "light", expectedStyle: undefined },
  { platform: "android", colorScheme: "light", expectedStyle: "dark" },
  { platform: "android", colorScheme: "dark", expectedStyle: "light" },
] as const)(
  "uses $expectedStyle native status-bar styling for $platform in $colorScheme mode",
  ({ platform, colorScheme, expectedStyle }) => {
    jest.replaceProperty(Platform, "OS", platform);
    mockColorScheme = colorScheme;

    render(<DictionaryScreen />);

    const options = jest.mocked(Stack.Screen).mock.calls.at(-1)?.[0].options;
    expect(options).toMatchObject({ statusBarStyle: expectedStyle });
  },
);
