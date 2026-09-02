// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WebThemeProvider, useWebTheme } from ".";

function ThemeProbe() {
  const theme = useWebTheme();
  return <span>{`${theme.themeId}:${theme.colorScheme}`}</span>;
}

describe("WebThemeProvider", () => {
  afterEach(() => {
    cleanup();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.colorScheme = "";
    delete window.lumoraDesktop;
  });

  it("updates the document root and context without adding a layout wrapper", () => {
    const { container, rerender } = render(
      <WebThemeProvider theme="light">
        <ThemeProbe />
      </WebThemeProvider>,
    );

    expect(container.firstElementChild?.tagName).toBe("SPAN");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(screen.getByText("light:light")).toBeInTheDocument();

    rerender(
      <WebThemeProvider theme="dark">
        <ThemeProbe />
      </WebThemeProvider>,
    );

    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(screen.getByText("dark:dark")).toBeInTheDocument();
  });

  it("synchronizes Electron native appearance when the bridge is available", () => {
    const setNativeTheme = vi.fn(async () => true);
    window.lumoraDesktop = { setNativeTheme };

    render(
      <WebThemeProvider theme="dark">
        <ThemeProbe />
      </WebThemeProvider>,
    );

    expect(setNativeTheme).toHaveBeenCalledWith("dark");
  });
});
