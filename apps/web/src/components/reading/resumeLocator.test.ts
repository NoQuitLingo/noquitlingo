import { describe, expect, it } from "vitest";

import { getWebResumeSentenceIndex } from "./resumeLocator";

describe("getWebResumeSentenceIndex", () => {
  it("prefers resume_locator sentence indexes over legacy resume_sentence_index", () => {
    expect(
      getWebResumeSentenceIndex({
        resume_locator: { kind: "sentence", sentence_index: 12 },
        resume_sentence_index: 3,
      }),
    ).toBe(12);
  });

  it("falls back to legacy resume_sentence_index and ignores page locators", () => {
    expect(getWebResumeSentenceIndex({ resume_sentence_index: 3 })).toBe(3);
    expect(
      getWebResumeSentenceIndex({
        resume_locator: { kind: "page", page_index: 4 },
      }),
    ).toBeNull();
  });
});
