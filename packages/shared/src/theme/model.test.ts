import { describe, expect, it } from "vitest";

import {
  DEFAULT_THEME_ID,
  DEFAULT_THEME_PREFERENCE,
  THEME_DESCRIPTORS,
  THEME_IDS,
  THEME_PREFERENCES,
  getThemeDescriptor,
  isThemeId,
  isThemePreference,
  normalizeThemePreference,
  resolveThemeId,
  resolveThemePreference,
} from "./model";

describe("theme model", () => {
  it("keeps concrete token themes separate from the product preference", () => {
    expect(DEFAULT_THEME_ID).toBe("light");
    expect(THEME_IDS).toEqual(["light", "dark"]);
    expect(DEFAULT_THEME_PREFERENCE).toBe("system");
    expect(THEME_PREFERENCES).toEqual(["system", "light", "dark"]);
  });

  it("describes a theme independently from its identifier", () => {
    expect(THEME_DESCRIPTORS.light.colorScheme).toBe("light");
    expect(getThemeDescriptor("dark")).toEqual({
      id: "dark",
      colorScheme: "dark",
    });
  });

  it("validates and normalizes theme preferences", () => {
    expect(isThemeId("dark")).toBe(true);
    expect(isThemeId("system")).toBe(false);
    expect(isThemePreference("system")).toBe(true);
    expect(isThemePreference("auto")).toBe(false);
    expect(normalizeThemePreference("dark")).toBe("dark");
    expect(normalizeThemePreference(null)).toBe("system");
    expect(normalizeThemePreference("auto", "light")).toBe("light");
  });

  it("resolves preferences against the local system color scheme", () => {
    expect(resolveThemePreference("light", "dark")).toBe("light");
    expect(resolveThemePreference("dark", "light")).toBe("dark");
    expect(resolveThemePreference("system", "dark")).toBe("dark");
    expect(resolveThemePreference("system", "light")).toBe("light");
    expect(resolveThemePreference("system", null)).toBe("light");
    expect(resolveThemePreference("system", null, "dark")).toBe("dark");
    expect(resolveThemePreference("auto", "dark")).toBe("dark");
  });

  it("keeps concrete theme resolution deterministic for scoped previews", () => {
    expect(resolveThemeId("dark")).toBe("dark");
    expect(resolveThemeId("system")).toBe("light");
    expect(resolveThemeId(null, "dark")).toBe("dark");
  });
});
