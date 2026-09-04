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
    ["zh-Hant", "zh-TW"],
    ["zh-HK", "zh-TW"],
    ["ja", "ja-JP"],
    ["ko-KP", "ko-KR"],
    ["es-MX", "es-419"],
    ["pt-PT", "pt-BR"],
    ["fr-CA", "fr-FR"],
    ["de-AT", "de-DE"],
    ["ru", "ru-RU"],
    ["ar-EG", "ar-SA"],
    ["hi", "hi-IN"],
    ["id", "id-ID"],
    ["vi", "vi-VN"],
    ["th", "th-TH"],
  ] as const)("maps %s to %s", (input, expected) => {
    expect(matchSupportedUiLocale(input)).toBe(expected);
  });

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
    ).toBe("fr-FR");
  });

  it("falls back safely for invalid preferences and language tags", () => {
    expect(normalizeUiLocalePreference("en-GB")).toBe("system");
    expect(
      resolveUiLocale({
        preference: "en-GB",
        preferredLanguages: ["not_a_locale"],
      }).locale,
    ).toBe("en-US");
  });

  it("resolves the initial explanation locale independently", () => {
    expect(resolveInitialExplanationLocale(["zh-TW", "en-GB"])).toBe("zh-TW");
    expect(resolveInitialExplanationLocale(["ar-EG"])).toBe("ar-SA");
  });

  it("marks only Arabic as RTL among the supported locales", () => {
    expect(
      resolveUiLocale({ preference: "ar-SA", preferredLanguages: [] })
        .direction,
    ).toBe("rtl");
    expect(
      resolveUiLocale({ preference: "zh-TW", preferredLanguages: [] })
        .direction,
    ).toBe("ltr");
  });
});
