import { describe, expect, it } from "vitest";

import {
  addSuppressedReadingHighlight,
  buildVisibleReadingHighlightSet,
  removeMasteredReadingText,
  removeSuppressedReadingHighlight,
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

describe("confirmed mastery inverse", () => {
  it("restores a marked target without mutating earlier state or other targets", () => {
    const known = new Set(["picture", "focus"]);
    const suppressed = addSuppressedReadingHighlight(["focus"], "Picture");
    const restoredKnown = removeMasteredReadingText(known, " PICTURE ");
    const restoredSuppression = removeSuppressedReadingHighlight(
      suppressed,
      " PICTURE ",
    );

    expect([...restoredKnown]).toEqual(["focus"]);
    expect(restoredSuppression).toEqual(["focus"]);
    expect([...known]).toEqual(["picture", "focus"]);
    expect(suppressed).toEqual(["focus", "picture"]);
    expect([
      ...buildVisibleReadingHighlightSet({
        activeWordbookHighlights: new Set(["picture", "focus"]),
        minRank: 0,
        maxRank: 99999,
        suppressedLookupTexts: new Set(restoredSuppression),
      }),
    ]).toEqual(["picture"]);
  });

  it("normalizes phrases and preserves identity when no override changes", () => {
    const known = new Set(["big deal"]);
    const suppressed = ["big deal"];
    expect(removeMasteredReadingText(known, " Big   Deal ")).toEqual(new Set());
    expect(
      removeSuppressedReadingHighlight(suppressed, " Big   Deal "),
    ).toEqual([]);
    for (const term of ["", "missing"]) {
      expect(removeMasteredReadingText(known, term)).toBe(known);
      expect(removeSuppressedReadingHighlight(suppressed, term)).toBe(
        suppressed,
      );
    }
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
