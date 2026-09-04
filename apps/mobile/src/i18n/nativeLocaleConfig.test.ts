import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const mobileRoot = fileURLToPath(new URL("../../", import.meta.url));
const nativeLocaleFiles = {
  en: "en.json",
  "zh-Hans": "zh-Hans.json",
  "zh-Hant": "zh-Hant.json",
  ja: "ja.json",
  ko: "ko.json",
  "es-419": "es-419.json",
  "pt-BR": "pt-BR.json",
  fr: "fr.json",
  de: "de.json",
  ru: "ru.json",
  ar: "ar.json",
  hi: "hi.json",
  id: "id.json",
  vi: "vi.json",
  th: "th.json",
} as const;
const androidLocales = [
  "en-US",
  "zh-Hans-CN",
  "zh-Hant-TW",
  "ja-JP",
  "ko-KR",
  "es-419",
  "pt-BR",
  "fr-FR",
  "de-DE",
  "ru-RU",
  "ar-SA",
  "hi-IN",
  "id-ID",
  "vi-VN",
  "th-TH",
];

type NativeMetadata = {
  ios: {
    CFBundleDisplayName: string;
    NSPhotoLibraryUsageDescription: string;
  };
  android: { app_name: string };
};

describe("mobile native locale configuration", () => {
  it("declares all product locales and enables native RTL support", () => {
    const app = JSON.parse(
      readFileSync(join(mobileRoot, "app.json"), "utf8"),
    ) as {
      expo: {
        locales: Record<string, string>;
        plugins: unknown[];
      };
    };
    const localizationPlugin = app.expo.plugins.find(
      (plugin): plugin is [string, Record<string, unknown>] =>
        Array.isArray(plugin) && plugin[0] === "expo-localization",
    );

    expect(app.expo.locales).toEqual(
      Object.fromEntries(
        Object.entries(nativeLocaleFiles).map(([locale, file]) => [
          locale,
          `./locales/${file}`,
        ]),
      ),
    );
    expect(localizationPlugin).toBeDefined();
    expect(localizationPlugin?.[1]).toMatchObject({
      supportedLocales: {
        ios: Object.keys(nativeLocaleFiles),
        android: androidLocales,
      },
      supportsRTL: true,
      forcesRTL: false,
    });
  });

  it("ships directly localized native metadata for every locale", () => {
    const englishMetadata = JSON.parse(
      readFileSync(join(mobileRoot, "locales", nativeLocaleFiles.en), "utf8"),
    ) as NativeMetadata;

    for (const [locale, file] of Object.entries(nativeLocaleFiles)) {
      const metadata = JSON.parse(
        readFileSync(join(mobileRoot, "locales", file), "utf8"),
      ) as NativeMetadata;
      expect(metadata.ios.CFBundleDisplayName, locale).toBe("LumoraLingo");
      expect(metadata.android.app_name, locale).toBe("LumoraLingo");
      expect(
        metadata.ios.NSPhotoLibraryUsageDescription.trim().length,
        locale,
      ).toBeGreaterThan(10);
      if (locale !== "en") {
        expect(metadata.ios.NSPhotoLibraryUsageDescription, locale).not.toBe(
          englishMetadata.ios.NSPhotoLibraryUsageDescription,
        );
      }
    }
  });
});
