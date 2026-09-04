import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const sourceRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const sourceExtensions = new Set([".ts", ".tsx", ".js", ".jsx"]);
const nativeDialogPattern =
  /(?:\bwindow\s*\.\s*)?(?:alert|confirm|prompt)\s*\(/;
const customModalPattern = /aria-modal\s*=\s*["'{]?true/;

const collectSourceFiles = (directory: string): string[] => {
  const entries = readdirSync(directory);
  const files: string[] = [];

  for (const entry of entries) {
    const entryPath = join(directory, entry);
    const stats = statSync(entryPath);

    if (stats.isDirectory()) {
      files.push(...collectSourceFiles(entryPath));
      continue;
    }

    if (
      sourceExtensions.has(extname(entryPath)) &&
      !entryPath.includes(".test.") &&
      !entryPath.includes(".behavior.")
    ) {
      files.push(entryPath);
    }
  }

  return files;
};

describe("native browser dialogs", () => {
  it("are not used in web production source", () => {
    const offenders = collectSourceFiles(sourceRoot).filter((filePath) =>
      nativeDialogPattern.test(readFileSync(filePath, "utf8")),
    );

    expect(offenders.map((filePath) => relative(sourceRoot, filePath))).toEqual(
      [],
    );
  });

  it("keeps custom modal dialogs on the shared focus-management behavior", () => {
    const offenders = collectSourceFiles(sourceRoot).filter((filePath) => {
      const source = readFileSync(filePath, "utf8");
      return (
        customModalPattern.test(source) && !source.includes("useModalFocus")
      );
    });

    expect(offenders.map((filePath) => relative(sourceRoot, filePath))).toEqual(
      [],
    );
  });
});
