import { describe, expect, it } from "vitest";

import {
  addSuppressedReadingHighlight,
  buildVisibleReadingHighlightSet,
} from "./readingHighlights";

describe("buildVisibleReadingHighlightSet", () => {
  it("removes suppressed words from custom and backend reading highlights", () => {
    const visible = buildVisibleReadingHighlightSet({
      activeWordbookHighlights: new Set(["clarity", "focus"]),
      highlightSet: { clarity: 1200, focus: 5000, rare: 9000 },
      minRank: 0,
      maxRank: 8000,
      suppressedLookupTexts: new Set([" clarity "]),
    });

    expect(Array.from(visible).sort()).toEqual(["focus"]);
  });
});

describe("addSuppressedReadingHighlight", () => {
  it("normalizes and deduplicates suppressed words", () => {
    expect(addSuppressedReadingHighlight(["clarity"], " Clarity ")).toEqual([
      "clarity",
    ]);
    expect(addSuppressedReadingHighlight([], "Big   Deal")).toEqual([
      "big deal",
    ]);
  });
});
