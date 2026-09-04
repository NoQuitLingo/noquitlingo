// @vitest-environment jsdom

import { beforeEach, describe, expect, it } from "vitest";

import {
  initializeWebThemeFromStorage,
  readStoredWebTheme,
} from "./webThemeStorage";

describe("Web theme startup", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.colorScheme = "";
  });

  it("reads and applies a persisted theme before React renders", () => {
    localStorage.setItem("user_settings", JSON.stringify({ theme: "dark" }));

    expect(initializeWebThemeFromStorage()).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");
  });

  it("resolves a persisted system preference before React renders", () => {
    localStorage.setItem("user_settings", JSON.stringify({ theme: "system" }));

    expect(initializeWebThemeFromStorage(undefined, undefined, "dark")).toBe(
      "dark",
    );
    expect(readStoredWebTheme()).toBe("system");
    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("uses the system preference for missing, invalid, or malformed state", () => {
    expect(readStoredWebTheme()).toBe("system");

    localStorage.setItem("user_settings", JSON.stringify({ theme: "auto" }));
    expect(readStoredWebTheme()).toBe("system");

    localStorage.setItem("user_settings", "{");
    expect(readStoredWebTheme()).toBe("system");
  });
});
