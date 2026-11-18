import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const mobileRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const repoRoot = path.resolve(mobileRoot, "../..");
const appsRoot = path.join(repoRoot, "apps");
const mobilePackage = require(path.join(mobileRoot, "package.json"));

function loadMetroConfig() {
  const configPath = require.resolve(path.join(mobileRoot, "metro.config.cjs"));
  delete require.cache[configPath];
  return require(configPath);
}

function normalizePath(value) {
  return path.resolve(value).toLowerCase();
}

function isBlocked(blockList, filePath) {
  const normalized = filePath.replaceAll(path.sep, "/");
  return blockList.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(normalized);
  });
}

// Load Expo and NativeWind during collection; each assertion below still
// reloads the project config without timing their first dependency import.
loadMetroConfig();

describe("mobile Metro config", () => {
  it("watches source workspaces without watching hoisted node_modules or sibling apps", () => {
    const config = loadMetroConfig();
    const watchFolders = new Set(config.watchFolders.map(normalizePath));
    const resolverNodeModulesPaths = new Set(
      config.resolver.nodeModulesPaths.map(normalizePath),
    );
    const workspaceNodeModules = normalizePath(
      path.join(repoRoot, "node_modules"),
    );

    expect(watchFolders).toContain(normalizePath(mobileRoot));
    expect(watchFolders).not.toContain(workspaceNodeModules);
    expect(resolverNodeModulesPaths).toContain(workspaceNodeModules);

    const declaredDependencies = {
      ...mobilePackage.dependencies,
      ...mobilePackage.devDependencies,
    };
    const workspaceDependencyNames = Object.entries(declaredDependencies)
      .filter(([, range]) => range.startsWith("workspace:"))
      .map(([name]) => name);

    expect(workspaceDependencyNames.length).toBeGreaterThan(0);
    for (const dependencyName of workspaceDependencyNames) {
      const packageLink = path.join(
        mobileRoot,
        "node_modules",
        ...dependencyName.split("/"),
      );
      expect(fs.existsSync(packageLink), dependencyName).toBe(true);
      expect(watchFolders, dependencyName).toContain(
        normalizePath(fs.realpathSync.native(packageLink)),
      );
    }

    const watchedSiblingApps = [...watchFolders].filter((folder) => {
      const parent = normalizePath(path.dirname(folder));
      return (
        parent === normalizePath(appsRoot) &&
        folder !== normalizePath(mobileRoot)
      );
    });
    expect(watchedSiblingApps).toEqual([]);
  });

  it("limits configured cache reads before they reach Expo's file store", async () => {
    const { getDefaultConfig } = require("expo/metro-config");
    const Store = getDefaultConfig(mobileRoot).cacheStores[0].constructor;
    let active = 0;
    let peak = 0;
    const get = vi
      .spyOn(Store.prototype, "get")
      .mockImplementation(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setImmediate(resolve));
        active -= 1;
        return null;
      });
    try {
      const config = loadMetroConfig();
      const results = await Promise.all(
        Array.from({ length: 200 }, () =>
          config.cacheStores[0].get(Buffer.from("key")),
        ),
      );
      expect(results).toHaveLength(200);
      expect(get).toHaveBeenCalledTimes(200);
      expect(peak).toBeLessThanOrEqual(64);
    } finally {
      get.mockRestore();
    }
  });

  it("blocks volatile browser test output directories", () => {
    const config = loadMetroConfig();
    const blockList = Array.isArray(config.resolver.blockList)
      ? config.resolver.blockList
      : [config.resolver.blockList];

    expect(isBlocked(blockList, "test-results/example/result.json")).toBe(true);
    expect(isBlocked(blockList, "playwright-report/index.html")).toBe(true);
    expect(isBlocked(blockList, "src/test-results-helper.ts")).toBe(false);
  });
});
