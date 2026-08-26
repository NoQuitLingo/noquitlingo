import { describe, expect, it } from "vitest";
import {
  createCollocationLevelFilter,
  mergeLookupItemsIntoStudyHighlights,
} from "./collocationHighlight";

describe("createCollocationLevelFilter", () => {
  it("keeps filtered array identity stable for immutable source results", () => {
    const filterCore = createCollocationLevelFilter("core");
    const collocations = [
      { text: "basic phrase", difficulty: 3 as const },
      { text: "advanced phrase", difficulty: 1 as const },
    ];

    const first = filterCore(collocations);
    const second = filterCore(collocations);

    expect(first).toBe(second);
    expect(first).toEqual([{ text: "basic phrase", difficulty: 3 }]);
  });
});

describe("mergeLookupItemsIntoStudyHighlights", () => {
  it("restores persisted lookup items into study highlight sets", () => {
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

  it("keeps set references stable when lookup items are already present", () => {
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
