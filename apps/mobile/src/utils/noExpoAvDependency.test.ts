import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const MOBILE_ROOT = join(__dirname, "..", "..");
const FILE_EXTENSIONS = new Set([".ts", ".tsx", ".json"]);
const IGNORED_DIRS = new Set([
  ".expo",
  ".turbo",
  "android",
  "build",
  "dist",
  "ios",
  "node_modules",
]);

function getExtension(path: string) {
  const dotIndex = path.lastIndexOf(".");
  return dotIndex >= 0 ? path.slice(dotIndex) : "";
}

function collectFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    const stats = statSync(path);
    if (stats.isDirectory()) {
      if (IGNORED_DIRS.has(entry)) return [];
      return collectFiles(path);
    }
    if (!stats.isFile() || !FILE_EXTENSIONS.has(getExtension(entry))) return [];
    return [path];
  });
}

describe("mobile audio dependencies", () => {
  it("does not reference the deprecated expo-av package", () => {
    const offenders = collectFiles(MOBILE_ROOT)
      .filter((path) => !path.endsWith("noExpoAvDependency.test.ts"))
      .filter((path) => readFileSync(path, "utf8").includes("expo-av"))
      .map((path) => relative(MOBILE_ROOT, path).replace(/\\/g, "/"));

    expect(offenders).toEqual([]);
  });

  it("keeps RNAA experimental and leaves Track Player deferred", () => {
    const packageJson = JSON.parse(
      readFileSync(join(MOBILE_ROOT, "package.json"), "utf8"),
    ) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const appJson = JSON.parse(
      readFileSync(join(MOBILE_ROOT, "app.json"), "utf8"),
    ) as {
      expo?: { plugins?: unknown[] };
    };
    const dependencies = {
      ...(packageJson.dependencies || {}),
      ...(packageJson.devDependencies || {}),
    };
    const plugins = appJson.expo?.plugins || [];

    expect(dependencies["react-native-audio-api"]).toBe("0.13.3");
    expect(
      plugins.find(
        (plugin) =>
          Array.isArray(plugin) && plugin[0] === "react-native-audio-api",
      ),
    ).toEqual([
      "react-native-audio-api",
      {
        iosBackgroundMode: false,
        androidPermissions: [],
        androidForegroundService: false,
        androidFSTypes: [],
        disableFFmpeg: true,
        disableStaticExternalLibs: true,
      },
    ]);

    const allowedRnaaReferences = new Set([
      "app.json",
      "package.json",
      "src/services/voice/RnaaRealtimeVoiceAudioSession.test.ts",
      "src/services/voice/RnaaRealtimeVoiceAudioSession.ts",
      "src/services/voice/expoAudioDuplexPatch.test.ts",
    ]);
    const rnaaOffenders = collectFiles(MOBILE_ROOT)
      .filter((path) => !path.endsWith("noExpoAvDependency.test.ts"))
      .filter((path) =>
        readFileSync(path, "utf8").includes("react-native-audio-api"),
      )
      .map((path) => relative(MOBILE_ROOT, path).replace(/\\/g, "/"))
      .filter((path) => !allowedRnaaReferences.has(path));
    expect(rnaaOffenders).toEqual([]);

    expect(dependencies).not.toHaveProperty("react-native-track-player");
    expect(plugins).not.toContain("react-native-track-player");
    expect(
      plugins.some(
        (plugin) =>
          Array.isArray(plugin) && plugin[0] === "react-native-track-player",
      ),
    ).toBe(false);
    const trackPlayerOffenders = collectFiles(MOBILE_ROOT)
      .filter((path) => !path.endsWith("noExpoAvDependency.test.ts"))
      .filter((path) =>
        readFileSync(path, "utf8").includes("react-native-track-player"),
      )
      .map((path) => relative(MOBILE_ROOT, path).replace(/\\/g, "/"));
    expect(trackPlayerOffenders).toEqual([]);
  });
});

describe("mobile reading renderer boundary", () => {
  it("does not reintroduce the old WebView/htmlGenerator reading path", () => {
    const readingFiles = collectFiles(MOBILE_ROOT).filter((path) =>
      relative(MOBILE_ROOT, path)
        .replace(/\\/g, "/")
        .startsWith("app/reading/"),
    );
    const nativeReadingFiles = collectFiles(MOBILE_ROOT).filter((path) =>
      relative(MOBILE_ROOT, path)
        .replace(/\\/g, "/")
        .startsWith("src/features/reading/"),
    );
    const offenders = [...readingFiles, ...nativeReadingFiles]
      .filter((path) => !path.endsWith("noExpoAvDependency.test.ts"))
      .filter((path) => {
        const content = readFileSync(path, "utf8");
        return (
          /from\s+["']react-native-webview["']/.test(content) ||
          /require\(["']react-native-webview["']\)/.test(content) ||
          content.includes("htmlGenerator")
        );
      })
      .map((path) => relative(MOBILE_ROOT, path).replace(/\\/g, "/"));

    expect(offenders).toEqual([]);
  });
});

describe("mobile WebView dependency boundary", () => {
  it("keeps WebView scoped to the PDF reader and registration challenge", () => {
    const packageJson = JSON.parse(
      readFileSync(join(MOBILE_ROOT, "package.json"), "utf8"),
    ) as { dependencies?: Record<string, string> };

    expect(packageJson.dependencies?.["react-native-webview"]).toBe("13.16.1");
    expect(packageJson.dependencies || {}).not.toHaveProperty(
      "react-native-web-webview",
    );

    const offenders = collectFiles(MOBILE_ROOT)
      .filter((path) => !path.endsWith("noExpoAvDependency.test.ts"))
      .filter((path) => {
        const relativePath = relative(MOBILE_ROOT, path).replace(/\\/g, "/");
        if (
          relativePath ===
            "src/features/pdf-webview/WebViewPdfReaderScreen.tsx" ||
          relativePath.startsWith("app/pdf-webview/") ||
          relativePath === "src/components/auth/RegistrationChallenge.tsx"
        ) {
          return false;
        }
        const content = readFileSync(path, "utf8");
        return (
          /from\s+["']react-native-webview["']/.test(content) ||
          /require\(["']react-native-webview["']\)/.test(content)
        );
      })
      .map((path) => relative(MOBILE_ROOT, path).replace(/\\/g, "/"));

    expect(offenders).toEqual([]);
  });
});

describe("mobile Storybook production dependency boundary", () => {
  it("does not keep on-device controls or their native UI packages in mobile dependencies", () => {
    const packageJson = JSON.parse(
      readFileSync(join(MOBILE_ROOT, "package.json"), "utf8"),
    ) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };

    const runtimeDependencies = packageJson.dependencies || {};
    const developmentDependencies = packageJson.devDependencies || {};
    const nativeOnDeviceUiPackages = [
      "@gorhom/bottom-sheet",
      "@react-native-community/datetimepicker",
      "@react-native-community/slider",
    ];
    const onDeviceAddons = [
      "@storybook/addon-ondevice-actions",
      "@storybook/addon-ondevice-controls",
    ];

    // Storybook dev peers may appear in the lockfile, but native UI packages
    // must not be direct app dependencies that production autolinking includes.
    for (const packageName of nativeOnDeviceUiPackages) {
      expect(runtimeDependencies).not.toHaveProperty(packageName);
      expect(developmentDependencies).not.toHaveProperty(packageName);
    }
    for (const packageName of onDeviceAddons) {
      expect(runtimeDependencies).not.toHaveProperty(packageName);
      expect(developmentDependencies).not.toHaveProperty(packageName);
    }
  });
});
