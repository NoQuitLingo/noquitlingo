import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { getConfig } = require("@expo/config");
const base = require("../app.json").expo;
const buildAppConfig = require("../app.config.js");
const appConfig = () => buildAppConfig({ config: base });
const withLinkedDictionaries = require("../plugins/with-linked-dictionaries.js");
const withExpoAudioPlayback = require("../plugins/with-expo-audio-playback.js");
const withIosDictation = require("../plugins/with-ios-dictation.js");

afterEach(() => vi.unstubAllEnvs());

describe("release identity", () => {
  it("uses the new EAS project without a preset owner, OTA or submit target", () => {
    vi.stubEnv("NOQUITLINGO_LINKED_DICTIONARIES_ACCEPTANCE", undefined);
    const config = appConfig();
    expect(config).toMatchObject({
      name: "NoQuitLingo",
      slug: "noquitlingo",
      scheme: "noquitlingo",
      ios: {
        bundleIdentifier: "com.noquitlingo.practice",
        usesAppleSignIn: true,
      },
      android: { package: "com.noquitlingo.practice" },
      extra: { eas: { projectId: "ef1845e0-7ce7-459d-8c49-de567b873dad" } },
    });
    expect(config).not.toHaveProperty("owner");
    expect(config.updates).toEqual({ enabled: false });
    expect(require("../eas.json")).not.toHaveProperty("submit");
  });

  it("separates the Play bundle, direct APK and ARM64 preview", () => {
    const { build } = require("../eas.json");
    expect(build.production).toMatchObject({
      android: { buildType: "app-bundle" },
      env: {
        EXPO_PUBLIC_API_BASE_URL: "https://api.noquitlingo.net",
        EXPO_PUBLIC_OFFICIAL_APK_UPDATES: "false",
      },
    });
    expect(build["github-release"]).toMatchObject({
      extends: "production",
      android: {
        buildType: "apk",
        gradleCommand:
          ":app:assembleRelease -PreactNativeArchitectures=arm64-v8a,armeabi-v7a,x86_64",
        applicationArchivePath:
          "android/app/build/outputs/apk/release/app-arm64-v8a-release.apk",
        buildArtifactPaths: ["android/app/build/outputs/apk/release/*.apk"],
      },
      env: { EXPO_PUBLIC_OFFICIAL_APK_UPDATES: "true" },
    });
    expect(build["preview-arm64"]).toMatchObject({
      extends: "preview",
      android: { gradleCommand: expect.stringContaining("=arm64-v8a") },
    });
  });
});

describe("iOS lookup extension signing", () => {
  it.each([
    ["production", undefined, undefined, "com.noquitlingo.practice.lookup"],
    [
      "linked development",
      "1",
      undefined,
      "com.noquitlingo.practice.linkeddev.lookup",
    ],
    [
      "linked offline",
      "1",
      "offline",
      "com.noquitlingo.practice.linkedoffline.lookup",
    ],
  ])(
    "declares the extension in resolved Expo config for %s",
    (_, acceptance, variant, bundleIdentifier) => {
      vi.stubEnv("NOQUITLINGO_LINKED_DICTIONARIES_ACCEPTANCE", acceptance);
      vi.stubEnv("NOQUITLINGO_LINKED_DICTIONARIES_ACCEPTANCE_VARIANT", variant);
      const { exp } = getConfig(fileURLToPath(new URL("../", import.meta.url)));

      expect(exp.extra.eas.projectId).toBe(base.extra.eas.projectId);
      expect(exp.extra.eas.build.experimental.ios.appExtensions).toContainEqual(
        {
          targetName: "NoQuitLingoLookup",
          bundleIdentifier,
          entitlements: {
            "com.apple.security.application-groups": [
              `group.${bundleIdentifier}`,
            ],
          },
        },
      );
    },
  );
});

describe("iOS native lookup dictation", () => {
  it("enables Apple recognition while leaving Android recognition unlinked", () => {
    const plugins = appConfig().plugins.map((entry: string | unknown[]) =>
      Array.isArray(entry) ? entry[0] : entry,
    );
    const { autolinking } = require("../package.json").expo;
    expect(plugins).toContain("./plugins/with-ios-dictation");
    expect(plugins).not.toContain("expo-speech-recognition");
    expect(autolinking.ios.exclude).not.toContain("expo-speech-recognition");
    expect(autolinking.android.exclude).toContain("expo-speech-recognition");
  });

  it("supplies the reviewed English permission copy in the unlocalized Info.plist", async () => {
    const modified = withIosDictation(appConfig());
    const result = await modified.mods.ios.infoPlist({
      ...modified,
      modResults: {
        NSMicrophoneUsageDescription: "Previous microphone prompt",
      },
      modRequest: {
        platform: "ios",
        modName: "infoPlist",
        introspect: false,
      },
    });

    expect(result.modResults).toMatchObject({
      NSMicrophoneUsageDescription:
        "We use the microphone for voice input and speaking practice.",
      NSSpeechRecognitionUsageDescription:
        "NoQuitLingo uses speech recognition to turn your voice into text in the dictionary. Apple may process your audio online.",
    });
  });
});

describe("public podcast audio transport policy", () => {
  it("requires HTTPS while retaining local networking and unrelated ATS exceptions", async () => {
    const modified = withExpoAudioPlayback(appConfig());
    const result = await modified.mods.ios.infoPlist({
      ...modified,
      modResults: {
        UIBackgroundModes: ["fetch"],
        NSAppTransportSecurity: {
          NSAllowsArbitraryLoads: false,
          NSAllowsLocalNetworking: true,
          NSAllowsArbitraryLoadsForMedia: true,
          NSAllowsArbitraryLoadsInWebContent: false,
          NSExceptionDomains: { "api.example.com": {} },
        },
      },
      modRequest: {
        platform: "ios",
        modName: "infoPlist",
        introspect: false,
      },
    });
    expect(result.modResults).toEqual({
      UIBackgroundModes: ["fetch", "audio"],
      NSAppTransportSecurity: {
        NSAllowsArbitraryLoads: false,
        NSAllowsLocalNetworking: true,
        NSExceptionDomains: { "api.example.com": {} },
      },
    });
  });
});

describe("Android release optimizations", () => {
  it("enables bundle compression, shrinking and sufficient Gradle memory for R8", async () => {
    const { exp } = getConfig(fileURLToPath(new URL("../", import.meta.url)), {
      isModdedConfig: true,
    });
    const { modResults } = await exp.mods.android.gradleProperties({
      ...exp,
      modResults: [
        {
          type: "property",
          key: "org.gradle.jvmargs",
          value: "-Xmx2048m -XX:MaxMetaspaceSize=512m",
        },
      ],
      modRequest: { platform: "android", modName: "gradleProperties" },
    });
    const properties = Object.fromEntries(
      modResults.map(({ key, value }: { key: string; value: string }) => [
        key,
        value,
      ]),
    );
    expect(properties).toMatchObject({
      "org.gradle.jvmargs": "-Xmx4096m -XX:MaxMetaspaceSize=1024m",
      "android.enableBundleCompression": "true",
      "android.enableMinifyInReleaseBuilds": "true",
      "android.enableShrinkResourcesInReleaseBuilds": "true",
    });
    // Expo enables the extension QR scanner by removing its opt-out property.
    expect(properties["expo.camera.barcode-scanner-enabled"]).toBeUndefined();
  });

  it("splits only the GitHub profile into standalone APKs on repeated prebuilds", async () => {
    const optimize = require("../plugins/with-android-release-optimizations.js");
    const prebuild = async (contents: string) => {
      const modified = optimize(appConfig());
      const result = await modified.mods.android.appBuildGradle({
        ...modified,
        modResults: { language: "groovy", contents },
        modRequest: { platform: "android", modName: "appBuildGradle" },
      });
      return result.modResults.contents;
    };
    const script = await prebuild("android {\n    defaultConfig {}\n}\n");
    expect(script).toContain(
      "environmentVariable('EAS_BUILD_PROFILE').orNull == 'github-release'",
    );
    expect(script).toContain("project.property('reactNativeArchitectures')");
    expect(script).toContain("universalApk false");
    expect(await prebuild(script)).toBe(script);
  });

  it("adds scanner exceptions once and removes them if scanning returns", async ({
    onTestFinished,
  }) => {
    const root = await mkdtemp(join(tmpdir(), "noquitlingo-proguard-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, "app"));
    const file = join(root, "app", "proguard-rules.pro");
    const original = "-keep class example.Keep { *; }\n";
    await writeFile(file, original);

    const optimize = require("../plugins/with-android-release-optimizations.js");
    const prebuild = async (config: ReturnType<typeof appConfig>) => {
      const modified = optimize(config);
      await modified.mods.android.dangerous({
        ...modified,
        modRequest: {
          platformProjectRoot: root,
          platform: "android",
          modName: "dangerous",
        },
      });
      return readFile(file, "utf8");
    };
    const withoutScanner = () => ({
      ...appConfig(),
      plugins: [["expo-camera", { barcodeScannerEnabled: false }]],
    });
    const rules = await prebuild(withoutScanner());
    expect(rules).toContain(
      "-dontwarn com.google.mlkit.vision.barcode.common.Barcode",
    );
    expect(rules).not.toContain("-dontwarn com.google.mlkit.**");
    expect(await prebuild(withoutScanner())).toBe(rules);
    expect(await prebuild(appConfig())).toBe(original);
  });
});

describe("Android public podcast audio transport policy", () => {
  it.each(["preview", "production"])(
    "disables global cleartext for %s",
    async (profile) => {
      vi.stubEnv("EAS_BUILD_PROFILE", profile);
      const modified = withExpoAudioPlayback(appConfig());
      const result = await modified.mods.android.manifest({
        ...modified,
        modResults: {
          manifest: {
            application: [
              {
                $: {
                  "android:name": ".MainApplication",
                  "android:usesCleartextTraffic": "true",
                },
              },
            ],
          },
        },
        modRequest: {
          platform: "android",
          modName: "manifest",
          introspect: false,
        },
      });
      expect(
        result.modResults.manifest.application[0].$[
          "android:usesCleartextTraffic"
        ],
      ).toBe("false");
    },
  );
});

describe("linked dictionary default capability", () => {
  it("registers the root-level Apple pod with Expo, not only React Native", () => {
    const output = execFileSync(
      process.execPath,
      [
        require.resolve("expo-modules-autolinking/bin/expo-modules-autolinking"),
        "resolve",
        "--platform",
        "apple",
        "--json",
      ],
      { cwd: fileURLToPath(new URL("../", import.meta.url)), encoding: "utf8" },
    );
    const resolved = JSON.parse(output).modules.find(
      (module: { packageName: string }) =>
        module.packageName === "local-dictionaries",
    );
    expect(resolved).toMatchObject({
      pods: [{ podName: "LocalDictionaries" }],
      swiftModuleNames: ["LocalDictionaries"],
      modules: [{ class: "LocalDictionariesModule" }],
    });
  });

  it.each([
    [undefined, true],
    ["1", true],
    ["0", false],
  ])(
    "maps availability override %s to %s without changing identity",
    async (flag, enabled) => {
      vi.stubEnv("NOQUITLINGO_LINKED_DICTIONARIES_ACCEPTANCE", undefined);
      vi.stubEnv("NOQUITLINGO_LINKED_DICTIONARIES_ENABLED", flag);
      const config = appConfig();
      expect(config.android.package).toBe(base.android.package);
      expect(config.ios.bundleIdentifier).toBe(base.ios.bundleIdentifier);
      expect(config.extra.linkedDictionariesEnabled).toBe(enabled);
      const modified = withLinkedDictionaries(config);
      const result = await modified.mods.android.gradleProperties({
        ...modified,
        modResults: [
          {
            type: "property",
            key: "noQuitLingoLinkedDictionaries",
            value: "false",
          },
          { type: "property", key: "unrelated", value: "kept" },
        ],
        modRequest: {
          platform: "android",
          modName: "gradleProperties",
          introspect: false,
        },
      });
      const apple = await modified.mods.ios.infoPlist({
        ...modified,
        modResults: { Kept: true },
        modRequest: {
          platform: "ios",
          modName: "infoPlist",
          introspect: false,
        },
      });
      expect(apple.modResults).toEqual({
        Kept: true,
        NoQuitLingoLinkedDictionariesEnabled: enabled,
      });
      expect(result.modResults).toEqual([
        { type: "property", key: "unrelated", value: "kept" },
        {
          type: "property",
          key: "noQuitLingoLinkedDictionaries",
          value: String(enabled),
        },
      ]);
    },
  );

  it("does not override an explicit opt-out for acceptance builds", () => {
    vi.stubEnv("NOQUITLINGO_LINKED_DICTIONARIES_ACCEPTANCE", "1");
    vi.stubEnv("NOQUITLINGO_LINKED_DICTIONARIES_ENABLED", "0");
    const config = appConfig();
    expect(config.extra.linkedDictionaryAcceptance).toBe(true);
    expect(config.extra.linkedDictionariesEnabled).toBe(false);
  });
});

describe("isolated linked dictionary acceptance identity", () => {
  it.each([undefined, "0", "true"])(
    "keeps the normal identity without an acceptance flag for %s",
    (flag) => {
      vi.stubEnv("NOQUITLINGO_LINKED_DICTIONARIES_ACCEPTANCE", flag);
      vi.stubEnv(
        "NOQUITLINGO_LINKED_DICTIONARIES_ACCEPTANCE_VARIANT",
        "offline",
      );
      const config = appConfig();
      expect(config.name).toBe(base.name);
      expect(config.scheme).toBe(base.scheme);
      expect(config.android).toEqual(base.android);
      expect(config.extra.linkedDictionaryAcceptance).toBe(false);
    },
  );

  it("preserves the existing explicitly enabled development variant", () => {
    vi.stubEnv("NOQUITLINGO_LINKED_DICTIONARIES_ACCEPTANCE", "1");
    vi.stubEnv("NOQUITLINGO_LINKED_DICTIONARIES_ACCEPTANCE_VARIANT", undefined);
    const config = appConfig();
    expect(config.name).toBe("NoQuitLingo Linked Dev");
    expect(config.android.package).toBe("com.noquitlingo.practice.linkeddev");
    expect(config.ios.bundleIdentifier).toBe(
      "com.noquitlingo.practice.linkeddev",
    );
    expect(config.scheme).toBe("noquitlingo-linkeddev");
    expect(config.locales.en.ios.CFBundleDisplayName).toBe(config.name);
    expect(config.locales.en.android.app_name).toBe(config.name);
    expect(config.extra.linkedDictionaryAcceptance).toBe(true);
  });

  it("isolates bundled offline acceptance from both existing apps", () => {
    vi.stubEnv("NOQUITLINGO_LINKED_DICTIONARIES_ACCEPTANCE", "1");
    vi.stubEnv("NOQUITLINGO_LINKED_DICTIONARIES_ACCEPTANCE_VARIANT", "offline");
    const config = appConfig();
    expect(config.name).toBe("NoQuitLingo Linked Offline");
    expect(config.scheme).toBe("noquitlingo-linkedoffline");
    expect(config.android.package).toBe(
      "com.noquitlingo.practice.linkedoffline",
    );
    expect(config.extra.linkedDictionaryAcceptance).toBe(true);
    expect(config.ios.bundleIdentifier).toBe(
      "com.noquitlingo.practice.linkedoffline",
    );
    expect(config.android.permissions).toEqual(base.android.permissions);
    expect(config.plugins).toEqual([
      ...base.plugins,
      ["expo-dev-client", { addGeneratedScheme: false }],
      "expo-web-browser",
      "./plugins/with-android-release-optimizations",
      "./plugins/with-linked-dictionaries",
      "./plugins/with-standalone-lookup",
      "./plugins/with-native-tab-icons",
      "./plugins/with-ios-dictation",
      "./plugins/with-nano-speech",
      "react-native-bottom-tabs",
    ]);
  });
});
