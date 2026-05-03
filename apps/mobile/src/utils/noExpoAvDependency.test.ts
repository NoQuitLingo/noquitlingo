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
});
