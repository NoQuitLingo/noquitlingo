import { describe, expect, it } from "vitest";

import {
  DEFAULT_THEME_ID,
  THEME_DESCRIPTORS,
  THEME_IDS,
  getThemeDescriptor,
  isThemeId,
  resolveThemeId,
} from "./model";

describe("theme model", () => {
  it("keeps light as the unreleased product default", () => {
    expect(DEFAULT_THEME_ID).toBe("light");
    expect(THEME_IDS).toEqual(["light", "dark"]);
  });

  it("describes a theme independently from its identifier", () => {
    expect(THEME_DESCRIPTORS.light.colorScheme).toBe("light");
    expect(getThemeDescriptor("dark")).toEqual({
      id: "dark",
      colorScheme: "dark",
    });
  });

  it("resolves known themes and safely falls back for unknown values", () => {
    expect(isThemeId("dark")).toBe(true);
    expect(isThemeId("system")).toBe(false);
    expect(resolveThemeId("dark")).toBe("dark");
    expect(resolveThemeId("system")).toBe("light");
    expect(resolveThemeId(null, "dark")).toBe("dark");
  });
});
