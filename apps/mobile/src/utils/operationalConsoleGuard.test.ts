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
  "test",
]);
const ALLOWED_CONSOLE_PATHS = new Set([
  "src/utils/mobileActionFailure.ts",
  // Dedicated opt-in local benchmark sink: fixed phases/numbers, 64 events,
  // disabled by default. Its behavioral tests enforce these bounds; importing
  // the operational reporter here would run app dependencies before JS entry.
  "src/features/diagnostics/startupTimeline.ts",
  // Explicitly instrumented builds only, with fixed stages and numeric facts.
  "src/features/diagnostics/wordWiseTrace.ts",
]);
const ALLOWED_CONSOLE_PREFIXES = ["src/features/reading/benchmark/"];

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
      /\.(?:test|spec|jest)\./.test(entry)
    ) {
      return [];
    }
    return [path];
  });
}

const relativePath = (path: string) =>
  relative(MOBILE_ROOT, path).replace(/\\/g, "/");

const isAllowedConsoleSource = (path: string) =>
  ALLOWED_CONSOLE_PATHS.has(path) ||
  ALLOWED_CONSOLE_PREFIXES.some((prefix) => path.startsWith(prefix));

describe("mobile operational logging", () => {
  it("routes production logs through bounded reporting", () => {
    const unexpected = collectProductionSources(MOBILE_ROOT)
      .map((path) => ({
        path: relativePath(path),
        source: readFileSync(path, "utf8"),
      }))
      .filter(
        ({ path, source }) =>
          /console\.(?:debug|error|info|log|warn)\s*\(/.test(source) &&
          !isAllowedConsoleSource(path),
      )
      .map(({ path }) => path);

    expect(unexpected).toEqual([]);
  });
});
