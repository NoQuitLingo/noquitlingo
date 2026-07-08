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

  it("does not keep deferred native audio engines in the mobile runtime", () => {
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
    const deferredPackages = [
      "react-native-audio-api",
      "react-native-track-player",
    ];
    const sourceOffenders = collectFiles(MOBILE_ROOT)
      .filter((path) => !path.endsWith("noExpoAvDependency.test.ts"))
      .filter((path) => {
        const content = readFileSync(path, "utf8");
        return deferredPackages.some((packageName) =>
          content.includes(packageName),
        );
      })
      .map((path) => relative(MOBILE_ROOT, path).replace(/\\/g, "/"));
    const plugins = appJson.expo?.plugins || [];

    for (const packageName of deferredPackages) {
      expect(dependencies).not.toHaveProperty(packageName);
      expect(plugins).not.toContain(packageName);
      expect(
        plugins.some(
          (plugin) => Array.isArray(plugin) && plugin[0] === packageName,
        ),
      ).toBe(false);
    }
    expect(sourceOffenders).toEqual([]);
  });
});

describe("mobile reading renderer boundary", () => {
  it("does not reintroduce the old WebView/htmlGenerator reading path", () => {
    const readingFiles = collectFiles(MOBILE_ROOT).filter((path) =>
      relative(MOBILE_ROOT, path).replace(/\\/g, "/").startsWith("app/reading/"),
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
  it("keeps WebView scoped to the dedicated PDF reader", () => {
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
          relativePath === "src/features/pdf-webview/WebViewPdfReaderScreen.tsx" ||
          relativePath.startsWith("app/pdf-webview/")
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
      expect(developmentDependencies).not.toHaveProperty(packageName);
    }
  });
});
