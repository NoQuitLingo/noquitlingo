import { describe, expect, it } from "vitest";

import { getWebResumeAnchor } from "./resumeLocator";

describe("getWebResumeAnchor", () => {
  it("uses resume_anchor sentence indexes", () => {
    expect(
      getWebResumeAnchor({
        resume_anchor: { kind: "sentence", index: 12 },
        resume_locator: { kind: "sentence", sentence_index: 3 },
        resume_sentence_index: 1,
      }),
    ).toEqual({ kind: "sentence", index: 12 });
  });

  it("uses resume_anchor page indexes", () => {
    expect(
      getWebResumeAnchor({ resume_anchor: { kind: "page", index: 4 } }),
    ).toEqual({ kind: "page", index: 4 });
  });

  it("does not fall back to legacy resume fields", () => {
    expect(
      getWebResumeAnchor({
        resume_locator: { kind: "sentence", sentence_index: 3 },
        resume_sentence_index: 1,
      }),
    ).toBeNull();
  });
});
