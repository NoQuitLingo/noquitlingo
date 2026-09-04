// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { WebThemeScope, applyWebTheme, useWebTheme } from ".";

function ThemeProbe() {
  const theme = useWebTheme();
  return <span>{`${theme.themeId}:${theme.colorScheme}`}</span>;
}

describe("WebThemeScope", () => {
  afterEach(() => {
    cleanup();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.colorScheme = "";
  });

  it("scopes CSS variables and context to the selected theme", () => {
    const { rerender } = render(
      <WebThemeScope data-testid="scope" theme="light">
        <ThemeProbe />
      </WebThemeScope>,
    );

    expect(screen.getByTestId("scope")).toHaveAttribute("data-theme", "light");
    expect(screen.getByTestId("scope")).toHaveStyle({ colorScheme: "light" });
    expect(screen.getByText("light:light")).toBeInTheDocument();

    rerender(
      <WebThemeScope data-testid="scope" theme="dark">
        <ThemeProbe />
      </WebThemeScope>,
    );

    expect(screen.getByTestId("scope")).toHaveAttribute("data-theme", "dark");
    expect(screen.getByTestId("scope")).toHaveStyle({ colorScheme: "dark" });
    expect(screen.getByText("dark:dark")).toBeInTheDocument();
  });

  it("can apply a theme directly to the document root", () => {
    applyWebTheme(document.documentElement, "dark");

    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
  });
});
