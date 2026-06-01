import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const scanRoots = ["app", "src"];
const excludedDirs = new Set([
  "node_modules",
  ".expo",
  ".turbo",
  "dist",
  "build",
]);
const fillContainerTags = /<(SafeAreaView|View|ScrollView)\b/;
const bgBasePattern = /(^|\s)bg-surface-canvas($|\s)/;
const flexFillPattern = /(^|\s)flex-1($|\s)/;
const bgFoundationAlphaClassPattern =
  /\bbg-surface-(?:canvas|card|raised)\/\d+\b/;

const normalizePath = (value: string) => value.split(sep).join("/");

function collectFiles(dirPath: string, acc: string[]) {
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const entryPath = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (!excludedDirs.has(entry.name)) {
        collectFiles(entryPath, acc);
      }
      continue;
    }

    if (entry.isFile() && /\.tsx?$/.test(entry.name)) {
      acc.push(entryPath);
    }
  }
}

const getOpeningElements = (source: string) => {
  const lines = source.split(/\r?\n/);
  const elements: Array<{ tag: string; attrs: string; lineNumber: number }> = [];

  for (let index = 0; index < lines.length; index += 1) {
    const tag = lines[index].match(fillContainerTags)?.[1];
    if (!tag) continue;

    const lineNumber = index + 1;
    const chunks = [lines[index]];
    while (
      !chunks[chunks.length - 1].trim().endsWith(">") &&
      !chunks[chunks.length - 1].trim().endsWith("/>") &&
      index < lines.length - 1
    ) {
      index += 1;
      chunks.push(lines[index]);
    }

    elements.push({ tag, attrs: chunks.join("\n"), lineNumber });
  }

  return elements;
};

describe("mobile page background fallbacks", () => {
  it("does not rely on NativeWind alone for full-screen base backgrounds", () => {
    const files: string[] = [];
    for (const root of scanRoots) {
      collectFiles(join(process.cwd(), root), files);
    }

    const missingFallbacks: string[] = [];
    for (const filePath of files) {
      const relPath = normalizePath(relative(process.cwd(), filePath));
      const source = readFileSync(filePath, "utf8");

      for (const { tag, attrs, lineNumber } of getOpeningElements(source)) {
        const className = attrs.match(/className=(?:"([^"]*)"|{`([^`]*)`})/);
        const classValue = className?.[1] || className?.[2] || "";
        if (
          !bgBasePattern.test(classValue) ||
          !flexFillPattern.test(classValue)
        ) {
          continue;
        }

        if (/\bstyle=/.test(attrs)) {
          continue;
        }

        missingFallbacks.push(
          `${relPath}:${lineNumber}: ${tag} ${classValue.trim()}`,
        );
      }
    }

    expect(missingFallbacks).toEqual([]);
  });

  it("keeps translucent foundation backgrounds in explicit RN styles", () => {
    const bgAlphaUsages: string[] = [];

    const files: string[] = [];
    for (const root of scanRoots) {
      collectFiles(join(process.cwd(), root), files);
    }

    for (const filePath of files) {
      const sourcePath = normalizePath(relative(process.cwd(), filePath));
      const source = readFileSync(filePath, "utf8");
      const lines = source.split(/\r?\n/);
      lines.forEach((line, index) => {
        const matches = line.match(bgFoundationAlphaClassPattern);
        if (matches) {
          bgAlphaUsages.push(
            `${sourcePath}:${index + 1}: ${matches.join(", ")}`,
          );
        }
      });
    }

    expect(bgAlphaUsages).toEqual([]);
  });
});
