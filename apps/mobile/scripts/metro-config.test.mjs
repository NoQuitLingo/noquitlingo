import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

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
