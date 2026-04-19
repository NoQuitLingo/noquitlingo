import { describe, expect, it } from "vitest";

import { getSegmentSentences } from "./segmentText";

describe("getSegmentSentences", () => {
  it("falls back to the segment text when the sentence array is empty", () => {
    expect(
      getSegmentSentences({
        text: "Visible transcript line",
        sentences: [],
      }),
    ).toEqual(["Visible transcript line"]);
  });

  it("filters blank sentence entries before rendering", () => {
    expect(
      getSegmentSentences({
        text: "Fallback line",
        sentences: ["", "  ", "Real transcript line"],
      }),
    ).toEqual(["Real transcript line"]);
  });
});
