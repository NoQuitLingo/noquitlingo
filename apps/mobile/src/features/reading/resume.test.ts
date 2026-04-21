import { describe, expect, it } from "vitest";
import {
  buildJumpToSentenceScript,
  getResumeSentenceIndex,
} from "./resume";

describe("getResumeSentenceIndex", () => {
  it("returns a zero-based resume sentence index from article metadata", () => {
    expect(
      getResumeSentenceIndex({ metadata: { resume_sentence_index: 14 } } as any),
    ).toBe(14);
  });

  it("ignores invalid or missing resume indexes", () => {
    expect(getResumeSentenceIndex({ metadata: {} } as any)).toBeNull();
    expect(
      getResumeSentenceIndex({ metadata: { resume_sentence_index: -1 } } as any),
    ).toBeNull();
    expect(
      getResumeSentenceIndex({ metadata: { resume_sentence_index: "bad" } } as any),
    ).toBeNull();
  });
});

describe("buildJumpToSentenceScript", () => {
  it("builds the webview jump script for a valid sentence index", () => {
    expect(buildJumpToSentenceScript(8)).toBe(
      "window.jumpToSentence && window.jumpToSentence(8); true;",
    );
  });
});
