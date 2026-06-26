import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const readProjectFile = (path: string) =>
  readFileSync(join(process.cwd(), path), "utf8");

describe("WordInspector dictionary tab scrollbar", () => {
  it("hides native scrollbar arrow buttons", () => {
    const source = readProjectFile("src/index.css");

    expect(source).toMatch(
      /\.reading-dictionary-tab-scrollbar::-webkit-scrollbar-button\s*\{[\s\S]*display:\s*none/,
    );
  });
});
