import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const WEB_ROOT = join(__dirname, "..", "..");
const IGNORED_DIRECTORIES = new Set([
  ".turbo",
  "build",
  "dist",
  "node_modules",
  "test",
]);
const ALLOWED_CONSOLE_PATHS = new Set([
  "src/components/content/registry.ts",
  "src/utils/actionFailureReporting.ts",
  "src/utils/logBridge.ts",
]);

function collectProductionSources(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    const stats = statSync(path);
    if (stats.isDirectory()) {
      return IGNORED_DIRECTORIES.has(entry)
        ? []
        : collectProductionSources(path);
    }
    if (
      !stats.isFile() ||
      !/\.tsx?$/.test(entry) ||
      /\.(?:test|spec)\./.test(entry)
    ) {
      return [];
    }
    return [path];
  });
}

const relativePath = (path: string) =>
  relative(WEB_ROOT, path).replace(/\\/g, "/");

describe("web operational logging", () => {
  it("routes production logs through bounded reporting", () => {
    const unexpected = collectProductionSources(WEB_ROOT)
      .map((path) => ({
        path: relativePath(path),
        source: readFileSync(path, "utf8"),
      }))
      .filter(
        ({ path, source }) =>
          /console\.(?:debug|error|info|log|warn)\s*\(/.test(source) &&
          !ALLOWED_CONSOLE_PATHS.has(path),
      )
      .map(({ path }) => path);

    expect(unexpected).toEqual([]);
  });
});
