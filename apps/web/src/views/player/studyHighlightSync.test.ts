import { describe, expect, it } from "vitest";
import { applyLookupToStudyHighlights } from "./studyHighlightSync";

describe("applyLookupToStudyHighlights", () => {
  it("adds clicked words to the word highlight set immediately", () => {
    const result = applyLookupToStudyHighlights(
      "Speculation",
      new Set(),
      new Set(),
    );

    expect(result.wordSet.has("speculation")).toBe(true);
    expect(result.phraseSet.size).toBe(0);
  });

  it("adds clicked collocations to the phrase highlight set immediately", () => {
    const result = applyLookupToStudyHighlights(
      "build up",
      new Set(["speculation"]),
      new Set(),
    );

    expect(result.wordSet.has("speculation")).toBe(true);
    expect(result.phraseSet.has("build up")).toBe(true);
  });
});
