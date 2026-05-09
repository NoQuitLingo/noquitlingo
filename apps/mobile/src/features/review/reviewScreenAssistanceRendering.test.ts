import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const readReviewScreen = () =>
  readFileSync(
    join(process.cwd(), "src/features/review/screens/ReviewScreen.tsx"),
    "utf8",
  );

describe("ReviewScreen assistance rendering", () => {
  it("renders AI assistance through SimpleMarkdown instead of raw text", () => {
    const source = readReviewScreen();

    expect(source).toContain("SimpleMarkdown");
    expect(source).toMatch(
      /<SimpleMarkdown[\s\S]*\{helpContent\}[\s\S]*<\/SimpleMarkdown>/,
    );
    expect(source).toMatch(/<SimpleMarkdown[^>]*compact/);
    expect(source).not.toMatch(
      /<Text[^>]*>\s*\{helpContent\}\s*<\/Text>/,
    );
  });
});
