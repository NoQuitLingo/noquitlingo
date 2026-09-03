import { Text } from "react-native";
import { render, screen } from "@testing-library/react-native/pure";
import { beforeEach, describe, expect, it, vi } from "vitest";

const nativeThemeRuntime = vi.hoisted(() => ({
  colorScheme: "dark" as "light" | "dark" | null,
  setColorScheme: vi.fn(),
}));

vi.mock("react-native", async () => {
  const React = await import("react");
  const { createReactNativeMock } =
    await import("../test/reactNativeTestingMocks");
  return {
    ...createReactNativeMock(React),
    Appearance: {
      setColorScheme: nativeThemeRuntime.setColorScheme,
    },
    useColorScheme: () => nativeThemeRuntime.colorScheme,
  };
});

vi.mock("nativewind", () => ({
  vars: (variables: Record<string, string | number>) => ({ variables }),
}));

import { MobileAppThemeScope } from "./MobileAppThemeScope";
import { useMobileTheme } from "./mobileThemeContext";

function ThemeProbe() {
  const theme = useMobileTheme();
  return (
    <Text testID="theme-value">{`${theme.themeId}:${theme.colorScheme}`}</Text>
  );
}

describe("MobileAppThemeScope", () => {
  beforeEach(() => {
    nativeThemeRuntime.colorScheme = "dark";
    nativeThemeRuntime.setColorScheme.mockReset();
  });

  it("follows the local system scheme and releases the native override", () => {
    const { rerender } = render(
      <MobileAppThemeScope preference="system">
        <ThemeProbe />
      </MobileAppThemeScope>,
    );

    expect(screen.getByTestId("theme-value").props.children).toBe("dark:dark");
    expect(nativeThemeRuntime.setColorScheme).toHaveBeenCalledWith(
      "unspecified",
    );

    nativeThemeRuntime.colorScheme = "light";
    rerender(
      <MobileAppThemeScope preference="system">
        <ThemeProbe />
      </MobileAppThemeScope>,
    );

    expect(screen.getByTestId("theme-value").props.children).toBe(
      "light:light",
    );
  });

  it("keeps an explicit preference independent from the system scheme", () => {
    nativeThemeRuntime.colorScheme = "light";

    render(
      <MobileAppThemeScope preference="dark">
        <ThemeProbe />
      </MobileAppThemeScope>,
    );

    expect(screen.getByTestId("theme-value").props.children).toBe("dark:dark");
    expect(nativeThemeRuntime.setColorScheme).toHaveBeenCalledWith("dark");
  });
});
