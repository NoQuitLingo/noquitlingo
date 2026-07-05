import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const readProjectFile = (path: string) =>
  readFileSync(join(process.cwd(), path), "utf8");

describe("WordInspector dictionary tab scrollbar", () => {
  it("hides the native tab scroller while preserving horizontal overflow", () => {
    const source = readProjectFile("src/index.css");

    expect(source).toMatch(
      /\.reading-dictionary-tab-scrollbar\s*\{[\s\S]*scrollbar-width:\s*none/,
    );
    expect(source).toMatch(
      /\.reading-dictionary-tab-scrollbar::-webkit-scrollbar\s*\{[\s\S]*display:\s*none/,
    );
  });
});

describe("custom scrollbar", () => {
  it("uses neutral grays instead of brand or accent colors", () => {
    const source = readProjectFile("src/index.css");
    const customScrollbarRules = source.match(
      /\/\* Custom Scrollbar \*\/[\s\S]*?\.reading-dictionary-tab-scrollbar/,
    )?.[0];

    expect(customScrollbarRules).toContain(
      "rgb(var(--color-text-primary-rgb) / 0.16)",
    );
    expect(customScrollbarRules).toContain(
      "rgb(var(--color-text-primary-rgb) / 0.26)",
    );
    expect(customScrollbarRules).not.toMatch(/color-(action|accent|border)-/);
  });
});
