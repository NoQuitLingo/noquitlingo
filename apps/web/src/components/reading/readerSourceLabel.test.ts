import { describe, expect, it } from "vitest";

import { getReaderSourceLabel } from "./readerSourceLabel";

describe("getReaderSourceLabel", () => {
  it("shows a readable basename without exposing a local path", () => {
    expect(getReaderSourceLabel("C:\\private\\books\\great_story.epub")).toBe(
      "great story",
    );
  });

  it("removes URL queries and hides suspicious credentials", () => {
    expect(
      getReaderSourceLabel(
        "https://example.test/library/great-story.epub?token=secret",
      ),
    ).toBe("");
    expect(getReaderSourceLabel("token=secret.epub")).toBe("");
  });
});
