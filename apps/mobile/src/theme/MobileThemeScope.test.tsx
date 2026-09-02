import { Text } from "react-native";
import { render, screen } from "@testing-library/react-native/pure";
import { describe, expect, it, vi } from "vitest";

vi.mock("nativewind", () => ({
  vars: (variables: Record<string, string | number>) => ({ variables }),
}));

import { MobileThemeScope } from "./MobileThemeScope";
import { useMobileTheme } from "./mobileThemeContext";

function ThemeProbe() {
  const theme = useMobileTheme();
  return (
    <Text testID="theme-value">{`${theme.themeId}:${theme.colorScheme}`}</Text>
  );
}

describe("MobileThemeScope", () => {
  it("switches inherited variables, surfaces, and context together", () => {
    const { rerender } = render(
      <MobileThemeScope testID="scope" theme="light">
        <ThemeProbe />
      </MobileThemeScope>,
    );

    const lightStyle = screen.getByTestId("scope").props.style;
    expect(screen.getByTestId("theme-value").props.children).toBe(
      "light:light",
    );
    expect(lightStyle[0].variables["--color-surface-canvas"]).toBeDefined();

    rerender(
      <MobileThemeScope testID="scope" theme="dark">
        <ThemeProbe />
      </MobileThemeScope>,
    );

    const darkStyle = screen.getByTestId("scope").props.style;
    expect(screen.getByTestId("theme-value").props.children).toBe("dark:dark");
    expect(darkStyle[0].variables["--color-surface-canvas"]).not.toBe(
      lightStyle[0].variables["--color-surface-canvas"],
    );
    expect(darkStyle[1].backgroundColor).not.toBe(
      lightStyle[1].backgroundColor,
    );
  });
});
