import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const mobileRoot = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(import.meta.url);
const withAppLocaleDirection = require("../../plugins/with-app-locale-direction.js");
const withExpoLocalization = require("expo-localization/app.plugin.js").default;
const app = JSON.parse(readFileSync(join(mobileRoot, "app.json"), "utf8")) as {
  expo: {
    name: string;
    slug: string;
    locales: Record<string, string>;
    plugins: unknown[];
  };
};
const localizationPlugin = app.expo.plugins.find(
  (plugin): plugin is [string, Record<string, unknown>] =>
    Array.isArray(plugin) && plugin[0] === "expo-localization",
);

function createPluginConfig() {
  return withAppLocaleDirection(
    withExpoLocalization(
      {
        name: app.expo.name,
        slug: app.expo.slug,
        _internal: { projectRoot: mobileRoot },
      },
      localizationPlugin?.[1],
    ),
  );
}

function modRequest(platform: string, modName: string) {
  return {
    projectRoot: mobileRoot,
    platformProjectRoot: join(mobileRoot, platform),
    platform,
    modName,
  };
}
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
    });
    // Even supportsRTL alone overwrites the persisted app preference on iOS.
    expect(localizationPlugin?.[1]).not.toHaveProperty("supportsRTL");
    expect(localizationPlugin?.[1]).not.toHaveProperty("forcesRTL");
    expect(app.expo.plugins).toContain("./plugins/with-app-locale-direction");
  });

  it("enables the Android manifest RTL capability without Expo startup preference overrides", async () => {
    const config = createPluginConfig();
    const manifest = await config.mods.android.manifest({
      ...config,
      modRequest: modRequest("android", "manifest"),
      modResults: {
        manifest: {
          application: [
            {
              $: {
                "android:name": ".MainApplication",
                "android:supportsRtl": "false",
              },
              activity: [
                {
                  $: {
                    "android:name": ".MainActivity",
                    "android:configChanges": "keyboard",
                  },
                },
              ],
            },
          ],
        },
      },
    });
    expect(manifest.modResults.manifest.application[0].$).toMatchObject({
      "android:supportsRtl": "true",
      "android:localeConfig": "@xml/locales_config",
    });
    const strings = await config.mods.android.strings({
      ...config,
      modRequest: modRequest("android", "strings"),
      modResults: {
        resources: {
          string: [
            { $: { name: "app_name" }, _: "LumoraLingo" },
            { $: { name: "ExpoLocalization_supportsRTL" }, _: "true" },
            { $: { name: "ExpoLocalization_forcesRTL" }, _: "false" },
          ],
        },
      },
    });
    expect(strings.modResults.resources.string).toEqual([
      { $: { name: "app_name" }, _: "LumoraLingo" },
      {
        $: { name: "ExpoLocalization_supportsRTL", translatable: "false" },
        _: "unset",
      },
      {
        $: { name: "ExpoLocalization_forcesRTL", translatable: "false" },
        _: "unset",
      },
    ]);
    const twice = await config.mods.android.strings(strings);
    expect(twice.modResults).toEqual(strings.modResults);
  });

  it("removes stale iOS Expo RTL overrides while retaining native Arabic localization", async () => {
    const config = createPluginConfig();
    // Preserve Expo's direct InfoPlist locale declarations as well as unrelated
    // native config, including when a previously generated project is reused.
    const result = await config.mods.ios.infoPlist({
      ...config,
      modRequest: modRequest("ios", "infoPlist"),
      modResults: {
        ...config.ios.infoPlist,
        ExpoLocalization_supportsRTL: true,
        ExpoLocalization_forcesRTL: false,
        UIBackgroundModes: ["audio"],
      },
    });
    expect(result.modResults).toMatchObject({
      CFBundleLocalizations: Object.keys(nativeLocaleFiles),
      UIBackgroundModes: ["audio"],
    });
    expect(result.modResults).not.toHaveProperty(
      "ExpoLocalization_supportsRTL",
    );
    expect(result.modResults).not.toHaveProperty("ExpoLocalization_forcesRTL");
    const twice = await config.mods.ios.infoPlist(result);
    expect(twice.modResults).toEqual(result.modResults);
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
