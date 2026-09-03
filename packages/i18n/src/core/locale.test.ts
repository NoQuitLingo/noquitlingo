import { describe, expect, it } from "vitest";

import {
  matchSupportedUiLocale,
  normalizeUiLocalePreference,
  resolveInitialExplanationLocale,
  resolveUiLocale,
} from "./locale";

describe("UI locale negotiation", () => {
  it.each([
    ["en", "en-US"],
    ["en-GB", "en-US"],
    ["zh", "zh-CN"],
    ["zh_Hans", "zh-CN"],
    ["zh-SG", "zh-CN"],
  ] as const)("maps %s to %s", (input, expected) => {
    expect(matchSupportedUiLocale(input)).toBe(expected);
  });

  it.each(["zh-Hant", "zh-TW", "zh-HK", "zh-MO"])(
    "does not silently map Traditional Chinese tag %s to Simplified Chinese",
    (input) => {
      expect(matchSupportedUiLocale(input)).toBeNull();
    },
  );

  it("uses an explicit preference before platform languages", () => {
    expect(
      resolveUiLocale({
        preference: "en-US",
        preferredLanguages: ["zh-CN"],
      }),
    ).toEqual({ preference: "en-US", locale: "en-US", direction: "ltr" });
  });

  it("uses the first supported platform language for system mode", () => {
    expect(
      resolveUiLocale({
        preference: "system",
        preferredLanguages: ["fr-FR", "zh-Hans-CN", "en-GB"],
      }).locale,
    ).toBe("zh-CN");
  });

  it("falls back safely for invalid preferences and language tags", () => {
    expect(normalizeUiLocalePreference("fr-FR")).toBe("system");
    expect(
      resolveUiLocale({
        preference: "fr-FR",
        preferredLanguages: ["not_a_locale"],
      }).locale,
    ).toBe("en-US");
  });

  it("resolves the initial explanation locale independently", () => {
    expect(resolveInitialExplanationLocale(["zh-TW", "en-GB"])).toBe("en-US");
    expect(resolveInitialExplanationLocale(["zh-CN"])).toBe("zh-CN");
  });
});
