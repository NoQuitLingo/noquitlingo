import { describe, expect, it } from "vitest";
import {
  applyLookupToStudyHighlights,
  mergeLookupItemsIntoStudyHighlights,
} from "./studyHighlightSync";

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

describe("mergeLookupItemsIntoStudyHighlights", () => {
  it("restores persisted study basket lookups into highlight sets", () => {
    const wordSet = new Set(["speculation"]);
    const phraseSet = new Set(["build up"]);

    const result = mergeLookupItemsIntoStudyHighlights(
      [
        { kind: "phrase", text: "Coming to the Conclusion" },
        { kind: "word", text: "Mucus" },
      ],
      wordSet,
      phraseSet,
    );

    expect(result.wordSet.has("speculation")).toBe(true);
    expect(result.wordSet.has("mucus")).toBe(true);
    expect(result.phraseSet.has("build up")).toBe(true);
    expect(result.phraseSet.has("coming to the conclusion")).toBe(true);
  });

  it("keeps set references stable when persisted lookups are already present", () => {
    const wordSet = new Set(["mucus"]);
    const phraseSet = new Set(["coming to the conclusion"]);

    const result = mergeLookupItemsIntoStudyHighlights(
      [
        { kind: "phrase", text: "coming to the conclusion" },
        { kind: "word", text: "mucus" },
      ],
      wordSet,
      phraseSet,
    );

    expect(result.wordSet).toBe(wordSet);
    expect(result.phraseSet).toBe(phraseSet);
  });
});
