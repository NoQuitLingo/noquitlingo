import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SHARED_ROOT = join(__dirname, "..", "..");
const STORE_ROOT = join(SHARED_ROOT, "..", "store");
const API_ROOT = join(SHARED_ROOT, "..", "api");
const IGNORED_DIRECTORIES = new Set([
  ".turbo",
  "build",
  "dist",
  "node_modules",
  "test",
]);
const ALLOWED_CONSOLE_PATHS = new Set([
  "shared/src/utils/actionFailureFeedback.ts",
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
  relative(join(SHARED_ROOT, ".."), path).replace(/\\/g, "/");

describe("shared operational logging", () => {
  it("routes shared and store production logs through bounded reporting", () => {
    const unexpected = [SHARED_ROOT, STORE_ROOT, API_ROOT]
      .flatMap(collectProductionSources)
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
