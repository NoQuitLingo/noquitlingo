import { describe, expect, it } from "vitest";

import {
  assertReadingLookupPage,
  isReadingLookupEligible,
  resolveReadingLookupText,
  splitReadingLookupRuns,
} from "./readingLookup";

describe("reading lookup policy", () => {
  it("rejects a mixed page before foreign mastery can affect reading counts", () => {
    const word = {
      word: "Pan",
      canonical_text: "pan",
      item_type: "word",
      learning_language: "en",
      is_mastered: false,
    };
    assertReadingLookupPage([word], "en");
    for (const mismatch of [
      { learning_language: "es" },
      { item_type: "phrase" },
      { canonical_text: "pans" },
    ]) {
      const foreign = { ...word, ...mismatch, is_mastered: true };
      expect(() => assertReadingLookupPage([word, foreign], "en")).toThrow();
    }
  });

  it("accepts Latin words and phrases but rejects Han and other scripts", () => {
    expect(isReadingLookupEligible("ChatGPT")).toBe(true);
    expect(isReadingLookupEligible("GPT-4")).toBe(true);
    expect(isReadingLookupEligible("take care")).toBe(true);
    expect(isReadingLookupEligible("rock & roll")).toBe(true);
    expect(isReadingLookupEligible("U.S. policy")).toBe(true);
    expect(isReadingLookupEligible("乙丙")).toBe(false);
    expect(isReadingLookupEligible("使用 ChatGPT")).toBe(false);
    expect(isReadingLookupEligible("ChatGPTРусский")).toBe(false);
  });

  it("exposes only Latin lookup runs with UTF-16 offsets", () => {
    expect(splitReadingLookupRuns("使用ChatGPT生成")).toEqual([
      { text: "使用", start: 0, end: 2 },
      { text: "ChatGPT", start: 2, end: 9, lookupText: "chatgpt" },
      { text: "生成", start: 9, end: 11 },
    ]);
  });

  it("drops boundary punctuation from a mixed-script lookup", () => {
    expect(resolveReadingLookupText("-English", "中文-english")).toBe(
      "english",
    );
  });

  it("does not attach one derived Latin run to an unsplit foreign-script span", () => {
    expect(
      resolveReadingLookupText("ChatGPTРусский", "chatgptрусский"),
    ).toBeUndefined();
  });

  it("keeps an eligible phrase target on its Latin word and spacer spans", () => {
    expect(resolveReadingLookupText("ChatGPT", "use chatgpt")).toBe(
      "use chatgpt",
    );
    expect(resolveReadingLookupText(" ", "use chatgpt")).toBe("use chatgpt");
    expect(resolveReadingLookupText("中文", "use chatgpt")).toBeUndefined();
  });
});
