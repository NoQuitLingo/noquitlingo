import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const scanRoots = ["app", "src"];
const excludedDirs = new Set(["node_modules", ".expo", ".turbo", "dist", "build"]);
const tagPattern = /<(View|TouchableOpacity|TextInput|Image|Pressable|ScrollView)\b/;
const borderUtilityPattern = /(^|\s)border(?:$|\s|-)/;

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
    const tag = lines[index].match(tagPattern)?.[1];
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

describe("NativeWind border fallbacks", () => {
  it("does not use border utilities without explicit RN styles", () => {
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
        if (!borderUtilityPattern.test(classValue)) continue;
        if (/\bstyle=/.test(attrs)) continue;

        missingFallbacks.push(`${relPath}:${lineNumber}: ${tag} ${classValue.trim()}`);
      }
    }

    expect(missingFallbacks).toEqual([]);
  });
});
