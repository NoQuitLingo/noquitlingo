// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WebThemeProvider, useWebTheme } from ".";

function ThemeProbe() {
  const theme = useWebTheme();
  return <span>{`${theme.themeId}:${theme.colorScheme}`}</span>;
}

function installSystemColorScheme(initial: "light" | "dark") {
  let colorScheme = initial;
  const listeners = new Set<() => void>();
  const mediaQueryList = {
    get matches() {
      return colorScheme === "dark";
    },
    media: "(prefers-color-scheme: dark)",
    onchange: null,
    addEventListener: (_type: string, listener: () => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: () => void) => {
      listeners.delete(listener);
    },
    addListener: (listener: () => void) => listeners.add(listener),
    removeListener: (listener: () => void) => listeners.delete(listener),
    dispatchEvent: () => true,
  } as unknown as MediaQueryList;

  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => mediaQueryList),
  );

  return {
    set(next: "light" | "dark") {
      colorScheme = next;
      listeners.forEach((listener) => listener());
    },
  };
}

describe("WebThemeProvider", () => {
  afterEach(() => {
    cleanup();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.colorScheme = "";
    delete window.noQuitLingoDesktop;
    vi.unstubAllGlobals();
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

  it("follows live system changes while preserving system as user intent", () => {
    const systemColorScheme = installSystemColorScheme("dark");
    const setNativeTheme = vi.fn(async () => true);
    window.noQuitLingoDesktop = { setNativeTheme };

    render(
      <WebThemeProvider theme="system">
        <ThemeProbe />
      </WebThemeProvider>,
    );

    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(screen.getByText("dark:dark")).toBeInTheDocument();
    expect(setNativeTheme).toHaveBeenCalledTimes(1);
    expect(setNativeTheme).toHaveBeenCalledWith("system");

    act(() => systemColorScheme.set("light"));

    expect(document.documentElement.dataset.theme).toBe("light");
    expect(screen.getByText("light:light")).toBeInTheDocument();
    expect(setNativeTheme).toHaveBeenCalledTimes(1);
  });

  it("synchronizes Electron native appearance when the bridge is available", () => {
    const setNativeTheme = vi.fn(async () => true);
    window.noQuitLingoDesktop = { setNativeTheme };

    render(
      <WebThemeProvider theme="dark">
        <ThemeProbe />
      </WebThemeProvider>,
    );

    expect(setNativeTheme).toHaveBeenCalledWith("dark");
  });
});
