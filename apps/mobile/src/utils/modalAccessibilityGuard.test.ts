import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const MOBILE_ROOT = join(__dirname, "..", "..");
const IGNORED_DIRECTORIES = new Set([
  ".expo",
  ".turbo",
  "android",
  "build",
  "dist",
  "ios",
  "node_modules",
]);

function collectProductionTsx(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    const stats = statSync(path);
    if (stats.isDirectory()) {
      return IGNORED_DIRECTORIES.has(entry) ? [] : collectProductionTsx(path);
    }
    if (
      !stats.isFile() ||
      !entry.endsWith(".tsx") ||
      /\.(?:test|spec|jest)\./.test(entry)
    ) {
      return [];
    }
    return [path];
  });
}

const modalSources = collectProductionTsx(MOBILE_ROOT)
  .map((path) => {
    const source = readFileSync(path, "utf8");
    return {
      path,
      source,
      modalCount: source.match(/<Modal\b/g)?.length || 0,
    };
  })
  .filter(({ modalCount }) => modalCount > 0);

const countOccurrences = (source: string, pattern: RegExp) =>
  source.match(pattern)?.length || 0;

const relativePaths = (paths: string[]) =>
  paths.map((path) => relative(MOBILE_ROOT, path).replace(/\\/g, "/"));

describe("native modal accessibility", () => {
  it("marks every modal as an isolated accessibility view", () => {
    expect(
      relativePaths(
        modalSources
          .filter(
            ({ source, modalCount }) =>
              countOccurrences(source, /accessibilityViewIsModal\b/g) <
              modalCount,
          )
          .map(({ path }) => path),
      ),
    ).toEqual([]);
  });

  it("provides an Android back-button recovery action", () => {
    expect(
      relativePaths(
        modalSources
          .filter(
            ({ source, modalCount }) =>
              countOccurrences(source, /onRequestClose\s*=/g) < modalCount,
          )
          .map(({ path }) => path),
      ),
    ).toEqual([]);
  });
});
