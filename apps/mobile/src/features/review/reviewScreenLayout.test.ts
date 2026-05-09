import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const readReviewScreen = () =>
  readFileSync(
    join(process.cwd(), "src/features/review/screens/ReviewScreen.tsx"),
    "utf8",
  );

describe("ReviewScreen card layout", () => {
  it("keeps the review card top-aligned while filling the middle space", () => {
    const source = readReviewScreen();

    expect(source).not.toContain('justifyContent: "flex-end"');
    expect(source).toContain("reviewCardFill");
  });
});
