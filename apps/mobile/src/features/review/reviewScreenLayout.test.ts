import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const readSentenceReviewParts = () =>
  readFileSync(
    join(process.cwd(), "src/features/review/components/SentenceReviewParts.tsx"),
    "utf8",
  );

describe("ReviewScreen card layout", () => {
  it("keeps the review card top-aligned while filling the middle space", () => {
    const source = readSentenceReviewParts();

    expect(source).not.toContain('justifyContent: "flex-end"');
    expect(source).toContain("reviewCardFill");
  });

  it("lets long sentence content expand the card when assistance is visible", () => {
    const source = readSentenceReviewParts();

    expect(source).toContain("targetSentenceFrame");
    expect(source).toContain("flexGrow: 1");
    expect(source).not.toContain('className="flex-1 justify-center py-8 min-h-[260px]"');
    expect(source).not.toMatch(/targetSentenceFrame:\s*{[\s\S]*?flex:\s*1/);
  });
});
